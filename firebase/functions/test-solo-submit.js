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
// a run on a server-issued seed, sent once its steps' worth of real time has passed
let clock = 1e12;
async function submit(o, uid) {
  const g = (o && o.g) || 'dodge';
  const t0 = clock; clock += 1e7;
  const { seed } = await fns.soloStartImpl({ g }, uid, t0);
  const d = run(Object.assign({ seed }, o));
  return { d, res: await fns.soloSubmitImpl(d, uid, t0 + (d.end / 240) * 1000 + 10) };
}

(async () => {
  await db.ref().set(null);
  const U = 'tUser';
  // Dodge Run with no input at all: the bird sits in the middle until something hits it
  const s1 = await submit({ claim: 999999 }, U), r1 = s1.res;
  const real = replaySoloRun({ g: 'dodge', seed: s1.d.seed, vw: 390, vh: 844, ev: [] }, 240 * 60);
  ok('idle Dodge run has a real score and ends in death', real.s > 0 && real.dead, real);
  ok('claimed 999999: the server score is what counts', r1.s === real.s && r1.best === real.s, r1);
  ok('board holds the server score, not the claim', (await board('dodge', U)).s === real.s);

  // the same seed with the bird moved to the top edge at once: a different (server-made) result
  const s2 = await submit({ ev: [0, 5, 14], claim: 5 }, U), r2 = s2.res;
  const rm = replaySoloRun({ g: 'dodge', seed: s2.d.seed, vw: 390, vh: 844, ev: [0, 5, 14] }, 240 * 60);
  ok('a second run is replayed on its own inputs', r2.s === rm.s, { r2, rm });
  ok('a worse run never lowers the board', (await board('dodge', U)).s === Math.max(real.s, rm.s));

  // ending early (exit from pause) only counts the steps actually played
  const short = (await submit({ end: 240 }, 'tShort')).res;
  ok('a 1 s run scores only 1 s of distance', short.s < 40, short);

  // nickname is cleaned
  await submit({ n: '  a\u202Eb\u0000c   d ' + 'x'.repeat(40) }, 'tName');
  const nm = (await board('dodge', 'tName')).n;
  ok('nickname cleaned and cut to 20', nm === ('abc d ' + 'x'.repeat(14)), nm);

  // malformed runs
  const bad = {
    'unknown game': run({ g: 'hoops' }),
    'old version': run({ v: 0 }),
    'seed not an integer': run({ seed: 1.5 }),
    'screen too small': run({ vw: 50 }),
    'screen far too tall (empty world)': run({ vw: 400, vh: 3000 }),
    'screen far too wide': run({ vw: 4000, vh: 900 }),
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
  for (const [label, d] of Object.entries(bad)) {
    const { seed } = await fns.soloStartImpl({ g: d.g === 'hoops' ? 'dodge' : d.g }, 'tBad', 1);
    ok('refused: ' + label, await rejects(fns.soloSubmitImpl(Object.assign({}, d, { seed: Number.isInteger(d.seed) && d.seed !== 777 ? d.seed : (d.seed === 777 ? seed : d.seed) }), 'tBad', 1e13)));
  }
  // seeds: only the server's, only once, only for that player, only in real time
  ok('refused: a seed the server never gave', await rejects(fns.soloSubmitImpl(run({ seed: 12345 }), 'tSeed', 1e13)));
  const tkA = await fns.soloStartImpl({ g: 'dodge' }, 'tSeed', 1000);
  ok('accepted once', !(await rejects(fns.soloSubmitImpl(run({ seed: tkA.seed }), 'tSeed', 1000 + 61000))));
  ok('refused: the same seed again', await rejects(fns.soloSubmitImpl(run({ seed: tkA.seed }), 'tSeed', 1000 + 999000)));
  const tkB = await fns.soloStartImpl({ g: 'dodge' }, 'tSeed', 5000);
  ok('refused: another player\'s seed', await rejects(fns.soloSubmitImpl(run({ seed: tkB.seed }), 'tOther', 1e13)));
  const tkC = await fns.soloStartImpl({ g: 'dodge' }, 'tSeed', 9000);
  ok('refused: a 60 s run sent after 10 s', await rejects(fns.soloSubmitImpl(run({ seed: tkC.seed }), 'tSeed', 9000 + 10000)));
  const tkD = await fns.soloStartImpl({ g: 'tower' }, 'tSeed', 9000);
  ok('refused: a Sky Hop seed used for Dodge Run', await rejects(fns.soloSubmitImpl(run({ seed: tkD.seed }), 'tSeed', 1e13)));
  for (let i = 0; i < 6; i++) await fns.soloStartImpl({ g: 'roof' }, 'tPool', 20000 + i);
  ok('at most 4 open seeds kept per game', Object.keys((await db.ref('soloRuns/tPool/roof').once('value')).val()).length === 4);
  ok('nothing stored for refused runs', (await board('dodge', 'tBad')) === null && (await board('tower', 'tBad')) === null);

  // a run of every game replays
  for (const g of ['tower', 'roof']) {
    const r = (await submit({ g, ev: [] }, 'tAll')).res;
    ok(g + ' replays (score ' + r.s + ')', typeof r.s === 'number');
  }

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
