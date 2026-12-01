// Rules tests for rooms/$code/bball (Hoops) and the games/current + games/pick additions ('bball' type, bballResult).
// RTDB EMULATOR ONLY. Same harness as firebase/rules-tests-dig/test-dig-rules.js: the Admin SDK with databaseAuthVariableOverride acts
// AS a uid with the security rules applied; the 'root' app bypasses rules and is only used to seed state (including a back-dated cfg/t0
// to simulate elapsed match time). All users are synthetic and exist only in the emulator namespace demo-bball-rules, wiped at the end.
//
// Run (Git Bash, repo root). The emulator needs JDK 21 (system Java 17 will not start it):
//   "/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -jar ~/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9000
//   node firebase/rules-tests-bball/test-bball-rules.js            (BBALL_RULES_EMU=127.0.0.1:<port> to use another port)
// It refuses to run unless the database host is the local emulator, and runs bball-rules-gen.js --check first.
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.BBALL_RULES_EMU || '127.0.0.1:9000';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(EMU)) throw new Error('refusing: not the local emulator');

const path = require('path');
const fs = require('fs');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
const gen = require('./bball-rules-gen.js');
const BballNet = require(path.join(__dirname, '..', '..', 'games', 'bball-net.js'));
const K = gen.CORE, X = gen.derived();

const NS = 'demo-bball-rules';
const PROJECT = 'demo-bball-rules';                      // demo- prefix: never a real project
const DB_URL = 'https://' + NS + '.firebaseio.com';      // only its namespace is used; host is the emulator
const RULES_FILE = process.env.BBALL_RULES_FILE ? path.resolve(process.env.BBALL_RULES_FILE) : path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TS = admin.database.ServerValue.TIMESTAMP;

const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT }, 'root').database();
function asUid(uid, provider) {
  return admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT,
    databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: provider || 'anonymous' } } } }, 'u-' + uid).database();
}
const CODE = 'BBLT1';
const R = 'rooms/' + CODE;
const D = R + '/bball';
// H host (player 0), A guest (anonymous, player 1), Bb real account (player 2), M member who is not a player, O outsider
const H = 'tHost', A = 'tAliceGuest', Bb = 'tBob', M = 'tMemberOnly', O = 'tOutsider';
const db = { [H]: asUid(H, 'anonymous'), [A]: asUid(A, 'anonymous'), [Bb]: asUid(Bb, 'google.com'), [M]: asUid(M, 'anonymous'), [O]: asUid(O, 'anonymous') };
const unauth = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT, databaseAuthVariableOverride: null }, 'unauth').database();

const rows = [];
async function attempt(fn) { try { await fn(); return true; } catch (e) { return false; } }
async function expect(section, label, shouldPass, fn) {
  const passed = await attempt(fn);
  const ok = passed === shouldPass;
  rows.push({ section, label, ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + ' | expect ' + (shouldPass ? 'allow' : 'deny') + ', got ' + (passed ? 'allow' : 'deny'));
}
function check(section, label, cond) { rows.push({ section, label, ok: !!cond }); console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label); }

// t0 so that the match clock now reads `t` seconds (negative = lead-in)
const t0For = (t) => Date.now() - K.LEAD_MS - t * 1000;
let T0 = 0;
// the launch tick whose server time is `aheadMs` from now (ceil: never earlier than asked)
const kAhead = (aheadMs) => Math.ceil((Date.now() + aheadMs - T0 - K.LEAD_MS) / K.STEP_MS);

async function seed(opts) {
  opts = opts || {};
  const now = Date.now();
  await rootDb.ref(R).remove();
  const mem = (n) => ({ name: n, at: now });
  const room = {
    meta: { host: H, hostName: 'H', mission: 'test', createdAt: now },
    members: { [H]: mem('H'), [A]: mem('A'), [Bb]: mem('B'), [M]: mem('M') },
    games: { current: { type: opts.type || 'bball', status: opts.status || 'active', hostUid: H, startedAt: now,
      joined: { [H]: mem('H'), [A]: mem('A'), [Bb]: mem('B'), [M]: mem('M') } } }
  };
  if (opts.t !== undefined) {
    T0 = t0For(opts.t);
    room.bball = { cfg: { seed: 42, t0: T0, n: 3, ver: BballNet.VER, players: Object.assign({ [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' }, [Bb]: { i: 2, name: 'B' } }, opts.players || {}) } };
    if (opts.bball) Object.assign(room.bball, typeof opts.bball === 'function' ? opts.bball() : opts.bball);
  }
  await rootDb.ref(R).set(room);
}
const rec = (k, x, y, extra) => Object.assign({ k, x, y, at: TS }, extra || {});
const stored = (k) => ({ k, x: 0, y: 300, at: Date.now() - 500 });   // a launch already in the database (seeded)
async function qn(uid) { return (await rootDb.ref(D + '/q/' + uid + '/n').once('value')).val() || 0; }
// one launch: in/$uid/$s + q/$uid advanced by one, in ONE multi-path update at bball/ (what NetCore sends)
async function launch(uid, s, r, qOver, extraPaths, asWho) {
  const n = (await qn(uid)) + 1;
  const upd = Object.assign({ ['in/' + uid + '/' + s]: r, ['q/' + uid]: Object.assign({ n, at: TS, k: 'l', i: Number(s) }, qOver || {}) }, extraPaths || {});
  return db[asWho || uid].ref(D).update(upd);
}
const go = (uid, s, ahead, x, y) => launch(uid, s, rec(kAhead(ahead === undefined ? 700 : ahead), x === undefined ? 0 : x, y === undefined ? 300 : y));

async function loadRules() {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules file: ' + await res.text());
}

async function main() {
  const drift = gen.check();
  if (drift.length) { drift.forEach((d) => console.log('DRIFT — ' + d)); throw new Error('rules / bball-net.js drift; re-run the generator first'); }
  await loadRules();
  const players2 = [{ uid: H, name: 'H' }, { uid: A, name: 'A' }];
  const start = (seedV, pl, ts) => BballNet.startUpdates(CODE, seedV === undefined ? 7 : seedV, pl || players2, ts === undefined ? TS : ts);
  const cfgOf = (o) => Object.assign({ seed: 7, t0: TS, n: 2, ver: BballNet.VER, players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'A' } } }, o);
  const startWith = (cfg) => db[H].ref().update({ [R + '/games/current/status']: 'active', [R + '/bball/cfg']: cfg });

  // ── cfg / host start ──
  let S = 'cfg';
  await seed({ status: 'inviting' });
  await expect(S, 'host starts with BballNet.startUpdates (status active + cfg, t0 = server now)', true, () => db[H].ref().update(start()));
  {
    const c = (await rootDb.ref(D + '/cfg').once('value')).val();
    check(S, 'stored cfg: n 2, ver ' + BballNet.VER + ', seats 0/1, t0 within 3 s of now', c && c.n === 2 && c.ver === BballNet.VER && c.players[H].i === 0 && c.players[A].i === 1 && Math.abs(c.t0 - Date.now()) < 3000);
  }
  await expect(S, 'host restarts while a match is live (cfg write-once)', false, () => db[H].ref().update(start(8)));
  await seed({ status: 'inviting' });
  await expect(S, 'guest member A is the host: starts its own match', true, async () => { await rootDb.ref(R + '/meta/host').set(A); return db[A].ref().update(start()); });
  for (const [label, ver, ok] of [['ver 2', 2, false], ['ver 0', 0, false], ['ver as the string "1"', '1', false], ['ver 1.5', 1.5, false]]) {
    await seed({ status: 'inviting' });
    await expect(S, 'cfg with ' + label, ok, () => startWith(cfgOf({ ver })));
  }
  await seed({ status: 'inviting' });
  await expect(S, 'cfg without a ver', false, () => startWith((({ ver, ...c }) => c)(cfgOf({}))));
  await seed({ status: 'inviting' });
  await expect(S, 'host back-dates t0 by 60 s', false, () => db[H].ref().update(start(7, null, Date.now() - 60000)));
  await seed({ status: 'inviting' });
  await expect(S, 'host forges t0 30 s in the future', false, () => db[H].ref().update(start(7, null, Date.now() + 30000)));
  await seed({ status: 'inviting' });
  await expect(S, 'host writes cfg without flipping status to active', false, () => db[H].ref(D + '/cfg').set(cfgOf({})));
  await seed({ status: 'inviting', type: 'dig' });
  await expect(S, "cfg while games/current/type is 'dig'", false, () => db[H].ref().update(start()));
  await seed({ status: 'inviting' });
  await expect(S, 'non-host player starts (startUpdates)', false, () => db[A].ref().update(start()));
  await expect(S, 'non-host writes only bball/cfg', false, () => db[A].ref(D + '/cfg').set(cfgOf({})));
  await expect(S, 'outsider starts', false, () => db[O].ref().update(start()));
  await seed({ status: 'active' });   // the host already flipped status to active, cfg not written yet
  await expect(S, 'non-host player writes bball/cfg while status is already active', false, () => db[A].ref(D + '/cfg').set(cfgOf({})));
  await expect(S, 'non-host player writes bball/ {cfg} while status is already active', false, () => db[A].ref(D).set({ cfg: cfgOf({}) }));
  await expect(S, 'host writes bball/cfg while status is already active', true, () => db[H].ref(D + '/cfg').set(cfgOf({})));
  await seed({ status: 'inviting' });
  await rootDb.ref(R + '/games/current/joined/' + M).remove();
  await expect(S, 'cfg seats a room member who did not join this game', false, () => db[H].ref().update(start(7, [{ uid: H, name: 'H' }, { uid: M, name: 'M' }])));
  await expect(S, 'cfg seats a uid that never joined', false, () => db[H].ref().update(start(7, [{ uid: H, name: 'H' }, { uid: O, name: 'O' }])));
  await rootDb.ref(R + '/games/current/joined/' + O).set({ name: 'O', at: Date.now() });
  await expect(S, 'cfg seats a uid in joined but not in members', false, () => db[H].ref().update(start(7, [{ uid: H, name: 'H' }, { uid: O, name: 'O' }])));
  for (const [label, n, ok] of [['n = 1', 1, false], ['n = 5', 5, false], ['n = 2.5', 2.5, false], ['n as the string "3"', '3', false], ['n = 4 (two seated)', 4, true]]) {
    await seed({ status: 'inviting' });
    await expect(S, 'cfg ' + label, ok, () => startWith(cfgOf({ n })));
  }
  await seed({ status: 'inviting' });
  await expect(S, 'cfg with 4 players (the maximum)', true, () => db[H].ref().update(start(7, [{ uid: H }, { uid: A }, { uid: Bb }, { uid: M }])));
  await seed({ status: 'inviting' });
  await expect(S, 'cfg player index i >= n', false, () => startWith(cfgOf({ players: { [H]: { i: 0, name: 'H' }, [A]: { i: 2, name: 'A' } } })));
  await expect(S, 'cfg player index i = 1.5', false, () => startWith(cfgOf({ players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1.5, name: 'A' } } })));
  await expect(S, 'cfg player name 41 chars', false, () => startWith(cfgOf({ players: { [H]: { i: 0, name: 'H' }, [A]: { i: 1, name: 'x'.repeat(41) } } })));
  await expect(S, 'cfg player with an extra key (score)', false, () => startWith(cfgOf({ players: { [H]: { i: 0, name: 'H', score: 99 }, [A]: { i: 1, name: 'A' } } })));
  await expect(S, 'cfg with an extra key', false, () => startWith(cfgOf({ evil: 1 })));
  await expect(S, 'cfg seed as a string', false, () => startWith(cfgOf({ seed: 'abc' })));
  await seed({ t: 30 });
  await expect(S, 'host rewrites cfg/seed mid-match', false, () => db[H].ref(D + '/cfg/seed').set(99));
  await expect(S, 'host restarts the clock (cfg/t0 = now) mid-match', false, () => db[H].ref(D + '/cfg/t0').set(TS));
  await expect(S, 'host removes a rival from cfg/players mid-match', false, () => db[H].ref(D + '/cfg/players/' + Bb).remove());
  await expect(S, 'host adds a member to cfg/players mid-match', false, () => db[H].ref(D + '/cfg/players/' + M).set({ i: 2, name: 'M' }));
  await expect(S, 'host deletes cfg mid-match', false, () => db[H].ref(D + '/cfg').remove());
  await expect(S, 'player deletes cfg mid-match', false, () => db[A].ref(D + '/cfg').remove());
  await seed({ status: 'finished' });
  await expect(S, 'host writes bball/ with an input in it (no cfg yet)', false, () => db[H].ref(D).set({ cfg: cfgOf({}), in: { [H]: { 0: rec(0, 0, 300) } } }));
  await expect(S, 'host writes bball/ with a q counter in it', false, () => db[H].ref(D).set({ q: { [H]: { n: 1, at: TS, k: 'l', i: 0 } } }));
  await expect(S, 'host writes bball/ with a leave record in it', false, () => db[H].ref(D).set({ l: { [A]: { at: TS } } }));
  await expect(S, 'host writes bball/ with a final hash in it', false, () => db[H].ref(D).set({ fh: { [A]: '0123abcd' } }));

  // ── wipe ── (host may wipe only when there is no cfg, or after t0 + WIPE_AFTER_MS = t0 + 139 s, i.e. match clock 133 s)
  S = 'wipe';
  const wipeT = (X.wipeAfterMs - K.LEAD_MS) / 1000;   // 126.5
  const full = () => ({ in: { [A]: { 0: stored(100) } }, q: { [A]: { n: 1, at: 1, k: 'l', i: 0 } }, l: { [Bb]: { at: 1 } }, fh: { [A]: '0123abcd' } });
  await seed({ t: wipeT - 1.5, bball: full });
  await expect(S, 'host wipes bball/ 1.5 s before t0 + 139 s', false, () => db[H].ref(D).remove());
  await expect(S, 'host removes only bball/in before the wipe time', false, () => db[H].ref(D + '/in').remove());
  await expect(S, 'host removes one input before the wipe time', false, () => db[H].ref(D + '/in/' + A + '/0').remove());
  await expect(S, "host removes a player's leave record before the wipe time", false, () => db[H].ref(D + '/l/' + Bb).remove());
  await seed({ t: wipeT + 1.5, bball: full });
  await expect(S, 'player wipes bball/ after the wipe time', false, () => db[A].ref(D).remove());
  await expect(S, 'member (not host) wipes bball/ after the wipe time', false, () => db[M].ref(D).remove());
  await expect(S, 'after the wipe time: host writes an unknown key bball/scores', false, () => db[H].ref(D + '/scores').set({ [H]: 99 }));
  await expect(S, 'after the wipe time: host injects a launch + q for itself via bball/', false, () => db[H].ref(D).update({ ['in/' + H + '/0']: rec(K.MATCH_TICKS, 0, 300), ['q/' + H]: { n: 1, at: TS, k: 'l', i: 0 } }));
  await expect(S, "after the wipe time: host writes a rival's leave record", false, () => db[H].ref(D + '/l/' + A).set({ at: TS }));
  await expect(S, 'host wipes bball/ 1.5 s after t0 + 139 s', true, () => db[H].ref(D).remove());
  await expect(S, 'no cfg: host writes an unknown key bball/scores', false, () => db[H].ref(D + '/scores').set({ [H]: 99 }));
  await seed({ t: wipeT + 1.5, status: 'active', bball: full });
  await expect(S, 'host reset after the wipe time: games/current reset + bballResult null + bball null (one update)', true, () => db[H].ref(R).update({
    'games/current/type': 'bball', 'games/current/status': 'inviting', 'games/current/bballResult': null, 'games/current/winnerUid': null, bball: null }));
  await seed({ status: 'inviting' });
  await rootDb.ref(D + '/junk').set(1);   // a cfg-less leftover (cannot be written through the rules)
  await expect(S, 'host wipes a cfg-less bball/ at any time', true, () => db[H].ref(D).remove());

  // ── membership / identity ──
  S = 'member';
  await seed({ t: 20 });
  await expect(S, "player writes its own first launch AND a rival's first launch (both q's) in one update", false, () => db[A].ref(D).update({
    ['in/' + A + '/0']: rec(kAhead(700), 0, 300), ['q/' + A]: { n: 1, at: TS, k: 'l', i: 0 }, ['in/' + Bb + '/0']: rec(kAhead(700), 0, 300), ['q/' + Bb]: { n: 1, at: TS, k: 'l', i: 0 } }));
  await expect(S, 'guest (anonymous) player launches', true, () => go(A, 0));
  await expect(S, 'real-account player launches', true, () => go(Bb, 0, 700, 10, 300));
  await expect(S, 'host (also a player) launches', true, () => go(H, 0));
  await expect(S, "player writes a launch under a rival's uid (rival's q)", false, () => launch(Bb, 1, rec(kAhead(700), 0, 300), null, null, A));
  await expect(S, "player writes a rival's launch with its OWN q", false, () => db[A].ref(D).update({ ['in/' + Bb + '/1']: rec(kAhead(700), 0, 300), ['q/' + A]: { n: 2, at: TS, k: 'l', i: 1 } }));
  await expect(S, 'room member who is not in cfg/players launches', false, () => go(M, 0));
  await expect(S, 'non-member launches', false, () => go(O, 0));
  await expect(S, 'unauthenticated launch', false, () => unauth.ref(D).update({ ['in/' + A + '/1']: rec(kAhead(700), 0, 300), ['q/' + A]: { n: 2, at: TS, k: 'l', i: 1 } }));
  await seed({ t: 20, players: { [O]: { i: 2, name: 'O' } } });   // seeded directly: an outsider listed in cfg (cannot happen through the cfg rules)
  await expect(S, 'outsider listed in cfg/players but not a room member launches', false, () => go(O, 0));
  await seed({ t: 20 });
  await rootDb.ref(R + '/members/' + Bb).remove();
  await expect(S, 'cfg player who left the room (members/uid gone) launches', false, () => go(Bb, 0));
  await expect(S, '... but can still write its leave record', true, () => db[Bb].ref(D + '/l/' + Bb).set({ at: TS }));
  await seed({ t: 20, status: 'finished' });
  await expect(S, 'launch while games/current/status is not active', false, () => go(A, 0));
  await seed({ t: 20, type: 'dig' });
  await expect(S, "launch while games/current/type is 'dig'", false, () => go(A, 0));
  await seed({ t: 20 });
  await expect(S, 'signed-in outsider reads bball/ (room read scope is auth != null, as for dig/)', true, () => db[O].ref(D).once('value'));
  await expect(S, 'unauthenticated read of bball/', false, () => unauth.ref(D).once('value'));

  // ── k window: t0 + 6000 + 8k must be in [now - 1000, now + 1500] (a slow phone's launch may arrive up to 1 s late) ──
  S = 'k-window';
  await seed({ t: 30 });
  await expect(S, 'k 700 ms ahead', true, () => go(A, 0, 700));
  await seed({ t: 30 });
  await expect(S, 'k 300 ms ahead', true, () => go(A, 0, 300));
  await seed({ t: 30 });
  await expect(S, 'k 1200 ms ahead', true, () => go(A, 0, 1200));
  await seed({ t: 30 });
  await expect(S, 'k 300 ms in the past (RTT ~650 ms phone)', true, () => go(A, 0, -300));
  await seed({ t: 30 });
  await expect(S, 'k 850 ms in the past', true, () => go(A, 0, -850));
  await seed({ t: 30 });
  await expect(S, 'k 1200 ms in the past', false, () => go(A, 0, -1200));
  await expect(S, 'k 2 s in the past', false, () => go(A, 0, -2000));
  await expect(S, 'k 1800 ms ahead', false, () => go(A, 0, 1800));
  await expect(S, 'k 10 s ahead', false, () => go(A, 0, 10000));
  await expect(S, 'k + 0.5 (not an integer tick)', false, () => launch(A, 0, rec(kAhead(700) + 0.5, 0, 300)));
  await expect(S, 'k as a string', false, () => launch(A, 0, rec(String(kAhead(700)), 0, 300)));
  await expect(S, 'k = 1e5 (6 digits, far future)', false, () => launch(A, 0, rec(100000, 0, 300)));
  await seed({ t: -1 });
  await expect(S, 'lead-in t = -1 s: k = 0 (1 s ahead) is the first legal launch', true, () => launch(A, 0, rec(0, 0, 300)));
  await seed({ t: -1 });
  await expect(S, 'lead-in t = -1 s: k = -1', false, () => launch(A, 0, rec(-1, 0, 300)));
  await seed({ t: -2.5 });
  await expect(S, 'lead-in t = -2.5 s: k = 0 (2.5 s ahead)', false, () => launch(A, 0, rec(0, 0, 300)));
  await seed({ t: 119.5 });
  await expect(S, 't = 119.5 s: k = MATCH_TICKS (15000, 0.5 s ahead)', true, () => launch(A, 0, rec(K.MATCH_TICKS, 0, 300)));
  await seed({ t: 119.5 });
  await expect(S, 't = 119.5 s: k = 15001 (inside the window, past MATCH_TICKS)', false, () => launch(A, 0, rec(K.MATCH_TICKS + 1, 0, 300)));
  await seed({ t: 120.4 });
  await expect(S, 't = 120.4 s: k = 15000 (0.4 s late, a slow phone\'s last launch)', true, () => launch(A, 0, rec(K.MATCH_TICKS, 0, 300)));
  await seed({ t: 121.3 });
  await expect(S, 't = 121.3 s: k = 15000 (1.3 s late: no launch after 0:01)', false, () => launch(A, 0, rec(K.MATCH_TICKS, 0, 300)));

  // ── pull (x, y): integers, |x| <= 480, 0 <= y <= 480, x^2 + y^2 <= 480^2 ──
  S = 'pull';
  for (const [label, x, y, ok] of [['(0, 480) full pull straight', 0, 480, true], ['(480, 0)', 480, 0, true], ['(-480, 0)', -480, 0, true], ['(0, 0) zero pull', 0, 0, true],
    ['(339, 339) inside the circle', 339, 339, true], ['(-339, 339)', -339, 339, true], ['(340, 340) outside the circle', 340, 340, false], ['(0, 481)', 0, 481, false],
    ['(481, 0)', 481, 0, false], ['(-481, 0)', -481, 0, false], ['(0, -1) downward', 0, -1, false], ['(1.5, 300)', 1.5, 300, false], ['(0, 300.25)', 0, 300.25, false],
    ['x as a string', '5', 300, false], ['y as a string', 5, '300', false], ['x = true', true, 300, false], ['x = 1e3', 1000, 0, false]]) {
    await seed({ t: 30 });
    await expect(S, 'pull ' + label, ok, () => launch(A, 0, rec(kAhead(700), x, y)));
  }

  // ── record fields ──
  S = 'fields';
  await seed({ t: 30 });
  await expect(S, 'launch with an extra field (score)', false, () => launch(A, 0, rec(kAhead(700), 0, 300, { score: 99 })));
  await expect(S, 'launch with an extra field (seat)', false, () => launch(A, 0, rec(kAhead(700), 0, 300, { seat: 0 })));
  await expect(S, 'launch without at', false, () => launch(A, 0, { k: kAhead(700), x: 0, y: 300 }));
  await expect(S, 'launch without x', false, () => launch(A, 0, { k: kAhead(700), y: 300, at: TS }));
  await expect(S, 'launch without k', false, () => launch(A, 0, { x: 0, y: 300, at: TS }));
  await expect(S, 'launch with client time in at (5 s old)', false, () => launch(A, 0, rec(kAhead(700), 0, 300, { at: Date.now() - 5000 })));
  await expect(S, 'launch with at as a string', false, () => launch(A, 0, rec(kAhead(700), 0, 300, { at: 'now' })));
  await expect(S, 'launch as a bare number', false, () => launch(A, 0, 5));
  await expect(S, 'the valid record after all those refusals', true, () => go(A, 0));

  // ── sequence s and the q counter ──
  S = 'q / s';
  await seed({ t: 30 });
  for (const s of ['01', '1000', 'a', '-1', '1.5']) await expect(S, "launch key s = '" + s + "'", false, () => db[A].ref(D).update({ ['in/' + A + '/' + s]: rec(kAhead(700), 0, 300), ['q/' + A]: { n: 1, at: TS, k: 'l', i: Number(s) } }));
  await expect(S, "launch key s = '999' (the largest)", true, () => go(A, 999));
  await seed({ t: 30 });
  await expect(S, 'launch with no q at all', false, () => db[A].ref(D + '/in/' + A + '/0').set(rec(kAhead(700), 0, 300)));
  await expect(S, 'q written alone (no launch in the update)', false, () => db[A].ref(D + '/q/' + A).set({ n: 1, at: TS, k: 'l', i: 0 }));
  await expect(S, 'q.i names a different s (launch 0, q.i 1)', false, () => launch(A, 0, rec(kAhead(700), 0, 300), { i: 1 }));
  await expect(S, "q.k = 'c'", false, () => launch(A, 0, rec(kAhead(700), 0, 300), { k: 'c' }));
  await expect(S, 'first q with n = 2', false, () => launch(A, 0, rec(kAhead(700), 0, 300), { n: 2 }));
  await expect(S, 'first q with n = 0', false, () => launch(A, 0, rec(kAhead(700), 0, 300), { n: 0 }));
  await expect(S, 'q.n as a string', false, () => launch(A, 0, rec(kAhead(700), 0, 300), { n: '1' }));
  await expect(S, 'q.at = client time (5 s old)', false, () => launch(A, 0, rec(kAhead(700), 0, 300), { at: Date.now() - 5000 }));
  await expect(S, 'q with an extra key', false, () => launch(A, 0, rec(kAhead(700), 0, 300), { kk: 1 }));
  await expect(S, 'TWO launches (0, 1) in one update with ONE q advance', false, () => db[A].ref(D).update({
    ['in/' + A + '/0']: rec(kAhead(300), 0, 300), ['in/' + A + '/1']: rec(kAhead(1400), 0, 300), ['q/' + A]: { n: 1, at: TS, k: 'l', i: 0 } }));
  await expect(S, 'the same launch + q at the room level (paths bball/in/.., bball/q/..)', true, () => db[A].ref(R).update({
    ['bball/in/' + A + '/4']: rec(kAhead(700), 0, 300), ['bball/q/' + A]: { n: 1, at: TS, k: 'l', i: 4 } }));
  // stored: launch 4 at k0 (seeded in the past), q {n 1, i 4}
  const withPrev = (s, kBackMs, n) => seed({ t: 30, bball: () => ({ in: { [A]: { [s]: stored(kAhead(-kBackMs)) } }, q: { [A]: { n: n || 1, at: Date.now() - 1000, k: 'l', i: s } } }) });
  await withPrev(4, 1500);
  await expect(S, 'stored q.i 4: next launch s = 3 (s must increase)', false, () => go(A, 3));
  await expect(S, 'stored q.i 4: next launch s = 4 again (overwrite, q advanced)', false, () => go(A, 4));
  await expect(S, 'stored n 1: skip to n 3', false, () => launch(A, 5, rec(kAhead(700), 0, 300), { n: 3 }));
  await expect(S, 'stored n 1: repeat n 1', false, () => launch(A, 5, rec(kAhead(700), 0, 300), { n: 1 }));
  await expect(S, 'stored q.i 4: next launch s = 9 (gaps in s are fine)', true, () => go(A, 9));
  await expect(S, 'q deleted', false, () => db[A].ref(D + '/q/' + A).remove());
  await expect(S, 'q.n deleted', false, () => db[A].ref(D + '/q/' + A + '/n').remove());
  await expect(S, 'whole bball/q set by a player', false, () => db[A].ref(D + '/q').set({ [A]: { n: 9, at: TS, k: 'l', i: 9 } }));

  // ── MIN_GAP_TICKS between my own stored launches ──
  S = 'gap';
  // previous stored launch 300 ms in the past -> prevK + 124 is about 692 ms ahead (inside the window, one tick short of the gap)
  const prevK = async () => (await rootDb.ref(D + '/in/' + A + '/4/k').once('value')).val();
  await withPrev(4, 300);
  await expect(S, 'k = prevK + 124 (one tick short of 1 s)', false, async () => launch(A, 5, rec((await prevK()) + K.MIN_GAP_TICKS - 1, 0, 300)));
  await expect(S, 'k = prevK (same tick)', false, async () => launch(A, 5, rec(await prevK(), 0, 300)));
  await expect(S, 'k = prevK + 125 (exactly the gap)', true, async () => launch(A, 5, rec((await prevK()) + K.MIN_GAP_TICKS, 0, 300)));
  await withPrev(4, -1000);   // the previous launch is still 1 s in the FUTURE
  await expect(S, 'k BEFORE the previous (future) launch: no reordering', false, async () => launch(A, 5, rec(kAhead(300), 0, 300)));
  await seed({ t: 30, bball: () => ({ in: { [A]: { 4: stored(kAhead(-300)) }, [Bb]: { 0: stored(kAhead(-100)) } }, q: { [A]: { n: 1, at: Date.now() - 1000, k: 'l', i: 4 }, [Bb]: { n: 1, at: 1, k: 'l', i: 0 } } }) });
  await expect(S, "a rival's recent launch does not block mine (gap is per player)", true, () => go(A, 5, 900));

  // ── immutability ──
  S = 'immutable';
  await withPrev(4, 1500);
  await expect(S, 'own launch deleted', false, () => db[A].ref(D + '/in/' + A + '/4').remove());
  await expect(S, 'own launch x changed', false, () => db[A].ref(D + '/in/' + A + '/4/x').set(5));
  await expect(S, 'own launch overwritten with set (no q)', false, () => db[A].ref(D + '/in/' + A + '/4').set(rec(kAhead(700), 0, 300)));
  await expect(S, "rival deletes A's launch", false, () => db[Bb].ref(D + '/in/' + A + '/4').remove());
  await expect(S, "host deletes A's launch mid-match", false, () => db[H].ref(D + '/in/' + A + '/4').remove());
  await expect(S, 'whole bball/in set by a player', false, () => db[A].ref(D + '/in').set({ [A]: { 5: rec(kAhead(700), 0, 300) } }));
  await expect(S, 'bball/in/<me> set as a whole (with q)', false, () => db[A].ref(D).update({ ['in/' + A]: { 4: stored(1), 5: rec(kAhead(700), 0, 300) }, ['q/' + A]: { n: 2, at: TS, k: 'l', i: 5 } }));
  check(S, 'stored launch 4 unchanged by every refused write', JSON.stringify(Object.keys((await rootDb.ref(D + '/in/' + A).once('value')).val() || {})) === '["4"]');

  // ── q cap: n <= 6 + (now - t0) / 1000 ──
  S = 'q-cap';
  // t = 10 -> now - t0 = 16000 -> cap 22
  const capT = 10, cap = Math.floor(BballNet.Q_BURST + (capT * 1000 + K.LEAD_MS) / BballNet.Q_EVERY_MS);
  const withQ = (n) => seed({ t: capT, bball: () => ({ in: { [A]: { 4: stored(kAhead(-1500)) } }, q: { [A]: { n, at: Date.now() - 1000, k: 'l', i: 4 } } }) });
  await withQ(cap - 1);
  await expect(S, 't = 10 s, cap ' + cap + ': n = ' + cap, true, () => go(A, 5));
  await withQ(cap);
  await expect(S, 't = 10 s, cap ' + cap + ': n = ' + (cap + 1), false, () => go(A, 5));
  await expect(S, '... and Bob (own counter) is unaffected', true, () => go(Bb, 0));

  // ── flood: Alice sends a valid-looking launch as fast as she can for ~4 s ──
  S = 'flood';
  {
    await seed({ t: 30 });
    const t1 = Date.now(); let s = 0, okN = 0, n = 0;
    while (Date.now() - t1 < 4000) {
      const passed = await attempt(() => db[A].ref(D).update({ ['in/' + A + '/' + s]: rec(kAhead(700), 0, 300), ['q/' + A]: { n: n + 1, at: TS, k: 'l', i: s } }));
      if (passed) { okN++; n++; }
      s++;
    }
    const secs = (Date.now() - t1) / 1000;
    console.log('  flood: ' + s + ' attempts in ' + secs.toFixed(1) + ' s, accepted ' + okN);
    check(S, s + ' attempts in ' + secs.toFixed(1) + ' s: accepted ' + okN + ' <= ' + (Math.ceil(secs) + 1) + ' (one per MIN_GAP_TICKS)', okN >= 1 && okN <= Math.ceil(secs) + 1);
    const stIn = (await rootDb.ref(D + '/in/' + A).once('value')).val() || {};
    const ks = Object.keys(stIn).map((k) => stIn[k].k).sort((a, b) => a - b);
    check(S, 'every stored launch is >= 125 ticks after the previous one', ks.every((k, i) => !i || k - ks[i - 1] >= K.MIN_GAP_TICKS));
    const acc = K.acceptInputs({ t0: T0, n: 3, players: { [H]: { i: 0 }, [A]: { i: 1 }, [Bb]: { i: 2 } }, in: { [A]: stIn }, l: {} });
    check(S, 'BballCore.acceptInputs accepts every stored launch (' + acc.accepted.length + '/' + ks.length + ', rejected ' + acc.rejected.length + ')', acc.accepted.length === ks.length && !acc.rejected.length);
  }

  // ── leave ──
  S = 'leave';
  await seed({ t: 30 });
  await expect(S, 'leave record for a rival', false, () => db[Bb].ref(D + '/l/' + A).set({ at: TS }));
  await expect(S, 'leave record with client time', false, () => db[A].ref(D + '/l/' + A).set({ at: Date.now() - 5000 }));
  await expect(S, 'leave record with an extra field (won)', false, () => db[A].ref(D + '/l/' + A).set({ at: TS, won: true }));
  await expect(S, 'leave record as a bare timestamp', false, () => db[A].ref(D + '/l/' + A).set(TS));
  await expect(S, 'leave record by a non-player member', false, () => db[M].ref(D + '/l/' + M).set({ at: TS }));
  await expect(S, 'leave record by an outsider', false, () => db[O].ref(D + '/l/' + O).set({ at: TS }));
  await expect(S, 'guest player leaves (server time)', true, () => db[A].ref(D + '/l/' + A).set({ at: TS }));
  await expect(S, 'leave record written twice', false, () => db[A].ref(D + '/l/' + A).set({ at: TS }));
  await expect(S, 'leave record deleted (to rejoin)', false, () => db[A].ref(D + '/l/' + A).remove());
  await expect(S, 'launch after leaving', false, () => go(A, 0));
  await expect(S, 'the other player still launches after A left', true, () => go(Bb, 0));

  // ── final hash fh/$uid: 8 lowercase hex, once, now in [t0 + 126 s, t0 + 139 s] (match clock 120 .. 133 s) ──
  S = 'fh';
  await seed({ t: 119 });
  await expect(S, 'fh at match clock 119 s (inputs still open)', false, () => db[A].ref(D + '/fh/' + A).set('0123abcd'));
  await seed({ t: 134 });
  await expect(S, 'fh at match clock 134 s (after the wipe time)', false, () => db[A].ref(D + '/fh/' + A).set('0123abcd'));
  await seed({ t: 123, status: 'finished' });
  await expect(S, 'fh at 123 s while status is already finished (type still bball)', true, () => db[A].ref(D + '/fh/' + A).set('0123abcd'));
  await expect(S, 'fh written twice', false, () => db[A].ref(D + '/fh/' + A).set('0123abce'));
  await expect(S, 'fh deleted', false, () => db[A].ref(D + '/fh/' + A).remove());
  await expect(S, "fh under a rival's uid", false, () => db[A].ref(D + '/fh/' + Bb).set('0123abcd'));
  for (const [label, v] of [['uppercase hex', '0123ABCD'], ['9 chars', '0123abcde'], ['7 chars', '0123abc'], ['non-hex', '0123abcz'], ['a number', 12345678]]) {
    await expect(S, 'fh ' + label, false, () => db[Bb].ref(D + '/fh/' + Bb).set(v));
  }
  await expect(S, 'fh by a non-player member', false, () => db[M].ref(D + '/fh/' + M).set('0123abcd'));
  await expect(S, 'fh by an outsider', false, () => db[O].ref(D + '/fh/' + O).set('0123abcd'));
  await expect(S, 'fh by the other player', true, () => db[Bb].ref(D + '/fh/' + Bb).set('89abcdef'));
  await seed({ t: 123, bball: { l: { [A]: { at: Date.now() - 60000 } } } });
  await expect(S, 'fh after leaving', false, () => db[A].ref(D + '/fh/' + A).set('0123abcd'));
  await seed({ t: 123, type: 'dig' });
  await expect(S, "fh while games/current/type is 'dig'", false, () => db[A].ref(D + '/fh/' + A).set('0123abcd'));

  // ── key caps ──
  S = 'caps';
  await seed({ t: 30 });
  await expect(S, 'unknown key under bball/ (by host)', false, () => db[H].ref(D + '/scores').set({ [H]: 999 }));
  await expect(S, 'unknown key under bball/ (by player)', false, () => db[A].ref(D + '/p/' + A).set({ x: 1 }));
  await expect(S, 'a bball result written by the host into bball/', false, () => db[H].ref(D + '/result').set({ winner: H }));

  // ── games/current + games/pick ──
  S = 'games';
  await seed({ status: 'finished' });
  await expect(S, "host sets type 'bball'", true, () => db[H].ref(R + '/games/current/type').set('bball'));
  await expect(S, "host sets type 'bball2'", false, () => db[H].ref(R + '/games/current/type').set('bball2'));
  await expect(S, "non-host sets type 'bball'", false, () => db[A].ref(R + '/games/current/type').set('bball'));
  await expect(S, "host picks t:'bball'", true, () => db[H].ref(R + '/games/pick').set({ t: 'bball', by: H, at: TS }));
  await expect(S, "host picks t:'BBALL'", false, () => db[H].ref(R + '/games/pick').set({ t: 'BBALL', by: H, at: TS }));
  await expect(S, 'host writes a bballResult', false, () => db[H].ref(R + '/games/current/bballResult').set({ winners: [H] }));
  await expect(S, 'player writes a bballResult', false, () => db[A].ref(R + '/games/current/bballResult').set({ winners: [A] }));
  await rootDb.ref(R + '/games/current/bballResult').set({ winners: [A], points: 0 });
  await expect(S, 'player clears bballResult', false, () => db[A].ref(R + '/games/current/bballResult').remove());
  await expect(S, 'host clears bballResult (start reset)', true, () => db[H].ref(R + '/games/current/bballResult').remove());

  await rootDb.ref(R).remove();   // leave the emulator namespace clean
}

main().then(() => {
  const fails = rows.filter((r) => !r.ok);
  console.log('\n' + rows.length + ' cases, ' + (rows.length - fails.length) + ' passed, ' + fails.length + ' failed');
  if (fails.length) fails.forEach((f) => console.log('  FAILED: ' + f.section + ' | ' + f.label));
  process.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(2); });
