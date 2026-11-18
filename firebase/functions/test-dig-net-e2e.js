// End-to-end through the REAL database rules and the REAL Functions emulator, with the REAL games/net-core.js + games/dig-net.js:
//   1. the host's start update (DigNet.startUpdates) is accepted by the rules; wrong starts are refused
//   2. three synthetic clients play a short scripted session at the end of a back-dated match (clock reads 160 s at the start): poses, gem claims, a
//      contested gem, a pop-out gem, a power bubble + its use, hashes, one leave. Every write goes through the adapter (ordered q queue).
//      Checks: no write refused, every client's listener saw every claim, local resolver == server result, finishDigGame pays the winner(s) once.
// EMULATORS ONLY (project demo-dig-p5: a demo- project can never reach a real one). Start them first (see firebase.p5-emu.json at the repo root; JDK 21):
//   JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" firebase emulators:start --config firebase.p5-emu.json --project demo-dig-p5 --only auth,database,functions,hosting
//   node firebase/functions/sync-dig-core.js --check && node firebase/functions/test-dig-net-e2e.js
'use strict';
const DB_HOST = process.env.P5_DB_HOST || '127.0.0.1:9150', FN_HOST = process.env.P5_FN_HOST || '127.0.0.1:5151';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
process.env.GCLOUD_PROJECT = 'demo-dig-p5';
// payouts go only to real (non-anonymous) Auth accounts: each synthetic player also gets an emulator-only email/password account
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.P5_AUTH_HOST || '127.0.0.1:9250';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('refusing: auth is not a local emulator');
const PROJECT = 'demo-dig-p5', NS = 'demo-dig-p5';
const DB_URL = 'https://' + NS + '.firebaseio.com';
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: DB_URL, projectId: PROJECT });
const EMU_DB = 'http://' + DB_HOST, EMU_FN = 'http://' + FN_HOST + '/' + PROJECT + '/us-central1/finishDigGame';
for (const u of [EMU_DB, EMU_FN]) if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(u + '/')) throw new Error('refusing: not a local emulator');

const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');
const D = require('../../games/dig-core.js');
global.DigCore = D;
global.NetCore = require('../../games/net-core.js');
const DigNet = require('../../games/dig-net.js');
admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT });   // the default app = the emulator's all-powerful root (seeding and reading only)
const db = admin.database();
const TS = admin.database.ServerValue.TIMESTAMP;
const RULES_FILE = path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');

let fails = 0, passes = 0;
function ok(section, cond, label, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : '')); if (cond) passes++; else fails++; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const tokens = {};
function b64u(o) { return Buffer.from(JSON.stringify(o)).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function user(name) {   // the Functions emulator does not verify token signatures; such a token is worthless against a real endpoint
  const uid = 'tp5' + name, now = Math.floor(Date.now() / 1000);
  tokens[uid] = b64u({ alg: 'none', typ: 'JWT' }) + '.' + b64u({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: 'password', identities: {} } }) + '.';
  return uid;
}
async function call(uid, roomCode) {
  const res = await fetch(EMU_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens[uid] }, body: JSON.stringify({ data: { roomCode } }) });
  const j = await res.json(); return j.error ? { error: j.error.status || j.error.message } : j.result;
}
const asDb = (uid) => admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT, databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: 'password' } } } }, 'p5-' + uid + '-' + Math.random().toString(36).slice(2)).database();

async function loadRules() {
  const res = await fetch(EMU_DB + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules: ' + await res.text());
}
const pts = async (uid) => ((await db.ref('users/' + uid + '/pts').once('value')).val() || 0);

// ── 1. the host's start through the rules ──
async function startTests(U, OUT) {
  const [A, B, C] = U, code = 'DNH01', now = Date.now();
  const members = {}, joined = {};
  U.forEach((u, i) => { members[u] = { name: 'P' + i, at: now }; joined[u] = { name: 'P' + i, at: now + i }; });
  const mk = async () => db.ref('rooms/' + code).set({ meta: { host: A, hostName: 'P0', mission: 'test', createdAt: now }, members,
    games: { current: { type: 'dig', status: 'inviting', hostUid: A, startedAt: now, topic: 'Dig', joined } } });
  const players = U.map((u, i) => ({ uid: u, name: 'P' + i }));
  await mk();
  let okU = true; try { await asDb(B).ref().update(DigNet.startUpdates(code, 777, players, TS)); } catch (e) { okU = false; }
  ok('start', !okU, 'a non-host cannot start the match');
  okU = true; try { await asDb(A).ref().update(DigNet.startUpdates(code, 777, players.concat([{ uid: OUT, name: 'x' }]), TS)); } catch (e) { okU = false; }
  ok('start', !okU, 'a player who is not in joined / members cannot be seated');
  okU = true; try { await asDb(A).ref().update(DigNet.startUpdates(code, 777, players.slice(0, 1), TS)); } catch (e) { okU = false; }
  ok('start', !okU, 'a one-player match (n = 1) is refused');
  okU = true; try { await asDb(A).ref().update({ ['rooms/' + code + '/dig/cfg']: DigNet.startUpdates(code, 777, players, TS)['rooms/' + code + '/dig/cfg'] }); } catch (e) { okU = false; }
  ok('start', !okU, 'cfg without games/current/status = active in the same update is refused');
  okU = true; try { await asDb(A).ref().update(DigNet.startUpdates(code, 777, players, TS)); } catch (e) { okU = false; }
  ok('start', okU, 'the host\'s startUpdates (cfg + status active, t0 = server time, 3 players with idx) is accepted');
  const cfg = (await db.ref('rooms/' + code + '/dig/cfg').once('value')).val(), st = (await db.ref('rooms/' + code + '/games/current/status').once('value')).val();
  ok('start', st === 'active' && cfg && cfg.n === 3 && cfg.ver === DigNet.VER && cfg.players[B].i === 1 && Math.abs(cfg.t0 - Date.now()) < 3000, 'cfg and status as stored', JSON.stringify(cfg && { n: cfg.n, ver: cfg.ver, t0d: Date.now() - cfg.t0 }));
  okU = true; try { await asDb(A).ref().update(DigNet.startUpdates(code, 778, players, TS)); } catch (e) { okU = false; }
  ok('start', !okU, 'cfg cannot be overwritten mid-match');
  await db.ref('rooms/' + code).remove();
}

// ── 2. the scripted session ──
async function session(U) {
  const [A, B, C] = U, n = 3, code = 'DNE2E', SEED = 4242, W = D.genWorld(SEED);
  for (const u of U) await db.ref('users/' + u).set({ name: u, pts: 500, seasonPts: 0 });
  const now = Date.now(), T_START = 160, t0 = now - D.LEAD_MS - T_START * 1000;
  const members = {}, joined = {}, players = {};
  U.forEach((u, i) => { members[u] = { name: 'P' + i, at: now }; joined[u] = { name: 'P' + i, at: now }; players[u] = { i, name: 'P' + i }; });
  await db.ref('rooms/' + code).set({ meta: { host: A, hostName: 'P0', mission: 'test', createdAt: now }, members,
    games: { current: { type: 'dig', status: 'active', hostUid: A, startedAt: now - 180000, joined } }, dig: { cfg: { seed: SEED, t0, n, ver: DigNet.VER, players } } });
  const tNow = () => (Date.now() - t0 - D.LEAD_MS) / 1000;
  const C_ = {}, log = {}, own = {};
  U.forEach(u => {
    const dn = DigNet.create({ db: asDb(u), ts: TS, roomCode: code, uid: u, t0 });
    C_[u] = dn; log[u] = { claim: [], pop: [], use: [], leave: [], hash: [], reject: [], pose: 0 }; own[u] = { acked: {}, power: {} };
    ['claim', 'pop', 'use', 'leave', 'hash', 'reject'].forEach(k => dn.net.on(k, e => { log[u][k].push(e); if (k === 'claim' && e.uid === u) own[u].acked[e.id] = true; }));
    dn.net.on('pose', () => { log[u].pose++; });
  });
  await Promise.all(U.map(u => C_[u].ready(3000)));
  const good = D.matchHash(W, SEED, n);
  U.forEach(u => C_[u].net.hash(good));

  const taken = new Set(), firstOf = {};
  const okNow = (y, t) => y > D.ceilY(t + 3 + D.LAG_SLACK) + D.R_BODY + D.PUSH_BAND + 10 && y < D.ceilY(t) + D.ZONE_H - 20;
  function nextTarget(x, y, pred) {
    let best = null, bd = 1e9; const t = tNow();
    W.items.forEach(it => { if (!pred(it) || taken.has(it.id) || !okNow(it.y, t) || (it.pop && !okNow(it.ly, t + 1))) return; const d = Math.abs(it.x - x) + Math.abs(it.y - y); if (d < bd) { bd = d; best = it; } });
    if (best) taken.add(best.id);
    return best;
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  async function drive(u, i, count, opt) {
    const net = C_[u].net; let x = 480 * (i + 1) / (n + 1), y = D.ceilY(tNow()) + 45;
    const pose = () => net.sendPose({ x: r1(x), y: r1(y), fx: 0, fy: 1, f: 0 });
    pose();
    const goTo = async (tx, ty) => {
      for (let k = 0; k < 160; k++) {
        const dx = tx - x, dy = ty - y, d = Math.sqrt(dx * dx + dy * dy); if (d < 1 || ty < D.ceilY(tNow()) + D.R_BODY + 30) return;
        const s = Math.min(1, 36 / d); x += dx * s; y += dy * s; y = Math.max(y, D.ceilY(tNow() + 0.5) + D.R_BODY + 30);
        pose(); await sleep(120);
      }
    };
    if (opt.race) {   // the same gem the rival took first: a valid but later claim must lose
      while (!firstOf[opt.race]) await sleep(100);
      const it = firstOf[opt.race]; await goTo(it.x, it.y); pose(); net.claim(it.id, r1(x), r1(y));
    }
    for (let k = 0; k < count; k++) {
      let it = null; while (!(it = nextTarget(x, y, (z) => z.type === 'gem' && !z.pop))) await sleep(200);
      await goTo(it.x, it.y); pose(); net.claim(it.id, r1(x), r1(y)); if (!firstOf[u]) firstOf[u] = it;
    }
    if (opt.power) {   // a bubble, then use it once my claim on it is acknowledged (the 'claim' echo of my own uid)
      let it = null; while (!(it = nextTarget(x, y, (z) => D.POWERS.indexOf(z.type) >= 0 && !z.pop))) await sleep(200);
      await goTo(it.x, it.y); pose(); net.claim(it.id, r1(x), r1(y));
      for (let k = 0; k < 100 && !own[u].acked[it.id]; k++) await sleep(50);
      own[u].power = { id: it.id, kind: it.type, acked: !!own[u].acked[it.id] };
      pose(); net.usePower(it.id, it.type, r1(x), r1(y), 0, 1);
    }
    if (opt.pop) {
      let it = null; while (!(it = nextTarget(x, y, (z) => z.type === 'gem' && z.pop))) await sleep(200);
      await goTo(it.x, it.y); pose(); net.pop(it.id, r1(x), r1(y));
      await goTo(it.lx, it.ly); await sleep(600); pose(); net.claim(it.id, r1(x), r1(y));
      firstOf[u + ':pop'] = it;
    }
    const leaveAt = opt.leaveAt || 999;
    while (tNow() < Math.min(180, leaveAt)) { y = Math.max(y, D.ceilY(tNow() + 0.5) + D.R_BODY + 30); pose(); await sleep(400); }
    if (leaveAt < 180) { await net.leave(false); }
  }
  const t1 = Date.now();
  await Promise.all([drive(A, 0, 3, { power: true }), drive(B, 1, 2, { pop: true, race: A }), drive(C, 2, 4, { leaveAt: 176 })]);
  console.log('   session played in ' + ((Date.now() - t1) / 1000).toFixed(1) + ' s of real time; match clock now ' + tNow().toFixed(1) + ' s');
  await sleep(1500);
  const dig = (await db.ref('rooms/' + code + '/dig').once('value')).val();
  const stats = U.map(u => C_[u].core.stats());
  U.forEach(u => { if (log[u].reject.length) console.log('   rejects of ' + u + ': ' + JSON.stringify(log[u].reject) + ' tNow ' + tNow().toFixed(1)); });
  console.log('   claim times (match s): ' + Object.keys(dig.c).map(id => Object.keys(dig.c[id]).map(u => id + ':' + u.slice(3) + '@' + ((dig.c[id][u].at - t0 - D.LEAD_MS) / 1000).toFixed(1)).join('+')).join(' '));
  ok('session', stats.every(s => s.failed === 0 && s.poseFailed === 0 && s.recoveries === 0), 'no write refused by the rules (events and poses), no counter recovery needed', JSON.stringify(stats.map(s => ({ sent: s.sent, acked: s.acked, failed: s.failed, poseFailed: s.poseFailed }))));
  ok('session', stats.every(s => s.inflight === 0 && s.held === 0), 'every queued write was acknowledged');
  const qn = U.map(u => (dig.q && dig.q[u] ? dig.q[u].n : 0));
  ok('session', qn.every((v, i) => v === stats[i].acked && v === stats[i].nLocal), 'server counter q/<uid>/n equals the number of events each client sent', qn.join('/'));
  ok('session', own[A].power.acked && dig.e && dig.e[A] && dig.e[A][own[A].power.id] && dig.e[A][own[A].power.id].k === own[A].power.kind, 'power use written after its own claim was acknowledged', JSON.stringify(own[A].power));
  ok('session', U.every(u => dig.h && dig.h[u] === good), 'world hashes written once per client');
  ok('session', dig.l && dig.l[C] && !dig.l[A], 'C left (leave record), A and B did not');
  // fan-out: every claim in the database was seen by every client's listener (own claims on the ack)
  const dbClaims = []; Object.keys(dig.c).forEach(id => Object.keys(dig.c[id]).forEach(u => dbClaims.push(id + ':' + u)));
  U.forEach(u => {
    const seen = new Set(log[u].claim.map(e => e.id + ':' + e.uid));
    ok('fan-out', dbClaims.every(k => seen.has(k)) && seen.size === dbClaims.length, 'client ' + u.slice(3) + ' saw all ' + dbClaims.length + ' claims exactly once (incl. the later claimant on a contested id)', seen.size + ' seen');
  });
  U.forEach(u => ok('fan-out', log[u].reject.length === 0 && log[u].hash.length === 3 && log[u].leave.length === 1 && log[u].pop.length === 1 && log[u].use.length === 1, 'client ' + u.slice(3) + ' saw 3 hashes, 1 pop, 1 use, 1 leave, no reject'));
  U.forEach(u => C_[u].close());
  const local = D.resolveMatch({ seed: SEED, n, t0, leadMs: D.LEAD_MS, players: U.map((u, i) => ({ uid: u, idx: i })), c: dig.c, o: dig.o || {}, e: dig.e || {}, l: dig.l || {}, p: dig.p });
  const contested = firstOf[A];
  ok('resolve', local.claims[contested.id] === A && !!dig.c[contested.id][B], 'the contested gem: both claims stored, the earlier valid one (A) owns it');
  ok('resolve', local.claims[firstOf[B + ':pop'].id] === B, 'B\'s pop-out gem counted for B');
  ok('resolve', local.ranking.find(r => r.uid === C).left && !local.ranking.find(r => r.uid === A).left, 'C counts as left, A as staying');
  // end of the match, the function
  await sleep(Math.max(0, (t0 + D.LEAD_MS + 181700) - Date.now()));
  const before = await Promise.all(U.map(pts));
  const rs = await Promise.all([call(A, code), call(B, code), call(C, code)]);
  const after = await Promise.all(U.map(pts));
  const res = (await db.ref('rooms/' + code + '/games/current/digResult').once('value')).val();
  const deltas = after.map((v, i) => v - before[i]);
  ok('finish', rs.every(x => !x.error) && res, 'finishDigGame answered for all three concurrent callers', JSON.stringify(rs.map(x => x.error || (x.alreadyFinished ? 'already' : 'done'))));
  ok('finish', res && res.ranking.every(r => r.score === local.ranking.find(q => q.uid === r.uid).score && !!r.left === !!local.ranking.find(q => q.uid === r.uid).left), 'server ranking (scores, left) equals the client-side resolver on the same data', res && res.ranking.map(r => r.uid.slice(3, 7) + ':' + r.score + (r.left ? 'L' : '') + ':' + r.hash).join(' '));
  const exp = local.winners.slice().sort().join();
  ok('finish', res && res.winners.slice().sort().join() === exp && exp.length > 0, 'winners = ' + exp.replace(/tp5/g, ''), res && JSON.stringify(res.winners));
  ok('finish', U.every((u, i) => deltas[i] === (res.winners.indexOf(u) >= 0 ? 100 : 0)), 'each winner paid 100 exactly once (3 concurrent calls), others 0', deltas.join('/'));
  ok('finish', (await db.ref('rooms/' + code + '/games/current/status').once('value')).val() === 'finished' && !(await db.ref('rooms/' + code + '/dig').once('value')).exists(), 'games/current finished, dig/ cleared');
  return res;
}

(async () => {
  await loadRules();
  const U = [user('A'), user('B'), user('C')].sort(), OUT = user('Out');
  for (const uid of U.concat([OUT])) {
    try { await admin.auth().deleteUser(uid); } catch (e) { /* none yet */ }
    await admin.auth().createUser({ uid, email: uid.toLowerCase() + '@example.test', password: 'pw-' + uid });
  }
  await startTests(U, OUT);
  await session(U);
  await db.ref('rooms').remove(); await db.ref('users').remove(); await db.ref('leaderboard').remove();
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
