// finishBballGame (Hoops) emulator tests: the server REPLAYS the match from cfg + the stored launch inputs with BballCore (the verbatim copy
// in this folder) and writes games/current/bballResult. Hoops is UNRANKED: nothing outside rooms/ may change (no points, no leaderboard, no
// stats), checked byte for byte. Also: guests may finish, too-early calls are refused (server time, end of the buzzer = match clock 123 s),
// tampered / fake inputs and cfg are refused or ignored, non-members are refused, a double finish never rewrites the result, the sweep.
// The callable runs IN-PROCESS (handler.run(data, context)) against the RTDB + Auth emulators, exactly like test-dig-finish-guest.js (the
// Functions emulator's admin proxy has no admin.database.ServerValue). The Auth emulator is needed so that a REAL-account winner exists:
// only such a winner could ever be paid, so it is what proves that nothing is paid.
// EMULATORS ONLY (project demo-bball-fin: a demo- project can never reach a real one). JDK 21 (Android Studio's bundled jbr), e.g.
//   JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" npx firebase emulators:start --only auth,database --project demo-bball-fin
//   node firebase/functions/test-bball-finish.js     (BBALL_FIN_DB / BBALL_FIN_AUTH = 127.0.0.1:<port> for other ports)
// BBALL_FIN_INDEX=<path> points at a modified copy of index.js (mutate-bball-finish.js). All users are synthetic, exist only in the
// emulators, and the namespace + the Auth accounts are wiped at the end.
'use strict';
const DB_HOST = process.env.BBALL_FIN_DB || '127.0.0.1:9000';
if (!/^127\.0\.0\.1:\d+$/.test(DB_HOST)) throw new Error('refusing: not a local emulator');
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
const PROJECT = 'demo-bball-fin';
process.env.GCLOUD_PROJECT = PROJECT;
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: 'https://' + PROJECT + '.firebaseio.com', projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.BBALL_FIN_AUTH || '127.0.0.1:9099';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('refusing: auth is not a local emulator');

const admin = require('firebase-admin');
const sync = require('./sync-bball-core.js');
const B = require('./bball-core.js');
const fns = require(process.env.BBALL_FIN_INDEX || './index.js');
const db = admin.database();   // root: seeding and reading only

let fails = 0, passes = 0;
function ok(section, cond, label, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : ''));
  if (cond) passes++; else fails++;
}
const val = async (p) => (await db.ref(p).once('value')).val();
const ctx = (uid, provider) => uid ? { auth: { uid, token: { firebase: { sign_in_provider: provider || 'anonymous' } } } } : {};
async function fin(code, uid, provider, extra) {
  try { return { result: await fns.finishBballGame.run(Object.assign({ roomCode: code }, extra || {}), ctx(uid, provider)) }; }
  catch (e) { return { error: e.code || e.message, msg: e.message }; }
}
// canonical JSON (sorted keys): "byte for byte" comparison of everything that is not a room
function canon(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}
async function outsideRooms() { const all = (await val('/')) || {}; delete all.rooms; return canon(all); }

// G* guests (anonymous Auth accounts), R* real accounts (email/password), OUT an outsider guest, SPEC a member who did not play
const G1 = 'tbbGuest1', G2 = 'tbbGuest2', R1 = 'tbbReal1', R2 = 'tbbReal2', OUT = 'tbbOutsider', SPEC = 'tbbSpectator';
const ALL = [G1, G2, R1, R2, OUT, SPEC];
async function authUser(uid, real) {
  try { await admin.auth().deleteUser(uid); } catch (e) { /* none yet */ }
  if (real) await admin.auth().createUser({ uid, email: uid.toLowerCase() + '@example.test', password: 'pw-' + uid });
  else await admin.auth().createUser({ uid });
}

// ── honest inputs: per player a launch every 1.0-2.4 s with an upward pull, `at` ~350 ms before its tick (what a real client writes) ──
function genIn(rseed, uids, t0) {
  const r = B.rng32(rseed * 7919 + 13), IN = {}, base = t0 + B.LEAD_MS;
  uids.forEach(uid => {
    const rec = {}; let k = Math.floor(r() * 250), s = 0;
    while (k <= B.MATCH_TICKS && s < 200) {
      let x = Math.round((r() * 2 - 1) * 260), y = Math.round(220 + r() * 260);
      if (x * x + y * y > B.MAXP * B.MAXP) y = Math.floor(Math.sqrt(B.MAXP * B.MAXP - x * x));
      rec[String(s)] = { k, x, y, at: base + k * B.STEP_MS - 350 };
      s++; k += B.MIN_GAP_TICKS + Math.floor(r() * 175);
    }
    IN[uid] = rec;
  });
  return IN;
}
const playersOf = (uids) => uids.map((u, i) => ({ uid: u, idx: i }));
// a seed whose replay has exactly `want` as its only winner (score > 0), for t0 (the effective seed mixes in t0)
function pick(uids, want, t0, seed) {
  for (let rs = 1; rs < 400; rs++) {
    const IN = genIn(rs, uids, t0), res = B.resolveMatch({ seed, t0, n: uids.length, players: playersOf(uids), in: IN, l: {} });
    if (res.winners.length === 1 && res.winners[0] === want) return { IN, res };
  }
  throw new Error('no input seed makes ' + want + ' the sole winner');
}

// a Hoops match in room `code` whose clock reads opts.tNow s (default 125: over), seeded with the admin SDK
async function seedRoom(code, uids, opts) {
  opts = opts || {};
  const now = Date.now(), n = uids.length, seed = opts.seed === undefined ? 4242 : opts.seed;
  const t0 = now - B.LEAD_MS - (opts.tNow === undefined ? 125 : opts.tNow) * 1000;
  const players = {}, joined = {}, members = {};
  uids.forEach((u, i) => { players[u] = { i, name: 'P' + i }; joined[u] = { name: 'P' + i, at: now }; members[u] = { name: 'P' + i, at: now }; });
  (opts.extraMembers || []).forEach(u => { members[u] = { name: 'M', at: now }; });
  (opts.dropMembers || []).forEach(u => { delete members[u]; });
  const p = opts.want ? pick(uids, opts.want, t0, seed) : { IN: genIn(1, uids, t0) };
  const IN = opts.tamper ? opts.tamper(JSON.parse(JSON.stringify(p.IN)), t0) : p.IN;
  const cfg = Object.assign({ seed, t0, n, ver: 2, players }, opts.cfg || {});
  const bball = Object.assign({ cfg, in: IN }, opts.extra || {});
  await db.ref('rooms/' + code).set({
    meta: { host: uids[0], hostName: 'P0', mission: 'test', createdAt: now }, members,
    games: { current: { type: opts.type || 'bball', status: opts.status || 'active', hostUid: uids[0], startedAt: now - 140000, joined } },
    bball
  });
  return { t0, seed, IN: p.IN, local: p.res || B.resolveMatch({ seed, t0, n, players: playersOf(uids), in: p.IN, l: {} }) };
}
const untouched = async (code) => (await val('rooms/' + code + '/games/current/pointsAwarded')) === null &&
  (await val('rooms/' + code + '/games/current/bballResult')) === null && (await val('rooms/' + code + '/bball/cfg')) !== null &&
  (await val('rooms/' + code + '/games/current/status')) === 'active';
const sameStandings = (res, local) => !!res && canon(res.winners) === canon(local.winners) &&
  canon(res.ranking.map(r => [r.uid, r.idx, r.score, r.rank, r.left, r.wonAlone])) === canon(local.ranking.map(r => [r.uid, r.idx, r.score, r.rank, r.left, r.wonAlone]));

async function main() {
  ok('sync', sync.same(), 'firebase/functions/bball-core.js is a verbatim copy of games/bball-core.js (drift check)');
  await db.ref('/').set(null);
  for (const u of [G1, G2, OUT, SPEC]) await authUser(u, false);
  for (const u of [R1, R2]) await authUser(u, true);
  // everything a payout or a stats update could touch, seeded so a write (even a +0) shows: R2 is a real account with a users/ row but NO
  // pts, seasonPts or leaderboard row (a +0 payout would create them); R1 / G1 have full rows; global stats and a per-user stats node
  await db.ref('/').update({
    ['users/' + R1]: { name: R1, pts: 1000, seasonPts: 50, stats: { wins: 3, games: 9 } }, ['leaderboard/' + R1]: { pts: 1000, seasonPts: 50 },
    ['users/' + R2]: { name: R2 },
    ['users/' + G1]: { name: G1, pts: 1000, seasonPts: 50 }, ['leaderboard/' + G1]: { pts: 1000, seasonPts: 50 },
    'stats': { totalUsers: 6, totalPosts: 2 }
  });
  const OUTSIDE0 = await outsideRooms();
  let S, r;

  // ── identity / input ──
  S = 'input';
  await seedRoom('BBF01', [G1, R1]);
  r = await fin('BBF01', null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);
  r = await fin('BB/F1', G1);
  ok(S, r.error === 'invalid-argument', 'malformed room code -> invalid-argument', r.error);
  r = await fin('NOPE9', G1);
  ok(S, r.error === 'not-found', 'non-existent room -> not-found', r.error);
  ok(S, await untouched('BBF01'), 'rejected calls left the match untouched');

  // ── membership ──
  S = 'member';
  await seedRoom('BBF02', [G2, R2]);   // G2 plays in BBF02, not in BBF01
  r = await fin('BBF01', OUT);
  ok(S, r.error === 'permission-denied', 'outsider guest (not a member, not a player) -> permission-denied', r.error);
  r = await fin('BBF01', G2);
  ok(S, r.error === 'permission-denied', 'a player of a DIFFERENT room cannot finish this one', r.error);
  r = await fin('BBF01', R2, 'password');
  ok(S, r.error === 'permission-denied', 'a real account that is not a member -> permission-denied', r.error);
  ok(S, await untouched('BBF01'), 'non-member calls took no lock, wrote no result, left bball/cfg');

  // ── server-time gate: the end of the buzzer (match clock 123 s) ──
  S = 'time';
  await seedRoom('BBF03', [G1, R1], { tNow: 60 });
  r = await fin('BBF03', G1);
  ok(S, r.error === 'failed-precondition' && /not over/.test(r.msg || ''), 'mid-match (clock 60 s) -> failed-precondition "not over yet"', r.error + ' ' + r.msg);
  await seedRoom('BBF04', [G1, R1], { tNow: 122 });
  r = await fin('BBF04', G1);
  ok(S, r.error === 'failed-precondition' && /not over/.test(r.msg || ''), 'during the buzzer (clock 122 s: after 0:00, before the last tick) -> refused', r.error + ' ' + r.msg);
  r = await fin('BBF04', G1, 'anonymous', { now: 9e15, t0: 0, endAt: 0, tick: 99999 });
  ok(S, r.error === 'failed-precondition', 'forged client times in the payload change nothing', r.error);
  ok(S, await untouched('BBF03') && await untouched('BBF04'), 'too-early calls took no lock, wrote no result');

  // ── cfg tampering: a cfg not built by this version / out of range is never judged ──
  S = 'cfg';
  for (const [label, over] of [['ver 1 (old clients)', { ver: 1 }], ["ver '2' (string)", { ver: '2' }], ['n 5', { n: 5 }], ['n 1', { n: 1 }], ['seed not a number', { seed: 'x' }], ['no players', { players: null }]]) {
    await seedRoom('BBFC1', [G1, R1], { cfg: over });
    r = await fin('BBFC1', G1);
    ok(S, r.error === 'failed-precondition' && await untouched('BBFC1'), 'cfg ' + label + ': refused, nothing written', r.error);
    ok(S, fns.bballSweepAction((await val('rooms/BBFC1')), Date.now()) === null, 'cfg ' + label + ': the sweep ignores it');
  }
  await seedRoom('BBFC2', [G1, R1], { type: 'dig' });
  r = await fin('BBFC2', G1);
  ok(S, r.error === 'failed-precondition', "games/current type 'dig' -> refused (not a Hoops game)", r.error);
  await seedRoom('BBFC2', [G1, R1], { status: 'cancelled' });
  r = await fin('BBFC2', G1);
  ok(S, r.error === 'failed-precondition', "status 'cancelled' -> refused", r.error);

  // ── a guest finishes: the replay is the official result; nothing is paid ──
  S = 'guest';
  let m = await seedRoom('BBF10', [G1, R1, G2], { want: R1 });   // the real account R1 wins: the one uid that COULD be paid
  ok(S, m.local.ranking[0].score > 0, 'fixture: the winner scored (' + m.local.ranking.map(x => x.score).join('/') + ')');
  r = await fin('BBF10', G1);
  const g10 = (await val('rooms/BBF10/games/current')) || {};
  ok(S, r.result && r.result.success && !r.result.alreadyFinished && r.result.bballResult, 'an anonymous player finishes the over match (clock 125 s)', r.error);
  ok(S, sameStandings(g10.bballResult, m.local), 'bballResult = BballCore.resolveMatch replay of the stored inputs (ranking, scores, winners)',
    g10.bballResult && g10.bballResult.ranking.map(x => x.uid.slice(-5) + ':' + x.score).join(' '));
  ok(S, g10.bballResult && g10.bballResult.points === 0 && g10.bballResult.unranked === true && !g10.bballResult.paid && !g10.bballResult.unpayable && g10.bballResult.seed === m.seed && g10.bballResult.t0 === m.t0,
    'result: points 0, unranked, no paid / unpayable, seed + t0 recorded');
  ok(S, g10.status === 'finished' && g10.pointsAwarded === true && !g10.joined && !g10.winnerUid && !(await val('rooms/BBF10/bball')), 'games/current finished (lock set, joined cleared), bball/ wiped');
  ok(S, r.result && Object.keys(r.result.paid || {}).length === 0, 'the call reports nobody paid');
  ok(S, (await outsideRooms()) === OUTSIDE0, 'points / leaderboard / stats / every non-room path byte-for-byte unchanged after the finish');
  // a spectator member and a player whose member record is gone may finish too; a real account winning with NO pts row gets no row
  await seedRoom('BBF11', [G2, R2], { want: R2, extraMembers: [SPEC] });
  r = await fin('BBF11', SPEC);
  ok(S, r.result && r.result.success && r.result.bballResult && r.result.bballResult.winners[0] === R2, 'a guest room member who did not play can finish', r.error);
  ok(S, (await val('users/' + R2 + '/pts')) === null && (await val('leaderboard/' + R2)) === null && (await outsideRooms()) === OUTSIDE0,
    'real winner without a pts row: no pts, no leaderboard row created, nothing outside rooms changed');
  await seedRoom('BBF12', [G1, G2], { dropMembers: [G1] });
  r = await fin('BBF12', G1);
  ok(S, r.result && r.result.success && r.result.bballResult, 'a guest match player whose room member record is gone can finish', r.error);

  // ── tampered / fake inputs: ignored by the replay (own-records acceptance), counted in the audit; forged extras change nothing ──
  S = 'tamper';
  m = await seedRoom('BBF20', [G1, R1], { want: R1, extra: { scores: { [G1]: 9999 }, fh: { [G1]: 'deadbeef' } }, tamper: (IN, t0) => {
    const base = t0 + B.LEAD_MS, first = IN[G1]['0'];
    IN[G1]['900'] = { k: B.MATCH_TICKS + 1, x: 0, y: 400, at: base + (B.MATCH_TICKS + 1) * 8 - 350 };   // after the last launch tick
    IN[G1]['901'] = { k: 7000, x: 480, y: 480, at: base + 7000 * 8 - 350 };                             // pull outside the circle
    IN[G1]['902'] = { k: 7100, x: 0, y: -300, at: base + 7100 * 8 - 350 };                              // downward pull
    IN[G1]['903'] = { k: 7200, x: 0, y: 300, at: base + 7200 * 8 - 60000 };                             // `at` a minute off its tick
    IN[G1]['904'] = { k: first.k + 1, x: 0, y: 300, at: first.at + 8 };                                // inside the 1 s gap
    IN[G1].abc = { k: 7300, x: 0, y: 300, at: base + 7300 * 8 - 350 };                                  // bad id
    IN[G1]['905'] = { k: '7400', x: 0, y: 300, at: base + 7400 * 8 - 350 };                             // malformed (k text)
    IN[G1]['906'] = { k: 7500.5, x: 0, y: 300, at: base + 7500 * 8 - 350 };                             // malformed (k not an integer)
    IN[OUT] = { 0: { k: 1000, x: 0, y: 450, at: base + 1000 * 8 - 350 } };                               // a non-player's launches
    return IN;
  } });
  r = await fin('BBF20', R1, 'password');
  const g20 = (await val('rooms/BBF20/games/current/bballResult')) || {};
  ok(S, sameStandings(g20, m.local), 'result = the replay of the HONEST inputs only: the forged records had no effect', (g20.ranking || []).map(x => x.uid.slice(-5) + ':' + x.score).join(' '));
  const rej = ((g20.ranking || []).find(x => x.uid === G1) || {}).rejected || {};
  ok(S, rej.time === 1 && rej.pull === 2 && rej['at-slack'] === 1 && rej.gap === 1 && rej['bad-id'] === 1 && rej.malformed === 2, 'the tampering player\'s row audits each refused record by reason', JSON.stringify(rej));
  ok(S, g20.outsiderEvents && g20.outsiderEvents[OUT] === 1, 'a non-player\'s launch is ignored and audited as an outsider event', JSON.stringify(g20.outsiderEvents));
  ok(S, (g20.ranking || []).every(x => x.score < 9999) && !('scores' in g20), 'a forged bball/scores node is never read');
  ok(S, (await outsideRooms()) === OUTSIDE0, 'nothing outside rooms changed');
  // forged payload fields: the result is never taken from the caller
  m = await seedRoom('BBF21', [G1, R1], { want: R1 });
  r = await fin('BBF21', G1, 'anonymous', { bballResult: { winners: [G1], ranking: [] }, winners: [G1], scores: { [G1]: 999 } });
  ok(S, r.result && sameStandings(r.result.bballResult, m.local) && r.result.bballResult.winners[0] === R1, 'a forged result / winners / scores in the call payload is ignored', r.error);

  // ── double finish: concurrent and repeated calls, one replay, the result never rewritten ──
  S = 'double';
  m = await seedRoom('BBF30', [G1, R1, G2], { want: R1 });
  const rs = await Promise.all([G1, G2, R1, G1, G2, R1].map(u => fin('BBF30', u, u === R1 ? 'password' : 'anonymous')));
  ok(S, rs.every(x => x.result && x.result.success), '6 concurrent calls all succeed', rs.map(x => x.error || (x.result.alreadyFinished ? 'again' : 'did')).join(','));
  ok(S, rs.filter(x => x.result && !x.result.alreadyFinished).length === 1, 'exactly one call did the replay and the write');
  const first = await val('rooms/BBF30/games/current/bballResult');
  // a caller that lost the lock race while the winner was still writing gets bballResult null ("ask again": the client retries in 4 s),
  // never a different result
  ok(S, sameStandings(first, m.local) && rs.every(x => x.result && (x.result.bballResult === null || canon(x.result.bballResult) === canon(first))) &&
    rs.some(x => x.result && x.result.bballResult !== null), 'every concurrent caller got the stored result or null (retry), never a different one',
    rs.map(x => x.result && (x.result.bballResult === null ? 'null' : 'same')).join(','));
  await new Promise(res => setTimeout(res, 30));   // so a rewrite would carry a different server timestamp
  r = await fin('BBF30', G2);
  const again = await val('rooms/BBF30/games/current/bballResult');
  ok(S, r.result && r.result.alreadyFinished && canon(r.result.bballResult) === canon(first), 'a later call returns the same result (early return)', r.error || JSON.stringify(r.result).slice(0, 80));
  ok(S, canon(again) === canon(first), 'the stored bballResult is byte-for-byte unchanged (at included) after the later call');
  // host clears bballResult + pointsAwarded and re-opens status (the rules allow it): the consumed match is never judged again
  await db.ref('rooms/BBF30/games/current').update({ pointsAwarded: null, bballResult: null, status: 'active' });
  r = await fin('BBF30', G1);
  ok(S, r.error === 'failed-precondition' && (await val('rooms/BBF30/games/current/bballResult')) === null, 'after the host clears the result, a new call does not rewrite it (bball/ was consumed)', r.error || 'ok');
  ok(S, (await outsideRooms()) === OUTSIDE0, 'nothing outside rooms changed by any of these calls');

  // ── sweep: the 5-minute cleanup finishes a Hoops match nobody finished, once, paying nobody ──
  S = 'sweep';
  await seedRoom('BBF40', [G1, R1], { tNow: 100 });
  ok(S, fns.bballSweepAction(await val('rooms/BBF40'), Date.now()) === null, 'the sweep leaves a running match (clock 100 s) alone');
  m = await seedRoom('BBF41', [G2, R1], { tNow: 200, want: R1 });
  const v41 = { BBF41: await val('rooms/BBF41') };
  ok(S, fns.bballSweepAction(v41.BBF41, Date.now()) === 'finish', 'the sweep picks up an unfinished match after the end');
  const sw = await Promise.all([fns.sweepBballGames(v41, Date.now()), fns.sweepBballGames(v41, Date.now()), fin('BBF41', G2)]);
  const g41 = await val('rooms/BBF41/games/current');
  ok(S, g41.status === 'finished' && sameStandings(g41.bballResult, m.local) && sw[0] + sw[1] + (sw[2].result && !sw[2].result.alreadyFinished ? 1 : 0) === 1, 'sweep + sweep + a call racing: finished exactly once, the replay result', String(sw[0]) + '/' + sw[1]);
  ok(S, fns.bballSweepAction(await val('rooms/BBF41'), Date.now()) === null, 'a finished match is not picked up again');
  ok(S, (await outsideRooms()) === OUTSIDE0, 'nothing outside rooms changed by the sweep');
  // the real schedule: cleanupEmptyRooms (run in-process) finishes a stuck Hoops match through ROOM_MATCH_GAMES
  m = await seedRoom('BBF42', [G1, R1], { tNow: 200, want: R1 });
  try { await fns.cleanupEmptyRooms.run({}, {}); } catch (e) { console.log('cleanup error', e.message); }
  const g42 = await val('rooms/BBF42/games/current');
  ok(S, g42 && g42.status === 'finished' && sameStandings(g42.bballResult, m.local) && !(await val('rooms/BBF42/bball')), 'cleanupEmptyRooms finishes a stuck Hoops match with the replay result');
  ok(S, (await outsideRooms()) === OUTSIDE0, 'nothing outside rooms changed by cleanupEmptyRooms either');

  // ── early end: every seated player has a leave record -> finished before the clock ends, endedEarly, still unranked ──
  S = 'early';
  const leaveAt = (mm, sec) => ({ at: Math.round(mm.t0 + B.LEAD_MS + sec * 1000) });
  m = await seedRoom('BBF50', [G1, R1], { tNow: 70 });
  await db.ref('rooms/BBF50/bball/l').set({ [G1]: leaveAt(m, 30) });
  r = await fin('BBF50', G1);
  ok(S, r.error === 'failed-precondition' && /not over/.test(r.msg || '') && await untouched('BBF50'), "one player still in -> 'not over yet', untouched", r.error + ' ' + r.msg);
  ok(S, fns.bballSweepAction(await val('rooms/BBF50'), Date.now()) === null, 'sweep: one player still in -> no action');
  await db.ref('rooms/BBF50/bball/l/' + R1).set(leaveAt(m, 65));
  ok(S, fns.bballSweepAction(await val('rooms/BBF50'), Date.now()) === 'finish', "sweep: everyone left -> 'finish'");
  r = await fin('BBF50', R1, 'password');
  const g50 = (await val('rooms/BBF50/games/current')) || {};
  ok(S, r.result && r.result.success && !r.result.alreadyFinished && g50.status === 'finished' && g50.bballResult && g50.bballResult.endedEarly === true &&
    g50.bballResult.points === 0 && g50.bballResult.unranked === true && !(await val('rooms/BBF50/bball')), 'everyone left at 1:05 -> finished at once: endedEarly, points 0, unranked, bball/ cleared', r.error || r.msg);
  ok(S, (await outsideRooms()) === OUTSIDE0, 'nothing outside rooms changed by the early end');
  m = await seedRoom('BBF51', [G1, G2], { tNow: 12 });
  await db.ref('rooms/BBF51/bball/l').set({ [G1]: leaveAt(m, 5), [G2]: leaveAt(m, 8) });
  const sw51 = await fns.sweepBballGames({ BBF51: await val('rooms/BBF51') }, Date.now());
  const g51 = (await val('rooms/BBF51/games/current')) || {};
  ok(S, sw51 === 1 && g51.status === 'finished' && g51.bballResult && g51.bballResult.endedEarly === true && g51.bballResult.points === 0, 'the sweep ends an all-left match at 0:12 early', String(sw51));
  ok(S, (await outsideRooms()) === OUTSIDE0, 'nothing outside rooms changed by the early sweep');

  // ── final explicit check over the whole run ──
  S = 'unranked';
  ok(S, (await outsideRooms()) === OUTSIDE0, 'END: users/ (pts, seasonPts, stats), leaderboard/, stats/ and every other non-room path byte-for-byte identical to the start');
  ok(S, (await val('users/' + R1 + '/pts')) === 1000 && (await val('leaderboard/' + R1 + '/pts')) === 1000 && (await val('users/' + R1 + '/stats/wins')) === 3, 'R1 (real account, won 5 matches) still has pts 1000, leaderboard 1000, wins 3');

  // clean up: nothing left behind, even in the emulators
  await db.ref('/').set(null);
  for (const u of ALL) { try { await admin.auth().deleteUser(u); } catch (e) { /* gone */ } }
  console.log(fails ? 'FAILED ' + fails + ' (' + passes + ' passed)' : 'ALL PASS (' + passes + ')');
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
