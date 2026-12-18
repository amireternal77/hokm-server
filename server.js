'use strict';
// Hokm online server: matchmaking + authoritative game. No dependencies (own tiny WebSocket).
const http = require('http');
const crypto = require('crypto');
const L = require('./logic.js');

const PORT = +process.env.PORT || 8080;
const FAST = +process.env.FAST || 1;                 // tests only: speeds up every timer
const FILL_MS = +process.env.FILL_MS || 120000;      // wait this long, then fill empty seats with bots
const TURN_MS = 30000;                               // time to play a card / choose trump
const BOT_NAMES = ['آرش', 'ساسان', 'نیما', 'کیان', 'سینا', 'بابک', 'پویا', 'مهران', 'رضا', 'امید', 'فرهاد', 'کامران'];
const sleep = ms => new Promise(r => setTimeout(r, ms / FAST));
const rnd = (a, b) => a + Math.random() * (b - a);

// ---------------- minimal WebSocket (RFC 6455, text frames) ----------------
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
class Conn {
  constructor(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.frag = null; this.alive = true;
    this.room = null; this.seat = -1; this.queued = null; this.name = 'بازیکن';
    this.pt = setInterval(() => this.ping(), 25000);
    sock.on('data', d => this.onData(d));
    sock.on('close', () => this.kill());
    sock.on('error', () => this.kill());
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    if (this.buf.length > 65536) return this.kill();
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > 16384) return this.kill();
      const total = off + (masked ? 4 : 0) + len;
      if (b.length < total) return;
      let p = Buffer.from(b.subarray(off + (masked ? 4 : 0), total));
      if (masked) { const m = b.subarray(off, off + 4); for (let i = 0; i < p.length; i++) p[i] ^= m[i & 3]; }
      this.buf = b.subarray(total);
      if (op === 8) { this.kill(); return; }
      if (op === 9) { this.raw(10, p); continue; }
      if (op === 10) continue;
      if (op === 1 || op === 0) {
        if (op === 1) this.frag = [p]; else if (this.frag) this.frag.push(p);
        if (fin && this.frag) { const s = Buffer.concat(this.frag).toString('utf8'); this.frag = null; this.onText(s); }
      }
    }
  }
  raw(op, p) {
    if (!this.alive) return;
    let h;
    if (p.length < 126) h = Buffer.from([0x80 | op, p.length]);
    else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(p.length, 2); }
    else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
    try { this.sock.write(Buffer.concat([h, p])); } catch (_) { this.kill(); }
  }
  send(obj) { this.raw(1, Buffer.from(JSON.stringify(obj), 'utf8')); }
  ping() { this.raw(9, Buffer.alloc(0)); }
  end() { if (!this.alive) return; try { this.raw(8, Buffer.alloc(0)); this.sock.end(); } catch (_) {} }
  kill() {
    if (!this.alive) return; this.alive = false; clearInterval(this.pt);
    try { this.sock.destroy(); } catch (_) {}
    leaveQueue(this);
    if (this.room) this.room.onLeave(this.seat);
  }
  onText(s) {
    if (s.length > 2000) return;
    let m; try { m = JSON.parse(s); } catch (_) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'queue') return joinQueue(this, m);
    if (m.t === 'cancel') return leaveQueue(this);
    if (this.room) this.room.onMsg(this.seat, m);
  }
}

// ---------------- matchmaking ----------------
const queues = { classic: [], speed: [] };
let online = 0;
function broadcastQueue(mode) {
  const q = queues[mode];
  const fillIn = q.length ? Math.max(0, FILL_MS - (Date.now() - q[0].since)) : 0;
  for (const e of q) e.conn.send({ t: 'queue', n: q.length, fillIn });
}
function joinQueue(conn, m) {
  if (conn.room || conn.queued) return;
  const mode = m.mode === 'speed' ? 'speed' : 'classic';
  conn.name = String(m.name || 'بازیکن').replace(/[<>&]/g, '').slice(0, 16) || 'بازیکن';
  const e = { conn, since: Date.now() }; conn.queued = { mode, e };
  queues[mode].push(e);
  if (queues[mode].length >= 4) startRoom(mode, queues[mode].splice(0, 4));
  else broadcastQueue(mode);
}
function leaveQueue(conn) {
  if (!conn.queued) return;
  const { mode, e } = conn.queued; conn.queued = null;
  const q = queues[mode], i = q.indexOf(e); if (i >= 0) q.splice(i, 1);
  broadcastQueue(mode);
}
function startRoom(mode, entries) {
  for (const e of entries) e.conn.queued = null;
  const room = new Room(mode, entries.map(e => e.conn));
  room.run().catch(err => { console.error('room error', err); room.finish(); });
}
setInterval(() => {
  for (const mode of ['classic', 'speed']) {
    const q = queues[mode];
    if (q.length && Date.now() - q[0].since >= FILL_MS) startRoom(mode, q.splice(0, 4));
  }
}, 500);

// ---------------- one match ----------------
class Room {
  constructor(mode, conns) {
    this.mode = mode; this.target = mode === 'speed' ? 3 : 7;
    this.seats = [null, null, null, null];
    const order = [0, 2, 1, 3];            // two humans become partners first
    conns.forEach((c, i) => { const s = order[i]; this.seats[s] = { conn: c, name: c.name, bot: false }; c.room = this; c.seat = s; });
    const names = L.shuffle(BOT_NAMES.slice()); let k = 0;
    for (let s = 0; s < 4; s++) if (!this.seats[s]) this.seats[s] = { conn: null, name: names[k++], bot: true };
    this.dead = false; this.scores = [0, 0]; this.waiter = null; this.hakem = 0;
    this.hands = [[], [], [], []];
  }
  humans() { return this.seats.filter(s => !s.bot).length; }
  send(seat, msg) { const s = this.seats[seat]; if (s && !s.bot && s.conn) s.conn.send(msg); }
  all(msg) { for (let s = 0; s < 4; s++) this.send(s, msg); }
  onLeave(seat) {
    const s = this.seats[seat]; if (!s || s.bot) return;
    s.bot = true; s.conn = null;
    if (this.waiter && this.waiter.seat === seat) this.waiter.res(null);
    if (!this.humans()) this.dead = true;
  }
  onMsg(seat, m) { if (this.waiter && this.waiter.seat === seat && this.waiter.t === m.t) this.waiter.res(m); }
  ask(seat, t) {
    return new Promise(res => {
      const tm = setTimeout(() => w.res(null), TURN_MS / FAST);
      const w = { seat, t, res: v => { clearTimeout(tm); if (this.waiter === w) this.waiter = null; res(v); } };
      this.waiter = w;
    });
  }
  finish() { this.dead = true; for (const s of this.seats) if (s.conn) { s.conn.room = null; s.conn.end(); } }

  async run() {
    const names = this.seats.map(s => s.name);
    for (let s = 0; s < 4; s++) this.send(s, { t: 'start', seat: s, names, mode: this.mode, target: this.target });
    await sleep(1500);
    // first hakem: single cards until the first ace
    const deck = L.shuffle(L.makeDeck()); const ids = []; let seat = 0;
    for (const c of deck) { ids.push(c.id); if (c.rank === 14) break; seat = (seat + 1) % 4; }
    this.hakem = seat; this.all({ t: 'first', ids, hakem: seat });
    await sleep(3500 + ids.length * 350);
    while (!this.dead && Math.max(...this.scores) < this.target) await this.hand();
    if (this.dead) return this.finish();
    const winner = this.scores[0] >= this.target ? 0 : 1;
    this.all({ t: 'matchEnd', winner, scores: this.scores });
    await sleep(1500);
    this.finish();
  }

  async hand() {
    const h = this.hakem;
    const deck = L.shuffle(L.makeDeck());
    this.hands = [[], [], [], []];
    this.hands[h].push(...deck.splice(0, 5));
    const need = [13, 13, 13, 13]; need[h] = 8;
    let seat = h;
    while (need.some(n => n > 0)) { if (need[seat] > 0) { this.hands[seat].push(deck.shift()); need[seat]--; } seat = (seat + 1) % 4; }
    for (let s = 0; s < 4; s++) this.send(s, { t: 'hand', hakem: h, mine: this.hands[s].map(c => c.id) });
    await sleep(3200);
    if (this.dead) return;
    // trump: chosen by the hakem after seeing the first 5 cards
    let trump;
    const first5 = this.hands[h].slice(0, 5);
    if (!this.seats[h].bot) {
      this.send(h, { t: 'pickTrump' });
      const m = await this.ask(h, 'trump');
      trump = m && Number.isInteger(m.suit) && m.suit >= 0 && m.suit < 4 ? m.suit : L.aiPickTrumpLv(first5, 'medium');
    } else { await sleep(1800); trump = L.aiPickTrumpLv(first5, 'medium'); }
    if (this.dead) return;
    this.trump = trump; this.all({ t: 'trump', suit: trump });
    await sleep(3400);
    const tricks = [0, 0], played = new Set();
    let leader = h;
    while (tricks[0] < 7 && tricks[1] < 7) {
      const trick = [];
      for (let i = 0; i < 4; i++) {
        if (this.dead) return;
        const s = (leader + i) % 4;
        this.all({ t: 'turn', seat: s });
        const led = trick.length ? trick[0].card.suit : null;
        let card = null;
        if (this.seats[s].bot) {
          await sleep(rnd(900, 1600));
          card = L.aiChooseLv({ hands: this.hands, trick, trump, played }, s, 'medium');
        } else {
          for (;;) {
            const m = await this.ask(s, 'play');
            if (!m) { card = L.aiChooseLv({ hands: this.hands, trick, trump, played }, s, 'medium'); break; }
            const c = this.hands[s].find(x => x.id === m.id);
            if (c && L.legalMoves(this.hands[s], led).includes(c)) { card = c; break; }
            this.send(s, { t: 'err', why: 'illegal' });
          }
        }
        this.hands[s].splice(this.hands[s].indexOf(card), 1);
        trick.push({ seat: s, card }); played.add(card.id);
        this.all({ t: 'played', seat: s, id: card.id });
        await sleep(600);
      }
      const w = L.trickWinner(trick, trump);
      tricks[w % 2]++;
      this.all({ t: 'trickWin', seat: w, tricks });
      await sleep(2800);
      leader = w;
    }
    const out = L.handOutcome(h, tricks);
    this.scores[out.winner] += this.mode === 'speed' ? 1 : out.points;
    this.hakem = out.newHakem;
    this.all({ t: 'handEnd', winner: out.winner, kot: out.kot, points: out.points, hakemWon: out.hakemWon, newHakem: out.newHakem, scores: this.scores });
    await sleep(5200);
  }
}

// ---------------- HTTP + upgrade ----------------
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(`Hokm server OK\nonline: ${online}\nqueue classic: ${queues.classic.length}, speed: ${queues.speed.length}\n`);
});
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') { sock.destroy(); return; }
  const acc = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
  sock.setNoDelay(true);
  const c = new Conn(sock); online++;
  sock.on('close', () => { online--; });
  c.send({ t: 'hello' });
});
server.listen(PORT, () => console.log('Hokm server listening on', PORT));
module.exports = { server };
