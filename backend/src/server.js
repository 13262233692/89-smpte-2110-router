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

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(data);
    }
  }
}

matrix.on('route:changed', ev => {
  broadcast({ type: 'route:changed', data: ev });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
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
  const { sourceId, destinationId } = req.body || {};
  if (!sourceId || !destinationId) {
    return res.status(400).json({ error: 'sourceId and destinationId required' });
  }
  try {
    const result = await matrix.switch(sourceId, destinationId);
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

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'hello', data: matrix.toMatrixSnapshot() }));
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (msg.type === 'switch') {
      const { sourceId, destinationId } = msg.data || {};
      try {
        const result = await matrix.switch(sourceId, destinationId);
        ws.send(JSON.stringify({ type: 'switch:ok', data: result }));
      } catch (err) {
        ws.send(JSON.stringify({ type: 'switch:error', data: { error: err.message } }));
      }
    } else if (msg.type === 'release') {
      const { destinationId } = msg.data || {};
      try {
        const result = await matrix.release(destinationId);
        ws.send(JSON.stringify({ type: 'release:ok', data: result }));
      } catch (err) {
        ws.send(JSON.stringify({ type: 'release:error', data: { error: err.message } }));
      }
    } else if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  });
});

server.listen(PORT, () => {
  console.log(`[Server] SMPTE 2110 Router API listening on http://localhost:${PORT}`);
  console.log(`[Server] WebSocket on ws://localhost:${PORT}/ws`);
});

export default app;
