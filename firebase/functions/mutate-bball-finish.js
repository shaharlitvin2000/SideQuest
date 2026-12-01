// Mutation test for finishBballGame: weakens one critical guard at a time in a TEMP copy of index.js (written next to it, so its requires
// resolve, and deleted afterwards) and runs test-bball-finish.js against it (BBALL_FIN_INDEX). Every mutant must make at least one case
// fail ("killed"). index.js itself is never modified. Needs the same emulators as test-bball-finish.js (auth + database, local only).
//   node firebase/functions/mutate-bball-finish.js           all mutants        --only 2,5   a subset (1-based)        --dry   check they apply
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.join(__dirname, 'index.js');
const TMP = path.join(__dirname, '.mutant-bball-index.js');
const TEST = path.join(__dirname, 'test-bball-finish.js');

// The two double-finish guards of the shared skeleton (finishRoomMatchCore): (1) the pointsAwarded lock transaction, (2) the transaction that
// consumes <subtree>/cfg. Each alone keeps a single writer, so each single removal is an equivalent mutant here; removing both must be killed.
const LOCK = "    const lock = await db.ref(`${base}/pointsAwarded`).transaction(v => (v ? undefined : true));\n    if (!lock.committed) {";
const NOLOCK = "    const lock = { committed: true };\n    if (!lock.committed) {";
const CONSUME = "  let consumed = false;\n  await db.ref(`${SUB}/cfg`).transaction(cur => {";
const NOCONSUME = "  let consumed = true;\n  if (false) await db.ref(`${SUB}/cfg`).transaction(cur => {";
// [label, from, to] (or [label, [[from, to], ...]] for several at once): exact substring replacements in index.js (each must occur exactly once)
const M = [
  ['timing: the "not over yet" check removed',
    "  if (early && allLeftAt(G, cfg, leaveSnap.val()) === null) throw matchErr('failed-precondition', 'The match is not over yet');\n", ''],
  ['early end: allowed while a player is still in (leave records ignored)',
    "  if (early && allLeftAt(G, cfg, leaveSnap.val()) === null) throw", "  if (early && false) throw"],
  ['timing: end = 0:00 (MATCH_TICKS) instead of the last simulated tick (END_TICK)',
    'endAt: (cfg) => cfg.t0 + BballCore.LEAD_MS + BballCore.END_TICK * BballCore.STEP_MS', 'endAt: (cfg) => cfg.t0 + BballCore.LEAD_MS + BballCore.MATCH_TICKS * BballCore.STEP_MS'],
  ['double finish: the early return on an existing result removed',
    '  if (game[G.resultField]) return { success: true, alreadyFinished: true, [G.resultField]: game[G.resultField] };\n', ''],
  ['double finish: the pointsAwarded lock AND the cfg consumption removed', [[LOCK, NOLOCK], [CONSUME, NOCONSUME]]],
  ['double finish: only the pointsAwarded lock removed', LOCK, NOLOCK],
  ['double finish: only the cfg consumption removed', CONSUME, NOCONSUME],
  ['membership: the member / player check removed',
    "  if (callerUid && !memberSnap.exists() && !(cfg && cfg.players && cfg.players[callerUid])) {", '  if (false) {'],
  ['auth: the unauthenticated check removed from finishBballGame (a missing uid then skips the membership check)',
    "exports.finishBballGame = functions.https.onCall(async (data, context) => {\n  const uid = context.auth?.uid;\n  if (!uid) {",
    "exports.finishBballGame = functions.https.onCall(async (data, context) => {\n  const uid = context.auth?.uid;\n  if (false) {"],
  ['points: Hoops pays ROOM_GAME_WIN_POINTS',
    "type: 'bball', subtree: 'bball', resultField: 'bballResult', points: 0,", "type: 'bball', subtree: 'bball', resultField: 'bballResult', points: ROOM_GAME_WIN_POINTS,"],
  ['points: the unranked guard removed (winners go through the payout with +0)',
    'const payable = G.points > 0 && !noPay ? standings.winners.filter(uid => cfg.players[uid] && joined[uid]) : [];', 'const payable = standings.winners.filter(uid => cfg.players[uid] && joined[uid]);'],
  ['cfg: the ver check removed', 'return !!cfg && cfg.ver === BBALL_VER && ', 'return !!cfg && '],
  ['cfg: the n range check removed', ' && Number.isInteger(cfg.n) && cfg.n >= 2 && cfg.n <= 4 &&\n    !!cfg.players', ' &&\n    !!cfg.players'],
  ['replay: the stored inputs are not passed to the replay', 'players, in: sub.in || {}, l: sub.l || {}, hashMismatch });', 'players, in: {}, l: sub.l || {}, hashMismatch });'],
  ['result: bball/ not wiped after the finish', '  updates[SUB] = null;\n  await db.ref().update(updates);', '  await db.ref().update(updates);'],
  ['sweep: Hoops left out of the sweep', 'const ROOM_MATCH_GAMES = [DIG_MATCH, BBALL_MATCH];', 'const ROOM_MATCH_GAMES = [DIG_MATCH];\nconst _unusedSweep = BBALL_MATCH;']
];
// Known equivalent mutants: label -> why no test can tell it apart. A survivor not listed here fails the run.
const EQUIV = {
  'double finish: only the pointsAwarded lock removed': 'the cfg-consumption transaction still lets exactly one caller write (killed: both removed)',
  'double finish: only the cfg consumption removed': 'the pointsAwarded lock still lets exactly one caller in; consumption only matters if the host clears the lock mid-finish, a race no test can time (killed: both removed)'
};

function apply(src, m) {
  if (Array.isArray(m[1])) { m[1].forEach((pair) => { src = apply(src, [m[0], pair[0], pair[1]]); }); return src; }
  const [label, from, to] = m;
  if (src.split(from).length !== 2) throw new Error(label + ': pattern not found exactly once in index.js');
  return src.replace(from, () => to);
}

const base = fs.readFileSync(SRC, 'utf8');
if (process.argv.includes('--dry')) { M.forEach((m) => apply(base, m)); console.log(M.length + ' mutants apply cleanly'); process.exit(0); }
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',').map(Number) : null; })();
let killed = 0, ran = 0; const survived = [], equiv = [];
try {
  M.forEach((m, ix) => {
    if (only && only.indexOf(ix + 1) < 0) return;
    fs.writeFileSync(TMP, apply(base, m));
    const r = spawnSync(process.execPath, [TEST], { cwd: __dirname, env: Object.assign({}, process.env, { BBALL_FIN_INDEX: TMP }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const out = (r.stdout || '') + (r.stderr || '');
    const failed = out.split('\n').filter((l) => l.startsWith('FAIL |'));
    ran++;
    const isKilled = r.status !== 0 && (failed.length > 0 || /Error/.test(out));
    const eq = EQUIV[m[0]];
    if (isKilled) killed++; else if (eq) equiv.push(m[0]); else survived.push(m[0]);
    console.log((isKilled ? 'KILLED  ' : eq ? 'EQUIV   ' : 'SURVIVED') + ' | #' + (ix + 1) + ' ' + m[0] + ' | ' + failed.length + ' failing' +
      (failed.length ? ' | e.g. ' + failed.slice(0, 2).map((l) => l.split(' | ').slice(1, 3).join(': ')).join(' ; ') : r.status !== 0 ? ' | ' + out.trim().split('\n').slice(-1)[0] : '') + (!isKilled && eq ? ' | ' + eq : ''));
  });
} finally {
  try { fs.unlinkSync(TMP); } catch (e) {}
}
console.log('\n' + ran + ' mutants: ' + killed + ' killed, ' + equiv.length + ' equivalent (not observable by this suite), ' + survived.length + ' unexpected survivors' + (survived.length ? ': ' + survived.join(' | ') : ''));
process.exit(survived.length ? 1 : 0);
