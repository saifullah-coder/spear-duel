'use strict';
/*
 * Spear Duel server: serves the game from /public and relays a duel between two
 * players over WebSockets (/ws). Rooms live in memory; nothing is stored.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');

const PUB = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};
const TEXT = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt']);
const files = new Map(); // path -> { mtime, raw, br, gz, etag } kept in memory
const WIND = [0, 60, 80, 70, 90, 100, 150, 170, 120, 140]; // keep in sync with the level table in the client
const ROOM_RE = /^[a-z0-9][a-z0-9_.-]{0,47}$/;
const MAX_PLAYERS = 2;

const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi) ? v : null;
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi) ? v : null;

function load(file, cb) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return cb(err || new Error('not a file'));
    const hit = files.get(file);
    if (hit && hit.mtime === st.mtimeMs) return cb(null, hit);
    fs.readFile(file, (e, raw) => {
      if (e) return cb(e);
      const f = { mtime: st.mtimeMs, raw, br: null, gz: null, etag: '"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '"' };
      if (TEXT.has(path.extname(file).toLowerCase()) && raw.length > 1024) {
        f.br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
        f.gz = zlib.gzipSync(raw, { level: 9 });
      }
      files.set(file, f); cb(null, f);
    });
  });
}

function createApp() {
  const rooms = new Map();
  const queue = []; // players waiting for a quick match

  function quick(ws) {
    if (ws.room || ws.waiting) return;
    while (queue.length) {
      const o = queue.shift();
      if (o !== ws && o.readyState === 1 && o.waiting) {
        const name = 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        o.waiting = ws.waiting = false;
        send(o, { t: 'matched', room: name }); send(ws, { t: 'matched', room: name });
        return;
      }
    }
    ws.waiting = true; queue.push(ws);
  }

  const server = http.createServer((req, res) => {
    let u;
    try { u = decodeURIComponent(req.url.split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
    if (u === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    }
    if (u === '/') u = '/index.html';
    const file = path.normalize(path.join(PUB, u));
    if (file !== PUB && !file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    load(file, (err, f) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      const ext = path.extname(file).toLowerCase();
      const head = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': (u === '/index.html' || u === '/sw.js') ? 'no-cache' : 'public, max-age=3600',
        'ETag': f.etag, 'Vary': 'Accept-Encoding',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin'
      };
      if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
      const ae = String(req.headers['accept-encoding'] || '');
      let body = f.raw;
      if (f.br && /\bbr\b/.test(ae)) { body = f.br; head['Content-Encoding'] = 'br'; }
      else if (f.gz && /\bgzip\b/.test(ae)) { body = f.gz; head['Content-Encoding'] = 'gzip'; }
      head['Content-Length'] = body.length;
      res.writeHead(200, head);
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

  const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const list = (room) => [...room.peers.values()].map(p => ({ id: p.id, pres: p.pres }));
  const toOthers = (room, from, o) => room.peers.forEach(p => { if (p.id !== from) send(p.ws, o); });
  const toAll = (room, o) => room.peers.forEach(p => send(p.ws, o));

  function join(ws, m) {
    if (ws.room) return;
    const name = typeof m.room === 'string' ? m.room : '';
    if (!ROOM_RE.test(name)) return send(ws, { t: 'err', code: 'bad_room' });
    let room = rooms.get(name);
    if (!room) { room = { name, peers: new Map(), n: 0, lastStart: 0 }; rooms.set(name, room); }
    if (room.peers.size >= MAX_PLAYERS) return send(ws, { t: 'err', code: 'full' });
    const id = 'p' + String(++room.n).padStart(6, '0'); // ids sort in join order = seat order
    room.peers.set(id, { id, ws, pres: {} });
    ws.room = room; ws.pid = id;
    send(ws, { t: 'joined', id, room: name, peers: list(room) });
    toOthers(room, id, { t: 'peers', peers: list(room) });
  }

  function leave(ws) {
    const room = ws.room; if (!room) return;
    room.peers.delete(ws.pid); ws.room = null;
    if (!room.peers.size) rooms.delete(room.name);
    else toAll(room, { t: 'peers', peers: list(room) });
  }

  function clean(topic, d) {
    d = d && typeof d === 'object' ? d : {};
    if (topic === 'throw') {
      const o = { w: int(d.w, 0, 8), x: num(d.x, -2000, 3000), y: num(d.y, -2000, 2000), vx: num(d.vx, -1800, 1800),
        vy: num(d.vy, -1800, 1800), rot: num(d.rot, -1e4, 1e4), om: num(d.om, -60, 60), id: String(d.id == null ? '' : d.id).slice(0, 12) };
      for (const k of ['w', 'x', 'y', 'vx', 'vy', 'rot', 'om']) if (o[k] === null) return null;
      return Math.hypot(o.vx, o.vy) <= 1600 ? o : null;
    }
    if (topic === 'hit') {
      const o = { hp: int(d.hp, 0, 9), sb: d.sb ? 1 : 0, me: d.me === 0 ? 0 : 1, x: num(d.x, -2000, 3000), y: num(d.y, -2000, 2000), id: String(d.id == null ? '' : d.id).slice(0, 12) };
      return (o.hp === null || o.x === null || o.y === null) ? null : o;
    }
    if (topic === 'pu') {
      const o = { id: String(d.id == null ? '' : d.id).slice(0, 12), x: num(d.x, 0, 800), y: num(d.y, 0, 450), t: int(d.t, 0, 2) };
      return (o.x === null || o.y === null || o.t === null) ? null : o;
    }
    if (topic === 'pick') return { id: String(d.id == null ? '' : d.id).slice(0, 12) };
    if (topic === 'heal') { const hp = int(d.hp, 0, 9); return hp === null ? null : { hp }; }
    if (topic === 'emote') { const i = int(d.i, 0, 4); return i === null ? null : { i }; }
    if (topic === 'boom') {
      const o = { x: num(d.x, -2000, 3000), y: num(d.y, -2000, 2000), id: String(d.id == null ? '' : d.id).slice(0, 12) };
      return (o.x === null || o.y === null) ? null : o;
    }
    return null;
  }

  function message(ws, m) {
    const room = ws.room; if (!room) return;
    if (m.t === 'pres') {
      const p = m.p && typeof m.p === 'object' ? m.p : {}, peer = room.peers.get(ws.pid), out = {};
      let v;
      if ((v = num(p.f, -2, 2)) !== null) out.f = v;
      if ((v = num(p.c, 0, 1)) !== null) out.c = v;
      if ((v = int(p.w, 0, 8)) !== null) out.w = v;
      if ((v = int(p.sh, 0, 1)) !== null) out.sh = v;
      if ((v = int(p.ph, 0, 1)) !== null) out.ph = v;
      if ((v = int(p.sk, 0, 6)) !== null) out.sk = v;
      peer.pres = Object.assign(peer.pres, out);
      return toOthers(room, ws.pid, { t: 'pres', id: ws.pid, p: peer.pres });
    }
    if (m.t !== 'msg') return;
    if (m.topic === 'start') {
      if (room.peers.size < 2) return;
      const now = Date.now(); if (now - room.lastStart < 500) return; room.lastStart = now;
      const l = Math.floor(Math.random() * 10);
      return toAll(room, { t: 'msg', from: ws.pid, topic: 'start', data: {
        r: m.data && m.data.r ? 1 : 0, l, th: Math.floor(Math.random() * 5), wd: Math.round((Math.random() * 2 - 1) * (WIND[l] || 40)) } });
    }
    if (m.topic === 'throw' || m.topic === 'hit' || m.topic === 'boom' || m.topic === 'pu' || m.topic === 'pick' || m.topic === 'heal' || m.topic === 'emote') {
      if (m.topic === 'pu' && ws.pid !== [...room.peers.keys()].sort()[0]) return; // only the first player spawns power-ups
      if (m.topic === 'emote') { const n = Date.now(); if (n - (ws.lastEmote || 0) < 500) return; ws.lastEmote = n; }
      const data = clean(m.topic, m.data);
      if (data) toOthers(room, ws.pid, { t: 'msg', from: ws.pid, topic: m.topic, data });
    }
  }

  wss.on('connection', (ws) => {
    ws.alive = true; ws.room = null; ws.tokens = 120; ws.stamp = Date.now();
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw) => {
      const now = Date.now();
      ws.tokens = Math.min(120, ws.tokens + (now - ws.stamp) * 0.06); ws.stamp = now; // ~60 messages/s sustained
      if (ws.tokens < 1) return; ws.tokens -= 1;
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'ping') send(ws, { t: 'pong', c: typeof m.c === 'number' ? m.c : 0 });
      else if (m.t === 'quick') quick(ws);
      else if (m.t === 'join') join(ws, m); else message(ws, m);
    });
    ws.on('close', () => { leave(ws); const i = queue.indexOf(ws); if (i >= 0) queue.splice(i, 1); });
    ws.on('error', () => {});
  });

  const beat = setInterval(() => {
    wss.clients.forEach((ws) => { if (!ws.alive) return ws.terminate(); ws.alive = false; try { ws.ping(); } catch (e) {} });
  }, 25000);
  wss.on('close', () => clearInterval(beat));

  return { server, wss, rooms };
}

if (require.main === module) {
  const app = createApp();
  const port = process.env.PORT || 3000;
  app.server.listen(port, () => console.log('Spear Duel running on port ' + port));
  const stop = () => { app.wss.close(); app.server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = { createApp };
