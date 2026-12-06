// Rules tests for the anti-cheat fix in room party games: RPS state is host-only except each player's own pick, and
// WYR / NHIE / TTAL votes can no longer be overwritten as a whole map by any signed-in user.
// RTDB EMULATOR ONLY, same harness and run steps as test-room-rules.js (default port 9161, namespace demo-rps-vote-rules).
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.ROOM_RULES_EMU || '127.0.0.1:9161';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(EMU)) throw new Error('refusing: not the local emulator');

const path = require('path');
const fs = require('fs');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));

const NS = 'demo-rps-vote-rules';
const DB_URL = 'https://' + NS + '.firebaseio.com';
const RULES_FILE = process.env.ROOM_RULES_FILE ? path.resolve(process.env.ROOM_RULES_FILE) : path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TS = admin.database.ServerValue.TIMESTAMP;

const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: NS }, 'root').database();
function asUid(uid) {
  return admin.initializeApp({ databaseURL: DB_URL, projectId: NS,
    databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: 'anonymous' } } } }, 'u-' + uid).database();
}
const H = 'tHost', A = 'tAlice', B = 'tBob', O = 'tOutsider';
const db = { [H]: asUid(H), [A]: asUid(A), [B]: asUid(B), [O]: asUid(O) };

const rows = [];
async function expect(section, label, shouldPass, fn) {
  let passed; try { await fn(); passed = true; } catch (e) { passed = false; }
  const ok = passed === shouldPass;
  rows.push({ ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + ' | expect ' + (shouldPass ? 'allow' : 'deny') + ', got ' + (passed ? 'allow' : 'deny'));
}

const P = 'RPS23';
const G = 'rooms/' + P + '/games/current';
async function seed(game) {
  await rootDb.ref().set(null);
  const now = Date.now();
  await rootDb.ref('rooms/' + P).set({
    meta: { host: H, hostName: 'Hosty', createdAt: now, mission: '-', missionSeq: 1, name: 'Rps Room' },
    members: { [H]: { name: 'Hosty', at: now }, [A]: { name: 'Alice', at: now }, [B]: { name: 'Bob', at: now } },
    games: { current: Object.assign({ hostUid: H, startedAt: now, status: 'active', joined: { [H]: { name: 'Hosty', at: now }, [A]: { name: 'Alice', at: now }, [B]: { name: 'Bob', at: now } } }, game) },
  });
}
const rpsGame = (match) => ({ type: 'rps', rps: { round: 0, matchIdx: 0, totalMatches: 1, alive: { [A]: true, [B]: true }, players: { [A]: true, [B]: true },
  roundMatches: { 0: { p1: A, p2: B } }, match: Object.assign({ p1: A, p2: B, sub: 0, r: 0, i: 0, status: 'choose', startedAt: Date.now(), subStartedAt: Date.now() }, match || {}) } });

async function main() {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules file: ' + await res.text());

  let S = 'rps';
  await seed(rpsGame());
  await expect(S, 'player p1 writes its pick straight into the match (now only via the rpsMove function)', false, () => db[A].ref(G + '/rps/match/p1c').transaction((c) => c ? undefined : 'r'));
  await expect(S, 'player p1 changes its pick after it is set', false, () => db[A].ref(G + '/rps/match/p1c').set('p'));
  await expect(S, 'player p2 writes its pick straight into the match', false, () => db[B].ref(G + '/rps/match/p2c').set('s'));
  await seed(rpsGame());
  await expect(S, "player writes the other player's slot", false, () => db[A].ref(G + '/rps/match/p2c').set('r'));
  await expect(S, 'player writes timeout into its slot', false, () => db[A].ref(G + '/rps/match/p1c').set('timeout'));
  await expect(S, 'player writes a junk value', false, () => db[A].ref(G + '/rps/match/p1c').set('x'));
  await expect(S, 'outsider (not p1/p2) writes p1c', false, () => db[O].ref(G + '/rps/match/p1c').set('r'));
  await expect(S, 'player sets itself champion', false, () => db[A].ref(G + '/rps/champion').set(A));
  await expect(S, 'outsider sets itself champion', false, () => db[O].ref(G + '/rps/champion').set(O));
  await expect(S, 'player writes match winner', false, () => db[A].ref(G + '/rps/match/winner').set(A));
  await expect(S, 'player removes the other player from alive', false, () => db[A].ref(G + '/rps/alive/' + B).remove());
  await expect(S, 'player overwrites the whole rps node', false, () => db[A].ref(G + '/rps').set({ champion: A }));
  await seed(rpsGame({ status: 'intro' }));
  await expect(S, 'player picks before the choose phase', false, () => db[A].ref(G + '/rps/match/p1c').set('r'));
  // the host's own flow still passes
  await seed(rpsGame());
  await expect(S, 'host reveal + timeout fill (multi-path)', true, () => db[H].ref().update({ [G + '/rps/match/status']: 'reveal', [G + '/rps/match/revealedAt']: TS, [G + '/rps/match/p1c']: 'timeout' }));
  await expect(S, 'host new sub-round clears picks', true, () => db[H].ref().update({ [G + '/rps/match/p1c']: null, [G + '/rps/match/p2c']: null, [G + '/rps/match/sub']: 1, [G + '/rps/match/status']: 'choose', [G + '/rps/match/subStartedAt']: TS, [G + '/rps/match/revealedAt']: null }));
  await expect(S, 'host finish match (winner, history, alive)', true, () => db[H].ref().update({ [G + '/rps/match/status']: 'done', [G + '/rps/match/winner']: A, [G + '/rps/match/doneAt']: TS, [G + '/rps/history/0_0']: { p1: A, p2: B, winner: A }, [G + '/rps/alive/' + B]: null }));
  await expect(S, 'host writes champion + finished', true, () => db[H].ref().update({ [G + '/rps/champion']: A, [G + '/rps/match']: null, [G + '/status']: 'finished', [G + '/finishedAt']: TS }));
  await expect(S, 'host starts a new match object', true, () => db[H].ref(G + '/rps/match').set({ p1: A, p2: B, sub: 0, r: 0, i: 0, status: 'intro', startedAt: TS, subStartedAt: TS }));

  for (const [k, field, good, bad] of [['wyr', 'votes', 'a', 'z'], ['nhie', 'votes', 'did', 'z'], ['nhie', 'didCounts', 3, 500], ['ttal', 'votes', 1, 7]]) {
    S = k + '/' + field;
    await seed({ type: k, [k]: { currentQ: 0, [field]: { [B]: good } } });
    const base = G + '/' + k + '/' + field;
    await expect(S, 'member writes own entry', true, () => db[A].ref(base + '/' + A).set(good));
    await expect(S, 'member writes an invalid value', false, () => db[A].ref(base + '/' + A).set(bad));
    await expect(S, "member overwrites another player's entry", false, () => db[A].ref(base + '/' + B).set(good));
    await expect(S, 'member overwrites the whole map', false, () => db[A].ref(base).set({ [A]: good }));
    await expect(S, 'member wipes the whole map', false, () => db[A].ref(base).remove());
    await expect(S, 'outsider (not a member) writes own entry', false, () => db[O].ref(base + '/' + O).set(good));
    await expect(S, 'host clears the map', true, () => db[H].ref(base).remove());
  }
}

main().then(() => {
  const fails = rows.filter((r) => !r.ok);
  console.log('\n' + rows.length + ' cases, ' + (rows.length - fails.length) + ' passed, ' + fails.length + ' failed');
  process.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(2); });
