// finishDigGame for GUEST (anonymous) callers: the app is guest-only, so every player's finish call comes from an anonymous uid.
// Guests may FINISH a match (the official result shows ~1.5 s after the end) but never EARN points: payouts go only to real
// (non-anonymous) Auth accounts, whoever calls. Also covers: outsider / foreign-room callers refused, the server-time gate,
// concurrent + repeated calls paying once, a real-account winner still paid exactly as before.
// The callable runs IN-PROCESS (handler.run(data, context)) against the RTDB + Auth emulators (same harness as test-guest-safety.js).
// EMULATORS ONLY (project demo-dig-guest: a demo- project can never reach a real one). JDK 21 (Android Studio's bundled jbr), e.g.
//   firebase emulators:start --only auth,database --project demo-dig-guest
//   DIG_GUEST_DB=127.0.0.1:<db port> DIG_GUEST_AUTH=127.0.0.1:<auth port> node firebase/functions/test-dig-finish-guest.js
// DIG_GUEST_INDEX=<path> points at a modified copy of index.js for mutation runs.
// All users are synthetic, exist only in the emulators, and the namespace + the Auth accounts are wiped at the end.
'use strict';
const DB_HOST = process.env.DIG_GUEST_DB || '127.0.0.1:9000';
if (!/^127\.0\.0\.1:\d+$/.test(DB_HOST)) throw new Error('refusing: not a local emulator');
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
const PROJECT = 'demo-dig-guest';
process.env.GCLOUD_PROJECT = PROJECT;
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: 'https://' + PROJECT + '.firebaseio.com', projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.DIG_GUEST_AUTH || '127.0.0.1:9099';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('refusing: auth is not a local emulator');

const admin = require('firebase-admin');
const D = require('./dig-core.js');
const fns = require(process.env.DIG_GUEST_INDEX || './index.js');
const db = admin.database();   // root: seeding and reading only

let fails = 0, passes = 0;
function ok(section, cond, label, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : ''));
  if (cond) passes++; else fails++;
}
const val = async (p) => (await db.ref(p).once('value')).val();
const ctx = (uid, provider) => uid ? { auth: { uid, token: { firebase: { sign_in_provider: provider || 'anonymous' } } } } : {};
async function fin(code, uid, provider, extra) {
  try { return { result: await fns.finishDigGame.run(Object.assign({ roomCode: code }, extra || {}), ctx(uid, provider)) }; }
  catch (e) { return { error: e.code || e.message, msg: e.message }; }
}
const pts = async (uid) => ((await val('users/' + uid + '/pts')) || 0);
const lb = async (uid) => ((await val('leaderboard/' + uid + '/pts')) || 0);

const G1 = 'tdgGuest1', G2 = 'tdgGuest2', G3 = 'tdgGuest3', SPEC = 'tdgSpectator', OUT = 'tdgOutsider', R1 = 'tdgReal1', R2 = 'tdgReal2';
const ALL = [G1, G2, G3, SPEC, OUT, R1, R2];
async function authUser(uid, real) {
  try { await admin.auth().deleteUser(uid); } catch (e) { /* none yet */ }
  if (real) await admin.auth().createUser({ uid, email: uid.toLowerCase() + '@example.test', password: 'pw-' + uid });
  else await admin.auth().createUser({ uid });   // anonymous-style account: no linked provider
}

const SEED = 4242, W = D.genWorld(SEED);
const gems = W.items.filter(it => it.type === 'gem' && !it.pop && it.y > 1000 && it.y < 4000);
// claims giving each uid in `scoresBy` that many gem points (distinct base gems at their positions, early in the match)
function claimsFor(scoresBy, at) {
  const c = {}; let g = 0, t = 20;
  Object.keys(scoresBy).forEach(uid => { for (let k = 0; k < scoresBy[uid]; k++) { const it = gems[g++]; c[it.id] = { [uid]: { i: it.id, at: at(t), x: it.x, y: it.y } }; t += 0.3; } });
  return c;
}
// a dig match in room `code` whose clock reads opts.tNow s (default 190: over), seeded with the admin SDK
async function seedRoom(code, players, scoresBy, opts) {
  opts = opts || {};
  const now = Date.now(), n = players.length;
  const t0 = now - D.LEAD_MS - (opts.tNow === undefined ? 190 : opts.tNow) * 1000;
  const at = (t) => Math.round(t0 + D.LEAD_MS + t * 1000);
  const cfgPlayers = {}, joined = {}, members = {}, p = {}, h = {}, good = D.matchHash(W, SEED, n);
  players.forEach((u, i) => { cfgPlayers[u] = { i, name: 'P' + i }; joined[u] = { name: 'P' + i, at: now }; members[u] = { name: 'P' + i, at: now };
    p[u] = { x: 100, y: 9000, fx: 0, fy: 1, f: 0, at: at(opts.poseT === undefined ? 179 : opts.poseT) }; h[u] = good; });
  Object.assign(cfgPlayers, opts.cfgExtra || {});
  (opts.extraMembers || []).forEach(u => { members[u] = { name: 'M', at: now }; });
  (opts.dropMembers || []).forEach(u => { delete members[u]; });
  // opts.leaves: uid -> match clock (s) of its explicit leave record
  const l = {}; Object.keys(opts.leaves || {}).forEach(u => { l[u] = { at: at(opts.leaves[u]), won: false }; });
  await db.ref('rooms/' + code).set({
    meta: { host: players[0], hostName: 'P0', mission: 'test', createdAt: now },
    members,
    games: { current: Object.assign({ type: 'dig', status: 'active', hostUid: players[0], startedAt: now - 200000, maxPlayers: 8, joined }, opts.game || {}) },
    dig: { cfg: { seed: SEED, t0, n, ver: 2, players: cfgPlayers }, p, h, c: claimsFor(scoresBy, at), l }
  });
}
const untouched = async (code) => (await val('rooms/' + code + '/games/current/pointsAwarded')) === null &&
  (await val('rooms/' + code + '/games/current/digResult')) === null && (await val('rooms/' + code + '/dig/cfg')) !== null &&
  (await val('rooms/' + code + '/games/current/status')) === 'active';

async function main() {
  await db.ref('/').set(null);
  for (const u of [G1, G2, G3, SPEC, OUT]) await authUser(u, false);
  for (const u of [R1, R2]) await authUser(u, true);
  // every synthetic uid gets a users/ + leaderboard row (a guest's row could exist from an older build): payouts must still skip guests
  for (const u of ALL) { await db.ref('users/' + u).set({ name: u, pts: 1000, seasonPts: 50 }); await db.ref('leaderboard/' + u).set({ pts: 1000, seasonPts: 50 }); }
  let S, r;

  // ── input / identity ──
  S = 'input';
  await seedRoom('DGG1', [G1, G2], { [G1]: 2 });
  r = await fin('DGG1', null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);
  r = await fin('DG/G1', G1);
  ok(S, r.error === 'invalid-argument', 'malformed room code -> invalid-argument', r.error);
  r = await fin('NOPE9', G1);
  ok(S, r.error === 'not-found', 'non-existent room -> not-found', r.error);
  ok(S, await untouched('DGG1'), 'rejected calls left the match untouched');

  // ── membership: an outsider guest (and a member of ANOTHER room) is refused; nothing changes ──
  S = 'member';
  await seedRoom('DGG2', [G3, R2], { [G3]: 1 });   // G3 plays in DGG2, not in DGG1
  r = await fin('DGG1', OUT);
  ok(S, r.error === 'permission-denied', 'outsider guest (not a member, not a player) -> permission-denied', r.error);
  r = await fin('DGG1', G3);
  ok(S, r.error === 'permission-denied', 'a guest who is a member/player of a DIFFERENT room cannot finish this one', r.error);
  ok(S, await untouched('DGG1'), 'outsider calls took no lock, wrote no result, left dig/cfg');

  // ── the server-time gate: a guest player calling before match t = 181.5 s is refused; client-sent times are ignored ──
  S = 'time';
  await seedRoom('DGG3', [G1, G2], { [G1]: 2 }, { tNow: 180.5 });
  r = await fin('DGG3', G1);
  ok(S, r.error === 'failed-precondition' && /not over/.test(r.msg || ''), "too early -> failed-precondition 'not over yet' (the client retries this)", r.error + ' ' + r.msg);
  r = await fin('DGG3', G1, 'anonymous', { now: 9e15, t0: 0, endAt: 0, t: 999 });
  ok(S, r.error === 'failed-precondition', 'forged client times in the payload change nothing', r.error);
  ok(S, await untouched('DGG3'), 'too-early calls took no lock, wrote no result');

  // ── a guest player finishes an over match: the official result is written; the guest winner is NOT paid ──
  S = 'guest';
  const before = await Promise.all([G1, G2].map(pts)), lbBefore = await lb(G1);
  r = await fin('DGG1', G1);
  const g1 = (await val('rooms/DGG1/games/current')) || {};
  ok(S, r.result && r.result.success && !r.result.alreadyFinished && r.result.digResult && r.result.digResult.winners[0] === G1,
    'an anonymous player finishes the over match and gets the official result', r.error || JSON.stringify(r.result && r.result.digResult && r.result.digResult.winners));
  ok(S, g1.status === 'finished' && g1.pointsAwarded === true && g1.digResult && !(await val('rooms/DGG1/dig')), 'games/current finished with digResult, dig/ cleared');
  ok(S, (await pts(G1)) === before[0] && (await pts(G2)) === before[1] && (await lb(G1)) === lbBefore && !(g1.digResult && g1.digResult.paid) && r.result && Object.keys(r.result.paid || {}).length === 0,
    'the anonymous winner is NOT paid (pts, leaderboard, digResult.paid all unchanged/empty)');
  r = await fin('DGG1', G2);
  ok(S, r.result && r.result.alreadyFinished && JSON.stringify(r.result.digResult) === JSON.stringify(g1.digResult), 'a second guest call returns the same result (early return)');

  // a room member who is not in the match (a spectator) and a player who already left the room may both finish
  await seedRoom('DGG4', [G1, G2], { [G2]: 1 }, { extraMembers: [SPEC] });
  r = await fin('DGG4', SPEC);
  ok(S, r.result && r.result.success && r.result.digResult, 'a guest room member who did not play (spectator) can finish', r.error);
  await seedRoom('DGG5', [G1, G2], { [G2]: 1 }, { dropMembers: [G1] });
  r = await fin('DGG5', G1);
  ok(S, r.result && r.result.success && r.result.digResult, 'a guest match player whose room member record is gone can finish', r.error);

  // ── payout: a guest caller finishing a match a REAL account won -> the real account is paid exactly 100, once ──
  S = 'payout';
  await seedRoom('DGG6', [G1, R1, G2], { [G1]: 3, [R1]: 3, [G2]: 1 });   // guest G1 and real R1 tie
  const b6 = await Promise.all([G1, R1, G2].map(pts)), lbR1 = await lb(R1);
  const rs = await Promise.all([G1, G2, G1, G2, R1, R1].map(u => fin('DGG6', u, u === R1 ? 'password' : 'anonymous')));
  const a6 = await Promise.all([G1, R1, G2].map(pts));
  const res6 = (await val('rooms/DGG6/games/current/digResult')) || {};
  ok(S, rs.every(x => x.result && x.result.success), '6 concurrent calls (guests and the real winner) all succeed', rs.map(x => x.error || (x.result.alreadyFinished ? 'again' : 'did')).join(','));
  ok(S, rs.filter(x => x.result && !x.result.alreadyFinished).length === 1, 'exactly one call did the work');
  ok(S, (res6.winners || []).sort().join(',') === [G1, R1].sort().join(','), 'guest and real account tie and both win', JSON.stringify(res6.winners));
  ok(S, a6[1] - b6[1] === 100 && (await lb(R1)) - lbR1 === 100 && res6.paid && res6.paid[R1] === 100, 'the real-account winner is paid exactly 100 once (pts + leaderboard)', a6.map((v, i) => v - b6[i]).join('/'));
  ok(S, a6[0] === b6[0] && a6[2] === b6[2] && !(res6.paid && res6.paid[G1]), 'the guest co-winner and the guest loser get nothing');
  r = await fin('DGG6', G2);
  ok(S, r.result && r.result.alreadyFinished && (await pts(R1)) === a6[1], 'a later call pays nothing more');
  // host clears pointsAwarded + digResult and re-opens: the consumed match never pays again
  await db.ref('rooms/DGG6/games/current').update({ pointsAwarded: null, digResult: null, status: 'active' });
  r = await fin('DGG6', G1);
  ok(S, (await pts(R1)) === a6[1], 'replay after the host clears the lock pays nothing (dig/ consumed)', r.error || 'ok');
  // a real-account caller, real winner alone: unchanged behaviour
  await seedRoom('DGG7', [R1, R2], { [R2]: 2 });
  const b7 = await pts(R2);
  r = await fin('DGG7', R1, 'password');
  ok(S, r.result && r.result.paid && r.result.paid[R2] === 100 && (await pts(R2)) - b7 === 100, 'real-account caller, real winner: paid 100 as before', r.error);

  // ── a guest who wins ALONE with a users/ record is never paid, whoever calls ──
  await seedRoom('DGG8', [G2, R2], { [G2]: 4 });
  const b8 = await pts(G2), lb8 = await lb(G2);
  r = await fin('DGG8', R2, 'password');
  ok(S, r.result && r.result.digResult && r.result.digResult.winners[0] === G2 && (await pts(G2)) === b8 && (await lb(G2)) === lb8 && Object.keys(r.result.paid || {}).length === 0,
    'a guest sole winner is not paid even when a real account calls', r.error);

  // ── early end: every judged player has an explicit leave record -> the match is final before the clock ends ──
  S = 'early';
  // one player still in (no leave record): refused exactly like any too-early call
  await seedRoom('DGE1', [R1, R2], {}, { tNow: 70, poseT: 69, leaves: { [R1]: 50 } });
  r = await fin('DGE1', R1, 'password');
  ok(S, r.error === 'failed-precondition' && /not over/.test(r.msg || ''), "one player still in -> 'not over yet'", r.error + ' ' + r.msg);
  ok(S, await untouched('DGE1'), 'no lock, no result, dig/cfg kept');
  ok(S, fns.digSweepAction(await val('rooms/DGE1'), Date.now()) === null, 'sweep: one player still in -> no action');
  // everyone left, the last leave < 60 s after 0:00: finished at once, endedEarly, points 0, the alone-winner (a real account) NOT paid
  await seedRoom('DGE2', [R1, R2], {}, { tNow: 30, poseT: 9, leaves: { [R1]: 10, [R2]: 20 } });
  const bE2 = await Promise.all([R1, R2].map(pts)), lbE2 = await lb(R2);
  r = await fin('DGE2', R1, 'password');
  const gE2 = (await val('rooms/DGE2/games/current')) || {}, rE2 = gE2.digResult || {};
  ok(S, r.result && r.result.success && !r.result.alreadyFinished && gE2.status === 'finished' && !(await val('rooms/DGE2/dig')), 'all left at 0:20 -> finished at once, dig/ cleared', r.error || r.msg);
  ok(S, rE2.endedEarly === true && rE2.points === 0 && JSON.stringify(rE2.winners) === JSON.stringify([R2]), 'result: endedEarly, points 0, winner = the one who left alone', JSON.stringify({ e: rE2.endedEarly, p: rE2.points, w: rE2.winners }));
  ok(S, (await pts(R1)) === bE2[0] && (await pts(R2)) === bE2[1] && (await lb(R2)) === lbE2 && !rE2.paid && !rE2.unpayable && Object.keys(r.result.paid || {}).length === 0,
    'nobody paid (pts, leaderboard, paid, unpayable)');
  // everyone left, the last leave >= 60 s after 0:00: finished at once and the real alone-winner IS paid 100, once
  await seedRoom('DGE3', [R1, R2], { [R1]: 2 }, { tNow: 70, poseT: 49, leaves: { [R1]: 50, [R2]: 65 } });
  const bE3 = await Promise.all([R1, R2].map(pts));
  const rsE3 = await Promise.all([R1, R2, R1].map(u => fin('DGE3', u, 'password')));
  const rE3 = (await val('rooms/DGE3/games/current/digResult')) || {};
  ok(S, rsE3.every(x => x.result && x.result.success) && rsE3.filter(x => !x.result.alreadyFinished).length === 1, '3 concurrent early calls: one does the work', rsE3.map(x => x.error || (x.result.alreadyFinished ? 'again' : 'did')).join(','));
  ok(S, rE3.endedEarly === true && rE3.points === 100 && JSON.stringify(rE3.winners) === JSON.stringify([R2]) && rE3.paid && rE3.paid[R2] === 100, 'last leave at 1:05 -> endedEarly, points 100, alone-winner paid', JSON.stringify({ e: rE3.endedEarly, p: rE3.points, w: rE3.winners, paid: rE3.paid }));
  ok(S, (await pts(R2)) - bE3[1] === 100 && (await pts(R1)) === bE3[0], 'exactly +100 to the winner, 0 to the other leaver');
  // the boundary: last leave at 59.5 s pays nobody
  await seedRoom('DGE4', [R1, R2], {}, { tNow: 65, poseT: 30, leaves: { [R1]: 40, [R2]: 59.5 } });
  const bE4 = await pts(R2);
  r = await fin('DGE4', R2, 'password');
  ok(S, r.result && r.result.digResult && r.result.digResult.points === 0 && (await pts(R2)) === bE4, 'last leave at 0:59.5 -> points 0, not paid', r.error);
  // a cfg entry that is not a judged seat (index out of range) needs no leave record: it can never score anyway
  await seedRoom('DGE5', [G1, G2], {}, { tNow: 70, poseT: 49, leaves: { [G1]: 50, [G2]: 62 }, cfgExtra: { [G3]: { i: 9, name: 'X' } } });
  r = await fin('DGE5', G1);
  ok(S, r.result && r.result.digResult && r.result.digResult.endedEarly === true && !r.result.digResult.ranking.some(x => x.uid === G3), 'an out-of-range cfg seat does not block the early end and is not ranked', r.error);
  // the sweep finishes an all-left match before the clock ends; a held lock is NOT recovered before end + 2 min
  await seedRoom('DGE6', [R1, R2], {}, { tNow: 70, poseT: 49, leaves: { [R1]: 50, [R2]: 61 } });
  ok(S, fns.digSweepAction(await val('rooms/DGE6'), Date.now()) === 'finish', "sweep: everyone left -> 'finish'");
  const bE6 = await pts(R2);
  const nE6 = await fns.sweepDigGames({ DGE6: await val('rooms/DGE6') }, Date.now());
  const rE6 = (await val('rooms/DGE6/games/current/digResult')) || {};
  ok(S, nE6 === 1 && rE6.endedEarly === true && (await pts(R2)) - bE6 === 100, 'sweepDigGames finished it early and paid the alone-winner once', nE6 + ' ' + JSON.stringify(rE6.paid));
  await seedRoom('DGE7', [R1, R2], {}, { tNow: 30, poseT: 9, leaves: { [R1]: 10, [R2]: 20 }, game: { pointsAwarded: true } });
  ok(S, fns.digSweepAction(await val('rooms/DGE7'), Date.now()) === null, 'sweep: early, lock held (finish in flight) -> no action yet');

  // clean up: nothing left behind, even in the emulators
  await db.ref('/').set(null);
  for (const u of ALL) { try { await admin.auth().deleteUser(u); } catch (e) { /* gone */ } }
  console.log(fails ? 'FAILED ' + fails + ' (' + passes + ' passed)' : 'ALL PASS (' + passes + ')');
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
