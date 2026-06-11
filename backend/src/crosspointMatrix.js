import { IgmpGateway } from './igmpGateway.js';
import { EventEmitter } from 'events';

class CrosspointMatrix extends EventEmitter {
  constructor(options = {}) {
    super();
    this.igmp = new IgmpGateway(options);
    this.sources = new Map();
    this.destinations = new Map();
    this.routes = new Map();
  }

  setSources(sources) {
    this.sources.clear();
    for (const s of sources) this.sources.set(s.id, s);
  }

  setDestinations(destinations) {
    this.destinations.clear();
    for (const d of destinations) this.destinations.set(d.id, d);
  }

  getSources() {
    return Array.from(this.sources.values());
  }

  getDestinations() {
    return Array.from(this.destinations.values());
  }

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

  async switch(sourceId, destinationId) {
    const source = this.sources.get(sourceId);
    const destination = this.destinations.get(destinationId);
    if (!source) throw new Error(`Source not found: ${sourceId}`);
    if (!destination) throw new Error(`Destination not found: ${destinationId}`);

    const streams = source.sdp?.streams || [];
    const primary = streams.find(s => s.standard === 'ST 2110-20') || streams[0];
    if (!primary) throw new Error(`No 2110 streams for source ${sourceId}`);

    const existing = this.routes.get(destinationId);
    if (existing) {
      this.emit('switch:leaving', { destinationId, oldSourceId: existing.sourceId });
      try {
        await this.igmp.leave(existing.multicast, existing.port);
      } catch (_) {}
    }

    let joinResult;
    try {
      joinResult = await this.igmp.join(primary.multicast, primary.port, primary.sourceIp);
    } catch (err) {
      throw new Error(`IGMP Join failed for ${primary.multicast}:${primary.port}: ${err.message}`);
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
}

export default CrosspointMatrix;
export { CrosspointMatrix };
