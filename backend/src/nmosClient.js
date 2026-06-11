import axios from 'axios';
import { parseSDP, extract2110Streams } from './sdpParser.js';

class NmosClient {
  constructor(options = {}) {
    this.registryUrl = options.registryUrl || process.env.NMOS_REGISTRY_URL || 'http://localhost:8235';
    this.heartbeatInterval = options.heartbeatInterval || 15000;
    this.sources = new Map();
    this.flowSdpCache = new Map();
  }

  async request(path, baseUrl) {
    const url = (baseUrl || this.registryUrl) + path;
    try {
      const resp = await axios.get(url, { timeout: 5000, headers: { Accept: 'application/json' } });
      return resp.data;
    } catch (err) {
      return null;
    }
  }

  async listNodes() {
    return await this.request('/x-nmos/node/v1.3/nodes') || [];
  }

  async listDevices() {
    return await this.request('/x-nmos/node/v1.3/devices') || [];
  }

  async listSources() {
    return await this.request('/x-nmos/node/v1.3/sources') || [];
  }

  async listFlows() {
    return await this.request('/x-nmos/node/v1.3/flows') || [];
  }

  async listSenders() {
    return await this.request('/x-nmos/node/v1.3/senders') || [];
  }

  async listReceivers() {
    return await this.request('/x-nmos/node/v1.3/receivers') || [];
  }

  async fetchSenderSdp(sender) {
    if (!sender) return null;
    if (this.flowSdpCache.has(sender.id)) return this.flowSdpCache.get(sender.id);
    const manifestHref = sender.manifest_href;
    if (!manifestHref) return null;
    try {
      const base = sender.manifest_href.startsWith('http') ? '' : this.registryUrl;
      const url = base + manifestHref;
      const resp = await axios.get(url, { timeout: 5000, headers: { Accept: 'application/sdp' } });
      const sdpText = resp.data;
      const parsed = parseSDP(sdpText);
      const streams = extract2110Streams(parsed);
      const result = { raw: sdpText, parsed, streams };
      this.flowSdpCache.set(sender.id, result);
      return result;
    } catch (err) {
      return null;
    }
  }

  async discoverAll() {
    const [sources, flows, senders, receivers] = await Promise.all([
      this.listSources(),
      this.listFlows(),
      this.listSenders(),
      this.listReceivers()
    ]);

    const flowMap = new Map(flows.map(f => [f.id, f]));
    const sourceMap = new Map(sources.map(s => [s.id, s]));

    const resultSenders = [];
    for (const sender of senders) {
      const flow = flowMap.get(sender.flow_id);
      const source = flow ? sourceMap.get(flow.source_id) : null;
      const sdp = await this.fetchSenderSdp(sender);
      resultSenders.push({
        id: sender.id,
        label: sender.label || sender.id.slice(0, 8),
        description: sender.description,
        flowId: sender.flow_id,
        flowLabel: flow?.label,
        sourceId: flow?.source_id,
        sourceLabel: source?.label,
        format: flow?.format,
        sdp
      });
      this.sources.set(sender.id, resultSenders[resultSenders.length - 1]);
    }

    const resultReceivers = receivers.map(r => ({
      id: r.id,
      label: r.label || r.id.slice(0, 8),
      description: r.description,
      format: r.format,
      deviceId: r.device_id,
      transport: r.transport
    }));

    return { sources: resultSenders, destinations: resultReceivers };
  }

  getSources() {
    return Array.from(this.sources.values());
  }

  getSource(id) {
    return this.sources.get(id);
  }

  clearCache() {
    this.flowSdpCache.clear();
  }
}

export default NmosClient;
export { NmosClient };
