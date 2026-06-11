import { IgmpGateway, onceWithTimeout, DisposableListenerRegistry, TimeoutError } from './igmpGateway.js';
import { PtpTracker } from './ptpTracker.js';
import EventEmitter from 'events';

const MAX_LISTENERS = 500;
const SWITCH_TIMEOUT = 5000;

class CrosspointMatrix extends EventEmitter {
  constructor(options = {}) {
    super();
    this.setMaxListeners(MAX_LISTENERS);

    this.igmp = new IgmpGateway(options);
    this.ptp = options.ptp || new PtpTracker(options);
    this.sources = new Map();
    this.destinations = new Map();
    this.routes = new Map();

    this._subscribers = new Map();
    this._subscriberSeq = 0;
    this._pendingSwitches = new Map();

    this._internalRegistry = new DisposableListenerRegistry(this);
    this._bindInternalListeners();

    this._igmpRegistry = new DisposableListenerRegistry(this.igmp.bus);
    this._igmpRegistry.add('subscription:joined', (ev) => {
      this.emit('subscription:joined', ev);
    });
    this._igmpRegistry.add('subscription:left', (ev) => {
      this.emit('subscription:left', ev);
    });

    this._ptpRegistry = new DisposableListenerRegistry(this.ptp);
    this._ptpRegistry.add('histogram', (payload) => {
      this.emit('ptp:histogram', payload);
    });
    this._ptpRegistry.add('offset', (payload) => {
      this.emit('ptp:offset', payload);
    });
    this._ptpRegistry.add('histogram:reset', (payload) => {
      this.emit('ptp:reset', payload);
    });

    this.ptp.start().catch(err => {
      console.warn('[PTP] start failed:', err.message);
    });
  }

  _bindInternalListeners() {
  }

  setSources(sources) {
    this.sources.clear();
    for (const s of sources) this.sources.set(s.id, s);
  }

  setDestinations(destinations) {
    this.destinations.clear();
    for (const d of destinations) this.destinations.set(d.id, d);
  }

  getSources() { return Array.from(this.sources.values()); }
  getDestinations() { return Array.from(this.destinations.values()); }

  getAllRoutes() {
    const list = [];
    for (const [destId, route] of this.routes.entries()) {
      list.push({
        sourceId: route.sourceId,
        destinationId: destId,
        lockedAt: route.lockedAt,
        status: route.status,
        multicast: route.multicast,
        sourceIp: route.sourceIp,
        port: route.port,
        payloadType: route.payloadType,
        standard: route.standard
      });
    }
    return list;
  }

  getRoute(destinationId) {
    return this.routes.get(destinationId) || null;
  }

  isLocked(sourceId, destinationId) {
    const r = this.routes.get(destinationId);
    return !!(r && r.sourceId === sourceId && r.status === 'locked');
  }

  subscribe(event, handler) {
    const id = ++this._subscriberSeq;
    const registry = new DisposableListenerRegistry(this);
    registry.add(event, handler);
    this._subscribers.set(id, registry);
    return {
      id,
      off: () => {
        registry.remove(event, handler);
      },
      dispose: () => {
        registry.dispose();
        this._subscribers.delete(id);
      }
    };
  }

  on(event, handler) {
    return super.on(event, handler);
  }

  off(event, handler) {
    return super.off(event, handler);
  }

  async _doLeaveIfNeeded(destinationId) {
    const existing = this.routes.get(destinationId);
    if (!existing) return null;
    this.emit('switch:leaving', {
      destinationId,
      oldSourceId: existing.sourceId,
      oldMulticast: existing.multicast,
      oldPort: existing.port
    });
    try {
      await this.igmp.leave(existing.multicast, existing.port);
    } catch (_) {}
    return existing;
  }

  async switch(sourceId, destinationId, { waitForConfirm = false, confirmTimeout = SWITCH_TIMEOUT } = {}) {
    const source = this.sources.get(sourceId);
    const destination = this.destinations.get(destinationId);
    if (!source) throw new Error(`Source not found: ${sourceId}`);
    if (!destination) throw new Error(`Destination not found: ${destinationId}`);

    const streams = source.sdp?.streams || [];
    const primary = streams.find(s => s.standard === 'ST 2110-20') || streams[0];
    if (!primary) throw new Error(`No 2110 streams for source ${sourceId}`);

    const pendingKey = `${destinationId}`;
    if (this._pendingSwitches.has(pendingKey)) {
      const prev = this._pendingSwitches.get(pendingKey);
      try { prev.abort?.(); } catch (_) {}
    }

    let aborted = false;
    const abort = () => { aborted = true; };
    this._pendingSwitches.set(pendingKey, { abort, sourceId });

    try {
      await this._doLeaveIfNeeded(destinationId);
      if (aborted) throw new Error(`Switch for ${destinationId} was superseded`);

      let joinResult;
      if (waitForConfirm) {
        const confirmEvent = `subscription:joined:${primary.multicast}:${primary.port}`;
        joinResult = await this.igmp.joinWithConfirm(
          primary.multicast, primary.port, primary.sourceIp,
          confirmEvent, confirmTimeout
        );
      } else {
        joinResult = await this.igmp.join(primary.multicast, primary.port, primary.sourceIp);
      }
      if (aborted) {
        await this.igmp.leave(primary.multicast, primary.port).catch(() => {});
        throw new Error(`Switch for ${destinationId} was superseded`);
      }

      const route = {
        sourceId,
        destinationId,
        multicast: primary.multicast,
        sourceIp: primary.sourceIp,
        port: primary.port,
        payloadType: primary.payloadType,
        standard: primary.standard,
        status: 'locked',
        lockedAt: Date.now()
      };
      this.routes.set(destinationId, route);

      this.emit('route:changed', {
        action: 'lock',
        sourceId,
        destinationId,
        route
      });

      return {
        ok: true,
        sourceId,
        destinationId,
        multicast: primary.multicast,
        sourceIp: primary.sourceIp,
        port: primary.port,
        standard: primary.standard,
        joinResult
      };
    } finally {
      if (this._pendingSwitches.get(pendingKey)?.sourceId === sourceId) {
        this._pendingSwitches.delete(pendingKey);
      }
    }
  }

  async switchAwaitConfirm(sourceId, destinationId, timeout = SWITCH_TIMEOUT) {
    return this.switch(sourceId, destinationId, { waitForConfirm: true, confirmTimeout: timeout });
  }

  async release(destinationId) {
    const existing = this.routes.get(destinationId);
    if (!existing) return { ok: false, message: 'No active route' };
    try {
      await this.igmp.leave(existing.multicast, existing.port);
    } catch (_) {}
    this.routes.delete(destinationId);
    this.emit('route:changed', {
      action: 'release',
      destinationId
    });
    return { ok: true, destinationId };
  }

  toMatrixSnapshot() {
    const rows = this.getDestinations();
    const cols = this.getSources();
    const cells = [];
    for (const d of rows) {
      for (const s of cols) {
        cells.push({
          sourceId: s.id,
          destinationId: d.id,
          locked: this.isLocked(s.id, d.id)
        });
      }
    }
    return {
      sources: cols,
      destinations: rows,
      routes: this.getAllRoutes(),
      cells
    };
  }

  diagnosticInfo() {
    const subscriberCounts = {};
    for (const [id, reg] of this._subscribers.entries()) {
      subscriberCounts[id] = reg.size;
    }
    return {
      routes: this.routes.size,
      sources: this.sources.size,
      destinations: this.destinations.size,
      pendingSwitches: this._pendingSwitches.size,
      matrixListeners: this.listenerCount(),
      subscriberCount: this._subscribers.size,
      subscriberListenerCounts: subscriberCounts,
      igmp: this.igmp.diagnosticInfo(),
      ptp: this.ptp.diagnosticInfo()
    };
  }

  destroy() {
    for (const [, reg] of this._subscribers) {
      try { reg.dispose(); } catch (_) {}
    }
    this._subscribers.clear();
    this._internalRegistry.dispose();
    this._igmpRegistry.dispose();
    this._ptpRegistry.dispose();
    try { this.igmp.destroy(); } catch (_) {}
    try { this.ptp.stop(); } catch (_) {}
    this.removeAllListeners();
  }
}

export default CrosspointMatrix;
export { CrosspointMatrix, onceWithTimeout, TimeoutError };
