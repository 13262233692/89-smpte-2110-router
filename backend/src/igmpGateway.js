import dgram from 'dgram';
import os from 'os';
import { Buffer } from 'buffer';
import EventEmitter from 'events';

const DEFAULT_TIMEOUT = 3000;
const MAX_EMITTER_LISTENERS = 200;

function buildIgmpV3Join(groupIp, sourceIps = []) {
  const group = groupIp.split('.').map(Number);
  const sources = sourceIps.map(ip => ip.split('.').map(Number));
  const numSources = Math.min(sources.length, 0xffff);
  const records = [];
  const recordType = 0x03;
  const auxDataLen = 0;
  records.push(
    recordType,
    auxDataLen,
    (numSources >> 8) & 0xff,
    numSources & 0xff,
    ...group
  );
  for (const src of sources) records.push(...src);
  const type = 0x22;
  const reserved = 0;
  const numGroupRecords = 1;
  const header = [
    type, reserved, 0, 0,
    0, 0,
    (numGroupRecords >> 8) & 0xff,
    numGroupRecords & 0xff
  ];
  const bytes = [...header, ...records];
  let checksum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    checksum += (bytes[i] << 8) + (bytes[i + 1] || 0);
  }
  while (checksum >> 16) checksum = (checksum & 0xffff) + (checksum >> 16);
  checksum = (~checksum) & 0xffff;
  bytes[2] = (checksum >> 8) & 0xff;
  bytes[3] = checksum & 0xff;
  return Buffer.from(bytes);
}

class TimeoutError extends Error {
  constructor(msg = 'operation timed out') { super(msg); this.name = 'TimeoutError'; }
}

function onceWithTimeout(emitter, event, timeout = DEFAULT_TIMEOUT) {
  let timer = null;
  return new Promise((resolve, reject) => {
    const handler = (...args) => {
      if (timer) clearTimeout(timer);
      timer = null;
      resolve(args.length <= 1 ? args[0] : args);
    };
    timer = setTimeout(() => {
      emitter.off(event, handler);
      reject(new TimeoutError(`event ${String(event)} timed out after ${timeout}ms`));
    }, timeout);
    emitter.once(event, handler);
  });
}

class DisposableListenerRegistry {
  constructor(target) {
    this.target = target;
    this.entries = new Set();
  }
  add(event, handler) {
    this.target.on(event, handler);
    this.entries.add({ event, handler });
    return handler;
  }
  remove(event, handler) {
    this.target.off(event, handler);
    for (const e of this.entries) {
      if (e.event === event && e.handler === handler) {
        this.entries.delete(e);
        break;
      }
    }
  }
  dispose() {
    for (const { event, handler } of this.entries) {
      try { this.target.off(event, handler); } catch (_) {}
    }
    this.entries.clear();
  }
  get size() { return this.entries.size; }
}

class SafeSocketWrapper {
  constructor(socket) {
    this.socket = socket;
    this.registry = new DisposableListenerRegistry(socket);
    this._closed = false;
    if (typeof socket.setMaxListeners === 'function') {
      socket.setMaxListeners(MAX_EMITTER_LISTENERS);
    }
  }
  on(event, handler) { return this.registry.add(event, handler); }
  once(event, handler) {
    const wrapped = (...args) => {
      this.registry.remove(event, wrapped);
      handler(...args);
    };
    return this.registry.add(event, wrapped);
  }
  off(event, handler) { this.registry.remove(event, handler); }
  close() {
    if (this._closed) return;
    this._closed = true;
    this.registry.dispose();
    try { this.socket.removeAllListeners?.(); } catch (_) {}
    try { this.socket.close?.(); } catch (_) {}
  }
  get raw() { return this.socket; }
  get listenerCount() { return this.registry.size; }
}

class IgmpGateway {
  constructor(options = {}) {
    this.interfaceName = options.interfaceName || process.env.MCAST_INTERFACE || null;
    this.socketBindPort = options.socketBindPort || 0;
    this.timeout = options.timeout || DEFAULT_TIMEOUT;

    this.subscriptionSockets = new Map();
    this.subscriptions = new Map();
    this.interfaceAddress = null;
    this.resolveInterface();

    this._bus = new EventEmitter();
    this._bus.setMaxListeners(MAX_EMITTER_LISTENERS);
    this._globalRegistry = new DisposableListenerRegistry(this._bus);

    this._reportSocket = null;
    this._reportSocketPromise = null;
  }

  get bus() { return this._bus; }

  resolveInterface() {
    const ifaces = os.networkInterfaces();
    let chosen = null;
    for (const [name, addrs] of Object.entries(ifaces)) {
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          if (!this.interfaceName || this.interfaceName === name) {
            chosen = addr.address;
            this.interfaceName = name;
            break;
          }
        }
      }
      if (chosen) break;
    }
    this.interfaceAddress = chosen || '0.0.0.0';
  }

  subscriptionKey(groupIp, port) { return `${groupIp}:${port}`; }

  async _getOrCreateReportSocket() {
    if (this._reportSocket && !this._reportSocket._closed) return this._reportSocket;
    if (this._reportSocketPromise) return this._reportSocketPromise;

    this._reportSocketPromise = (async () => {
      const raw = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const wrapped = new SafeSocketWrapper(raw);
      let bindResolve, bindReject;
      const bindPromise = new Promise((res, rej) => { bindResolve = res; bindReject = rej; });
      const timer = setTimeout(() => bindReject(new TimeoutError('report socket bind timeout')), this.timeout);

      const onError = (err) => { clearTimeout(timer); bindReject(err); };
      const onListening = () => { clearTimeout(timer); bindResolve(); };
      wrapped.on('error', onError);
      wrapped.on('listening', onListening);

      try {
        raw.bind(0, this.interfaceAddress);
        await bindPromise;
      } catch (err) {
        wrapped.close();
        this._reportSocketPromise = null;
        throw err;
      } finally {
        wrapped.off('error', onError);
        wrapped.off('listening', onListening);
      }
      try { raw.setMulticastInterface(this.interfaceAddress); } catch (_) {}
      try { raw.setMulticastTTL(1); } catch (_) {}
      this._reportSocket = wrapped;
      this._reportSocketPromise = null;
      return wrapped;
    })();
    return this._reportSocketPromise;
  }

  async _bindSubscriptionSocket(bindPort) {
    const raw = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const wrapped = new SafeSocketWrapper(raw);
    const timer = setTimeout(() => {
      try { wrapped.close(); } catch (_) {}
    }, this.timeout + 500);

    let bindResolve, bindReject;
    const bindPromise = new Promise((res, rej) => { bindResolve = res; bindReject = rej; });

    const onError = (err) => bindReject(err);
    const onListening = () => bindResolve();
    wrapped.on('error', onError);
    wrapped.on('listening', onListening);

    try {
      raw.bind(bindPort, this.interfaceAddress);
      await Promise.race([
        bindPromise,
        onceWithTimeout(raw, 'listening', this.timeout)
      ]);
    } catch (err) {
      clearTimeout(timer);
      try { wrapped.close(); } catch (_) {}
      throw err;
    } finally {
      wrapped.off('error', onError);
      wrapped.off('listening', onListening);
    }
    clearTimeout(timer);
    return wrapped;
  }

  async join(groupIp, port, sourceIp = null) {
    const key = this.subscriptionKey(groupIp, port);
    if (this.subscriptions.has(key)) {
      return { ok: true, existing: true, group: groupIp, port, source: sourceIp };
    }

    const bindPort = port || this.socketBindPort;
    const wrapped = await this._bindSubscriptionSocket(bindPort);
    const raw = wrapped.raw;

    try {
      if (sourceIp) {
        try { raw.addSourceSpecificMembership(sourceIp, groupIp, this.interfaceAddress); }
        catch (_) { raw.addMembership(groupIp, this.interfaceAddress); }
      } else {
        raw.addMembership(groupIp, this.interfaceAddress);
      }
    } catch (err) {
      try { wrapped.close(); } catch (_) {}
      throw err;
    }

    try {
      await this.sendIgmpV3Report(groupIp, sourceIp ? [sourceIp] : []);
    } catch (_) {}

    this.subscriptionSockets.set(key, wrapped);
    const sub = { groupIp, port, sourceIp, createdAt: Date.now(), listenerCount: () => wrapped.listenerCount };
    this.subscriptions.set(key, sub);

    this._bus.emit('subscription:joined', { key, groupIp, port, sourceIp });
    return { ok: true, group: groupIp, port, source: sourceIp };
  }

  async leave(groupIp, port) {
    const key = this.subscriptionKey(groupIp, port);
    const sub = this.subscriptions.get(key);
    const wrapped = this.subscriptionSockets.get(key);
    let result = { ok: true, group: groupIp, port, existed: !!sub };

    if (wrapped) {
      const raw = wrapped.raw;
      try {
        if (sub?.sourceIp) {
          try { raw.dropSourceSpecificMembership(sub.sourceIp, groupIp, this.interfaceAddress); } catch (_) {}
        } else {
          try { raw.dropMembership(groupIp, this.interfaceAddress); } catch (_) {}
        }
      } catch (_) {}
      wrapped.close();
      this.subscriptionSockets.delete(key);
    }

    if (sub) {
      this.subscriptions.delete(key);
      this._bus.emit('subscription:left', { key, groupIp, port, sourceIp: sub.sourceIp });
    }
    return result;
  }

  async sendIgmpV3Report(groupIp, sources = []) {
    const igmpIp = '224.0.0.22';
    const igmpPort = 0;
    const wrapped = await this._getOrCreateReportSocket();
    const raw = wrapped.raw;
    const buf = buildIgmpV3Join(groupIp, sources);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new TimeoutError('igmp report send timeout')), this.timeout);
      raw.send(buf, igmpPort, igmpIp, (err) => {
        clearTimeout(timer);
        if (err) reject(err); else resolve(true);
      });
    });
  }

  async joinWithConfirm(groupIp, port, sourceIp = null, confirmEvent = null, timeout = 5000) {
    const result = await this.join(groupIp, port, sourceIp);
    if (!confirmEvent) return result;
    try {
      await onceWithTimeout(this._bus, confirmEvent, timeout);
    } catch (err) {
      if (err instanceof TimeoutError && !result.existing) {
        await this.leave(groupIp, port).catch(() => {});
      }
      throw err;
    }
    return result;
  }

  getSubscriptions() {
    const list = [];
    for (const [key, sub] of this.subscriptions.entries()) {
      list.push({
        key,
        groupIp: sub.groupIp,
        port: sub.port,
        sourceIp: sub.sourceIp,
        createdAt: sub.createdAt,
        listenerCount: sub.listenerCount?.() ?? 0
      });
    }
    return list;
  }

  isSubscribed(groupIp, port) {
    return this.subscriptions.has(this.subscriptionKey(groupIp, port));
  }

  diagnosticInfo() {
    return {
      subscriptionCount: this.subscriptions.size,
      socketCount: this.subscriptionSockets.size,
      busListenerCount: this._bus.listenerCount(),
      globalRegistrySize: this._globalRegistry.size,
      subscriptions: this.getSubscriptions()
    };
  }

  destroy() {
    for (const key of Array.from(this.subscriptions.keys())) {
      const sub = this.subscriptions.get(key);
      this.leave(sub.groupIp, sub.port).catch(() => {});
    }
    if (this._reportSocket) {
      try { this._reportSocket.close(); } catch (_) {}
      this._reportSocket = null;
    }
    this._globalRegistry.dispose();
    this._bus.removeAllListeners();
  }
}

export { IgmpGateway, buildIgmpV3Join, onceWithTimeout, DisposableListenerRegistry, SafeSocketWrapper, TimeoutError };
export default IgmpGateway;
