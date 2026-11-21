// Emulator tests for finishDigGame (callable, through the Functions emulator) and the dig sweep, plus an end-to-end match:
// synthetic players write poses / claims / pops / hashes / leaves through the REAL rules, then the function judges and pays.
// EMULATORS ONLY (project demo-dig-fn: a demo- project can never reach a real one). Synthetic users exist only inside the
// emulators. Start them first (JDK 21: Android Studio's bundled jbr; the system Java 17 cannot run the database emulator):
//   JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" npx firebase emulators:start --only auth,database,functions --project demo-dig-fn
// The auth emulator is required: payouts go only to real (non-anonymous) Auth accounts, so every synthetic player also gets
// an emulator-only Auth account (DIG_FN_AUTH=<host:port> overrides the default 127.0.0.1:9099).
//   node firebase/functions/sync-dig-core.js --check && node firebase/functions/test-dig-finish.js
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
process.env.GCLOUD_PROJECT = 'demo-dig-fn';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.DIG_FN_AUTH || '127.0.0.1:9099';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('refusing: auth is not a local emulator');
const PROJECT = 'demo-dig-fn', NS = 'demo-dig-fn';   // the Functions emulator's admin SDK uses this namespace for a demo project
const DB_URL = 'https://' + NS + '.firebaseio.com';
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: DB_URL, projectId: PROJECT });
const EMU_DB = 'http://127.0.0.1:9000', EMU_FN = 'http://127.0.0.1:5001/' + PROJECT + '/us-central1/finishDigGame';
for (const u of [EMU_DB, EMU_FN]) if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(u + '/')) throw new Error('refusing: not a local emulator');

const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');
const sync = require('./sync-dig-core.js');
const D = require('./dig-core.js');
const fns = require('./index.js');                       // in-process copy: only for sweepDigGames (a pubsub schedule cannot be fired here)
const db = admin.database();
const TS = admin.database.ServerValue.TIMESTAMP;
const RULES_FILE = path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');

let fails = 0, passes = 0;
const table = [];
function ok(section, cond, label, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : ''));
  table.push({ section, ok: !!cond }); if (cond) passes++; else fails++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── synthetic callers and the callable over HTTP ──
// The Functions emulator does not verify ID-token signatures (it runs with skipTokenVerification), so a synthetic unsigned
// token for a made-up uid is enough. Such a token is worthless anywhere else: real endpoints verify the signature.
const tokens = {};
function b64u(o) { return Buffer.from(JSON.stringify(o)).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_'); }
// An emulator-only Auth account for the uid: anonymous (no provider) or email/password (a real account for payout purposes).
async function authAccount(uid, provider) {
  try { await admin.auth().deleteUser(uid); } catch (e) { /* none yet */ }
  if (provider === 'anonymous') await admin.auth().createUser({ uid });
  else await admin.auth().createUser({ uid, email: uid.toLowerCase() + '@example.test', password: 'pw-' + uid });
}
async function user(name, provider) {
  const uid = 'tdig' + name, now = Math.floor(Date.now() / 1000);
  await authAccount(uid, provider);
  tokens[uid] = b64u({ alg: 'none', typ: 'JWT' }) + '.' + b64u({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
    firebase: { sign_in_provider: provider || 'google.com', identities: {} } }) + '.';
  return uid;
}
async function call(uid, roomCode) {
  const res = await fetch(EMU_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens[uid] }, body: JSON.stringify({ data: { roomCode } }) });
  const j = await res.json();
  if (j.error) return { error: j.error.status || j.error.message };
  return j.result;
}

async function loadRules() {
  const res = await fetch(EMU_DB + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules: ' + await res.text());
}

const SEED = 4242;
const W = D.genWorld(SEED);
const pts = async (uid) => ((await db.ref('users/' + uid + '/pts').once('value')).val() || 0);
const lb = async (uid) => ((await db.ref('leaderboard/' + uid + '/pts').once('value')).val() || 0);

// a finished match in room `code` (match clock reading `tNow` s), seeded with the admin SDK
async function seedRoom(code, U, opts) {
  opts = opts || {};
  const now = Date.now(), n = opts.n || U.length;
  const t0 = now - D.LEAD_MS - (opts.tNow === undefined ? 190 : opts.tNow) * 1000;
  const players = {}, joined = {}, members = {};
  U.forEach((u, i) => { players[u] = { i, name: 'P' + i }; joined[u] = { name: 'P' + i, at: now }; members[u] = { name: 'P' + i, at: now }; });
  (opts.extraMembers || []).forEach(u => { members[u] = { name: 'M', at: now }; });
  const at = (t) => Math.round(t0 + D.LEAD_MS + t * 1000);
  const p = {}; U.forEach(u => { p[u] = { x: 100, y: 9000, fx: 0, fy: 1, f: 0, at: at(179) }; });
  const room = {
    meta: { host: U[0], hostName: 'P0', mission: 'test', createdAt: now },
    members,
    games: { current: { type: opts.type || 'dig', status: opts.status || 'active', hostUid: U[0], startedAt: now - 200000, maxPlayers: 8, joined } },
    dig: Object.assign({ cfg: { seed: SEED, t0, n, ver: opts.ver === undefined ? 2 : opts.ver, players }, p, h: {} }, opts.dig ? opts.dig(at) : {})
  };
  const good = D.matchHash(W, SEED, n);
  U.forEach(u => { room.dig.h[u] = good; });
  if (opts.badHash) room.dig.h[opts.badHash] = 'ffffffff';
  if (opts.noJoined) delete room.games.current.joined[opts.noJoined];
  await db.ref('rooms/' + code).set(room);
  return { t0, at };
}
// claims giving each uid in `scoresBy` that many gem points (distinct base gems, claimed at their positions, early in the match)
const gems = W.items.filter(it => it.type === 'gem' && !it.pop && it.y > 1000 && it.y < 4000);
function claimsFor(scoresBy, at) {
  const c = {}; let g = 0, t = 20;
  Object.keys(scoresBy).forEach(uid => { for (let k = 0; k < scoresBy[uid]; k++) { const it = gems[g++]; c[it.id] = { [uid]: { i: it.id, at: at(t), x: it.x, y: it.y } }; t += 0.3; } });
  return { c };
}

async function functionTests(U, OUT) {
  const [A, B, C] = U;
  for (const u of U.concat([OUT])) await db.ref('users/' + u).set({ name: u, pts: 1000, seasonPts: 50 });

  // non-member / anonymous / bad input
  await seedRoom('DGF1', U, { dig: (at) => claimsFor({ [A]: 2 }, at) });
  let r = await call(OUT, 'DGF1');
  ok('fn', r.error === 'PERMISSION_DENIED', 'a non-member caller is rejected', r.error);
  r = await call(A, 'DG/F1');
  ok('fn', r.error === 'INVALID_ARGUMENT', 'a room code with a path separator is rejected', r.error);
  r = await fetch(EMU_FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { roomCode: 'DGF1' } }) }).then(x => x.json());
  ok('fn', r.error && r.error.status === 'UNAUTHENTICATED', 'an unauthenticated call is rejected', r.error && r.error.status);
  // guests may finish a match (the app is guest-only), but only as a room member / match player: an outsider guest is refused
  const anon = await user('Anon', 'anonymous'); r = await call(anon, 'DGF1');
  ok('fn', r.error === 'PERMISSION_DENIED', 'an anonymous (guest) caller who is not a member is rejected', r.error);
  ok('fn', (await pts(A)) === 1000 && (await db.ref('rooms/DGF1/dig/cfg').once('value')).exists(), 'rejected calls paid nothing and left dig/ untouched');

  // a cfg whose ver is not DIG_VER (2) is never judged and nobody is paid; the match is left as it is
  for (const bad of [1, '2', undefined]) {
    const code = 'DGV' + (bad === undefined ? 'U' : String(bad));
    await seedRoom(code, U, { ver: bad === undefined ? null : bad, dig: (at) => claimsFor({ [A]: 2 }, at) });
    if (bad === undefined) await db.ref('rooms/' + code + '/dig/cfg/ver').remove();
    const before = await pts(A);
    r = await call(A, code);
    ok('ver', r.error === 'FAILED_PRECONDITION', 'cfg.ver ' + JSON.stringify(bad) + ': the finish is refused', JSON.stringify(r));
    ok('ver', (await pts(A)) === before && (await db.ref('rooms/' + code + '/games/current/pointsAwarded').once('value')).val() === null && (await db.ref('rooms/' + code + '/games/current/digResult').once('value')).val() === null, 'cfg.ver ' + JSON.stringify(bad) + ': nobody paid, no lock taken, no result');
    ok('ver', fns.digSweepAction((await db.ref('rooms/' + code).once('value')).val(), Date.now()) === null, 'cfg.ver ' + JSON.stringify(bad) + ': the sweep does not pick it up');
  }

  // too early
  await seedRoom('DGF2', U, { tNow: 180.5, dig: (at) => claimsFor({ [A]: 2 }, at) });
  r = await call(A, 'DGF2');
  ok('fn', r.error === 'FAILED_PRECONDITION', 'a call before match t = 181.5 s is rejected', r.error);
  // wrong type
  await seedRoom('DGF3', U, { type: 'potato', dig: (at) => claimsFor({ [A]: 2 }, at) });
  r = await call(A, 'DGF3');
  ok('fn', r.error === 'FAILED_PRECONDITION', "games/current type 'potato' is rejected", r.error);
  await seedRoom('DGF3', U, { status: 'cancelled', dig: (at) => claimsFor({ [A]: 2 }, at) });
  r = await call(A, 'DGF3');
  ok('fn', r.error === 'FAILED_PRECONDITION', "status 'cancelled' is rejected", r.error);
  ok('fn', (await pts(A)) === 1000, 'still nothing paid');

  // concurrent calls by every player (and twice each): one winner paid exactly once
  await seedRoom('DGF4', U, { dig: (at) => claimsFor({ [A]: 3, [B]: 1 }, at) });
  const before = await Promise.all(U.map(pts));
  const rs = await Promise.all(U.concat(U).map(u => call(u, 'DGF4')));
  const after = await Promise.all(U.map(pts));
  ok('fn', rs.every(x => !x.error), '6 concurrent calls all succeed', rs.map(x => x.error || (x.alreadyFinished ? 'again' : 'did')).join(','));
  ok('fn', after[0] - before[0] === 100 && after[1] === before[1] && after[2] === before[2], 'concurrent double calls: the winner is paid exactly 100 once, nobody else', after.map((v, i) => v - before[i]).join('/'));
  ok('fn', (await lb(A)) === after[0], 'leaderboard mirrors the new total');
  const g4 = (await db.ref('rooms/DGF4/games/current').once('value')).val();
  ok('fn', g4.status === 'finished' && g4.pointsAwarded === true && g4.digResult && g4.digResult.winners.length === 1 && g4.digResult.winners[0] === A && !g4.winnerUid && !g4.joined,
    'games/current: finished, digResult with a winners list (no single winner field), joined cleared');
  ok('fn', !(await db.ref('rooms/DGF4/dig').once('value')).exists(), 'rooms/$code/dig cleared after the result');
  r = await call(B, 'DGF4');
  ok('fn', r.alreadyFinished && JSON.stringify(r.digResult) === JSON.stringify(g4.digResult) && (await pts(A)) === after[0], 'a later call returns the same result and pays nothing');

  // tie: every tied winner gets exactly 100
  await seedRoom('DGF5', U, { dig: (at) => claimsFor({ [A]: 2, [B]: 2, [C]: 1 }, at) });
  const b5 = await Promise.all(U.map(pts));
  await Promise.all([call(A, 'DGF5'), call(B, 'DGF5'), call(C, 'DGF5')]);
  const a5 = await Promise.all(U.map(pts));
  const g5 = (await db.ref('rooms/DGF5/games/current/digResult').once('value')).val();
  ok('fn', a5[0] - b5[0] === 100 && a5[1] - b5[1] === 100 && a5[2] === b5[2] && g5.winners.length === 2 && g5.paid[A] === 100 && g5.paid[B] === 100,
    'tie on the top score: both tied players get exactly 100, the third nothing', a5.map((v, i) => v - b5[i]).join('/'));

  // host clears pointsAwarded + digResult and re-opens status after the finish: the consumed match pays nothing again
  await db.ref('rooms/DGF5/games/current').update({ pointsAwarded: null, digResult: null, status: 'active' });
  r = await call(A, 'DGF5');
  ok('fn', (await pts(A)) === a5[0] && (await pts(B)) === a5[1], 'replay after the host clears pointsAwarded/digResult pays nothing (dig/ was consumed)', r.error || JSON.stringify(r).slice(0, 60));

  // hash mismatch: the top scorer with a wrong world hash is excluded; winner not in joined / without a user record is not paid
  await seedRoom('DGF6', U, { badHash: A, dig: (at) => claimsFor({ [A]: 5, [B]: 2, [C]: 1 }, at) });
  const b6 = await Promise.all(U.map(pts));
  await call(C, 'DGF6');
  const a6 = await Promise.all(U.map(pts));
  const g6 = (await db.ref('rooms/DGF6/games/current/digResult').once('value')).val();
  ok('fn', a6[0] === b6[0] && a6[1] - b6[1] === 100 && g6.ranking.find(q => q.uid === A).hash === 'mismatch', 'hash mismatch: the top scorer is excluded and flagged, the next stayer is paid');
  await seedRoom('DGF7', U, { noJoined: B, dig: (at) => claimsFor({ [A]: 2, [B]: 2 }, at) });
  const b7 = await Promise.all(U.map(pts));
  await call(A, 'DGF7');
  const a7 = await Promise.all(U.map(pts));
  const g7 = (await db.ref('rooms/DGF7/games/current/digResult').once('value')).val();
  ok('fn', a7[0] - b7[0] === 100 && a7[1] === b7[1] && g7.unpayable && g7.unpayable[0] === B, 'a winner missing from joined is listed as unpayable and not paid');
  const GHOST = 'ghostNoUserRecord';
  await seedRoom('DGF8', [A, GHOST], { dig: (at) => claimsFor({ [GHOST]: 3 }, at) });
  await call(A, 'DGF8');
  ok('fn', !(await db.ref('users/' + GHOST).once('value')).exists() && !(await db.ref('leaderboard/' + GHOST).once('value')).exists(), 'a winner with no users/ record is never paid (no record is created)');

  // a guest (anonymous Auth account) never earns points, even with a users/ record (e.g. one created while the rules were
  // relaxed); the match still finishes and the result is written. A real account winning alongside is still paid.
  const GUEST = await user('Guest', 'anonymous');
  await db.ref('users/' + GUEST).set({ name: GUEST, pts: 1000, seasonPts: 50 });
  const UG = [GUEST, A, C];
  await seedRoom('DGFG', UG, { dig: (at) => claimsFor({ [GUEST]: 3, [A]: 3, [C]: 1 }, at) });
  const bG = await Promise.all(UG.map(pts)); const lbG = await lb(GUEST);
  r = await call(GUEST, 'DGFG');   // the guest player itself asks for the result (allowed; it still earns nothing)
  ok('guest', !r.error && r.digResult && !r.alreadyFinished, 'an anonymous match player can finish the over match', r.error);
  const aG = await Promise.all(UG.map(pts)); const gG = (await db.ref('rooms/DGFG/games/current/digResult').once('value')).val() || {};
  ok('guest', (gG.winners || []).indexOf(GUEST) >= 0 && (gG.winners || []).indexOf(A) >= 0, 'guest and real account tie and both win', JSON.stringify(gG.winners));
  ok('guest', aG[0] === bG[0] && (await lb(GUEST)) === lbG && !(gG.paid && gG.paid[GUEST]), 'the anonymous winner is NOT paid (pts and leaderboard unchanged)', aG.map((v, i) => v - bG[i]).join('/'));
  ok('guest', aG[1] - bG[1] === 100 && gG.paid && gG.paid[A] === 100, 'the real-account co-winner is still paid 100');
  ok('guest', (await db.ref('rooms/DGFG/games/current/status').once('value')).val() === 'finished' && !(await db.ref('rooms/DGFG/dig').once('value')).exists(), 'the match still finishes (status finished, dig/ cleared)');
  // a uid with no Auth account at all (status unknown) is not paid either: fail closed
  const NOAUTH = 'tdigNoAuth'; await db.ref('users/' + NOAUTH).set({ name: NOAUTH, pts: 1000, seasonPts: 50 });
  await seedRoom('DGFN', [NOAUTH, C], { dig: (at) => claimsFor({ [NOAUTH]: 3, [C]: 1 }, at) });
  r = await call(C, 'DGFN');
  const gN = (await db.ref('rooms/DGFN/games/current/digResult').once('value')).val() || {};
  ok('guest', (gN.winners || [])[0] === NOAUTH && (await pts(NOAUTH)) === 1000, 'a winner with no Auth account is not paid (fail closed)', JSON.stringify(gN.winners));

  // left alone: forged won flags ignored, recomputed alone-win paid
  await seedRoom('DGF9', U, { dig: (at) => Object.assign(claimsFor({ [A]: 3 }, at), { l: { [A]: { at: at(60), won: true }, [B]: { at: at(70), won: false }, [C]: { at: at(80), won: false } } }) });
  const b9 = await Promise.all(U.map(pts));
  await call(B, 'DGF9');
  const a9 = await Promise.all(U.map(pts));
  ok('fn', a9[0] === b9[0] && a9[1] === b9[1] && a9[2] - b9[2] === 100, 'leave records: the forged won flag of the top scorer is ignored, the real last-alone leaver is paid', a9.map((v, i) => v - b9[i]).join('/'));

  // sweep: a stuck match nobody finished is paid once, even with the sweep and callers racing
  await seedRoom('DGFS', U, { dig: (at) => claimsFor({ [B]: 4 }, at) });
  const bS = await Promise.all(U.map(pts));
  const roomsVal = { DGFS: (await db.ref('rooms/DGFS').once('value')).val() };
  ok('sweep', fns.digSweepAction(roomsVal.DGFS, Date.now()) === 'finish', 'the sweep picks up an unfinished dig match after the end');
  await Promise.all([fns.sweepDigGames(roomsVal, Date.now()), fns.sweepDigGames(roomsVal, Date.now()), call(A, 'DGFS')]);
  await fns.sweepDigGames({ DGFS: (await db.ref('rooms/DGFS').once('value')).val() }, Date.now());
  const aS = await Promise.all(U.map(pts));
  ok('sweep', aS[1] - bS[1] === 100 && aS[0] === bS[0] && aS[2] === bS[2], 'sweep + concurrent call + a second sweep: the winner is paid exactly once', aS.map((v, i) => v - bS[i]).join('/'));
  // recovery of a finish that died after taking the lock
  await seedRoom('DGFR', U, { tNow: 190 + 130, dig: (at) => claimsFor({ [C]: 2 }, at) });
  await db.ref('rooms/DGFR/games/current/pointsAwarded').set(true);
  const bR = await pts(C);
  r = await call(A, 'DGFR');
  ok('sweep', r.alreadyFinished && (await pts(C)) === bR, 'a call while the lock is held (holder died) does not pay');
  const vR = (await db.ref('rooms/DGFR').once('value')).val();
  ok('sweep', fns.digSweepAction(vR, Date.now()) === 'recover', 'the sweep recovers a lock held over 2 minutes with no result');
  await Promise.all([fns.sweepDigGames({ DGFR: vR }, Date.now()), fns.sweepDigGames({ DGFR: vR }, Date.now())]);
  ok('sweep', (await pts(C)) - bR === 100 && (await db.ref('rooms/DGFR/games/current/digResult').once('value')).exists(), 'recovery pays the winner once and writes the result');
  const fresh = (await db.ref('rooms/DGF2').once('value')).val();
  ok('sweep', fns.digSweepAction(fresh, Date.now()) === null || fns.digSweepAction(fresh, Date.now()) === 'finish', 'the sweep leaves a running match alone until its end (checked on a match that has since ended)');
  await seedRoom('DGFT', U, { tNow: 100, dig: (at) => claimsFor({ [A]: 1 }, at) });
  ok('sweep', fns.digSweepAction((await db.ref('rooms/DGFT').once('value')).val(), Date.now()) === null, 'the sweep ignores a match still running (t = 100 s)');
}

// ── end to end through the RULES: three synthetic players drive real claims (DigCore items), then the function pays ──
async function e2e(U) {
  const [A, B, C] = U, n = 3, code = 'DGE2E';
  const as = {}; U.forEach(u => { as[u] = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT, databaseAuthVariableOverride: { uid: u, token: { firebase: { sign_in_provider: 'google.com' } } } }, 'e2e-' + u).database(); });
  for (const u of U) await db.ref('users/' + u).update({ pts: 500, seasonPts: 0 });
  const now = Date.now(), T_START = 160;
  const t0 = now - D.LEAD_MS - T_START * 1000;   // admin back-dates t0 (as the rules tests do) so the match clock reads 160 s now
  const members = {}, joined = {}, players = {};
  U.forEach((u, i) => { members[u] = { name: 'P' + i, at: now }; joined[u] = { name: 'P' + i, at: now }; players[u] = { i, name: 'P' + i }; });
  await db.ref('rooms/' + code).set({ meta: { host: A, hostName: 'P0', mission: 'test', createdAt: now }, members,
    games: { current: { type: 'dig', status: 'active', hostUid: A, startedAt: now - 180000, maxPlayers: 8, joined } }, dig: { cfg: { seed: SEED, t0, n, ver: 2, players } } });
  const Dref = (u) => as[u].ref('rooms/' + code + '/dig');
  const tNow = () => (Date.now() - t0 - D.LEAD_MS) / 1000;
  const good = D.matchHash(W, SEED, n);
  // hashes: A and B honest, C a diverged world
  await Dref(A).child('h/' + A).set(good); await Dref(B).child('h/' + B).set(good); await Dref(C).child('h/' + C).set('0badbeef');
  // targets are picked live: the nearest unclaimed base gem that stays clear of the (lagged) cave-in strip for the next few seconds
  // and lies inside the pose band; each player takes its own count (A 2, B 1 + a pop-out gem, C 3)
  const taken = new Set(), firstOf = {};
  const okNow = (y, t) => y > D.ceilY(t + 3 + D.LAG_SLACK) + D.R_BODY + D.PUSH_BAND + 10 && y < D.ceilY(t) + D.ZONE_H - 20;
  function nextTarget(x, y, pop) {
    let best = null, bd = 1e9; const t = tNow();
    W.items.forEach(it => { if (it.type !== 'gem' || !!it.pop !== pop || taken.has(it.id) || !okNow(it.y, t) || (pop && !okNow(it.ly, t + 1))) return; const d = Math.abs(it.x - x) + Math.abs(it.y - y); if (d < bd) { bd = d; best = it; } });
    if (best) taken.add(best.id);
    return best;
  }
  const q = {}; U.forEach(u => { q[u] = 0; });
  const stat = { poses: 0, poseRejected: 0, claims: 0, claimRejected: 0 };
  async function pose(u, x, y) { try { await Dref(u).child('p/' + u).set({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, fx: 0, fy: 1, f: 0, at: TS }); stat.poses++; last[u] = { x, y, t: tNow() }; return true; } catch (e) { stat.poseRejected++; console.log('pose rejected', u.slice(-4), JSON.stringify(last[u]), x.toFixed(1), y.toFixed(1), tNow().toFixed(2), 'ceil', D.ceilY(tNow()).toFixed(1)); return false; } }
  const last = {};
  async function event(u, kind, id, payload) {
    const upd = { [kind === 'e' ? 'e/' + u + '/' + id : kind + '/' + id + '/' + u]: payload, ['q/' + u]: { n: q[u] + 1, at: TS, k: kind, i: id } };
    try { await Dref(u).update(upd); q[u]++; stat.claims++; return true; } catch (e) { stat.claimRejected++; return false; }
  }
  async function drive(u, i, count, pop, race) {
    let x = 480 * (i + 1) / (n + 1), y = D.ceilY(tNow()) + 45;   // a late loader rides the cave-in at the spawn x (the rules' spawn box)
    if (!await pose(u, x, y)) throw new Error('first pose rejected');
    const goTo = async (tx, ty) => {
      for (let k = 0; k < 120; k++) {
        const dx = tx - x, dy = ty - y, d = Math.sqrt(dx * dx + dy * dy);
        if (d < 1) return;
        if (k === 0) await sleep(20);   // the rules allow 0.34 px/ms + 40: a 45 px step must not follow the previous pose within a few ms
        const s = Math.min(1, 45 / d); x += dx * s; y += dy * s;
        y = Math.max(y, D.ceilY(tNow() + 0.5) + D.R_BODY + 30);
        await pose(u, x, y); await sleep(120);
      }
    };
    for (let k = 0; k < count; k++) {
      let it = null; while (!(it = nextTarget(x, y, false))) await sleep(200);
      await goTo(it.x, it.y); await pose(u, x, y);
      if (await event(u, 'c', it.id, { i: it.id, at: TS, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }) && !firstOf[u]) firstOf[u] = it;
    }
    if (pop) {
      let it = null; while (!(it = nextTarget(x, y, true))) await sleep(200);
      await goTo(it.x, it.y); await pose(u, x, y);
      await event(u, 'o', it.id, { at: TS, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
      await goTo(it.lx, it.ly); await sleep(500); await pose(u, x, y);
      await event(u, 'c', it.id, { i: it.id, at: TS, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
      firstOf[u + ':pop'] = it;
    }
    if (race) {   // claim a gem the rival already took: a later valid claim, it must lose
      while (!firstOf[race]) await sleep(100);
      const it = firstOf[race]; await goTo(it.x, it.y); await pose(u, x, y);
      await event(u, 'c', it.id, { i: it.id, at: TS, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    }
    // keep-alive poses until the end
    while (tNow() < 180) { await pose(u, x, Math.max(y, D.ceilY(tNow() + 0.5) + D.R_BODY + 30)); y = Math.max(y, D.ceilY(tNow() + 0.5) + D.R_BODY + 30); await sleep(400); }
  }
  // B also races A for A's first gem a moment later (earliest valid claim wins)
  await Promise.all([drive(A, 0, 2, false, null), drive(B, 1, 1, true, A), drive(C, 2, 3, false, null)]);
  const digNow = (await db.ref('rooms/' + code + '/dig').once('value')).val();
  ok('e2e', stat.claims >= 6 && stat.poseRejected === 0, 'players drove poses and claims through the rules', JSON.stringify(stat));
  const local = D.resolveMatch({ seed: SEED, n, t0, leadMs: D.LEAD_MS, players: U.map((u, i) => ({ uid: u, idx: i })), c: digNow.c, o: digNow.o || {}, e: {}, l: {}, p: digNow.p });
  ok('e2e', local.claims[firstOf[A].id] === A && digNow.c[firstOf[A].id][B] && local.claims[firstOf[B + ':pop'].id] === B, 'the racing rival (B, later, a valid claim) did not get A\'s gem; B\'s pop-out gem counted');
  // a post-end write is refused by the rules
  await sleep(Math.max(0, (t0 + D.LEAD_MS + 181700) - Date.now()));
  ok('e2e', !(await event(A, 'c', gems[0].id, { i: gems[0].id, at: TS, x: 0, y: 0 })), 'a claim after the end is refused by the rules');
  const b = await Promise.all(U.map(pts));
  const rs = await Promise.all([call(A, code), call(B, code), call(C, code)]);
  const a = await Promise.all(U.map(pts));
  const res = (await db.ref('rooms/' + code + '/games/current/digResult').once('value')).val();
  const expWinners = local.winners.filter(u => u !== C);
  const deltas = a.map((v, i) => v - b[i]);
  ok('e2e', rs.every(x => !x.error) && res && res.winners.slice().sort().join(',') === ['' + A, '' + B].sort().join(','), 'function result: A and B tie (2 each) and both win; C (3, diverged hash) is excluded',
    res && res.ranking.map(r => r.uid.slice(0, 4) + ':' + r.score + ':' + r.hash).join(' '));
  ok('e2e', deltas[0] === 100 && deltas[1] === 100 && deltas[2] === 0, 'payouts: 100 to each tied winner, 0 to C, once despite three concurrent calls', deltas.join('/'));
  ok('e2e', res.ranking.every(r => r.score === (local.ranking.find(q => q.uid === r.uid) || {}).score), 'server scores equal the client-side resolver on the same data');
  ok('e2e', !(await db.ref('rooms/' + code + '/dig').once('value')).exists(), 'dig/ cleared');
  return expWinners;
}

async function main() {
  if (!sync.same()) throw new Error('firebase/functions/dig-core.js differs from games/dig-core.js: run sync-dig-core.js');
  await loadRules();
  const U = [await user('DigA'), await user('DigB'), await user('DigC')];
  U.sort();   // A < B < C by code unit, so same-ms ties are predictable
  const OUT = await user('DigOutsider');
  await functionTests(U, OUT);
  await e2e(U);
  // leave nothing behind in the emulator either
  await db.ref('rooms').remove(); await db.ref('users').remove(); await db.ref('leaderboard').remove();
  const sec = {}; table.forEach(r => { const s = sec[r.section] || (sec[r.section] = { pass: 0, fail: 0 }); r.ok ? s.pass++ : s.fail++; });
  console.log('SUMMARY ' + JSON.stringify(sec));
  console.log(fails ? 'FAILED ' + fails : 'ALL PASS (' + passes + ')');
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
