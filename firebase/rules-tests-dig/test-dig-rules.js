// Rules tests for rooms/$code/dig and the two games/current additions ('dig' type, digResult).
// RTDB EMULATOR ONLY. Same harness as firebase/functions/test-room-minigame.js: the Admin SDK with
// databaseAuthVariableOverride acts AS a uid with the security rules applied; the 'root' app bypasses rules
// and is only used to seed state (including a back-dated cfg/t0 to simulate elapsed match time).
//
// Run (from the repo root, Git Bash). The emulator needs JDK 21 (system Java 17 will not start it):
//   "/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -jar ~/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9000
//   node firebase/rules-tests-dig/test-dig-rules.js
// (or `npx firebase emulators:start --only database --project demo-dig-rules` with JAVA_HOME set to that jbr.)
// The test uploads FIREBASE_RULES_PRODUCTION.json into its own emulator namespace (demo-dig-rules) with the
// emulator's 'owner' token. It refuses to run unless the database host is the local emulator.
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(EMU)) throw new Error('refusing: not the local emulator');

const path = require('path');
const fs = require('fs');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
const gen = require('./dig-rules-gen.js');

const NS = 'demo-dig-rules';
const PROJECT = 'demo-dig-rules';                        // demo- prefix: never a real project
const DB_URL = 'https://' + NS + '.firebaseio.com';      // only its namespace is used; host is the emulator
const RULES_FILE = path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TS = admin.database.ServerValue.TIMESTAMP;
const B = gen.DIG_BOUNDS, X = gen.derived(B);

const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT }, 'root').database();
function asUid(uid) {
  return admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT,
    databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: 'google.com' } } } }, 'u-' + uid).database();
}

const CODE = 'DIGT1';
const R = 'rooms/' + CODE;
const D = R + '/dig';
const H = 'tHost', A = 'tAlice', Bb = 'tBob', M = 'tMemberOnly', O = 'tOutsider';
const db = { [H]: asUid(H), [A]: asUid(A), [Bb]: asUid(Bb), [M]: asUid(M), [O]: asUid(O) };
const N_PLAYERS = 3;
const spawnX = (i) => X.W * (i + 1) / (N_PLAYERS + 1);
const ceil = (t) => 30 * t + t * t / 12;

const rows = [];
async function attempt(fn) { try { await fn(); return true; } catch (e) { return false; } }
async function expect(section, label, shouldPass, fn) {
  const passed = await attempt(fn);
  const ok = passed === shouldPass;
  rows.push({ section, label, expect: shouldPass ? 'allow' : 'deny', got: passed ? 'allow' : 'deny', ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + ' | expect ' + (shouldPass ? 'allow' : 'deny') + ', got ' + (passed ? 'allow' : 'deny'));
}

// t0 so that the match clock now reads `t` seconds (negative = lead-in)
const t0For = (t) => Date.now() - B.LEAD_MS - t * 1000;

async function seed(opts) {
  opts = opts || {};
  const now = Date.now();
  await rootDb.ref(R).remove();
  const members = { [H]: { name: 'H', at: now }, [A]: { name: 'A', at: now }, [Bb]: { name: 'B', at: now }, [M]: { name: 'M', at: now } };
  const room = {
    meta: { host: H, hostName: 'H', mission: 'test' },
    members,
    games: { current: { type: 'dig', status: opts.status || 'active', hostUid: H, startedAt: now, maxPlayers: 8,
      joined: { [H]: { name: 'H', at: now }, [A]: { name: 'A', at: now }, [Bb]: { name: 'B', at: now }, [M]: { name: 'M', at: now } } } }
  };
  if (opts.t !== undefined) {
    room.dig = { cfg: { seed: 42, t0: t0For(opts.t), n: N_PLAYERS, ver: 2,
      players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' }, [Bb]: { i: 2, name: 'B' } } } };
    if (opts.dig) Object.assign(room.dig, opts.dig);
  }
  await rootDb.ref(R).set(room);
}
const pose = (x, y, extra) => Object.assign({ x, y, fx: 0, fy: 1, f: 0, at: TS }, extra || {});
const storedPose = (x, y, agoMs) => ({ x, y, fx: 0, fy: 1, f: 0, at: Date.now() - (agoMs || 0) });
const claim = (id, x, y, extra) => Object.assign({ i: Number(id), at: TS, x, y }, extra || {});
const popv = (x, y, extra) => Object.assign({ at: TS, x, y }, extra || {});
const power = (k, x, y) => ({ k, at: TS, x, y, fx: 0, fy: 1 });
const sc = (id, x, y, agoMs) => ({ i: Number(id), at: Date.now() - (agoMs || 2000), x, y });   // a stored (seeded) claim

// Every claim / pop-out / power use goes in ONE multi-path update at dig/ together with q/$uid advanced by one.
const evPath = (kind, uid, id) => kind === 'e' ? 'e/' + uid + '/' + id : kind + '/' + id + '/' + uid;
async function qn(uid) { return (await rootDb.ref(D + '/q/' + uid + '/n').once('value')).val() || 0; }
async function ev(uid, kind, id, payload, qOver, extraPaths) {
  const n = (await qn(uid)) + 1;
  const upd = Object.assign({ [evPath(kind, uid, id)]: payload, ['q/' + uid]: Object.assign({ n, at: TS, k: kind, i: Number(id) }, qOver || {}) }, extraPaths || {});
  return db[uid].ref(D).update(upd);
}
const doClaim = (uid, id, x, y, extra, qOver) => ev(uid, 'c', id, claim(id, x, y, extra), qOver);
const doPop = (uid, id, x, y, qOver) => ev(uid, 'o', id, popv(x, y), qOver);
const doPower = (uid, src, k, x, y, qOver) => ev(uid, 'e', src, power(k, x, y), qOver);
const qOnly = (uid, q) => db[uid].ref(D + '/q/' + uid).set(Object.assign({ at: TS }, q));

async function loadRules() {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  const body = await res.text();
  if (!res.ok) throw new Error('emulator rejected the rules file: ' + body);
}

async function main() {
  const drift = gen.check();
  if (drift.length) { drift.forEach((d) => console.log('DRIFT — ' + d)); throw new Error('rules/dig.js drift; re-run the generator first'); }
  await loadRules();
  const PX = 2300;   // a y well inside the band at t = 60 (ceil 2100, band 2076..2644)

  // ── host start / cfg ──
  const startUpdate = (t0) => ({
    ['games/current/status']: 'active',
    ['dig/cfg']: { seed: 7, t0, n: 2, ver: 2, players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' } } }
  });
  await seed({ status: 'inviting' });
  await expect('cfg', 'host starts: status=active + cfg with t0 = server now', true, () => db[H].ref(R).update(startUpdate(TS)));
  for (const [label, ver, shouldPass] of [['ver 2 (DIG_VER)', 2, true], ['ver 1', 1, false], ['ver 3', 3, false], ['ver as the string "2"', '2', false], ['ver 2.5', 2.5, false], ['ver true', true, false]]) {
    await seed({ status: 'inviting' });
    await expect('cfg', 'cfg with ' + label, shouldPass, () => db[H].ref(R).update(Object.assign(startUpdate(TS), { 'dig/cfg': { seed: 7, t0: TS, n: 2, ver, players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' } } } })));
  }
  await seed({ status: 'inviting' });
  await expect('cfg', 'cfg without a ver', false, () => db[H].ref(R).update({ 'games/current/status': 'active', 'dig/cfg': { seed: 7, t0: TS, n: 2, players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' } } } }));
  await seed({ status: 'inviting' });
  await expect('cfg', 'host back-dates t0 by 60 s', false, () => db[H].ref(R).update(startUpdate(Date.now() - 60000)));
  await seed({ status: 'inviting' });
  await expect('cfg', 'host forges t0 30 s in the future', false, () => db[H].ref(R).update(startUpdate(Date.now() + 30000)));
  await seed({ status: 'inviting' });
  await expect('cfg', 'host writes cfg without flipping status to active', false, () => db[H].ref(D + '/cfg').set(startUpdate(TS)['dig/cfg']));
  await seed({ status: 'inviting' });
  await expect('cfg', 'non-host player writes cfg', false, () => db[A].ref(R).update(startUpdate(TS)));
  await seed({ status: 'inviting' });
  await expect('cfg', 'non-host writes only dig/cfg', false, () => db[A].ref(D + '/cfg').set(startUpdate(TS)['dig/cfg']));
  await seed({ status: 'inviting' });
  await expect('cfg', 'cfg lists a uid that never joined', false, () => db[H].ref(R).update({ 'games/current/status': 'active',
    'dig/cfg': { seed: 7, t0: TS, n: 2, ver: 2, players: { [H]: { i: 0, name: 'H' }, [O]: { i: 1, name: 'O' } } } }));
  await seed({ status: 'inviting' });
  await expect('cfg', 'cfg n = 9', false, () => db[H].ref(R).update({ 'games/current/status': 'active',
    'dig/cfg': { seed: 7, t0: TS, n: 9, ver: 2, players: { [H]: { i: 0, name: 'H' } } } }));
  await seed({ status: 'inviting' });
  await expect('cfg', 'cfg player index i >= n', false, () => db[H].ref(R).update({ 'games/current/status': 'active',
    'dig/cfg': { seed: 7, t0: TS, n: 2, ver: 2, players: { [H]: { i: 0, name: 'H' }, [A]: { i: 2, name: 'A' } } } }));
  await seed({ status: 'inviting' });
  await expect('cfg', 'cfg player name 41 chars', false, () => db[H].ref(R).update({ 'games/current/status': 'active',
    'dig/cfg': { seed: 7, t0: TS, n: 2, ver: 2, players: { [H]: { i: 0, name: 'x'.repeat(41) }, [A]: { i: 1, name: 'A' } } } }));
  await seed({ status: 'inviting' });
  await expect('cfg', 'cfg with an extra key', false, () => db[H].ref(R).update({ 'games/current/status': 'active',
    'dig/cfg': { seed: 7, t0: TS, n: 2, ver: 2, evil: 1, players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' } } } }));
  await seed({ t: 60 });
  await expect('cfg', 'host rewrites cfg/seed mid-match', false, () => db[H].ref(D + '/cfg/seed').set(99));
  await expect('cfg', 'host restarts the clock (cfg/t0 = now) mid-match', false, () => db[H].ref(D + '/cfg/t0').set(TS));
  await expect('cfg', 'host removes a rival from cfg/players mid-match', false, () => db[H].ref(D + '/cfg/players/' + Bb).remove());
  await expect('cfg', 'host deletes cfg mid-match', false, () => db[H].ref(D + '/cfg').remove());
  await expect('cfg', 'host wipes dig/ mid-match', false, () => db[H].ref(D).remove());
  await seed({ t: 60, dig: { p: { [A]: storedPose(240, PX) } } });
  await expect('cfg', "host writes another player's pose", false, () => db[H].ref(D + '/p/' + A).set(pose(250, PX)));
  await seed({ status: 'finished' });
  await expect('cfg', 'host writes dig/ with claims in it (root-level write)', false, () => db[H].ref(D).set({ cfg: { seed: 1, t0: TS, n: 2, ver: 2, players: {} }, c: { 5: { [H]: claim(5, 0, 0) } } }));
  await seed({ status: 'finished' });
  await expect('cfg', 'host writes dig/ with a q counter in it (root-level write)', false, () => db[H].ref(D).set({ cfg: { seed: 1, t0: TS, n: 2, ver: 2, players: {} }, q: { [H]: { n: 1, at: TS, k: 'c', i: 5 } } }));
  await seed({ t: (X.endMs + B.WIPE_GRACE_MS + 2000 - B.LEAD_MS) / 1000, status: 'finished', dig: { c: { 5: { [A]: { at: 1, x: 1, y: 1, i: 5 } } }, q: { [A]: { n: 1, at: 1, k: 'c', i: 5 } } } });
  await expect('cfg', 'host reset after end+grace: games/current reset + digResult null + dig null', true, () => db[H].ref(R).update({
    'games/current/type': 'dig', 'games/current/status': 'inviting', 'games/current/digResult': null, 'games/current/winnerUid': null, dig: null }));

  // ── membership ──
  await seed({ t: -1 });
  await expect('member', 'player writes own first pose at spawn', true, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1), B.SPAWN_Y)));
  await expect('member', "player writes another player's pose", false, () => db[A].ref(D + '/p/' + Bb).set(pose(spawnX(2), B.SPAWN_Y)));
  await expect('member', 'room member who is not in cfg/players writes a pose', false, () => db[M].ref(D + '/p/' + M).set(pose(spawnX(1), B.SPAWN_Y)));
  await expect('member', 'non-member writes a pose', false, () => db[O].ref(D + '/p/' + O).set(pose(spawnX(1), B.SPAWN_Y)));
  await expect('member', 'non-member writes a pop (+ q)', false, () => doPop(O, 7, spawnX(1), B.SPAWN_Y));
  await rootDb.ref(R + '/members/' + Bb).remove();
  await expect('member', 'cfg player who left the room (members/uid gone) writes a pose', false, () => db[Bb].ref(D + '/p/' + Bb).set(pose(spawnX(2), B.SPAWN_Y)));
  await expect('member', '... but can still write its leave record', true, () => db[Bb].ref(D + '/l/' + Bb).set({ at: TS, won: false }));
  await seed({ t: -1, status: 'finished' });
  await expect('member', 'pose while games/current/status is not active', false, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1), B.SPAWN_Y)));
  await seed({ t: -4 });
  await expect('member', 'first pose before t0 + 3 s', false, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1), B.SPAWN_Y)));

  // ── spawn ──
  await seed({ t: -1 });
  await expect('spawn', 'first pose 60 px off the spawn x', false, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1) + 60, B.SPAWN_Y)));
  await expect('spawn', 'first pose 120 px below the spawn y', false, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1), B.SPAWN_Y + 120)));
  await expect('spawn', 'first pose inside the spawn box (+30, +30)', true, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1) + 30, B.SPAWN_Y + 30)));
  await seed({ t: 30 });   // late loader: an idle drill rides the cave-in at about ceil + 41
  await expect('spawn', 'late first pose at t=30 at spawn x riding the cave-in (ceil+45)', true, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1), ceil(30) + 45)));
  await seed({ t: 30 });
  await expect('spawn', 'late first pose at t=30 deep in the band (ceil+200)', false, () => db[A].ref(D + '/p/' + A).set(pose(spawnX(1), ceil(30) + 200)));

  // ── pose speed / band ──  (stored pose 1000 ms old: side/up <= 0.34*dt+40 = 380, down <= 0.46*dt+40 = 500)
  const withOld = (x, y) => seed({ t: 60, dig: { p: { [A]: storedPose(x, y, 1000) } } });
  await withOld(40, 2120);
  await expect('speed', 'teleport sideways 420 px in 1 s', false, () => db[A].ref(D + '/p/' + A).set(pose(460, 2120)));
  await withOld(100, 2120);
  await expect('speed', 'sideways 330 px in 1 s (boosted tunnel speed)', true, () => db[A].ref(D + '/p/' + A).set(pose(430, 2120)));
  await withOld(240, 2090);
  await expect('speed', 'legal fast carry: 470 px down in 1 s (boost 340 + cave-in push 120)', true, () => db[A].ref(D + '/p/' + A).set(pose(240, 2090 + 470)));
  await withOld(240, 2090);
  await expect('speed', 'teleport down 520 px in 1 s (> carry bound, still inside the band)', false, () => db[A].ref(D + '/p/' + A).set(pose(240, 2090 + 520)));
  await withOld(240, 2550);
  await expect('speed', 'up 330 px in 1 s', true, () => db[A].ref(D + '/p/' + A).set(pose(240, 2550 - 330)));
  await withOld(240, 2550);
  await expect('speed', 'up 440 px in 1 s (no carry upward)', false, () => db[A].ref(D + '/p/' + A).set(pose(240, 2550 - 440)));
  await withOld(240, 2120);
  await expect('speed', 'pose above the cave-in front (ceil - 50)', false, () => db[A].ref(D + '/p/' + A).set(pose(240, ceil(60) - 50)));
  await withOld(240, 2550);
  await expect('speed', 'pose below the floor (ceil + 580)', false, () => db[A].ref(D + '/p/' + A).set(pose(240, ceil(60) + 580)));
  await withOld(240, 2300);
  await expect('speed', 'pose x = 500 (outside the 480 px shaft)', false, () => db[A].ref(D + '/p/' + A).set(pose(500, 2300)));
  await expect('speed', 'pose with client time instead of server time', false, () => db[A].ref(D + '/p/' + A).set(pose(240, 2300, { at: Date.now() - 5000 })));
  await expect('speed', 'pose with an extra key', false, () => db[A].ref(D + '/p/' + A).set(pose(240, 2300, { score: 99 })));
  await expect('speed', 'pose fx = 2', false, () => db[A].ref(D + '/p/' + A).set(pose(240, 2300, { fx: 2 })));
  await expect('speed', 'pose flags f = 256', false, () => db[A].ref(D + '/p/' + A).set(pose(240, 2300, { f: 256 })));
  await expect('speed', 'player deletes own pose', false, () => db[A].ref(D + '/p/' + A).remove());
  await seed({ t: 183, dig: { p: { [A]: storedPose(240, ceil(183) + 100, 1000) } } });
  await expect('speed', 'pose after the end (t = 183 s)', false, () => db[A].ref(D + '/p/' + A).set(pose(240, ceil(183) + 100)));

  // ── claims ── (each through doClaim: c/$id/$uid + q/$uid in one multi-path update)
  const fresh = (t, extra) => seed({ t, dig: Object.assign({ p: { [A]: storedPose(240, PX, 100), [Bb]: storedPose(300, PX, 100) } }, extra || {}) });
  await fresh(60);
  await expect('claim', 'base item 5 claimed by self, at the pose', true, () => doClaim(A, 5, 240, PX));
  await expect('claim', 'claimant re-writes its own claim 5 (q advanced)', false, () => doClaim(A, 5, 240, PX));
  await expect('claim', "claim written under a rival's uid (c/6/Bob by Alice)", false, () => db[A].ref(D).update({ ['c/6/' + Bb]: claim(6, 240, PX), ['q/' + A]: { n: 2, at: TS, k: 'c', i: 6 } }));
  await expect('claim', 'claim deleted by the claimant', false, () => db[A].ref(D + '/c/5/' + A).remove());
  await expect('claim', 'claim deleted by a rival', false, () => db[Bb].ref(D + '/c/5/' + A).remove());
  await expect('claim', 'claim 61+ px from the stored pose (x + 80)', false, () => doClaim(A, 6, 320, PX));
  await expect('claim', 'claim 61+ px from the stored pose (y - 90)', false, () => doClaim(A, 6, 240, PX - 90));
  await expect('claim', 'claim 50 px from the stored pose', true, () => doClaim(A, 6, 240 + 50, PX));
  await expect('claim', 'claim whose i does not match its key', false, () => db[A].ref(D).update({ ['c/7/' + A]: claim(8, 240, PX), ['q/' + A]: { n: 3, at: TS, k: 'c', i: 7 } }));
  await expect('claim', "claim key with a leading zero ('0123')", false, () => ev(A, 'c', '0123', claim(123, 240, PX)));
  await expect('claim', 'claim key 7 digits', false, () => doClaim(A, 1000000, 240, PX));
  await expect('claim', 'claim with client time', false, () => doClaim(A, 9, 240, PX, { at: Date.now() - 5000 }));
  await expect('claim', 'claim with an extra key (value)', false, () => doClaim(A, 9, 240, PX, { v: 15 }));
  await expect('claim', 'claim with the old u field', false, () => doClaim(A, 9, 240, PX, { u: A }));
  await expect('claim', 'id 11082 (largest possible base id)', true, () => doClaim(A, 11082, 240, PX));
  await expect('claim', 'id 11083 (gap between base and waves)', false, () => doClaim(A, 11083, 240, PX));
  await expect('claim', 'id 50000 (gap between base and waves)', false, () => doClaim(A, 50000, 240, PX));
  await expect('claim', 'wave k=39 j=0 (ready 59.05 s) at t=60', true, () => doClaim(A, 100312, 240, PX));
  await expect('claim', 'wave k=39 j=2 at t=60', true, () => doClaim(A, 100314, 240, PX));
  await expect('claim', 'wave k=39 j=3 (no such item: at most 3 per wave)', false, () => doClaim(A, 100315, 240, PX));
  await expect('claim', 'wave k=40 (ready 60.55 s) at t=60: before readyAt', false, () => doClaim(A, 100320, 240, PX));
  await expect('claim', 'wave k=121 (past the last wave)', false, () => doClaim(A, 100968, 240, PX));
  await expect('claim', 'wave k=0 (waves start at k=1)', false, () => doClaim(A, 100001, 240, PX));
  await expect('claim', 'gold rush 0 j=15 (ready 28.8 s) at t=60', true, () => doClaim(A, 200015, 240, PX));
  await expect('claim', 'gold rush 0 j=16 (only 16 items)', false, () => doClaim(A, 200016, 240, PX));
  await expect('claim', 'gold rush 3 (event at 100 s) at t=60', false, () => doClaim(A, 200192, 240, PX));
  await expect('claim', 'gold rush with k=1 (k=1 is a surge, not gold)', false, () => doClaim(A, 200064, 240, PX));
  await expect('claim', 'surge 1 j=8 (n=3: 9 orbs) at t=60', true, () => doClaim(A, 300072, 240, PX));
  await expect('claim', 'surge 1 j=9 (n=3: only 9 orbs)', false, () => doClaim(A, 300073, 240, PX));
  await expect('claim', 'jackpot 400002 at t=60 (ready 77.1 s)', false, () => doClaim(A, 400002, 240, PX));
  await expect('claim', 'jackpot with the wrong k (400001)', false, () => doClaim(A, 400001, 240, PX));
  await expect('claim', 'id 999999', false, () => doClaim(A, 999999, 240, PX));
  await fresh(52.5);
  await expect('claim', 'surge 1 j=0 at t=52.5 (ready 52.5 s, within the 150 ms slack)', true, () => doClaim(A, 300064, 240, PX));
  await fresh(80);
  // the pose seeded at PX is above the band at t=80 (ceil 2933); re-seed a pose inside the band
  await rootDb.ref(D + '/p/' + A).set(storedPose(240, ceil(80) + 200, 100));
  await expect('claim', 'jackpot 400002 at t=80', true, () => doClaim(A, 400002, 240, ceil(80) + 200));
  await fresh(-1, { p: { [A]: storedPose(spawnX(1), B.SPAWN_Y, 100) } });
  await expect('claim', 'claim during the lead-in (t = -1 s)', false, () => doClaim(A, 5, spawnX(1), B.SPAWN_Y));
  await seed({ t: 182, dig: { p: { [A]: storedPose(240, ceil(182) + 100, 100) } } });
  await expect('claim', 'claim after the end (t = 182 s)', false, () => doClaim(A, 5, 240, ceil(182) + 100));
  await seed({ t: 60, dig: { p: { [A]: storedPose(240, PX, 3000) } } });
  await expect('claim', 'claim with a stale pose (accepted 3 s ago)', false, () => doClaim(A, 5, 240, PX));
  await seed({ t: 60 });
  await expect('claim', 'claim with no pose at all', false, () => doClaim(A, 5, 240, PX));
  await expect('claim', 'claim by a non-member', false, () => doClaim(O, 5, 240, PX));
  await rootDb.ref(D + '/p/' + M).set(storedPose(240, PX, 100));
  await expect('claim', 'claim by a room member who is not in cfg/players', false, () => doClaim(M, 5, 240, PX));

  // ── multi-claimant ──
  await fresh(60);
  await expect('multi', 'Alice claims 5', true, () => doClaim(A, 5, 240, PX));
  await expect('multi', 'Bob claims the same id 5 after Alice (no longer blocked)', true, () => doClaim(Bb, 5, 300, PX));
  await expect('multi', 'Alice claims 5 a second time', false, () => doClaim(A, 5, 240, PX));
  await expect('multi', 'Bob claims 5 a second time', false, () => doClaim(Bb, 5, 300, PX));
  await expect('multi', 'host (a third player, pose seeded) claims 5 too', true, async () => {
    await rootDb.ref(D + '/p/' + H).set(storedPose(200, PX, 100)); return doClaim(H, 5, 200, PX); });
  {
    const c5 = (await rootDb.ref(D + '/c/5').once('value')).val() || {};
    const order = Object.keys(c5).map((u) => ({ u, at: c5[u].at })).sort((a, b) => a.at - b.at || (a.u < b.u ? -1 : a.u > b.u ? 1 : 0)).map((r) => r.u);
    await expect('multi', 'c/5 holds 3 claims ordered by server at: ' + order.join(' < '), true, async () => {
      if (order.join() !== [A, Bb, H].join()) throw new Error('order ' + order.join()); });
  }

  // ── multi-path evaluation (empirical): newData = merged tree after the whole update, root/data = before it ──
  await fresh(60);
  await expect('multipath', 'claim + q in ONE update (each rule sees the other path in newData)', true, () => doClaim(A, 20, 240, PX));
  await expect('multipath', 'q advanced alone, claim to follow in a 2nd update (q requires its event in the same update)', false, () => qOnly(A, { n: 2, k: 'c', i: 21 }));
  await rootDb.ref(D + '/q/' + A).set({ n: 2, at: Date.now(), k: 'c', i: 21 });   // q advanced earlier, outside the rules
  await expect('multipath', '... then claim 21 alone, q already at 2 (rules compare against root = pre-update)', false, () => db[A].ref(D + '/c/21/' + A).set(claim(21, 240, PX)));
  await expect('multipath', 'claim with no q at all', false, () => db[Bb].ref(D + '/c/22/' + Bb).set(claim(22, 300, PX)));
  await expect('multipath', 'TWO claims (22, 23) in one update with ONE q advance', false, () => db[A].ref(D).update({
    ['c/22/' + A]: claim(22, 240, PX), ['c/23/' + A]: claim(23, 240, PX), ['q/' + A]: { n: 3, at: TS, k: 'c', i: 22 } }));
  await expect('multipath', 'claim + pop-out in one update with ONE q advance', false, () => db[A].ref(D).update({
    ['c/22/' + A]: claim(22, 240, PX), ['o/23/' + A]: popv(240, PX), ['q/' + A]: { n: 3, at: TS, k: 'c', i: 22 } }));
  await expect('multipath', 'the same update set at the room level (paths dig/c/.., dig/q/..)', true, () => db[A].ref(R).update({
    ['dig/c/22/' + A]: claim(22, 240, PX), ['dig/q/' + A]: { n: 3, at: TS, k: 'c', i: 22 } }));

  // ── q counter ──
  const withQ = (n, t, extra) => fresh(t === undefined ? 60 : t, Object.assign({ q: { [A]: { n, at: Date.now() - 1000, k: 'c', i: 0 } } }, extra || {}));
  await withQ(3);
  await expect('q', 'stored n=3: claim with n=5 (skip)', false, () => doClaim(A, 5, 240, PX, null, { n: 5 }));
  await expect('q', 'stored n=3: claim with n=3 (repeat)', false, () => doClaim(A, 5, 240, PX, null, { n: 3 }));
  await expect('q', 'stored n=3: claim with n=2 (rewind)', false, () => doClaim(A, 5, 240, PX, null, { n: 2 }));
  await expect('q', 'stored n=3: claim with n=4', true, () => doClaim(A, 5, 240, PX, null, { n: 4 }));
  await fresh(60);
  await expect('q', 'no q yet: first claim with n=2', false, () => doClaim(A, 5, 240, PX, null, { n: 2 }));
  await expect('q', 'no q yet: first claim with n=0', false, () => doClaim(A, 5, 240, PX, null, { n: 0 }));
  await expect('q', 'q.n as a string', false, () => doClaim(A, 5, 240, PX, null, { n: '1' }));
  await expect('q', 'q.at = client time', false, () => doClaim(A, 5, 240, PX, null, { at: Date.now() - 5000 }));
  await expect('q', 'q.i names a different id (claim 5, q.i 6)', false, () => doClaim(A, 5, 240, PX, null, { i: 6 }));
  await expect('q', "q.k = 'o' for a claim", false, () => doClaim(A, 5, 240, PX, null, { k: 'o' }));
  await expect('q', "q.k = 'x'", false, () => doClaim(A, 5, 240, PX, null, { k: 'x' }));
  await expect('q', 'q with an extra key', false, () => doClaim(A, 5, 240, PX, null, { s: 1 }));
  await expect('q', "claim with the advance written to the RIVAL's q", false, () => db[A].ref(D).update({ ['c/5/' + A]: claim(5, 240, PX), ['q/' + Bb]: { n: 1, at: TS, k: 'c', i: 5 } }));
  await expect('q', 'q written alone (no event in the update): denied by design', false, () => qOnly(A, { n: 1, k: 'c', i: 5 }));
  await expect('q', 'q written alone naming an event that already exists', false, async () => {
    await doClaim(A, 5, 240, PX); return qOnly(A, { n: 2, k: 'c', i: 5 }); });
  await expect('q', 'q deleted', false, () => db[A].ref(D + '/q/' + A).remove());
  await expect('q', 'q.n deleted', false, () => db[A].ref(D + '/q/' + A + '/n').remove());
  await expect('q', 'q by a non-member (with a claim)', false, () => doClaim(O, 6, 240, PX));
  await expect('q', 'whole dig/q set by a player', false, () => db[A].ref(D + '/q').set({ [A]: { n: 9, at: TS, k: 'c', i: 6 } }));
  // cap n <= 30 + (now - t0)/200. t = 0.1 -> now - t0 = 6100 -> 60.5 -> n <= 60; t = 60.1 -> 66100 -> 360.5 -> n <= 360
  await withQ(59, 0.1, { p: { [A]: storedPose(spawnX(1), B.SPAWN_Y + 5, 100) } });
  await expect('q-cap', 't=0.1 s, cap 60: n=60', true, () => doClaim(A, 5, spawnX(1), B.SPAWN_Y + 5));
  await expect('q-cap', 't=0.1 s, cap 60: n=61', false, () => doClaim(A, 6, spawnX(1), B.SPAWN_Y + 5));
  await withQ(359, 60.1);
  await expect('q-cap', 't=60.1 s, cap 360: n=360', true, () => doClaim(A, 5, 240, PX));
  await expect('q-cap', 't=60.1 s, cap 360: n=361', false, () => doClaim(A, 6, 240, PX));
  await expect('q-cap', '... and Bob (own counter) is unaffected', true, () => doClaim(Bb, 6, 300, PX));

  // ── flood: Alice tries to claim every base id 0..11082 as fast as she can ──
  {
    const FLOOD_T = 1;
    await fresh(FLOOD_T);
    const t0 = (await rootDb.ref(D + '/cfg/t0').once('value')).val();
    const keep = setInterval(() => { rootDb.ref(D + '/p').update({ [A + '/at']: Date.now(), [Bb + '/at']: Date.now() }).catch(() => {}); }, 400);
    const capAt = (ms) => Math.floor(B.Q_BURST + (ms - t0) / B.Q_EVERY_MS);
    const startMs = Date.now(), capStart = capAt(startMs);
    let ok = 0, denied = 0, firstDeny = -1, firstDenyMs = 0;
    const accMs = [];
    for (let id = 0; id <= X.baseMax; id++) {
      const n = ok + 1;
      const passed = await attempt(() => db[A].ref(D).update({ ['c/' + id + '/' + A]: claim(id, 240, PX), ['q/' + A]: { n, at: TS, k: 'c', i: id } }));
      if (passed) { ok++; accMs.push(Date.now()); } else { denied++; if (firstDeny < 0) { firstDeny = id; firstDenyMs = Date.now(); } }
    }
    const endMs = Date.now();
    clearInterval(keep);
    const capEnd = capAt(endMs), secs = (endMs - startMs) / 1000;
    const lateRate = accMs.filter((m) => m > startMs + 2000).length / Math.max(0.001, (endMs - startMs - 2000) / 1000);
    console.log('  flood: ' + (X.baseMax + 1) + ' attempts in ' + secs.toFixed(1) + ' s; accepted ' + ok + ', denied ' + denied +
      '; first denial at attempt #' + firstDeny + '; cap ' + capStart + ' at start, ' + capEnd + ' at end; steady accept rate ' + lateRate.toFixed(2) + '/s');
    await expect('flood', 'all ' + (X.baseMax + 1) + ' base ids: accepted (' + ok + ') never exceeds the cap at the end (' + capEnd + ')', true, async () => { if (ok > capEnd) throw new Error('over cap'); });
    await expect('flood', 'first denial at attempt #' + firstDeny + ', i.e. exactly when n passed the cap (' + capStart + '..' + capAt(firstDenyMs) + ')', true, async () => { if (firstDeny < capStart || firstDeny > capAt(firstDenyMs)) throw new Error('first deny at ' + firstDeny); });
    await expect('flood', 'denied ' + denied + ' of ' + (X.baseMax + 1), true, async () => { if (denied < X.baseMax + 1 - capEnd) throw new Error('too few denied'); });
    await expect('flood', 'after the cap, accepts settle near 5/s (' + lateRate.toFixed(2) + '/s, must be <= 5.5)', true, async () => { if (lateRate > 5.5) throw new Error('rate'); });
    await rootDb.ref(D + '/p').update({ [A + '/at']: Date.now(), [Bb + '/at']: Date.now() });
    await expect('flood', 'Bob claims id 0 (flooded by Alice)', true, () => doClaim(Bb, 0, 300, PX));
    await expect('flood', 'Bob claims id ' + X.baseMax + ' (attempted by Alice)', true, () => doClaim(Bb, X.baseMax, 300, PX));
    await expect('flood', 'Bob claims id ' + (capStart - 1) + ' (accepted for Alice)', true, () => doClaim(Bb, capStart - 1, 300, PX));
  }

  // ── pop-outs ── (o/$id/$uid, multi-claimant, counted in q)
  await fresh(60);
  await expect('pop', 'pop 7 by self', true, () => doPop(A, 7, 240, PX));
  await expect('pop', 'pop 7 again by self', false, () => doPop(A, 7, 240, PX));
  await expect('pop', 'pop 7 by a rival too (multi-claimant)', true, () => doPop(Bb, 7, 300, PX));
  await expect('pop', 'claim 7 right after the pops (landing time is a client / CF check now)', true, () => doClaim(A, 7, 240, PX));
  await expect('pop', 'pop without a q advance', false, () => db[A].ref(D + '/o/8/' + A).set(popv(240, PX)));
  await expect('pop', "pop with q.k = 'c'", false, () => doPop(A, 8, 240, PX, { k: 'c' }));
  await expect('pop', 'pop 100 px from the stored pose', false, () => doPop(A, 8, 340, PX));
  await expect('pop', 'pop of a wave id (only base items pop)', false, () => doPop(A, 100312, 240, PX));
  await expect('pop', "pop written under a rival's uid", false, () => db[A].ref(D).update({ ['o/8/' + Bb]: popv(240, PX), ['q/' + A]: { n: 3, at: TS, k: 'o', i: 8 } }));
  await expect('pop', 'pop with the old u field', false, () => ev(A, 'o', 8, popv(240, PX, { u: A })));
  await expect('pop', 'pop deleted', false, () => db[A].ref(D + '/o/7/' + A).remove());
  await fresh(-1, { p: { [A]: storedPose(spawnX(1), B.SPAWN_Y, 100) } });
  await expect('pop', 'pop during the lead-in', false, () => doPop(A, 7, spawnX(1), B.SPAWN_Y));

  // ── powers ── (e/$uid/$src, needs the user's OWN claim on $src, counted in q)
  await fresh(60, { c: { 5: { [A]: sc(5, 240, PX), [Bb]: sc(5, 300, PX, 1000) }, 6: { [Bb]: sc(6, 300, PX) }, 9: { [A]: sc(9, 240, PX) },
    300072: { [A]: sc(300072, 240, PX) }, 100312: { [A]: sc(100312, 240, PX) } } });
  await expect('power', 'use bubble 5 claimed by self (bomb)', true, () => doPower(A, 5, 'bomb', 240, PX));
  await expect('power', 'use bubble 5 a second time', false, () => doPower(A, 5, 'shield', 240, PX));
  await expect('power', 'Bob also claimed 5 (later): his use is accepted, the CF decides who held it', true, () => doPower(Bb, 5, 'bomb', 300, PX));
  await expect('power', 'use bubble 6 claimed only by a rival', false, () => doPower(A, 6, 'bomb', 240, PX));
  await expect('power', 'use bubble 8 never claimed', false, () => doPower(A, 8, 'bomb', 240, PX));
  await expect('power', 'use a surge orb claimed by self', true, () => doPower(A, 300072, 'magnet', 240, PX));
  await expect('power', 'use a wave diamond as a power', false, () => doPower(A, 100312, 'boost', 240, PX));
  await expect('power', "write a power use under a rival's uid", false, () => db[A].ref(D).update({ ['e/' + Bb + '/9']: power('bomb', 240, PX), ['q/' + A]: { n: 3, at: TS, k: 'e', i: 9 } }));
  await expect('power', "rival uses A's bubble 9 under its own uid", false, () => doPower(Bb, 9, 'bomb', 300, PX));
  await expect('power', "unknown power kind 'nuke'", false, () => doPower(A, 9, 'nuke', 240, PX));
  await expect('power', 'power use without a q advance', false, () => db[A].ref(D + '/e/' + A + '/9').set(power('bomb', 240, PX)));
  await expect('power', "power use with q.k = 'c'", false, () => doPower(A, 9, 'bomb', 240, PX, { k: 'c' }));
  await expect('power', 'claim + use of the same bubble in one update', false, () => ev(A, 'e', 10, power('bomb', 240, PX), null, { ['c/10/' + A]: claim(10, 240, PX) }));
  await expect('power', 'power use deleted', false, () => db[A].ref(D + '/e/' + A + '/5').remove());
  await expect('power', 'power used 100 px from the stored pose', false, () => doPower(A, 9, 'bomb', 340, PX));

  // ── world hash ──
  await fresh(-1);
  await expect('hash', 'hash written once', true, () => db[A].ref(D + '/h/' + A).set('9f3a1c22'));
  await expect('hash', 'hash written twice', false, () => db[A].ref(D + '/h/' + A).set('00000000'));
  await expect('hash', "hash under a rival's uid", false, () => db[A].ref(D + '/h/' + Bb).set('9f3a1c22'));
  await expect('hash', 'hash 17 chars', false, () => db[Bb].ref(D + '/h/' + Bb).set('x'.repeat(17)));

  // ── leave ──
  await fresh(60, { c: { 5: { [A]: sc(5, 240, PX) } } });
  await expect('leave', "leave record for a rival", false, () => db[Bb].ref(D + '/l/' + A).set({ at: TS, won: false }));
  await expect('leave', 'leave record with client time', false, () => db[A].ref(D + '/l/' + A).set({ at: Date.now() - 5000, won: false }));
  await expect('leave', 'leave record with won as a string', false, () => db[A].ref(D + '/l/' + A).set({ at: TS, won: 'yes' }));
  await expect('leave', 'leave record by a non-player member', false, () => db[M].ref(D + '/l/' + M).set({ at: TS, won: false }));
  await expect('leave', 'leave record by self with server time', true, () => db[A].ref(D + '/l/' + A).set({ at: TS, won: false }));
  await expect('leave', 'leave record written twice', false, () => db[A].ref(D + '/l/' + A).set({ at: TS, won: true }));
  await expect('leave', 'leave record deleted (to rejoin)', false, () => db[A].ref(D + '/l/' + A).remove());
  await expect('leave', 'pose after leaving', false, () => db[A].ref(D + '/p/' + A).set(pose(240, PX)));
  await expect('leave', 'claim after leaving', false, () => doClaim(A, 6, 240, PX));
  await expect('leave', 'pop after leaving', false, () => doPop(A, 6, 240, PX));
  await expect('leave', 'power use after leaving', false, () => doPower(A, 5, 'bomb', 240, PX));
  await expect('leave', 'hash after leaving', false, () => db[A].ref(D + '/h/' + A).set('9f3a1c22'));
  await expect('leave', 'the other player still writes after A left', true, () => doClaim(Bb, 6, 300, PX));

  // ── key caps ──
  await fresh(60);
  await expect('caps', 'unknown key under dig/ (by host)', false, () => db[H].ref(D + '/scores').set({ [H]: 999 }));
  await expect('caps', 'unknown key under dig/ (by player)', false, () => db[A].ref(D + '/chat').set('hi'));
  await expect('caps', "write to dig/c as a whole (bulk claims)", false, () => db[A].ref(D + '/c').set({ 5: { [A]: claim(5, 240, PX) } }));
  await expect('caps', "write to dig/c/5 as a whole", false, () => db[A].ref(D).update({ 'c/5': { [A]: claim(5, 240, PX) }, ['q/' + A]: { n: 1, at: TS, k: 'c', i: 5 } }));

  // ── games/current ──
  await seed({ status: 'finished' });
  await expect('games/current', "host sets type 'dig'", true, () => db[H].ref(R + '/games/current/type').set('dig'));
  await expect('games/current', "host sets type 'xyz'", false, () => db[H].ref(R + '/games/current/type').set('xyz'));
  await expect('games/current', "host sets type 'memory' (existing type unaffected)", true, () => db[H].ref(R + '/games/current/type').set('memory'));
  await expect('games/current', 'host writes a digResult', false, () => db[H].ref(R + '/games/current/digResult').set([{ uid: H, score: 999 }]));
  await expect('games/current', 'player writes a digResult', false, () => db[A].ref(R + '/games/current/digResult').set([{ uid: A, score: 999 }]));
  await rootDb.ref(R + '/games/current/digResult').set([{ uid: A, name: 'A', score: 3, left: false }]);
  await expect('games/current', 'host clears digResult (start reset)', true, () => db[H].ref(R + '/games/current/digResult').remove());
  await rootDb.ref(R + '/games/current/digResult').set([{ uid: A, name: 'A', score: 3, left: false }]);
  await expect('games/current', 'player clears digResult', false, () => db[A].ref(R + '/games/current/digResult').remove());

  await rootDb.ref(R).remove();   // leave the emulator namespace clean
}

main().then(() => {
  const fails = rows.filter((r) => !r.ok);
  console.log('\n' + rows.length + ' cases, ' + (rows.length - fails.length) + ' passed, ' + fails.length + ' failed');
  process.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(2); });
