// Room Memory game, server side against a database: the memoryMove callable (start / flip / skip), finishRoomGame on a memory game,
// and cleanupEmptyRooms' memory handling. The callables run IN-PROCESS (handler.run(data, context)) against the RTDB emulator, the
// same harness as test-guest-safety.js (the Functions emulator's admin proxy lacks admin.database.ServerValue).
// EMULATORS ONLY (project demo-memory-net: a demo- project can never reach a real one). Needs the database AND auth emulators
// (finishRoomGame asks Auth whether a winner is a real account), JDK 21 (Android Studio's bundled jbr), e.g.
//   firebase emulators:start --only auth,database --project demo-memory-net
//   MEM_NET_DB=127.0.0.1:<db port> MEM_NET_AUTH=127.0.0.1:<auth port> node firebase/functions/test-memory-net.js
// MEM_NET_INDEX=<path> points at a modified copy of index.js for mutation runs.
// All users are synthetic, exist only in the emulators, and the namespace + the Auth accounts are wiped at the end.
'use strict';
const DB_HOST = process.env.MEM_NET_DB || '127.0.0.1:9161';
if (!/^127\.0\.0\.1:\d+$/.test(DB_HOST)) throw new Error('refusing: not a local emulator');
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
const PROJECT = 'demo-memory-net';
process.env.GCLOUD_PROJECT = PROJECT;
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: 'https://' + PROJECT + '.firebaseio.com', projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.MEM_NET_AUTH || '127.0.0.1:9099';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('refusing: auth is not a local emulator');

const admin = require('firebase-admin');
const { File } = require(require.resolve('@google-cloud/storage', { paths: [require.resolve('firebase-admin')] }));
File.prototype.delete = async function () { return [{}]; };   // never sent anywhere (no drawings here anyway)
const fns = require(process.env.MEM_NET_INDEX || './index.js');
const db = admin.database();   // root: seeding and reading only

let fails = 0, passes = 0;
function ok(section, cond, label, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : ''));
  if (cond) passes++; else fails++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const val = async (p) => (await db.ref(p).once('value')).val();
const ctx = (uid, provider) => uid ? { auth: { uid, token: { firebase: { sign_in_provider: provider || 'anonymous' } } } } : {};
async function run(fn, data, uid, provider) {
  try { return { result: await fns[fn].run(data, ctx(uid, provider)) }; }
  catch (e) { return { error: e.code || e.message, msg: e.message }; }
}
const mm = (data, uid, provider) => run('memoryMove', data, uid, provider);
const flip = (code, uid, idx) => mm({ roomCode: code, op: 'flip', idx }, uid);
const skip = (code, uid, turnAt) => mm({ roomCode: code, op: 'skip', turnAt }, uid);
const start = (code, uid, pairs) => mm(pairs === undefined ? { roomCode: code, op: 'start' } : { roomCode: code, op: 'start', pairs }, uid);
const cur = (code) => val('rooms/' + code + '/games/current');
const GATE = 850;   // > MEMORY_REVEAL_MS (800): a first flip right after any action is refused as 'Too soon'
const clearRates = () => db.ref('rateLimits').set(null);

const H = 'tmnHost', A = 'tmnAnn', B = 'tmnBob', C = 'tmnCyd', D = 'tmnDee', LATE = 'tmnLate', OUT = 'tmnOut', RH = 'tmnRealHost', RW = 'tmnRealWin';
const NAMES = { [H]: 'Hosty', [A]: 'Ann', [B]: 'Bob', [C]: 'Cyd', [D]: 'Dee', [LATE]: 'Late', [RH]: 'RealHost', [RW]: 'RealWin' };

// A room with the given members and an inviting memory game joined by `players` (joined.at ascending in the given order).
async function room(code, host, members, players, extra) {
  const now = Date.now();
  const mem = {}; members.forEach((u, i) => { mem[u] = { name: NAMES[u] || u, at: now - 1000 + i }; });
  const joined = {}; players.forEach((u, i) => { joined[u] = { name: NAMES[u] || u, at: now - 500 + i }; });
  const game = Object.assign({ type: 'memory', status: 'inviting', hostUid: host, startedAt: now - 10000, topic: 'Memory', joined }, extra || {});
  await db.ref('rooms/' + code).set({ meta: { host, hostName: NAMES[host] || host, createdAt: now, mission: 'm', name: 'Mem ' + code },
    members: mem, games: { current: game }, voice: { offers: { x: 'sdp' } } });
  return now;
}
// positions of each face in the (admin-read) private deck
async function deckPos(code) {
  const d = await val('memoryDecks/' + code);
  const pos = {}; d.deck.forEach((f, i) => { (pos[f] = pos[f] || []).push(i); });
  return { deck: d.deck, pos, sa: d.sa };
}
// the current turn holder flips a pair (waits out the reveal gate first)
async function pair(code, i, j) {
  const g = await cur(code); const u = g.memory.order[g.memory.turn];
  await sleep(GATE);
  const r1 = await flip(code, u, i);
  const r2 = await flip(code, u, j);
  return { u, r1, r2 };
}

// ── start gates ──
async function startTests() {
  const S = 'start';
  await db.ref('rooms').set(null); await clearRates();
  await room('MSTA1', H, [H, A, B, LATE], [H, A]);
  let r = await start('MSTA1', A);
  ok(S, r.error === 'permission-denied', 'non-host member cannot start', r.error);
  r = await start('MSTA1', OUT);
  ok(S, r.error === 'permission-denied', 'non-member cannot start', r.error);
  r = await mm({ roomCode: 'MSTA1', op: 'start' }, null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);
  r = await mm({ roomCode: 'MS/A1', op: 'start' }, H);
  ok(S, r.error === 'invalid-argument', 'malformed room code -> invalid-argument', r.error);
  r = await mm({ roomCode: 'MSTA1', op: 'win' }, H);
  ok(S, r.error === 'invalid-argument', 'unknown op -> invalid-argument', r.error);
  for (const p of [7, 14, 0, '8', 8.5, -6, { n: 8 }]) {
    r = await start('MSTA1', H, p);
    ok(S, r.error === 'invalid-argument', 'bad pairs value ' + JSON.stringify(p) + ' -> invalid-argument', r.error);
  }
  ok(S, (await val('memoryDecks/MSTA1')) === null && (await cur('MSTA1')).status === 'inviting' && !(await cur('MSTA1')).memory, 'refused starts wrote nothing');
  await clearRates();   // the host has used up most of its 10 starts/min above

  // fewer than 2 eligible players
  await room('MSTB1', H, [H, A], [H]);
  r = await start('MSTB1', H);
  ok(S, r.error === 'failed-precondition', 'only the host joined -> failed-precondition', r.error);
  await room('MSTB2', H, [H], [H, OUT]);
  r = await start('MSTB2', H);
  ok(S, r.error === 'failed-precondition', 'second joiner is not a room member -> failed-precondition', r.error);
  await room('MSTB3', H, [H, A], [H, A], { removed: { [A]: true } });
  r = await start('MSTB3', H);
  ok(S, r.error === 'failed-precondition', 'second joiner was removed by the host -> failed-precondition', r.error);
  // wrong game / state
  await room('MSTC1', H, [H, A], [H, A], { type: 'draw' });
  r = await start('MSTC1', H);
  ok(S, r.error === 'failed-precondition', 'game type is not memory -> failed-precondition', r.error);
  await room('MSTC2', H, [H, A], [H, A], { status: 'finished' });
  r = await start('MSTC2', H);
  ok(S, r.error === 'failed-precondition', 'game not inviting (finished) -> failed-precondition', r.error);
  await db.ref('rooms/MSTC3').set({ meta: { host: H, hostName: 'H', createdAt: Date.now(), mission: 'm', name: 'x' }, members: { [H]: { name: 'H', at: 1 } } });
  r = await start('MSTC3', H);
  ok(S, r.error === 'failed-precondition', 'no game at all -> failed-precondition', r.error);
  // a host who has left the room (still meta.host) cannot start
  await room('MSTD1', H, [A, B], [A, B]);
  r = await start('MSTD1', H);
  ok(S, r.error === 'permission-denied' && (await val('memoryDecks/MSTD1')) === null, 'a host who is no longer a room member cannot start', r.error);

  // default 8 pairs, the written state
  await clearRates();
  const before = await cur('MSTA1');
  r = await start('MSTA1', H);
  const g = await cur('MSTA1'), dk = await val('memoryDecks/MSTA1'), m = g.memory;
  ok(S, r.result && r.result.ok === true && r.result.n === 8 && Array.isArray(r.result.order), 'host starts; pairs omitted -> 8', JSON.stringify(r.result || r.error));
  ok(S, g.status === 'active' && typeof g.drawStartedAt === 'number' && g.startedAt === before.startedAt && g.type === 'memory', 'status active, drawStartedAt set, startedAt unchanged');
  ok(S, m && m.v === 1 && m.sa === g.startedAt && m.n === 8 && m.turn === 0 && typeof m.turnAt === 'number' && m.act === m.turnAt && !m.up && !m.got && !m.last,
    'public memory node: v, sa, n, turn, turnAt, act; nothing face up', JSON.stringify(m));
  ok(S, m.order.length === 2 && m.order.includes(H) && m.order.includes(A) && !m.order.includes(B) && !m.order.includes(LATE), 'order = joined AND member players only', JSON.stringify(m.order));
  ok(S, m.names[H] === 'Hosty' && m.names[A] === 'Ann' && m.scores[H] === 0 && m.scores[A] === 0, 'names and zero scores for everyone in order');
  const faces = {}; (dk.deck || []).forEach(f => { faces[f] = (faces[f] || 0) + 1; });
  ok(S, dk && dk.sa === g.startedAt && dk.deck.length === 16 && Object.keys(faces).length === 8 && Object.values(faces).every(c => c === 2) && Object.keys(faces).every(f => +f >= 0 && +f < 8),
    'memoryDecks/<code> = {sa, deck}: 16 cards, faces 0..7 twice each', JSON.stringify(dk));
  const roomJson = JSON.stringify(await val('rooms/MSTA1'));
  ok(S, !/"deck"/.test(roomJson) && !('deck' in m), 'the deck is NOT anywhere inside rooms/<code>');
  r = await start('MSTA1', H);
  ok(S, r.error === 'failed-precondition' && JSON.stringify(await val('memoryDecks/MSTA1')) === JSON.stringify(dk), 'double start while active is refused; deck unchanged', r.error);

  // pairs choices, and only the first 4 joiners (by joined.at) play
  for (const [p, code] of [[6, 'MSTE6'], [10, 'MSTE0'], [12, 'MSTE2']]) {
    await room(code, H, [H, A], [H, A]);
    r = await start(code, H, p);
    ok(S, r.result && (await cur(code)).memory.n === p && (await val('memoryDecks/' + code)).deck.length === 2 * p, 'pairs ' + p + ' accepted', r.error);
  }
  await room('MSTF1', H, [H, A, B, C, D], [D, A, H, C, B]);   // D joined first, B last
  r = await start('MSTF1', H);
  const o5 = (await cur('MSTF1')).memory.order;
  ok(S, r.result && o5.length === 4 && !o5.includes(B) && [D, A, H, C].every(u => o5.includes(u)), 'five joiners -> the first four by joined.at play', JSON.stringify(o5));
  // start rate limit: 10 per minute per uid
  await clearRates();
  let n = 0, last = null;
  for (let i = 0; i < 12; i++) { r = await start('MSTZZ', 'tmnStartRate'); if (r.error === 'resource-exhausted') { last = r.error; break; } n++; }
  ok(S, n === 10 && last === 'resource-exhausted', 'the 11th start call within a minute is rate limited', n + ' then ' + last);
}

// ── every illegal move a cheating client can make; state must be byte-identical afterwards ──
async function cheat(code, label) {
  const S = 'cheat';
  const before = await cur(code), deckBefore = JSON.stringify(await val('memoryDecks/' + code)), host = await val('rooms/' + code + '/meta/host');
  const m = before.memory, order = m.order, holder = order[m.turn], other = order.find(u => u !== holder);
  const up = Object.keys(m.up || {}).map(Number), got = Object.keys(m.got || {}).map(Number);
  const free = []; for (let i = 0; i < 2 * m.n; i++) if (!up.includes(i) && !got.includes(i)) free.push(i);
  const tries = [
    ['another player flips out of turn', () => flip(code, other, free[0]), 'failed-precondition'],
    ['member who is not a player (late joiner) flips', () => flip(code, LATE, free[0]), 'permission-denied'],
    ['non-member flips', () => flip(code, OUT, free[0]), 'permission-denied'],
    ['unauthenticated flip', () => mm({ roomCode: code, op: 'flip', idx: free[0] }, null), 'unauthenticated'],
    ['holder flips idx -1', () => flip(code, holder, -1), 'invalid-argument'],
    ['holder flips idx = 2n (off the board)', () => flip(code, holder, 2 * m.n), 'invalid-argument'],
    ['holder flips idx 1.5', () => flip(code, holder, 1.5), 'invalid-argument'],
    ['holder flips idx "3" (string)', () => flip(code, holder, '3'), 'invalid-argument'],
    ['holder flips idx null', () => flip(code, holder, null), 'invalid-argument'],
    ['another player skips the fresh turn', () => skip(code, other, m.turnAt), 'failed-precondition'],
    ['another player skips with a stale turnAt', () => skip(code, other, m.turnAt - 30000), 'failed-precondition'],
    ['another player skips with turnAt as a string', () => skip(code, other, String(m.turnAt)), 'failed-precondition'],
    ['late joiner skips', () => skip(code, LATE, m.turnAt), 'permission-denied'],
    ['host restarts the running game', () => start(code, host), 'failed-precondition'],
    ['flip in a room the caller is not in', () => flip('MZZZ9', holder, 0), 'permission-denied']
  ];
  if (got.length) tries.push(['holder flips an already matched card', () => flip(code, holder, got[0]), 'failed-precondition']);
  if (up.length) tries.push(['holder flips the card that is already face up', () => flip(code, holder, up[0]), 'failed-precondition']);
  const bad = [];
  for (const [l, f, want] of tries) { const r = await f(); if (r.error !== want) bad.push(l + ' -> ' + (r.error || JSON.stringify(r.result))); }
  const after = await cur(code);
  ok(S, bad.length === 0, label + ': ' + tries.length + ' illegal moves all refused with the expected code', bad.join('; '));
  ok(S, JSON.stringify(after) === JSON.stringify(before) && JSON.stringify(await val('memoryDecks/' + code)) === deckBefore, label + ': game state and deck unchanged by them');
}

// ── flips: turn, hit / miss, gate, membership, rate limit ──
async function flipTests() {
  const S = 'flip';
  await db.ref('rooms').set(null); await clearRates();
  await room('MFLP1', H, [H, A, B, LATE], [H, A, B]);
  await start('MFLP1', H, 6);
  const { pos } = await deckPos('MFLP1');
  let g = await cur('MFLP1'); const order = g.memory.order;
  const p0 = order[0], p1 = order[1], p2 = order[2];
  await cheat('MFLP1', 'fresh game');
  let r = await flip('MFLP1', p0, pos[0][0]);
  ok(S, r.error === 'failed-precondition' && /soon/i.test(r.msg || ''), 'first flip inside 800 ms of the start is refused (Too soon)', r.error + ' ' + r.msg);
  await sleep(GATE);
  r = await flip('MFLP1', p1, pos[0][0]);
  ok(S, r.error === 'failed-precondition', 'out-of-turn flip refused', r.error);
  r = await flip('MFLP1', p0, pos[0][0]);
  g = await cur('MFLP1');
  ok(S, r.result && r.result.ok && r.result.face === 0 && r.result.finished === false, 'turn holder flips: {ok, face, finished:false} (face 0 is returned as 0)', JSON.stringify(r.result || r.error));
  ok(S, g.memory.up && Number(Object.keys(g.memory.up)[0]) === pos[0][0] && Object.values(g.memory.up)[0] === 0 && Object.keys(g.memory.up || {}).length === 1, 'memory.up holds exactly that card and its face');
  await cheat('MFLP1', 'one card face up');
  r = await flip('MFLP1', p0, pos[0][1]);
  g = await cur('MFLP1');
  ok(S, r.result && r.result.face === 0 && g.memory.turn === 0 && g.memory.scores[p0] === 1 && !g.memory.up, 'a hit scores and KEEPS the turn', JSON.stringify(g.memory.scores));
  ok(S, g.memory.got && g.memory.got[pos[0][0]] === 0 && g.memory.got[pos[0][1]] === 0 && g.memory.last && g.memory.last.hit === true && g.memory.last.by === p0, 'matched cards in got, last = the hit');
  await cheat('MFLP1', 'after a hit');
  await sleep(GATE);
  r = await flip('MFLP1', p0, pos[1][0]);
  const r2 = await flip('MFLP1', p0, pos[2][0]);
  g = await cur('MFLP1');
  ok(S, r.result && r2.result && r2.result.face === 2 && g.memory.turn === 1 && g.memory.order[g.memory.turn] === p1 && !g.memory.up && g.memory.last.hit === false && g.memory.scores[p0] === 1,
    'a miss passes the turn to the next player, nothing stays face up', JSON.stringify(g.memory));
  ok(S, Object.keys(g.memory.got || {}).length === 2, 'missed cards are not in got');
  await cheat('MFLP1', 'after a miss');
  r = await flip('MFLP1', p1, pos[1][0]);
  ok(S, r.error === 'failed-precondition', 'next player\'s first flip right after the miss is gated (800 ms)', r.error);
  // a removed player (host pulled them) is no longer an active member
  await sleep(GATE);
  await db.ref('rooms/MFLP1/games/current/removed/' + p1).set(true);
  r = await flip('MFLP1', p1, pos[1][0]);
  ok(S, r.error === 'permission-denied', 'a player removed by the host cannot flip', r.error);
  await db.ref('rooms/MFLP1/games/current/removed').set(null);
  // a player who left the room cannot flip
  await db.ref('rooms/MFLP1/members/' + p1).set(null);
  r = await flip('MFLP1', p1, pos[1][0]);
  ok(S, r.error === 'permission-denied', 'a player who left the room cannot flip', r.error);
  await db.ref('rooms/MFLP1/members/' + p1).set({ name: 'back', at: Date.now() });
  r = await flip('MFLP1', p1, pos[1][0]);
  ok(S, r.result && r.result.face === 1, 'after rejoining the room they can flip again', r.error);
  void p2;
  // no deck -> refused, state untouched
  await room('MFLP2', H, [H, A], [H, A]);
  await start('MFLP2', H, 6);
  const d2 = await val('memoryDecks/MFLP2');
  await db.ref('memoryDecks/MFLP2').set(null);
  await sleep(GATE);
  const g2 = await cur('MFLP2');
  r = await flip('MFLP2', g2.memory.order[0], 0);
  ok(S, r.error === 'failed-precondition' && JSON.stringify(await cur('MFLP2')) === JSON.stringify(g2), 'deck missing -> failed-precondition, state untouched', r.error);
  await db.ref('memoryDecks/MFLP2').set(Object.assign({}, d2, { sa: d2.sa + 1 }));
  r = await flip('MFLP2', g2.memory.order[0], 0);
  ok(S, r.error === 'failed-precondition' && JSON.stringify(await cur('MFLP2')) === JSON.stringify(g2), 'deck from another game (sa mismatch) -> failed-precondition, state untouched', r.error);
  await db.ref('memoryDecks/MFLP2').set(Object.assign({}, d2, { deck: d2.deck.slice(0, 4) }));
  r = await flip('MFLP2', g2.memory.order[0], 0);
  ok(S, r.error === 'failed-precondition', 'truncated deck -> failed-precondition', r.error);
  // the host moved startedAt (a new invite) under a running game
  await db.ref('memoryDecks/MFLP2').set(d2);
  await db.ref('rooms/MFLP2/games/current/startedAt').set(g2.startedAt + 5);
  r = await flip('MFLP2', g2.memory.order[0], 0);
  ok(S, r.error === 'failed-precondition', 'games/current.startedAt no longer matches memory.sa -> failed-precondition', r.error);
  // move rate limit: 60 per minute per uid
  await clearRates();
  let n = 0, last = null;
  for (let i = 0; i < 63; i++) { r = await flip('MFLP1', 'tmnRate', 0); if (r.error === 'resource-exhausted') { last = r.error; break; } n++; }
  ok(S, n === 60 && last === 'resource-exhausted', 'the 61st move call within a minute is rate limited', n + ' then ' + last);
  r = await skip('MFLP1', 'tmnRate', 1);
  ok(S, r.error === 'resource-exhausted', 'skip shares the same move limit', r.error);
  await db.ref('rateLimits/actions/tmnRate/mem_move/windowStart').set(Date.now() - 61000);
  r = await flip('MFLP1', 'tmnRate', 0);
  ok(S, r.error === 'permission-denied', 'after the window passes the caller is served again (then refused as a non-member)', r.error);
}

// ── skip: early, stale, AFK 20 s, absent 5 s, idempotent ──
async function skipTests() {
  const S = 'skip';
  await db.ref('rooms').set(null); await clearRates();
  await room('MSKP1', H, [H, A, B, C], [H, A, B, C]);
  await start('MSKP1', H, 6);
  const base = 'rooms/MSKP1/games/current/memory';
  let g = await cur('MSKP1'); const o = g.memory.order;
  const at = async (msAgo) => { const t = Date.now() - msAgo; await db.ref(base + '/turnAt').set(t); return t; };
  let t = await at(19000);
  let r = await skip('MSKP1', o[1], t);
  ok(S, r.error === 'failed-precondition' && /early/i.test(r.msg || ''), 'present holder idle 19 s -> skip refused (Too early)', r.msg);
  r = await skip('MSKP1', o[1], t - 1);
  ok(S, r.error === 'failed-precondition' && /stale/i.test(r.msg || ''), 'skip with a turnAt that is not the current one -> Stale', r.msg);
  t = await at(20500);
  const act0 = (await cur('MSKP1')).memory.act;
  // three other present players hit skip for the same turn at the same instant: exactly one skip lands
  const rs = await Promise.all([skip('MSKP1', o[1], t), skip('MSKP1', o[2], t), skip('MSKP1', o[3], t)]);
  g = await cur('MSKP1');
  ok(S, rs.filter(x => x.result && x.result.ok).length === 1 && rs.filter(x => x.error === 'failed-precondition').length === 2, 'three concurrent skips of one AFK turn: exactly one succeeds', JSON.stringify(rs.map(x => x.error || 'ok')));
  ok(S, g.memory.turn === 1 && g.memory.turnAt > t && g.memory.act === act0 && g.status === 'active', 'AFK holder (20 s) skipped once: turn advanced by one, turnAt renewed, act unchanged');
  for (let i = 0; i < 4; i++) { r = await skip('MSKP1', o[2], t); if (!r.error) break; }
  ok(S, r.error === 'failed-precondition' && (await cur('MSKP1')).memory.turn === 1, 'spamming skip with the old turnAt does nothing (idempotent via turnAt)', r.error);
  // the holder (o[1]) leaves the room: their turn can be skipped after 5 s instead of 20 s
  await db.ref('rooms/MSKP1/members/' + o[1]).set(null);
  t = await at(4000);
  r = await skip('MSKP1', o[2], t);
  ok(S, r.error === 'failed-precondition', 'absent holder, 4 s -> still too early', r.error);
  t = await at(5200);
  r = await skip('MSKP1', o[2], t);
  g = await cur('MSKP1');
  ok(S, r.result && g.memory.turn === 2, 'absent holder (left the room) skipped after 5 s', r.error);
  // a turn that lands on an absent player is skipped over on a miss too: o[1] stays away; o[2] misses -> o[3] (next present)
  const { pos } = await deckPos('MSKP1');
  await sleep(GATE);
  await flip('MSKP1', o[2], pos[0][0]); await flip('MSKP1', o[2], pos[1][0]);
  g = await cur('MSKP1');
  ok(S, g.memory.order[g.memory.turn] === o[3], 'a miss passes the turn to the next PRESENT player', g.memory.order[g.memory.turn]);
  await sleep(GATE);
  await flip('MSKP1', o[3], pos[0][0]); await flip('MSKP1', o[3], pos[1][0]);
  g = await cur('MSKP1');
  ok(S, g.memory.order[g.memory.turn] === o[0], 'wraps around to the first player');
  await sleep(GATE);
  await flip('MSKP1', o[0], pos[0][0]); await flip('MSKP1', o[0], pos[1][0]);
  g = await cur('MSKP1');
  ok(S, g.memory.order[g.memory.turn] === o[2], 'the absent player is passed over (o[0] -> o[2])', g.memory.order[g.memory.turn]);
  // host-removed player counts as absent
  await db.ref('rooms/MSKP1/games/current/removed/' + o[2]).set(true);
  t = await at(5200);
  r = await skip('MSKP1', o[3], t);
  ok(S, r.result && (await cur('MSKP1')).memory.order[(await cur('MSKP1')).memory.turn] === o[3], 'a host-removed holder is skipped after 5 s', r.error);
  r = await skip('MSKP1', o[2], (await cur('MSKP1')).memory.turnAt);
  ok(S, r.error === 'permission-denied', 'the removed player cannot call skip', r.error);
  r = await skip('MSKP1', LATE, (await cur('MSKP1')).memory.turnAt);
  ok(S, r.error === 'permission-denied', 'a non-member cannot call skip', r.error);

  // last present player standing: skip ends the game; nobody scored -> no winner fields at all
  await room('MSKP2', H, [H, A], [H, A]);
  await start('MSKP2', H, 6);
  g = await cur('MSKP2');
  await db.ref('rooms/MSKP2/members/' + A).set(null);
  await db.ref('rooms/MSKP2/games/current/memory/turnAt').set(Date.now() - 21000);
  const t2 = (await cur('MSKP2')).memory.turnAt;
  r = await skip('MSKP2', H, t2);
  g = await cur('MSKP2');
  ok(S, r.result && r.result.finished === true && g.status === 'finished' && g.pointsAwarded === true && typeof g.finishedAt === 'number', 'only one present player left: skip finishes the game', JSON.stringify(r.result || r.error));
  ok(S, g.winnerUid === undefined && g.winnerName === undefined && g.winnerScore === undefined, 'zero-score finish: NO winner fields', JSON.stringify(g));
  ok(S, g.memory && g.memory.v === 1 && !g.joined && (await val('memoryDecks/MSKP2')) === null && (await val('rooms/MSKP2/voice')) === null, 'memory kept, joined consumed, deck + voice deleted');
  r = await skip('MSKP2', H, t2);
  ok(S, r.error === 'failed-precondition', 'after the finish every move is refused', r.error);
}

// ── concurrency: two members at the same instant ──
async function raceTests() {
  const S = 'race';
  await db.ref('rooms').set(null); await clearRates();
  await room('MRAC1', H, [H, A], [H, A]);
  await start('MRAC1', H, 6);
  const { pos } = await deckPos('MRAC1');
  let g = await cur('MRAC1'); const [p0, p1] = g.memory.order;
  await sleep(GATE);
  let rs = await Promise.all([flip('MRAC1', p0, pos[0][0]), flip('MRAC1', p1, pos[0][0])]);
  g = await cur('MRAC1');
  ok(S, rs[0].result && rs[1].error === 'failed-precondition' && Object.keys(g.memory.up || {}).length === 1, 'holder and another member flip the same card at once: only the holder\'s lands', JSON.stringify(rs.map(x => x.error || 'ok')));
  rs = await Promise.all([flip('MRAC1', p0, pos[1][0]), flip('MRAC1', p0, pos[1][0])]);
  g = await cur('MRAC1');
  ok(S, rs.filter(x => x.result).length === 1 && rs.filter(x => x.error === 'failed-precondition').length === 1 && g.memory.turn === 1 && !g.memory.up && g.memory.last && g.memory.last.b === pos[1][0],
    'a double-tap of the same second card: exactly one flip counts (one miss, turn passed once)', JSON.stringify(rs.map(x => x.error || 'ok')));
  // the new holder's first flip vs the old holder trying again, same instant
  await sleep(GATE);
  rs = await Promise.all([flip('MRAC1', p1, pos[2][0]), flip('MRAC1', p0, pos[3][0])]);
  g = await cur('MRAC1');
  ok(S, rs[0].result && rs[1].error === 'failed-precondition' && Object.keys(g.memory.up || {}).length === 1 && g.memory.up[pos[2][0]] === 2, 'old and new holder at once: only the new holder\'s flip lands');
  // second flip by the holder racing a skip of the same turn (turn not expired): flip wins, skip refused
  rs = await Promise.all([flip('MRAC1', p1, pos[2][1]), skip('MRAC1', p0, g.memory.turnAt)]);
  g = await cur('MRAC1');
  ok(S, rs[0].result && rs[0].result.face === 2 && rs[1].error === 'failed-precondition' && g.memory.scores[p1] === 1 && g.memory.order[g.memory.turn] === p1, 'flip racing an early skip: the flip lands, the skip is refused');
  // ten concurrent flips of ten different cards by the holder: at most one pair is evaluated, state stays consistent
  await sleep(GATE);
  const free = []; for (let i = 0; i < 12; i++) if ((g.memory.got || {})[i] == null && free.length < 10) free.push(i);
  rs = await Promise.all(free.map(i => flip('MRAC1', p1, i)));
  g = await cur('MRAC1');
  const oks = rs.filter(x => x.result).length, gotN = Object.keys(g.memory.got || {}).length, upN = Object.keys(g.memory.up || {}).length;
  ok(S, oks === 2 && upN === 0 && (gotN === 2 || gotN === 4) && g.memory.last && free.includes(g.memory.last.a) && free.includes(g.memory.last.b),
    'a 10-card flip storm: exactly two flips land (one pair), the rest are refused, no card left face up', 'oks=' + oks + ' got=' + gotN + ' up=' + upN);
}

// ── full games to the end, with a cheater; nobody is ever paid ──
async function authUser(uid, real) {
  try { await admin.auth().deleteUser(uid); } catch (e) { /* none yet */ }
  if (real) await admin.auth().createUser({ uid, email: uid.toLowerCase() + '@example.test', password: 'pw-' + uid });
  else await admin.auth().createUser({ uid });
}
async function gameTests() {
  const S = 'game';
  await db.ref('rooms').set(null); await clearRates();
  for (const u of [A, B, C, D]) await authUser(u, false);
  await authUser(RW, true); await authUser(RH, true);
  await db.ref('users').update({ [RW]: { username: 'realwin', pts: 50, seasonPts: 7 }, [RH]: { username: 'realhost', pts: 10, seasonPts: 1 } });
  await db.ref('leaderboard').update({ [RW]: { pts: 50, seasonPts: 7 }, [RH]: { pts: 10, seasonPts: 1 } });
  const usersBefore = JSON.stringify(await val('users')), lbBefore = JSON.stringify(await val('leaderboard'));

  // 4 anonymous guests, 8 pairs, scripted to a 4-way tie (2 pairs each); the host (A) is a guest too
  await room('MGAM1', A, [A, B, C, D, LATE], [A, B, C, D]);
  let r = await start('MGAM1', A);
  ok(S, r.result && r.result.n === 8, 'guest host starts a 4-guest game', r.error);
  const { pos } = await deckPos('MGAM1');
  let g = await cur('MGAM1'); const order = g.memory.order;
  await cheat('MGAM1', '4-guest game, start');
  let finishedAt = null, lastRes = null;
  for (let k = 0; k < 4; k++) {
    const a = await pair('MGAM1', pos[2 * k][0], pos[2 * k][1]);
    const b = await pair('MGAM1', pos[2 * k + 1][0], pos[2 * k + 1][1]);
    ok(S, a.u === order[k] && b.u === order[k] && a.r2.result && b.r2.result, 'player ' + (k + 1) + ' matches two pairs in a row (keeps the turn)', JSON.stringify([a.r2.error, b.r2.error]));
    lastRes = b.r2.result;
    if (k === 1) await cheat('MGAM1', 'mid-game');
    if (k < 3) {
      const m = await pair('MGAM1', pos[6][0], pos[7][0]);   // faces 6 and 7: still on the board, a sure miss
      g = await cur('MGAM1');
      ok(S, m.r2.result && m.r2.result.finished === false && g.memory.turn === k + 1, 'player ' + (k + 1) + ' misses, turn passes');
    }
  }
  g = await cur('MGAM1');
  finishedAt = g.finishedAt;
  ok(S, lastRes && lastRes.finished === true, 'the last matching flip returns finished:true');
  ok(S, g.status === 'finished' && typeof finishedAt === 'number' && g.pointsAwarded === true, 'finished: status, finishedAt, pointsAwarded');
  ok(S, g.winnerUid === order[0] && g.winnerScore === 2 && g.winnerName === order.map(u => NAMES[u]).join(' & '), '4-way tie: winnerUid = first in turn order, all names joined with " & ", score 2', JSON.stringify([g.winnerUid, g.winnerName, g.winnerScore]));
  ok(S, g.memory && g.memory.v === 1 && order.every(u => g.memory.scores[u] === 2) && !g.memory.up && Object.keys(g.memory.got || {}).length === 16, 'memory kept as the final scoreboard (scores, got), nothing face up');
  ok(S, !g.joined && !g.scores && !g.removed, 'joined / scores / removed consumed');
  ok(S, (await val('memoryDecks/MGAM1')) === null && (await val('rooms/MGAM1/voice')) === null, 'deck and voice deleted after the finish');
  r = await flip('MGAM1', order[0], 0);
  ok(S, r.error === 'failed-precondition', 'flip after the finish refused', r.error);
  r = await run('finishRoomGame', { roomCode: 'MGAM1' }, A);
  ok(S, r.result && r.result.alreadyFinished === true && (await cur('MGAM1')).winnerUid === order[0], 'a later finishRoomGame call by the host is a no-op (alreadyFinished)', r.error);

  // a real-account winner beats a guest outright: still NOT paid
  await room('MGAM2', RH, [RH, RW, B], [RW, B]);
  r = await start('MGAM2', RH, 6);
  const q = await deckPos('MGAM2');
  g = await cur('MGAM2'); const o2 = g.memory.order;
  if (o2[0] !== RW) { await pair('MGAM2', q.pos[4][0], q.pos[5][0]); }   // B misses first so RW leads
  for (let f = 0; f < 4; f++) await pair('MGAM2', q.pos[f][0], q.pos[f][1]);
  await pair('MGAM2', q.pos[4][0], q.pos[5][0]);   // RW misses
  await pair('MGAM2', q.pos[4][0], q.pos[4][1]);
  const last2 = await pair('MGAM2', q.pos[5][0], q.pos[5][1]);
  g = await cur('MGAM2');
  ok(S, last2.r2.result && last2.r2.result.finished && g.status === 'finished' && g.winnerUid === RW && g.winnerName === 'RealWin' && g.winnerScore === 4 && g.memory.scores[B] === 2, 'real-account player wins 4-2 (no tie)', JSON.stringify([g.winnerUid, g.winnerName, g.winnerScore]));
  r = await run('finishRoomGame', { roomCode: 'MGAM2' }, RH, 'google.com');
  ok(S, r.result && r.result.alreadyFinished === true, 'real host finishRoomGame afterwards: alreadyFinished, no payout path', r.error);
  ok(S, JSON.stringify(await val('users')) === usersBefore && JSON.stringify(await val('leaderboard')) === lbBefore, 'NOBODY paid: users/* and leaderboard/* unchanged (real-account winner included)');
  ok(S, (await val('users/' + A)) === null && (await val('users/' + B)) === null && (await val('leaderboard/' + B)) === null, 'no users/ or leaderboard/ record created for any guest player');

  // finishRoomGame on a memory game the host forced to 'finished' mid-game: winner from the scoreboard, nobody paid
  await room('MFRC1', RH, [RH, RW], [RH, RW]);
  await start('MFRC1', RH, 6);
  const w = await deckPos('MFRC1');
  g = await cur('MFRC1'); const o3 = g.memory.order;
  if (o3[0] !== RW) await pair('MFRC1', w.pos[4][0], w.pos[5][0]);
  await pair('MFRC1', w.pos[0][0], w.pos[0][1]);   // RW 1, RH 0
  await db.ref('rooms/MFRC1/games/current').update({ status: 'finished', finishedAt: Date.now() });   // what the host's client may write
  r = await run('finishRoomGame', { roomCode: 'MFRC1' }, RH, 'google.com');
  g = await cur('MFRC1');
  ok(S, r.result && r.result.success && r.result.winnerUid === RW && g.winnerUid === RW && g.winnerName === 'RealWin' && g.winnerScore === 1 && g.pointsAwarded === true, 'host-forced finish: finishRoomGame takes the winner from the memory scoreboard', JSON.stringify(r.result || r.error));
  ok(S, r.result && r.result.pointsAwarded === 0 && r.result.newPoints === null, 'finishRoomGame reports no points awarded', JSON.stringify(r.result));
  ok(S, g.memory && g.memory.scores[RW] === 1 && (await val('memoryDecks/MFRC1')) === null && !g.joined, 'memory kept, deck deleted, joined consumed');
  ok(S, JSON.stringify(await val('users')) === usersBefore && JSON.stringify(await val('leaderboard')) === lbBefore, 'host-forced finish paid nobody (real-account winner, real-account host)');
  r = await flip('MFRC1', RW, w.pos[1][0]);
  ok(S, r.error === 'failed-precondition', 'flips after a forced finish are refused', r.error);
  // forced finish with nobody scored: no winner fields
  await room('MFRC2', RH, [RH, RW], [RH, RW]);
  await start('MFRC2', RH, 6);
  await db.ref('rooms/MFRC2/games/current').update({ status: 'finished', finishedAt: Date.now() });
  r = await run('finishRoomGame', { roomCode: 'MFRC2' }, RH, 'google.com');
  g = await cur('MFRC2');
  ok(S, r.result && r.result.winnerUid === null && !g.winnerUid && g.pointsAwarded === true && (await val('memoryDecks/MFRC2')) === null, 'forced finish before any pair: no winner, room resolved, deck deleted', JSON.stringify(r.result || r.error));
  for (const u of [A, B, C, D, RW, RH]) { try { await admin.auth().deleteUser(u); } catch (e) { /* gone */ } }
}

// ── cleanupEmptyRooms: deck of a dead room goes; a long but active game is NOT killed ──
async function cleanupTests() {
  const S = 'cleanup';
  await db.ref().set(null);
  const now = Date.now(), MIN = 60 * 1000;
  const memGame = (startedAgo, actAgo, status) => ({ type: 'memory', status: status || 'active', hostUid: H, startedAt: now - startedAgo, drawStartedAt: now - startedAgo + 10000,
    memory: { v: 1, sa: now - startedAgo, n: 6, order: [H, A], names: { [H]: 'H', [A]: 'A' }, turn: 0, turnAt: now - actAgo, act: now - actAgo, scores: { [H]: 0, [A]: 0 } } });
  const mk = (code, game, o) => db.ref('rooms/' + code).set(Object.assign({ meta: Object.assign({ host: H, hostName: 'H', createdAt: now - 30 * MIN, mission: 'm', name: code }, (o && o.meta) || {}),
    members: { [H]: { name: 'H', at: now }, [A]: { name: 'A', at: now } }, games: { current: game } }, (o && o.room) || {}));
  const deck = (code, sa) => db.ref('memoryDecks/' + code).set({ sa, deck: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5] });
  await mk('MCLA1', memGame(20 * MIN, 30 * 1000)); await deck('MCLA1', now - 20 * MIN);               // 20 min game, last flip 30 s ago
  await mk('MCLB1', memGame(20 * MIN, 6 * MIN)); await deck('MCLB1', now - 20 * MIN);                 // nobody flipped for 6 min
  await mk('MCLC1', memGame(8 * MIN, 1 * MIN)); await deck('MCLC1', now - 8 * MIN);
  await db.ref('rooms/MCLC1/members').set(null); await db.ref('rooms/MCLC1/meta/emptySince').set(now - 10 * MIN);   // dead (empty) room
  await mk('MCLD1', memGame(8 * MIN, 1 * MIN), { meta: { createdAt: now - 25 * 3600 * 1000 } }); await deck('MCLD1', now - 8 * MIN);   // past the 24 h TTL
  await mk('MCLE1', { type: 'memory', status: 'inviting', hostUid: H, startedAt: now - 6 * MIN });                         // invite never started
  await deck('MCLZ1', now);   // a deck whose room no longer exists at all
  try { await fns.cleanupEmptyRooms.run({}, {}); } catch (e) { console.log('cleanup error', e.message); }
  let g = await cur('MCLA1');
  ok(S, g && g.status === 'active' && (await val('memoryDecks/MCLA1')) !== null, 'a 20-minute memory game with a flip 30 s ago is NOT timed out (memory.act is its clock); deck kept', g && g.status);
  g = await cur('MCLB1');
  ok(S, g && g.status === 'finished' && typeof g.finishedAt === 'number' && (await val('memoryDecks/MCLB1')) === null, 'an active memory game idle (no flip) for 6 min is timed out and its deck deleted', g && g.status);
  ok(S, (await val('rooms/MCLC1')) === null && (await val('memoryDecks/MCLC1')) === null, 'an empty room past its grace period is deleted with its memory deck');
  ok(S, (await val('rooms/MCLD1')) === null && (await val('memoryDecks/MCLD1')) === null, 'a room past the 24 h TTL is deleted with its memory deck');
  ok(S, ((await cur('MCLE1')) || {}).status === 'finished', 'a memory invite stuck for 6 min (no memory node) is timed out from startedAt');
  console.log('INFO | cleanup | a deck whose room is already gone stays until a sweep sees that room: ' + ((await val('memoryDecks/MCLZ1')) === null ? 'deleted' : 'kept (known gap, see report)'));
}

async function main() {
  await db.ref().set(null);
  await startTests();
  await flipTests();
  await skipTests();
  await raceTests();
  await gameTests();
  await cleanupTests();
  await db.ref().set(null);   // leave the emulator namespace clean
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
