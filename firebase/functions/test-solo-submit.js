// soloSubmitImpl against the RTDB emulator: only the score the server's replay gets is stored, a claim is never
// trusted, a worse run never lowers the board, and malformed runs are refused. EMULATOR ONLY (namespace demo-solo-submit).
//   SOLO_DB=127.0.0.1:<db port> node firebase/functions/test-solo-submit.js
'use strict';
const DB_HOST = process.env.SOLO_DB || '127.0.0.1:9177';
if (!/^127\.0\.0\.1:\d+$/.test(DB_HOST)) throw new Error('refusing: not a local emulator');
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
const PROJECT = 'demo-solo-submit';
process.env.GCLOUD_PROJECT = PROJECT;
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: 'https://' + PROJECT + '.firebaseio.com', projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
const admin = require('firebase-admin');
const fns = require('./index.js');
const { replaySoloRun } = require('./solo-replay');
const db = admin.database();

let fails = 0, passes = 0;
function ok(label, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + label + (extra !== undefined ? ' | ' + JSON.stringify(extra) : ''));
  if (cond) passes++; else fails++;
}
async function rejects(p) { try { await p; return false; } catch (e) { return true; } }
const board = async (g, uid) => (await db.ref(`soloBoard/${g}/${uid}`).once('value')).val();
const run = (o) => Object.assign({ g: 'dodge', v: 1, seed: 777, vw: 390, vh: 844, ev: [], end: 240 * 60, claim: 1, n: 'Tester' }, o);

(async () => {
  await db.ref().set(null);
  const U = 'tUser';
  // Dodge Run with no input at all: the bird sits in the middle until something hits it
  const real = replaySoloRun({ g: 'dodge', seed: 777, vw: 390, vh: 844, ev: [] }, 240 * 60);
  ok('idle Dodge run has a real score and ends in death', real.s > 0 && real.dead, real);

  const r1 = await fns.soloSubmitImpl(run({ claim: 999999 }), U, 1000);
  ok('claimed 999999: the server score is what counts', r1.s === real.s && r1.best === real.s, r1);
  ok('board holds the server score, not the claim', (await board('dodge', U)).s === real.s);

  // the same seed with the bird moved to the top edge at once: a different (server-made) result
  const moved = run({ ev: [0, 5, 14], claim: 5 });
  const rm = replaySoloRun({ g: 'dodge', seed: 777, vw: 390, vh: 844, ev: [0, 5, 14] }, 240 * 60);
  const r2 = await fns.soloSubmitImpl(moved, U, 2000);
  ok('a second run is replayed on its own inputs', r2.s === rm.s, { r2, rm });
  ok('a worse run never lowers the board', (await board('dodge', U)).s === Math.max(real.s, rm.s));

  // ending early (exit from pause) only counts the steps actually played
  const short = await fns.soloSubmitImpl(run({ end: 240 }), 'tShort', 3000);
  ok('a 1 s run scores only 1 s of distance', short.s < 40, short);

  // nickname is cleaned
  await fns.soloSubmitImpl(run({ n: '  a\u202Eb\u0000c   d ' + 'x'.repeat(40) }), 'tName', 4000);
  const nm = (await board('dodge', 'tName')).n;
  ok('nickname cleaned and cut to 20', nm === ('abc d ' + 'x'.repeat(14)), nm);

  // malformed runs
  const bad = {
    'unknown game': run({ g: 'hoops' }),
    'old version': run({ v: 0 }),
    'seed not an integer': run({ seed: 1.5 }),
    'screen too small': run({ vw: 50 }),
    'end too long': run({ end: 240 * 60 * 60 }),
    'event code of another game': run({ ev: [0, 1, 0] }),
    'negative step': run({ ev: [5, 5, 100, -1, 5, 120] }),
    'event after the end': run({ end: 10, ev: [11, 5, 100] }),
    'events not in triplets': run({ ev: [0, 5] }),
    'bird height not a number': run({ ev: [0, 5, 'x'] }),
    'tower direction 2': run({ g: 'tower', ev: [0, 4, 2] }),
    'resize out of range': run({ ev: [0, 3, 10 * 65536 + 10] }),
    'too many events': run({ ev: new Array(3 * 300001).fill(0) }),
  };
  for (const [label, d] of Object.entries(bad)) ok('refused: ' + label, await rejects(fns.soloSubmitImpl(d, 'tBad', 5000)));
  ok('nothing stored for refused runs', (await board('dodge', 'tBad')) === null && (await board('tower', 'tBad')) === null);

  // a run of every game replays
  for (const g of ['tower', 'roof']) {
    const r = await fns.soloSubmitImpl(run({ g, ev: [] }), 'tAll', 6000);
    ok(g + ' replays (score ' + r.s + ')', typeof r.s === 'number');
  }

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
