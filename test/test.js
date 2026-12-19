'use strict';
// Protocol test: two players, relay, validation, rate of start, full rooms, leave.
const assert = require('assert');
const WebSocket = require('ws');
const { createApp } = require('../server');

const app = createApp();
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function client(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws'), inbox = [];
    ws.on('message', d => inbox.push(JSON.parse(d.toString())));
    ws.on('open', () => resolve({ ws, inbox, send: o => ws.send(JSON.stringify(o)),
      last: t => [...inbox].reverse().find(m => m.t === t), all: t => inbox.filter(m => m.t === t) }));
    ws.on('error', reject);
  });
}

app.server.listen(0, async () => {
  const port = app.server.address().port;
  try {
    const a = await client(port), b = await client(port), c = await client(port);
    a.send({ t: 'join', room: 'abcd' }); await wait(50);
    b.send({ t: 'join', room: 'abcd' }); await wait(50);
    c.send({ t: 'join', room: 'abcd' }); await wait(50);
    const ja = a.last('joined'), jb = b.last('joined');
    assert(ja && jb && ja.id < jb.id, 'ids follow join order');
    assert.strictEqual(jb.peers.length, 2);
    assert.strictEqual(c.last('err').code, 'full', 'third player is refused');
    assert.strictEqual(a.last('peers').peers.length, 2, 'first player is told about the second');

    // throw relay: validated, sent to the other player only
    a.send({ t: 'msg', topic: 'throw', data: { w: 0, x: 200, y: 250, vx: 400, vy: -300, rot: 0, om: 0, id: '0-1', evil: 'x' } });
    await wait(50);
    const tm = b.last('msg'); assert(tm && tm.topic === 'throw' && tm.from === ja.id && tm.data.evil === undefined);
    assert(!a.inbox.some(m => m.t === 'msg'), 'no echo to the sender');
    // invalid throw dropped
    const n0 = b.all('msg').length;
    a.send({ t: 'msg', topic: 'throw', data: { w: 9, x: 1, y: 1, vx: 1, vy: 1, rot: 0, om: 0 } });
    a.send({ t: 'msg', topic: 'throw', data: { w: 0, x: 1, y: 1, vx: 99999, vy: 1, rot: 0, om: 0 } });
    a.send({ t: 'msg', topic: 'nope', data: {} });
    await wait(50); assert.strictEqual(b.all('msg').length, n0, 'bad messages are dropped');
    // hit relay
    a.send({ t: 'msg', topic: 'hit', data: { hp: 2, x: 650, y: 270, id: '0-1' } }); await wait(50);
    assert.strictEqual(b.last('msg').topic, 'hit');
    assert.strictEqual(b.last('msg').data.me, 1, 'hit says it targets the receiver');
    a.send({ t: 'msg', topic: 'boom', data: { x: 600, y: 300, id: '0-2' } }); await wait(50);
    assert.strictEqual(b.last('msg').topic, 'boom');
    a.send({ t: 'ping', c: 123 }); await wait(50);
    assert.strictEqual(a.last('pong').c, 123, 'ping gets a pong');
    // presence
    a.send({ t: 'pres', p: { f: -0.5, c: 0.5, w: 2, sk: 3, junk: 1 } }); await wait(50);
    const pr = b.last('pres'); assert(pr && pr.p.f === -0.5 && pr.p.sk === 3 && pr.p.junk === undefined);
    // start: server-generated, delivered to both, throttled
    a.send({ t: 'msg', topic: 'start', data: { r: 1, l: 99 } }); await wait(60);
    const sa = a.last('msg'), sb = b.last('msg');
    assert(sa.topic === 'start' && sb.topic === 'start' && sa.data.l >= 0 && sa.data.l <= 9 && sa.data.th <= 4);
    a.send({ t: 'msg', topic: 'start', data: {} }); await wait(60);
    assert.strictEqual(a.all('msg').filter(m => m.topic === 'start').length, 1, 'start is rate limited');
    // new weapon id, hit with shield flag, power-up and emote relays, presence flags
    a.send({ t: 'msg', topic: 'throw', data: { w: 8, x: 200, y: 250, vx: 400, vy: -300, rot: 0, om: 20, id: '0-9' } }); await wait(50);
    assert.strictEqual(b.last('msg').data.w, 8, 'stars are accepted');
    a.send({ t: 'msg', topic: 'hit', data: { hp: 3, sb: 1, me: 1, x: 650, y: 270, id: 'x' } }); await wait(50);
    assert.strictEqual(b.last('msg').data.sb, 1, 'shield break is relayed');
    a.send({ t: 'msg', topic: 'pu', data: { id: 'u1', x: 400, y: 200, t: 2 } }); await wait(50);
    assert.strictEqual(b.last('msg').topic, 'pu', 'first player can spawn power-ups');
    const nb = b.all('msg').length; b.send({ t: 'msg', topic: 'pu', data: { id: 'u2', x: 400, y: 200, t: 1 } }); await wait(50);
    assert.strictEqual(a.all('msg').filter(m => m.topic === 'pu').length, 0, 'second player cannot spawn power-ups');
    b.send({ t: 'msg', topic: 'pick', data: { id: 'u1' } }); b.send({ t: 'msg', topic: 'heal', data: { hp: 3 } }); await wait(50);
    assert(a.all('msg').some(m => m.topic === 'pick') && a.all('msg').some(m => m.topic === 'heal'));
    b.send({ t: 'msg', topic: 'emote', data: { i: 2 } }); b.send({ t: 'msg', topic: 'emote', data: { i: 3 } }); await wait(50);
    assert.strictEqual(a.all('msg').filter(m => m.topic === 'emote').length, 1, 'emotes are rate limited');
    b.send({ t: 'msg', topic: 'emote', data: { i: 99 } }); await wait(50);
    a.send({ t: 'pres', p: { w: 7, sh: 1, ph: 0 } }); await wait(50);
    assert(b.last('pres').p.w === 7 && b.last('pres').p.sh === 1, 'new presence flags pass');
    // leave
    b.ws.close(); await wait(100);
    assert.strictEqual(a.last('peers').peers.length, 1, 'remaining player sees the leave');
    a.ws.close(); c.ws.close(); await wait(100);
    assert.strictEqual(app.rooms.size, 0, 'empty rooms are cleaned up');
    // bad room name
    const d = await client(port); d.send({ t: 'join', room: '../x' }); await wait(50);
    assert.strictEqual(d.last('err').code, 'bad_room'); d.ws.close();
    // static + health
    const h = await fetch('http://127.0.0.1:' + port + '/healthz'); assert((await h.json()).ok);
    const ix = await fetch('http://127.0.0.1:' + port + '/'); assert(ix.ok && (await ix.text()).includes('Spear'));
    const bad = await fetch('http://127.0.0.1:' + port + '/..%2fserver.js'); assert(bad.status === 403 || bad.status === 404);
    // quick match pairs two waiting players and ignores a lone one
    const q1 = await client(port), q2 = await client(port), q3 = await client(port);
    q1.send({ t: 'quick' }); await wait(50); assert(!q1.last('matched'), 'one player keeps waiting');
    q2.send({ t: 'quick' }); await wait(50);
    assert(q1.last('matched') && q1.last('matched').room === q2.last('matched').room, 'two players are paired into one room');
    q1.send({ t: 'join', room: q1.last('matched').room }); q2.send({ t: 'join', room: q2.last('matched').room }); await wait(80);
    assert.strictEqual(q2.last('joined').peers.length, 2, 'matched players share a room');
    q3.send({ t: 'quick' }); q3.ws.close(); await wait(50); [q1, q2].forEach(c => c.ws.close());
    const get = (headers) => new Promise((ok, no) => require('http').get({ port, path: '/', headers }, (r) => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => ok({ r, body: Buffer.concat(c) })); }).on('error', no));
    const plain = await get({ 'accept-encoding': 'identity' }), br = await get({ 'accept-encoding': 'br, gzip' });
    assert.strictEqual(br.r.headers['content-encoding'], 'br', 'brotli is used when offered');
    assert(br.body.length < plain.body.length / 2, 'compressed page is much smaller');
    assert.strictEqual(require('zlib').brotliDecompressSync(br.body).toString(), plain.body.toString(), 'same content after decompressing');
    const again = await get({ 'accept-encoding': 'br', 'if-none-match': br.r.headers.etag });
    assert.strictEqual(again.r.statusCode, 304, 'unchanged files answer 304');
    console.log('All server tests passed');
    process.exit(0);
  } catch (e) { console.error('FAILED:', e.message); process.exit(1); }
});
