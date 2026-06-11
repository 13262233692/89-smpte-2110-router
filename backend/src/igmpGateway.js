import dgram from 'dgram';
import { exec } from 'child_process';
import os from 'os';
import { Buffer } from 'buffer';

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
  for (const src of sources) {
    records.push(...src);
  }
  const type = 0x22;
  const reserved = 0;
  const numGroupRecords = 1;
  const header = [
    type,
    reserved,
    0, 0,
    (numGroupRecords >> 8) & 0xff,
    numGroupRecords & 0xff
  ];
  const bytes = [...header, ...records];
  let checksum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    const w = (bytes[i] << 8) + (bytes[i + 1] || 0);
    checksum += w;
  }
  while (checksum >> 16) {
    checksum = (checksum & 0xffff) + (checksum >> 16);
  }
  checksum = (~checksum) & 0xffff;
  bytes[2] = (checksum >> 8) & 0xff;
  bytes[3] = checksum & 0xff;
  return Buffer.from(bytes);
}

class IgmpGateway {
  constructor(options = {}) {
    this.interfaceName = options.interfaceName || process.env.MCAST_INTERFACE || null;
    this.socketBindPort = options.socketBindPort || 0;
    this.sockets = new Map();
    this.subscriptions = new Map();
    this.interfaceAddress = null;
    this.resolveInterface();
  }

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

  subscriptionKey(groupIp, port) {
    return `${groupIp}:${port}`;
  }

  async join(groupIp, port, sourceIp = null) {
    const key = this.subscriptionKey(groupIp, port);
    if (this.subscriptions.has(key)) {
      return { ok: true, existing: true, group: groupIp, port, source: sourceIp };
    }

    const client = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const bindPort = port || this.socketBindPort;

    const bindPromise = new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('bind timeout')), 3000);
      client.on('error', err => { clearTimeout(to); reject(err); });
      client.on('listening', () => { clearTimeout(to); resolve(); });
      try {
        client.bind(bindPort, this.interfaceAddress);
      } catch (e) {
        reject(e);
      }
    });

    try {
      await bindPromise;
    } catch (err) {
      client.close();
      throw err;
    }

    try {
      if (sourceIp) {
        try {
          client.addSourceSpecificMembership(sourceIp, groupIp, this.interfaceAddress);
        } catch (_) {
          client.addMembership(groupIp, this.interfaceAddress);
        }
      } else {
        client.addMembership(groupIp, this.interfaceAddress);
      }
    } catch (err) {
      client.close();
      throw err;
    }

    try {
      await this.sendIgmpV3Report(groupIp, sourceIp ? [sourceIp] : []);
    } catch (_) {
    }

    this.sockets.set(key, client);
    this.subscriptions.set(key, { groupIp, port, sourceIp, createdAt: Date.now() });

    return { ok: true, group: groupIp, port, source: sourceIp };
  }

  async leave(groupIp, port) {
    const key = this.subscriptionKey(groupIp, port);
    const sub = this.subscriptions.get(key);
    const client = this.sockets.get(key);
    if (client) {
      try {
        if (sub?.sourceIp) {
          try { client.dropSourceSpecificMembership(sub.sourceIp, groupIp, this.interfaceAddress); } catch (_) {}
        } else {
          try { client.dropMembership(groupIp, this.interfaceAddress); } catch (_) {}
        }
      } catch (_) {}
      try { client.close(); } catch (_) {}
      this.sockets.delete(key);
    }
    this.subscriptions.delete(key);
    return { ok: true, group: groupIp, port };
  }

  async sendIgmpV3Report(groupIp, sources = []) {
    const igmpIp = '224.0.0.22';
    const igmpPort = 0;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => { try { sock.close(); } catch (_) {} reject(new Error('timeout')); }, 2000);
      sock.on('error', err => { clearTimeout(to); try { sock.close(); } catch (_) {} reject(err); });
      sock.bind(0, this.interfaceAddress, () => {
        try { sock.setMulticastInterface(this.interfaceAddress); } catch (_) {}
        try { sock.setMulticastTTL(1); } catch (_) {}
        const buf = buildIgmpV3Join(groupIp, sources);
        sock.send(buf, igmpPort, igmpIp, err => {
          clearTimeout(to);
          try { sock.close(); } catch (_) {}
          if (err) reject(err); else resolve(true);
        });
      });
    });
  }

  getSubscriptions() {
    return Array.from(this.subscriptions.values());
  }

  isSubscribed(groupIp, port) {
    return this.subscriptions.has(this.subscriptionKey(groupIp, port));
  }
}

export { IgmpGateway, buildIgmpV3Join };
export default IgmpGateway;
