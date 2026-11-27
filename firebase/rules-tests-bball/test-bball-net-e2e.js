// Hoops end-to-end smoke test through the REAL database rules with the REAL games/net-core.js + games/bball-net.js + the Sim / online link
// of games/bball.js (Bball.createSim + Bball.attachNet, the same code mount() uses), driven by headless bots instead of fingers:
//   1. the host's start (BballNet.startUpdates) is accepted by the rules; a non-host start is refused
//   2. three synthetic clients (two guests, one real account) play the end of a back-dated match (the clock reads 100 s at the start) with
//      300-650 ms of injected delivery latency for everyone else's launches (so remote launches arrive after their tick: rollbacks),
//      one deliberately stale launch (refused by the rules -> the prediction is taken back), a mid-match reload (a fresh client for the
//      same uid resumes its s sequence from q/<uid>/i) and one explicit leave.
//      Checks: every client's final hash == BballCore.resolveMatch over what is stored == the fh values written; nothing stored is rejected.
// RTDB EMULATOR ONLY (namespace demo-bball-net, wiped at the end; every uid is synthetic). Start the emulator first (JDK 21):
//   "/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -jar ~/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9000
//   node firebase/rules-tests-bball/test-bball-net-e2e.js        (BBALL_NET_EMU=127.0.0.1:<port> for another port; takes ~35 s)
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.BBALL_NET_EMU || '127.0.0.1:9000';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(EMU)) throw new Error('refusing: not the local emulator');

const path = require('path');
const fs = require('fs');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
const G = path.join(__dirname, '..', '..', 'games');
const C = require(path.join(G, 'bball-core.js'));
global.BballCore = C;
global.NetCore = require(path.join(G, 'net-core.js'));
const BballNet = require(path.join(G, 'bball-net.js'));
require(path.join(G, 'bball.js'));
const Bball = globalThis.Bball;

const NS = 'demo-bball-net', PROJECT = 'demo-bball-net', DB_URL = 'https://' + NS + '.firebaseio.com';
const RULES_FILE = path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TS = admin.database.ServerValue.TIMESTAMP;
const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT }, 'root').database();
let appN = 0;
const asDb = (uid, provider) => admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT,
  databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: provider } } } }, 'e2e-' + uid + '-' + (appN++)).database();

let fails = 0, passes = 0;
function ok(section, cond, label, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : '')); if (cond) passes++; else fails++; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function loadRules() {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules: ' + await res.text());
}

const H = 'tE2eHostGuest', A = 'tE2eAliceGuest', B = 'tE2eBobReal';
const PROV = { [H]: 'anonymous', [A]: 'anonymous', [B]: 'google.com' };
const U = [H, A, B];

async function room(code, status) {
  const now = Date.now(), members = {}, joined = {};
  U.forEach((u, i) => { members[u] = { name: 'P' + i, at: now }; joined[u] = { name: 'P' + i, at: now + i }; });
  await rootDb.ref('rooms/' + code).set({ meta: { host: H, hostName: 'P0', mission: 'test', createdAt: now }, members,
    games: { current: { type: 'bball', status, hostUid: H, startedAt: now, joined } } });
}

// one headless client: net + sim + link + bot. lat(): extra delivery delay for OTHER players' launches (ms).
function client(code, uid, seat, cfg, lat) {
  const db = asDb(uid, PROV[uid]);
  const bn = BballNet.create({ db, ts: TS, roomCode: code, uid, t0: cfg.t0 });
  const net = Object.assign({}, bn.net, {
    on: (name, cb) => name !== 'launch' ? bn.net.on(name, cb) : bn.net.on(name, (ev) => { if (ev.uid === uid) cb(ev); else setTimeout(() => cb(ev), lat()); })
  });
  const players = Object.keys(cfg.players).map((u) => ({ uid: u, idx: cfg.players[u].i }));
  const sim = Bball.createSim({ n: cfg.n, t0: cfg.t0, seed: cfg.seed, players, clock: bn.clock });
  const link = Bball.attachNet(sim, net, uid, seat);
  const bots = Bball.createBots(sim, [seat], cfg.seed);
  const fires = {}, fire0 = sim.fire;   // diagnostics: every fire outcome by reason
  const me = { uid, seat, bn, net, sim, link, bots, db, fires, lastFire: 0 };
  sim.fire = function (s, x, y) { const r = fire0(s, x, y); const key = r.ok ? 'ok' : r.reason; fires[key] = (fires[key] || 0) + 1; if (r.ok) me.lastFire = bn.clock(); return r; };
  return Object.assign(me, { catchUp() {   // a late joiner replays to the server clock first (bots off), then plays
    sim.onTick = null; let g = 0; while (g++ < 100000 && sim.world.st.tick * C.STEP_MS < bn.clock() - sim.base - 50) sim.advance(16); sim.onTick = bots.think; } });
}

async function startTests() {
  const code = 'BBNE1';
  await room(code, 'inviting');
  const players = U.map((u, i) => ({ uid: u, name: 'P' + i }));
  let r = true; try { await asDb(A, 'anonymous').ref().update(BballNet.startUpdates(code, 777, players, TS)); } catch (e) { r = false; }
  ok('start', !r, 'a non-host cannot start the match');
  r = true; try { await asDb(H, 'anonymous').ref().update(BballNet.startUpdates(code, 777, players, TS)); } catch (e) { r = false; }
  ok('start', r, "the guest host's startUpdates (cfg + status active, t0 = server time) is accepted");
  const cfg = (await rootDb.ref('rooms/' + code + '/bball/cfg').once('value')).val();
  ok('start', cfg && cfg.n === 3 && cfg.ver === BballNet.VER && cfg.players[B].i === 2 && Math.abs(cfg.t0 - Date.now()) < 3000, 'cfg as stored', JSON.stringify(cfg && { n: cfg.n, ver: cfg.ver }));
  await rootDb.ref('rooms/' + code).remove();
}

async function play() {
  const code = 'BBNE2', START_T = 100;
  await room(code, 'active');
  const cfg = { seed: 4242, t0: Date.now() - C.LEAD_MS - START_T * 1000, n: 3, ver: BballNet.VER, players: { [H]: { i: 0, name: 'P0' }, [A]: { i: 1, name: 'P1' }, [B]: { i: 2, name: 'P2' } } };
  await rootDb.ref('rooms/' + code + '/bball/cfg').set(cfg);   // back-dated start (the rules only accept t0 = now; tested in startTests)
  const lat = () => 300 + Math.floor(Math.random() * 350);
  const cl = { [H]: client(code, H, 0, cfg, lat), [A]: client(code, A, 1, cfg, lat), [B]: client(code, B, 2, cfg, lat) };
  await Promise.all(U.map((u) => cl[u].bn.ready(3000)));
  await Promise.all(U.map((u) => cl[u].link.whenReady));
  U.forEach((u) => cl[u].catchUp());
  cl[A].sim.onTick = null;   // A's bot waits for the stale launch below, which is then A's FIRST launch (no q/A yet)
  console.log('  caught up: ticks ' + U.map((u) => cl[u].sim.world.st.tick).join(', '));

  let staleS = null, staleOk = null, reloaded = false, left = false, finished = {};
  const matchT = () => (cl[H].bn.clock() - cfg.t0 - C.LEAD_MS) / 1000;
  const live = () => U.map((u) => cl[u]);
  await new Promise((resolve) => {
    const iv = setInterval(() => {
      live().forEach((c) => {
        if (finished[c.uid]) return;
        c.sim.advance(16);
        // createBots only shoots when its preview finds a falling crossing at a near hoop; on some maps / seats it never does. Fallback: a random
        // shot when this client has not fired for 1.8 s (only while its bot is active), so every client produces traffic.
        if (c.sim.onTick && c.sim.canFire(c.seat) && c.bn.clock() - (c.lastFire || 0) > 1800) {
          const r = c.sim.fire(c.seat, Math.round((Math.random() * 2 - 1) * 200), 300 + Math.floor(Math.random() * 150));
          if (r.ok) c.lastFire = c.bn.clock();
        }
        if (c.sim.done()) {
          finished[c.uid] = Bball.finishMatch(c.sim, c.link.fhSeen);
          if (!(c.uid === B && left)) c.net.finalHash(finished[c.uid].info.finalHash);
        }
      });
      const t = matchT();
      // A sends a launch 1.2 s in the past (a stalled phone), legal for its own gap so it is applied locally: the rules refuse it, A rolls it back
      const ca = cl[A], tk = ca.sim.world.st.tick;
      if (staleS === null) ca.sim.onTick = null;   // A's bot waits: its FIRST launch is the stale one (so it passes A's own gap and is applied locally)
      if (staleS === null && t > 104 && ca.sim.lastK[1] + C.MIN_GAP_TICKS <= tk - 150) {
        const k = tk - 150, r = ca.sim.addInput(ca.seat, k, 0, 300);
        staleS = r.s; staleOk = r.ok; ca.sim.onLaunch(r.s, k, 0, 300); ca.sim.onTick = ca.bots.think;
        console.log('  t=' + t.toFixed(1) + ' A stale launch s=' + staleS + ' k=' + k + ' (accepted locally: ' + r.ok + ', rollbacks so far ' + ca.sim.rollbacks + ')');
      }
      if (!reloaded && t > 108) {        // H reloads: a fresh client for the same uid, its bot live while the sim is still replaying (a press during catch-up)
        reloaded = true;
        const old = cl[H]; old.link.detach(); old.bn.close();
        const fresh = client(code, H, 0, cfg, lat);
        cl[H] = fresh;
        fresh.bn.ready(3000).then(() => fresh.link.whenReady).then(() => { fresh.sim.onTick = fresh.bots.think; console.log('  t=' + matchT().toFixed(1) + ' H reloaded: nextS=' + fresh.sim.nextS[0] + ', records ' + Object.keys(fresh.sim.rec[H] || {}).length + ', at tick ' + fresh.sim.world.st.tick); });
      }
      if (!left && t > 112) { left = true; cl[B].net.leave().then((v) => console.log('  t=' + matchT().toFixed(1) + ' B left (' + v + ')')); }
      if (U.every((u) => finished[u])) { clearInterval(iv); resolve(); }
    }, 5);
  });
  await sleep(1500);   // the last fh writes and echoes

  const S = 'play';
  const sub = (await rootDb.ref('rooms/' + code + '/bball').once('value')).val();
  const nRec = Object.keys(sub.in || {}).reduce((a, u) => a + Object.keys(sub.in[u]).length, 0);
  const res = C.resolveMatch({ seed: cfg.seed, t0: cfg.t0, n: cfg.n, players: cfg.players, in: sub.in || {}, l: sub.l || {}, fh: sub.fh || {} });
  console.log('  stored launches ' + U.map((u) => u.slice(4) + ':' + Object.keys((sub.in || {})[u] || {}).length).join(' ') + '; leave ' + JSON.stringify(Object.keys(sub.l || {})) +
    '; fh ' + JSON.stringify(sub.fh || {}) + '; resolver ' + res.finalHash + '; scores ' + res.ranking.map((r) => r.uid.slice(4) + '=' + r.score + (r.left ? '(left)' : '')).join(' '));
  console.log('  stored s keys: ' + U.map((u) => u.slice(4) + '=[' + Object.keys((sub.in || {})[u] || {}).join(',') + ']').join(' ') + '; link rejects ' + U.map((u) => cl[u].link.rejected).join(',') +
    '; net stats ' + U.map((u) => JSON.stringify((({ sent, acked, failed, rejected, dropped, resent, held, inflight, nLocal }) => ({ sent, acked, failed, rejected, dropped, resent, held, inflight, nLocal }))(cl[u].bn.core.stats()))).join(' ') +
    '; fires ' + U.map((u) => JSON.stringify(cl[u].fires)).join(' '));
  ok(S, nRec >= 15, 'launches were stored (about one per 1.2-2.5 s per bot)', nRec);
  ok(S, U.every((u) => sub.in && sub.in[u] && Object.keys(sub.in[u]).length > 3), 'each player has stored launches');
  ok(S, res.rejected.length === 0, 'BballCore.resolveMatch rejects nothing that the rules stored', JSON.stringify(res.rejected.slice(0, 3)));
  ok(S, staleOk === true, 'the stale launch was applied to A\'s own world first (so taking it back needs a rollback)');
  ok(S, !(sub.in[A] && sub.in[A][staleS]), 'the stale launch of A is not stored (refused by the rules)', 's=' + staleS);
  ok(S, cl[A].link.rejected === 1 && !cl[A].sim.rec[A][staleS], "A's client got exactly one reject and took the prediction back", 'rejected=' + cl[A].link.rejected);
  U.forEach((u) => ok(S, finished[u].info.finalHash === res.finalHash, u + ': live final hash == resolver over the stored data', finished[u].info.finalHash + ' / ' + res.finalHash));
  U.forEach((u) => ok(S, finished[u].info.ok, u + ': live world == its own resolveMatch (rollback parity)'));
  ok(S, U.some((u) => cl[u].sim.rollbacks > 0), 'remote launches arrived late and were rolled back', U.map((u) => cl[u].sim.rollbacks).join(','));
  ok(S, sub.fh && sub.fh[H] === res.finalHash && sub.fh[A] === res.finalHash, 'fh written by the stayers, equal to the resolver hash', JSON.stringify(sub.fh));
  ok(S, !(sub.fh && sub.fh[B]), 'no fh from the player who left (the rules refuse it)');
  ok(S, res.fhMismatch.length === 0, 'resolveMatch reports no fh mismatch');
  ok(S, sub.l && sub.l[B] && res.ranking.find((r) => r.uid === B).left, 'B is ranked as left');
  const maxSH = Object.keys((sub.in || {})[H] || {}).map(Number).reduce((a, b) => Math.max(a, b), -1);
  ok(S, maxSH >= 0 && cl[H].link.rejected === 0 && sub.q[H].i === maxSH && Object.keys(cl[H].sim.rec[H]).length === Object.keys(sub.in[H]).length,
    'reloaded H resumed above its stored s (no refused launch, q.i = its highest s, it sees all its own records)', 'q.i=' + sub.q[H].i + ' records=' + Object.keys(sub.in[H]).length);
  U.forEach((u) => { cl[u].link.detach(); cl[u].bn.close(); });
  await rootDb.ref('rooms/' + code).remove();
}

(async () => {
  await loadRules();
  await startTests();
  await play();
  console.log('\n' + (passes + fails) + ' checks, ' + passes + ' passed, ' + fails + ' failed');
  await rootDb.ref().remove();   // leave the emulator namespace clean
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
