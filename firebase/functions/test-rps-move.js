// RPS hidden picks, server side: rpsMoveImpl (op pick / reveal) against the RTDB emulator. The other player must not be able to
// read a pick before the reveal. EMULATOR ONLY (namespace demo-rps-move). Run with JDK 21 (see test-memory-net.js):
//   RPS_DB=127.0.0.1:<db port> node firebase/functions/test-rps-move.js
'use strict';
const DB_HOST = process.env.RPS_DB || '127.0.0.1:9177';
if (!/^127\.0\.0\.1:\d+$/.test(DB_HOST)) throw new Error('refusing: not a local emulator');
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
const PROJECT = 'demo-rps-move';
process.env.GCLOUD_PROJECT = PROJECT;
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: 'https://' + PROJECT + '.firebaseio.com', projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
const admin = require('firebase-admin');
const fns = require('./index.js');
const db = admin.database();

let fails = 0, passes = 0;
function ok(label, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + label + (extra !== undefined ? ' | ' + JSON.stringify(extra) : ''));
  if (cond) passes++; else fails++;
}
async function throws(fn) { try { await fn(); return false; } catch (e) { return true; } }

const P = 'RPSMV', H = 'tHost', A = 'tAlice', B = 'tBob', O = 'tOutsider';
const G = 'rooms/' + P + '/games/current';
async function seed(match) {
  await db.ref().set(null);
  const now = Date.now();
  await db.ref('rooms/' + P).set({
    meta: { host: H, hostName: 'Hosty', createdAt: now, name: 'Rps' },
    members: { [H]: { name: 'H', at: now }, [A]: { name: 'A', at: now }, [B]: { name: 'B', at: now } },
    games: { current: { type: 'rps', status: 'active', hostUid: H, startedAt: 1000,
      rps: { round: 0, matchIdx: 0, match: Object.assign({ p1: A, p2: B, r: 0, i: 0, sub: 0, status: 'choose', startedAt: now, subStartedAt: now }, match || {}) } } },
  });
}
const match = async () => (await db.ref(G + '/rps/match').once('value')).val();
const pick = (uid, choice) => fns.rpsMoveImpl({ roomCode: P, op: 'pick', choice }, uid, Date.now());
const reveal = (uid, now) => fns.rpsMoveImpl({ roomCode: P, op: 'reveal' }, uid, now || Date.now());

(async () => {
  await seed();
  ok('A picks rock', (await pick(A, 'r')).ok === true);
  let m = await match();
  ok('the match shows only the marker, not the pick', m.p1c === 'x', m.p1c);
  ok('A changes to paper (allowed until the reveal)', (await pick(A, 'p')).ok === true);
  ok('A changes back to rock', (await pick(A, 'r')).ok === true);
  ok('outsider cannot pick', await throws(() => pick(O, 'r')));
  ok('host (not in the match) cannot pick', await throws(() => pick(H, 'r')));
  ok('junk choice refused', await throws(() => pick(B, 'z')));
  ok('reveal by a non-host refused', await throws(() => reveal(A)));
  ok('reveal too early (only one picked) refused', (await reveal(H)).ok === false);
  ok('B picks paper', (await pick(B, 'p')).ok === true);
  ok('no reveal before 5 s even with both in', (await reveal(H)).ok === false);
  ok('reveal after 5 s', (await reveal(H, Date.now() + 5000)).ok === true);
  m = await match();
  ok('both real picks shown at reveal (the latest pick counts)', m.status === 'reveal' && m.p1c === 'r' && m.p2c === 'p', m);
  ok('secret removed after reveal', !(await db.ref('rpsSecret/' + P).once('value')).exists());
  ok('pick after reveal refused', (await pick(A, 's')).ok === false);

  await seed();
  await pick(A, 's');
  ok('timeout reveal after 5 s fills the missing pick', (await reveal(H, Date.now() + 5000)).ok === true);
  m = await match();
  ok('p1 real pick, p2 timeout', m.p1c === 's' && m.p2c === 'timeout', m);

  await seed({ sub: 1 });
  await pick(A, 'r');
  await db.ref(G + '/rps/match').update({ p1c: null, p2c: null, sub: 2, subStartedAt: Date.now() });   // host's new sub-round
  ok('a pick from the old sub-round does not leak into the new one', (await reveal(H, Date.now() + 5000)).ok === true && (await match()).p1c === 'timeout');

  console.log('\n' + (passes + fails) + ' cases, ' + passes + ' passed, ' + fails + ' failed');
  await db.ref().set(null);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
