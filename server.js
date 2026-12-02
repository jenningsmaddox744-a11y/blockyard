'use strict';
// Blockyard server: static page + WebSocket game server. No npm packages needed (Node 18+).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = +process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'blockyard-admin';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'world-edits.json');
const LIM = 200000, H = 48, MAX_PLAYERS = 32, MAX_BLOCK = 8, MAX_EDITS = 400000;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/* ---------- world edits (saved to disk) ---------- */
const edits = new Map(); // "x,y,z" -> block id
try {
  const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  for (const e of saved.edits || []) edits.set(e[0] + ',' + e[1] + ',' + e[2], e[3]);
  console.log('Loaded ' + edits.size + ' saved edits');
} catch (e) { /* first run */ }
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const list = [];
    for (const [k, b] of edits) { const p = k.split(',').map(Number); list.push([p[0], p[1], p[2], b]); }
    const tmp = DATA_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify({ edits: list }), err => { if (!err) fs.rename(tmp, DATA_FILE, () => {}); });
  }, 2000);
}

/* ---------- http (serves the game page) ---------- */
const indexPath = path.join(__dirname, 'public', 'index.html');
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/' || url === '/index.html') {
    fs.readFile(indexPath, (err, data) => {
      if (err) { res.writeHead(500); res.end('Missing public/index.html'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  } else if (url === '/health') { res.writeHead(200); res.end('ok'); }
  else { res.writeHead(404); res.end('Not found'); }
});

/* ---------- minimal WebSocket (RFC 6455) ---------- */
const clients = new Map(); // id -> client
let nextId = 1;
function frame(str) {
  const p = Buffer.from(str); let h;
  if (p.length < 126) h = Buffer.from([0x81, p.length]);
  else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(p.length, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
  return Buffer.concat([h, p]);
}
function send(c, obj) {
  if (c.socket.destroyed || c.socket.writableLength > 2e6) return;
  c.socket.write(frame(JSON.stringify(obj)));
}
function broadcast(obj, except) {
  const f = frame(JSON.stringify(obj));
  for (const c of clients.values()) if (c.joined && c !== except && !c.socket.destroyed && c.socket.writableLength < 2e6) c.socket.write(f);
}
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (req.url.split('?')[0] !== '/ws' || !key || clients.size >= MAX_PLAYERS) { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const c = { id: 'p' + (nextId++), socket, buf: Buffer.alloc(0), parts: [], partLen: 0, joined: false, name: '', color: '#cccccc',
    admin: false, voice: false, x: 0, y: 30, z: 0, yaw: 0, lastPos: 0, tokens: 40, tokenAt: Date.now(), lastChat: 0, authFails: 0, authBlockUntil: 0 };
  clients.set(c.id, c);
  socket.on('data', d => { c.buf = Buffer.concat([c.buf, d]); try { parse(c); } catch (e) { socket.destroy(); } });
  socket.on('close', () => drop(c)); socket.on('error', () => drop(c));
});
function drop(c) {
  if (!clients.has(c.id)) return; clients.delete(c.id);
  if (c.joined) broadcast({ t: 'leave', id: c.id });
}
function parse(c) {
  for (;;) {
    const b = c.buf; if (b.length < 2) return;
    const fin = b[0] & 128, op = b[0] & 15, masked = b[1] & 128; let len = b[1] & 127, off = 2;
    if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
    if (!masked || len > 65536) { c.socket.destroy(); return; }
    if (b.length < off + 4 + len) return;
    const mask = b.slice(off, off + 4); const payload = Buffer.from(b.slice(off + 4, off + 4 + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    c.buf = b.slice(off + 4 + len);
    if (op === 8) { c.socket.end(); return; }
    if (op === 9) { c.socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload.slice(0, 125)])); continue; }
    if (op === 1 || op === 0) {
      c.parts.push(payload); c.partLen += payload.length;
      if (c.partLen > 65536) { c.socket.destroy(); return; }
      if (fin) { const msg = Buffer.concat(c.parts).toString('utf8'); c.parts = []; c.partLen = 0; onMessage(c, msg); }
    }
  }
}
setInterval(() => { for (const c of clients.values()) if (!c.socket.destroyed) c.socket.write(Buffer.from([0x89, 0])); }, 25000);

/* ---------- game logic ---------- */
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, n);
const isInt = Number.isInteger;
const num = (v, lo, hi) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
const pub = c => ({ id: c.id, n: c.name, c: c.color, a: c.admin ? 1 : 0, x: c.x, y: c.y, z: c.z, yaw: c.yaw, v: c.voice ? 1 : 0 });
function take(c) { // token bucket for block edits
  const now = Date.now(); c.tokens = Math.min(40, c.tokens + (now - c.tokenAt) / 1000 * 30); c.tokenAt = now;
  if (c.tokens < 1) return false; c.tokens--; return true;
}
function sameDigest(a, b) {
  const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}
function onMessage(c, raw) {
  let m; try { m = JSON.parse(raw); } catch (e) { return; }
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'join') {
    c.name = clean(m.name, 16).trim() || 'Builder' + (100 + Math.floor(Math.random() * 900));
    c.color = /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#cccccc';
    c.joined = true;
    const list = []; for (const [k, b] of edits) { const p = k.split(','); list.push([+p[0], +p[1], +p[2], b]); }
    send(c, { t: 'init', id: c.id, edits: list, players: [...clients.values()].filter(o => o.joined && o !== c).map(pub) });
    broadcast({ t: 'join', p: pub(c) }, c);
    return;
  }
  if (!c.joined) return;
  switch (m.t) {
    case 'profile':
      c.name = clean(m.name, 16).trim() || c.name; if (/^#[0-9a-f]{6}$/i.test(m.color)) c.color = m.color;
      broadcast({ t: 'profile', id: c.id, n: c.name, c: c.color, a: c.admin ? 1 : 0 }, c); break;
    case 'pos': {
      const now = Date.now(); if (now - c.lastPos < 40) return; c.lastPos = now;
      if (!num(m.x, -LIM - 5, LIM + 5) || !num(m.y, -30, H + 60) || !num(m.z, -LIM - 5, LIM + 5) || !num(m.yaw, -100, 100)) return;
      c.x = m.x; c.y = m.y; c.z = m.z; c.yaw = m.yaw;
      broadcast({ t: 'pos', id: c.id, x: m.x, y: m.y, z: m.z, yaw: m.yaw }, c); break;
    }
    case 'block': {
      if (!isInt(m.x) || !isInt(m.y) || !isInt(m.z) || !isInt(m.b)) return;
      if (m.x <= -LIM || m.x >= LIM || m.z <= -LIM || m.z >= LIM || m.y < 0 || m.y >= H || m.b < 0 || m.b > MAX_BLOCK) return;
      if (m.y === 0 && m.b === 0) return;
      if (!take(c)) return;
      const ek = m.x + ',' + m.y + ',' + m.z;
      if (!edits.has(ek) && edits.size >= MAX_EDITS) { send(c, { t: 'sys', text: 'This world has reached its saved-edit limit.' }); return; }
      edits.set(ek, m.b); scheduleSave();
      broadcast({ t: 'block', x: m.x, y: m.y, z: m.z, b: m.b }, c); break;
    }
    case 'chat': {
      const now = Date.now(); if (now - c.lastChat < 400) return; c.lastChat = now;
      const text = clean(m.text, 200).trim(); if (!text) return;
      broadcast({ t: 'chat', id: c.id, n: c.name, c: c.color, a: c.admin ? 1 : 0, text }, c); break;
    }
    case 'auth': {
      const now = Date.now();
      if (now < c.authBlockUntil) { send(c, { t: 'auth', ok: false, wait: true }); return; }
      if (typeof m.pw === 'string' && m.pw.length < 200 && sameDigest(m.pw, ADMIN_PASSWORD)) {
        c.admin = true; c.authFails = 0; send(c, { t: 'auth', ok: true });
        broadcast({ t: 'profile', id: c.id, n: c.name, c: c.color, a: 1 }, c);
      } else {
        if (++c.authFails >= 5) { c.authBlockUntil = now + 60000; c.authFails = 0; }
        send(c, { t: 'auth', ok: false });
      }
      break;
    }
    case 'cmd': {
      if (!c.admin) { send(c, { t: 'sys', text: 'That command needs admin.' }); return; }
      const target = clients.get(m.target);
      if (m.c === 'announce') { const text = clean(m.text, 200).trim(); if (text) broadcast({ t: 'say', text }); }
      else if (m.c === 'bring' && target && target !== c) send(target, { t: 'tp', x: c.x, y: c.y, z: c.z });
      else if (m.c === 'kick' && target && target !== c && !target.admin) { send(target, { t: 'kick' }); setTimeout(() => target.socket.destroy(), 200); }
      else if (m.c === 'clear') { edits.clear(); scheduleSave(); broadcast({ t: 'clear' }); }
      break;
    }
    case 'voice':
      c.voice = !!m.on; broadcast({ t: 'voice', id: c.id, on: c.voice ? 1 : 0 }, c); break;
    case 'sig': {
      const target = clients.get(m.to);
      if (target && target.joined && m.data && typeof m.data === 'object') send(target, { t: 'sig', from: c.id, data: m.data });
      break;
    }
  }
}
server.listen(PORT, () => console.log('Blockyard running on http://localhost:' + PORT + (process.env.ADMIN_PASSWORD ? '' : '  (using default admin password; set ADMIN_PASSWORD)')));
process.on('SIGTERM', () => process.exit(0));
