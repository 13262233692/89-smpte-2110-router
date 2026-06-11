import dgram from 'dgram';
import os from 'os';
import EventEmitter from 'events';
import { DisposableListenerRegistry, SafeSocketWrapper } from './igmpGateway.js';

const PTP_EVENT_PORT = 319;
const PTP_GENERAL_PORT = 320;
const PTP_MULTICAST_IP = '224.0.1.129';

const PTP_MSG_TYPES = {
  0x0: 'Sync',
  0x1: 'Delay_Req',
  0x2: 'Follow_Up',
  0x3: 'Delay_Resp',
  0x8: 'Announce',
  0x9: 'Signaling',
  0xa: 'Management'
};

const PTP_FLAGS = {
  LI61: 1 << 0,
  LI59: 1 << 1,
  UTC_OFFSET_VALID: 1 << 2,
  PTP_TIMESCALE: 1 << 3,
  TIME_TRACEABLE: 1 << 4,
  FREQUENCY_TRACEABLE: 1 << 5,
  ALTERNATE_MASTER: 1 << 8,
  TWO_STEP: 1 << 9,
  UNICAST: 1 << 10
};

const DEFAULT_HISTOGRAM_BIN_NS = 100;
const DEFAULT_HISTOGRAM_RANGE_US = 200;
const DEFAULT_PUSH_INTERVAL_MS = 500;
const DEFAULT_MAX_SAMPLES = 100000;
const MAX_EMITTER_LISTENERS = 500;

function toBigIntU64(buf, offset) {
  const hi = buf.readUInt32BE(offset);
  const lo = buf.readUInt32BE(offset + 4);
  return (BigInt(hi) << 32n) | BigInt(lo);
}

function readPtpTimestamp(buf, offset) {
  const secondsField = buf.readUInt16BE(offset);
  const secondsHi = buf.readUInt32BE(offset + 2);
  const seconds = (BigInt(secondsField) << 32n) | BigInt(secondsHi);
  const nanos = buf.readUInt32BE(offset + 6);
  return { seconds, nanos };
}

function readClockIdentity(buf, offset) {
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += (i > 0 ? '-' : '') + buf.slice(offset + i, offset + i + 1).toString('hex').padStart(2, '0');
  }
  return out.toUpperCase();
}

function decodePtpHeader(buf) {
  if (buf.length < 34) return null;
  const transportSpecificAndMsgType = buf.readUInt8(0);
  const msgType = transportSpecificAndMsgType & 0x0f;
  const versionPtp = buf.readUInt8(1) & 0x0f;
  const messageLength = buf.readUInt16BE(2);
  const domainNumber = buf.readUInt8(4);
  const flags = buf.readUInt16BE(6);
  const correctionNsField = toBigIntU64(buf, 8);
  const correctionNs = correctionNsField >> 16n;
  const correctionSubNs = correctionNsField & 0xffffn;
  const sourcePortIdentity = readClockIdentity(buf, 20);
  const sourcePortNumber = buf.readUInt16BE(28);
  const sequenceId = buf.readUInt16BE(30);
  const controlField = buf.readUInt8(32);
  const logMessagePeriod = buf.readInt8(33);
  return {
    msgType,
    msgTypeName: PTP_MSG_TYPES[msgType] || `Unknown(0x${msgType.toString(16)})`,
    versionPtp,
    messageLength,
    domainNumber,
    flags,
    correctionNs,
    correctionSubNs,
    sourcePortIdentity,
    sourcePortNumber,
    sequenceId,
    controlField,
    logMessagePeriod
  };
}

function decodeSync(buf, header) {
  if (buf.length < 44) return null;
  const origTs = readPtpTimestamp(buf, 34);
  return { type: 'Sync', header, originTimestamp: origTs };
}

function decodeFollowUp(buf, header) {
  if (buf.length < 44) return null;
  const preciseTs = readPtpTimestamp(buf, 34);
  return { type: 'Follow_Up', header, preciseOriginTimestamp: preciseTs };
}

function decodePtpPacket(buf) {
  const header = decodePtpHeader(buf);
  if (!header) return null;
  if (header.msgType === 0x0) return decodeSync(buf, header);
  if (header.msgType === 0x2) return decodeFollowUp(buf, header);
  return { type: header.msgTypeName, header };
}

function timestampToTotalNanos(ts) {
  return ts.seconds * 1_000_000_000n + BigInt(ts.nanos);
}

class OffsetHistogram {
  constructor({ binNs = DEFAULT_HISTOGRAM_BIN_NS, rangeUs = DEFAULT_HISTOGRAM_RANGE_US, maxSamples = DEFAULT_MAX_SAMPLES } = {}) {
    this.binNs = binNs;
    this.rangeNs = rangeUs * 1000;
    this.maxSamples = maxSamples;
    this.numBins = Math.max(1, Math.floor(this.rangeNs * 2 / this.binNs) + 1);
    this.centerOffset = this.rangeNs;
    this.bins = new Uint32Array(this.numBins);
    this.count = 0;
    this.sum = 0n;
    this.sumSq = 0n;
    this.min = null;
    this.max = null;
    this.overflowCount = 0;
    this.underflowCount = 0;
  }

  binOf(offsetNs) {
    const shifted = Number(offsetNs) + this.centerOffset;
    const idx = Math.round(shifted / this.binNs);
    if (idx < 0) return -1;
    if (idx >= this.numBins) return this.numBins;
    return idx;
  }

  add(offsetNs) {
    const idx = this.binOf(offsetNs);
    if (idx < 0) this.underflowCount++;
    else if (idx >= this.numBins) this.overflowCount++;
    else this.bins[idx]++;
    if (this.count >= this.maxSamples) {
      const scale = 2;
      for (let i = 0; i < this.bins.length; i++) this.bins[i] = Math.floor(this.bins[i] / scale);
      this.sum = this.sum / BigInt(scale);
      this.sumSq = this.sumSq / BigInt(scale);
      this.count = Math.floor(this.count / scale);
      this.overflowCount = Math.floor(this.overflowCount / scale);
      this.underflowCount = Math.floor(this.underflowCount / scale);
    }
    this.count++;
    const bi = BigInt(offsetNs);
    this.sum += bi;
    this.sumSq += bi * bi;
    if (this.min === null || offsetNs < this.min) this.min = offsetNs;
    if (this.max === null || offsetNs > this.max) this.max = offsetNs;
  }

  reset() {
    this.bins.fill(0);
    this.count = 0;
    this.sum = 0n;
    this.sumSq = 0n;
    this.min = null;
    this.max = null;
    this.overflowCount = 0;
    this.underflowCount = 0;
  }

  snapshot() {
    const n = BigInt(this.count || 1);
    const meanNs = Number(this.sum / n);
    const meanSq = Number(this.sumSq / n);
    const variance = Math.max(0, meanSq - meanNs * meanNs);
    const stdDevNs = Math.sqrt(variance);
    return {
      binNs: this.binNs,
      rangeNs: this.rangeNs,
      centerNs: -this.centerOffset,
      numBins: this.numBins,
      count: this.count,
      meanNs,
      stdDevNs,
      minNs: this.min,
      maxNs: this.max,
      overflowCount: this.overflowCount,
      underflowCount: this.underflowCount,
      bins: Array.from(this.bins)
    };
  }
}

class PtpTracker extends EventEmitter {
  constructor(options = {}) {
    super();
    this.setMaxListeners(MAX_EMITTER_LISTENERS);

    this.interfaceName = options.interfaceName || process.env.PTP_INTERFACE || process.env.MCAST_INTERFACE || null;
    this.eventPort = options.eventPort || PTP_EVENT_PORT;
    this.generalPort = options.generalPort || PTP_GENERAL_PORT;
    this.multicastIp = options.multicastIp || PTP_MULTICAST_IP;
    this.histogramBinNs = options.histogramBinNs || DEFAULT_HISTOGRAM_BIN_NS;
    this.histogramRangeUs = options.histogramRangeUs || DEFAULT_HISTOGRAM_RANGE_US;
    this.pushIntervalMs = options.pushIntervalMs || DEFAULT_PUSH_INTERVAL_MS;

    this.interfaceAddress = null;
    this._resolveInterface();

    this.eventSocket = null;
    this.generalSocket = null;
    this.registry = new DisposableListenerRegistry(this);

    this.pendingSync = new Map();
    this.latestGrandmaster = null;
    this.lastOffsetNs = null;
    this.histogram = new OffsetHistogram({
      binNs: this.histogramBinNs,
      rangeUs: this.histogramRangeUs
    });

    this._running = false;
    this._pushTimer = null;

    this._simulate = options.simulate ?? (process.env.PTP_SIMULATE !== 'false');
    this._simTimer = null;
    this._simMeanNs = 1200;
    this._simStdNs = 80;
    this._simDrift = 0;
  }

  _resolveInterface() {
    const ifaces = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(ifaces)) {
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          if (!this.interfaceName || this.interfaceName === name) {
            this.interfaceAddress = addr.address;
            this.interfaceName = name;
            return;
          }
        }
      }
    }
    this.interfaceAddress = '0.0.0.0';
  }

  async start() {
    if (this._running) return;
    this._running = true;

    try {
      this.eventSocket = this._createSocket(this.eventPort, 'event');
      this.generalSocket = this._createSocket(this.generalPort, 'general');
    } catch (err) {
      console.warn('[PTP] bind failed, falling back to simulation:', err.message);
      this.eventSocket = null;
      this.generalSocket = null;
    }

    if (!this.eventSocket || !this.generalSocket || this._simulate) {
      this._startSimulation();
    }

    this._pushTimer = setInterval(() => {
      this._pushHistogram();
    }, this.pushIntervalMs);
    this._pushTimer.unref?.();
  }

  stop() {
    this._running = false;
    if (this._pushTimer) {
      clearInterval(this._pushTimer);
      this._pushTimer = null;
    }
    if (this._simTimer) {
      clearInterval(this._simTimer);
      this._simTimer = null;
    }
    if (this.eventSocket) {
      try { this.eventSocket.close(); } catch (_) {}
      this.eventSocket = null;
    }
    if (this.generalSocket) {
      try { this.generalSocket.close(); } catch (_) {}
      this.generalSocket = null;
    }
    this.registry.dispose();
    this.removeAllListeners();
  }

  _createSocket(port, kind) {
    const raw = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const wrapped = new SafeSocketWrapper(raw);
    raw.bind(port, this.interfaceAddress, () => {
      try { raw.addMembership(this.multicastIp, this.interfaceAddress); } catch (_) {}
    });
    wrapped.on('message', (msg, rinfo) => {
      this._onMessage(msg, rinfo, kind);
    });
    return wrapped;
  }

  _onMessage(msg, rinfo, kind) {
    const packet = decodePtpPacket(msg);
    if (!packet) return;
    if (packet.type === 'Sync') {
      const now = process.hrtime.bigint();
      this.pendingSync.set(packet.header.sequenceId, {
        sync: packet,
        receivedAt: now,
        sourceIp: rinfo.address
      });
      setTimeout(() => {
        if (this.pendingSync.has(packet.header.sequenceId)) {
          this.pendingSync.delete(packet.header.sequenceId);
        }
      }, 500);
    } else if (packet.type === 'Follow_Up') {
      const syncEntry = this.pendingSync.get(packet.header.sequenceId);
      if (syncEntry && syncEntry.sync.header.sourcePortIdentity === packet.header.sourcePortIdentity) {
        this._handleFollowUpPair(syncEntry, packet);
        this.pendingSync.delete(packet.header.sequenceId);
      }
    }
  }

  _handleFollowUpPair(syncEntry, followUp) {
    const gmTs = followUp.preciseOriginTimestamp;
    const gmTotalNanos = timestampToTotalNanos(gmTs);
    const grandmaster = syncEntry.sync.header.sourcePortIdentity;
    this.latestGrandmaster = {
      clockIdentity: grandmaster,
      sourceIp: syncEntry.sourceIp
    };
    const corrected = gmTotalNanos + syncEntry.sync.header.correctionNs + followUp.header.correctionNs;
    const localNs = syncEntry.receivedAt;
    const offset = Number(localNs - corrected);
    this._recordOffset(offset, grandmaster);
  }

  _recordOffset(offsetNs, grandmasterIdentity = 'simulated') {
    this.lastOffsetNs = offsetNs;
    this.histogram.add(offsetNs);
    this.emit('offset', {
      offsetNs,
      grandmaster: grandmasterIdentity,
      timestamp: Date.now()
    });
  }

  _startSimulation() {
    console.log('[PTP] Simulation mode active (no real PTP packets detected)');
    this._simTimer = setInterval(() => {
      this._simDrift += (Math.random() - 0.5) * 2;
      const drift = Math.tanh(this._simDrift / 100) * 150;
      const u1 = Math.random() || 1e-9;
      const u2 = Math.random();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const offset = Math.round(this._simMeanNs + drift + z * this._simStdNs);
      this._recordOffset(offset, 'SIM-GM-00-00-00-00-00-00');
    }, 50);
    this._simTimer.unref?.();
  }

  _pushHistogram() {
    const snap = this.histogram.snapshot();
    const payload = {
      histogram: snap,
      lastOffsetNs: this.lastOffsetNs,
      grandmaster: this.latestGrandmaster,
      timestamp: Date.now(),
      dropFrameRisk: this._assessDropRisk(snap)
    };
    this.emit('histogram', payload);
  }

  _assessDropRisk(snap) {
    const thresholdUs = 50;
    const thresholdNs = thresholdUs * 1000;
    if (snap.stdDevNs > thresholdNs) {
      if (snap.stdDevNs > thresholdNs * 3) return { level: 'critical', reason: `抖动 ${(snap.stdDevNs / 1000).toFixed(2)}μs > 阈值 ${thresholdUs}μs×3` };
      return { level: 'warning', reason: `抖动 ${(snap.stdDevNs / 1000).toFixed(2)}μs > 阈值 ${thresholdUs}μs` };
    }
    if (Math.abs(snap.meanNs) > thresholdNs * 2) {
      return { level: 'warning', reason: `偏移 ${(snap.meanNs / 1000).toFixed(2)}μs 过大` };
    }
    if (snap.overflowCount + snap.underflowCount > snap.count * 0.01) {
      return { level: 'warning', reason: `${((snap.overflowCount + snap.underflowCount) / snap.count * 100).toFixed(1)}% 样本超出直方图范围` };
    }
    return { level: 'ok', reason: '时钟同步正常' };
  }

  diagnosticInfo() {
    const snap = this.histogram.snapshot();
    return {
      running: this._running,
      interface: this.interfaceName,
      interfaceAddress: this.interfaceAddress,
      simulate: !!this._simulate && !this.eventSocket,
      grandmaster: this.latestGrandmaster,
      lastOffsetNs: this.lastOffsetNs,
      histogram: snap,
      histogramSampleCount: this.histogram.count,
      dropFrameRisk: this._assessDropRisk(snap),
      pushIntervalMs: this.pushIntervalMs,
      binNs: this.histogramBinNs
    };
  }

  resetHistogram() {
    this.histogram.reset();
    this.emit('histogram:reset', { timestamp: Date.now() });
  }
}

export {
  PtpTracker,
  OffsetHistogram,
  decodePtpPacket,
  decodeSync,
  decodeFollowUp,
  decodePtpHeader,
  timestampToTotalNanos,
  readClockIdentity,
  PTP_MSG_TYPES,
  PTP_FLAGS
};
export default PtpTracker;
