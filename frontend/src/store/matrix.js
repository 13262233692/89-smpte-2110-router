import { defineStore } from 'pinia';
import axios from 'axios';

const API_BASE = '/api';

export const useMatrixStore = defineStore('matrix', {
  state: () => ({
    sources: [],
    destinations: [],
    routes: [],
    connected: false,
    wsError: null,
    ws: null,
    lastUpdate: null,
    pending: new Set(),

    ptp: {
      histogram: null,
      grandmaster: null,
      lastOffsetNs: null,
      dropFrameRisk: { level: 'unknown', reason: '等待数据...' },
      offsetHistory: [],
      historyMax: 300,
      timestamp: null
    }
  }),

  getters: {
    lockedCells() {
      const map = {};
      for (const r of this.routes) {
        map[r.destinationId] = r.sourceId;
      }
      return map;
    },
    isLocked: (state) => (sourceId, destinationId) => {
      return state.routes.some(r => r.sourceId === sourceId && r.destinationId === destinationId);
    },
    getSource: (state) => (id) => state.sources.find(s => s.id === id),
    getDestination: (state) => (id) => state.destinations.find(d => d.id === id),
    pendingCount: (state) => state.pending.size,

    ptpMeanUs: (state) => state.ptp.histogram ? (state.ptp.histogram.meanNs / 1000).toFixed(2) : null,
    ptpStdUs: (state) => state.ptp.histogram ? (state.ptp.histogram.stdDevNs / 1000).toFixed(2) : null,
    ptpLastOffsetUs: (state) => state.ptp.lastOffsetNs != null ? (state.ptp.lastOffsetNs / 1000).toFixed(2) : null,
    ptpRiskLevel: (state) => state.ptp.dropFrameRisk?.level || 'unknown'
  },

  actions: {
    async fetchMatrix() {
      try {
        const res = await axios.get(`${API_BASE}/matrix`);
        this.sources = res.data.sources || [];
        this.destinations = res.data.destinations || [];
        this.routes = res.data.routes || [];
        this.lastUpdate = Date.now();
      } catch (e) {
        console.error('fetchMatrix failed', e);
      }
    },

    async fetchPtp() {
      try {
        const res = await axios.get(`${API_BASE}/ptp/histogram`);
        const d = res.data;
        if (d.histogram) {
          this.ptp.histogram = d.histogram;
          this.ptp.grandmaster = d.grandmaster;
          this.ptp.lastOffsetNs = d.lastOffsetNs;
          this.ptp.timestamp = Date.now();
        }
      } catch (e) {
        console.error('fetchPtp failed', e);
      }
    },

    async resetPtpHistogram() {
      try {
        await axios.post(`${API_BASE}/ptp/reset`);
        this.ptp.offsetHistory = [];
      } catch (e) {
        console.error('resetPtpHistogram failed', e);
      }
    },

    _applyPtpSnapshot(snap) {
      if (!snap) return;
      this.ptp.grandmaster = snap.grandmaster;
      this.ptp.lastOffsetNs = snap.lastOffsetNs;
      this.ptp.timestamp = snap.timestamp;
      if (snap.histogram) {
        this.ptp.histogram = snap.histogram;
      }
      if (snap.dropFrameRisk) {
        this.ptp.dropFrameRisk = snap.dropFrameRisk;
      }
    },

    _appendOffset(offsetNs, timestamp) {
      const arr = this.ptp.offsetHistory;
      arr.push({ t: timestamp || Date.now(), offsetNs });
      while (arr.length > this.ptp.historyMax) arr.shift();
    },

    async switchRoute(sourceId, destinationId) {
      const key = `${sourceId}:${destinationId}`;
      this.pending.add(key);
      try {
        await axios.post(`${API_BASE}/switch`, { sourceId, destinationId });
        await this.fetchMatrix();
        return true;
      } catch (e) {
        console.error('switch failed', e);
        return false;
      } finally {
        this.pending.delete(key);
      }
    },

    async releaseRoute(destinationId) {
      try {
        await axios.post(`${API_BASE}/release`, { destinationId });
        await this.fetchMatrix();
        return true;
      } catch (e) {
        console.error('release failed', e);
        return false;
      }
    },

    connectWebSocket() {
      if (typeof window === 'undefined') return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = location.host;
      const url = `${proto}//${host}/ws`;

      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this.wsError = null;
      };
      ws.onclose = () => {
        this.connected = false;
        setTimeout(() => this.connectWebSocket(), 2000);
      };
      ws.onerror = (err) => {
        this.wsError = err;
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (msg.type === 'hello') {
          const d = msg.data || {};
          const m = d.matrix || d;
          this.sources = m.sources || [];
          this.destinations = m.destinations || [];
          this.routes = m.routes || [];
          this.lastUpdate = Date.now();
          if (d.ptp) this._applyPtpSnapshot(d.ptp);
        } else if (msg.type === 'route:changed') {
          if (msg.data.action === 'lock') {
            this.routes = this.routes.filter(r => r.destinationId !== msg.data.destinationId);
            this.routes.push({
              sourceId: msg.data.sourceId,
              destinationId: msg.data.destinationId,
              lockedAt: msg.data.route.lockedAt,
              status: msg.data.route.status,
              multicast: msg.data.route.multicast,
              sourceIp: msg.data.route.sourceIp,
              port: msg.data.route.port,
              payloadType: msg.data.route.payloadType,
              standard: msg.data.route.standard
            });
          } else if (msg.data.action === 'release') {
            this.routes = this.routes.filter(r => r.destinationId !== msg.data.destinationId);
          }
          this.lastUpdate = Date.now();
        } else if (msg.type === 'matrix:reloaded') {
          this.fetchMatrix();
        } else if (msg.type === 'ptp:histogram') {
          this._applyPtpSnapshot(msg.data);
          if (msg.data.histogram && msg.data.timestamp) {
            this._appendOffset(msg.data.lastOffsetNs, msg.data.timestamp);
          }
        } else if (msg.type === 'ptp:offset') {
          const d = msg.data || {};
          if (d.offsetNs != null) {
            this.ptp.lastOffsetNs = d.offsetNs;
            this.ptp.grandmaster = d.grandmaster;
            this._appendOffset(d.offsetNs, d.timestamp);
          }
        } else if (msg.type === 'ptp:reset') {
          this.ptp.offsetHistory = [];
        }
      };
    },

    closeWebSocket() {
      if (this.ws) {
        try { this.ws.close(); } catch (_) {}
        this.ws = null;
      }
      this.connected = false;
    }
  }
});
