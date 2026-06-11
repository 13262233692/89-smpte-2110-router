import express from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocketServer } from 'ws';
import { CrosspointMatrix } from './crosspointMatrix.js';
import { NmosClient } from './nmosClient.js';
import { loadMockData } from './mockData.js';
import { parseSDP, extract2110Streams } from './sdpParser.js';

const PORT = process.env.PORT || 3001;
const USE_NMOS = process.env.USE_NMOS === 'true';

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const matrix = new CrosspointMatrix();
const nmos = new NmosClient();

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      try { client.send(data); } catch (_) {}
    }
  }
}

const routeChangedHandler = (ev) => {
  broadcast({ type: 'route:changed', data: ev });
};
const globalRouteSubscription = matrix.subscribe('route:changed', routeChangedHandler);

const ptpHistogramHandler = (payload) => {
  broadcast({ type: 'ptp:histogram', data: payload });
};
const ptpOffsetHandler = (payload) => {
  broadcast({ type: 'ptp:offset', data: payload });
};
const ptpResetHandler = (payload) => {
  broadcast({ type: 'ptp:reset', data: payload });
};
const globalPtpHistogramSubscription = matrix.subscribe('ptp:histogram', ptpHistogramHandler);
const globalPtpOffsetSubscription = matrix.subscribe('ptp:offset', ptpOffsetHandler);
const globalPtpResetSubscription = matrix.subscribe('ptp:reset', ptpResetHandler);

process.on('warning', (warning) => {
  if (warning.name === 'MaxListenersExceededWarning') {
    console.error('[LEAK] MaxListenersExceededWarning detected:', warning.message);
    try {
      console.error('[LEAK] Diagnostic dump:', JSON.stringify(matrix.diagnosticInfo(), null, 2));
    } catch (_) {}
  } else {
    console.warn('[WARN]', warning.name, warning.message);
  }
});

async function initializeMatrix() {
  let sources, destinations;
  if (USE_NMOS) {
    try {
      const data = await nmos.discoverAll();
      sources = data.sources;
      destinations = data.destinations;
    } catch (err) {
      console.error('[Nmos] discovery failed, using mock:', err.message);
      const mock = loadMockData();
      sources = mock.sources;
      destinations = mock.destinations;
    }
  } else {
    const mock = loadMockData();
    sources = mock.sources;
    destinations = mock.destinations;
  }
  matrix.setSources(sources);
  matrix.setDestinations(destinations);
  console.log(`[Matrix] loaded ${sources.length} sources, ${destinations.length} destinations`);
}

await initializeMatrix();

app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

app.get('/api/diagnostic', (req, res) => {
  const info = matrix.diagnosticInfo();
  info.process = {
    pid: process.pid,
    uptime: process.uptime(),
    heapUsed: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + 'MB',
    heapTotal: Math.round(process.memoryUsage().heapTotal / 1024 / 1024) + 'MB',
    wsClients: wss.clients.size
  };
  res.json(info);
});

app.get('/api/sources', (req, res) => {
  res.json(matrix.getSources());
});

app.get('/api/destinations', (req, res) => {
  res.json(matrix.getDestinations());
});

app.get('/api/routes', (req, res) => {
  res.json(matrix.getAllRoutes());
});

app.get('/api/matrix', (req, res) => {
  res.json(matrix.toMatrixSnapshot());
});

app.get('/api/sources/:id', (req, res) => {
  const src = matrix.sources.get(req.params.id);
  if (!src) return res.status(404).json({ error: 'not found' });
  res.json(src);
});

app.post('/api/switch', async (req, res) => {
  const { sourceId, destinationId, waitForConfirm } = req.body || {};
  if (!sourceId || !destinationId) {
    return res.status(400).json({ error: 'sourceId and destinationId required' });
  }
  try {
    const result = await matrix.switch(sourceId, destinationId, { waitForConfirm: !!waitForConfirm });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/release', async (req, res) => {
  const { destinationId } = req.body || {};
  if (!destinationId) {
    return res.status(400).json({ error: 'destinationId required' });
  }
  try {
    const result = await matrix.release(destinationId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sdp/parse', (req, res) => {
  const { sdp } = req.body || {};
  if (!sdp || typeof sdp !== 'string') {
    return res.status(400).json({ error: 'sdp string required' });
  }
  try {
    const parsed = parseSDP(sdp);
    const streams = extract2110Streams(parsed);
    res.json({ parsed, streams });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/subscriptions', (req, res) => {
  res.json(matrix.igmp.getSubscriptions());
});

app.post('/api/reload', async (req, res) => {
  try {
    await initializeMatrix();
    broadcast({ type: 'matrix:reloaded' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/ptp/histogram', (req, res) => {
  const snap = matrix.ptp.diagnosticInfo();
  res.json(snap);
});

app.post('/api/ptp/reset', (req, res) => {
  try {
    matrix.ptp.resetHistogram();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

wss.on('connection', (ws) => {
  const wsSubscriptions = [];
  let closed = false;

  const send = (obj) => {
    if (closed || ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  };

  send({ type: 'hello', data: {
    matrix: matrix.toMatrixSnapshot(),
    ptp: matrix.ptp.diagnosticInfo()
  }});

  const messageHandler = async (raw) => {
    if (closed) return;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (msg.type === 'switch') {
      const { sourceId, destinationId, waitForConfirm } = msg.data || {};
      try {
        const result = await matrix.switch(sourceId, destinationId, { waitForConfirm: !!waitForConfirm });
        send({ type: 'switch:ok', data: result });
      } catch (err) {
        send({ type: 'switch:error', data: { error: err.message } });
      }
    } else if (msg.type === 'release') {
      const { destinationId } = msg.data || {};
      try {
        const result = await matrix.release(destinationId);
        send({ type: 'release:ok', data: result });
      } catch (err) {
        send({ type: 'release:error', data: { error: err.message } });
      }
    } else if (msg.type === 'ping') {
      send({ type: 'pong' });
    } else if (msg.type === 'subscribe' && msg.data?.event) {
      const sub = matrix.subscribe(msg.data.event, (payload) => {
        send({ type: 'event', event: msg.data.event, data: payload });
      });
      wsSubscriptions.push(sub);
    }
  };

  const closeHandler = () => {
    if (closed) return;
    closed = true;
    try { ws.off('message', messageHandler); } catch (_) {}
    try { ws.off('close', closeHandler); } catch (_) {}
    for (const sub of wsSubscriptions) {
      try { sub.dispose(); } catch (_) {}
    }
    wsSubscriptions.length = 0;
  };

  ws.on('message', messageHandler);
  ws.on('close', closeHandler);
  ws.on('error', closeHandler);
});

const shutdown = async (signal) => {
  console.log(`[Shutdown] received ${signal}, cleaning up...`);
  try { wss.close(); } catch (_) {}
  try { globalRouteSubscription.dispose(); } catch (_) {}
  try { globalPtpHistogramSubscription.dispose(); } catch (_) {}
  try { globalPtpOffsetSubscription.dispose(); } catch (_) {}
  try { globalPtpResetSubscription.dispose(); } catch (_) {}
  try { matrix.destroy(); } catch (_) {}
  server.close(() => {
    console.log('[Shutdown] server closed');
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref?.();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, () => {
  console.log(`[Server] SMPTE 2110 Router API listening on http://localhost:${PORT}`);
  console.log(`[Server] WebSocket on ws://localhost:${PORT}/ws`);
});

export default app;
