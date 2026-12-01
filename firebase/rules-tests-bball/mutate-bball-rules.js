// Mutation test for the Hoops rules: weakens one condition at a time in a TEMP copy of FIREBASE_RULES_PRODUCTION.json and runs
// test-bball-rules.js against it (BBALL_RULES_FILE). Every mutant must make at least one case fail ("killed"). The production file is
// never modified. RTDB EMULATOR ONLY (same emulator as test-bball-rules.js).
//   node firebase/rules-tests-bball/mutate-bball-rules.js            all mutants      node ... --only 3,7   a subset (1-based)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RULES_FILE = path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TEST = path.join(__dirname, 'test-bball-rules.js');
const TMP = path.join(os.tmpdir(), 'bball-rules-mutant.json');

// [label, path under rules.rooms.$code, key, from, to]: one exact substring replacement in that rule string (must occur exactly once)
const B = ['bball'], IN = ['bball', 'in', '$uid', '$s'], Q = ['bball', 'q', '$uid'], CFG = ['bball', 'cfg'];
const M = [
  ['k window: lower bound (k in the past) dropped', IN.concat('k'), '.validate', ' >= now - 1000 && ', ' >= 0 && '],
  ['k window: upper bound 1.5 s -> 15 s', IN.concat('k'), '.validate', '<= now + 1500', '<= now + 15000'],
  ['k <= MATCH_TICKS dropped', IN.concat('k'), '.validate', 'newData.val() <= 15000 && ', ''],
  ['k integer pattern dropped', IN.concat('k'), '.validate', "(newData.val() + '').matches(/^(0|[1-9][0-9]{0,4})$/) && ", ''],
  ['gap 125 -> 124', IN, '.validate', ' + 125)', ' + 124)'],
  ['gap dropped', IN, '.validate', "newData.child('k').val() >= ", "newData.child('k').val() >= -1e9 + 0 * "],
  ['pull circle dropped', IN, '.validate', ' <= 230400', ' <= 1e9'],
  ['y may be negative', IN.concat('y'), '.validate', 'matches(/^(0|[1-9][0-9]{0,2})$/)', 'matches(/^-?(0|[1-9][0-9]{0,2})$/)'],
  ['x integer pattern dropped', IN.concat('x'), '.validate', "(newData.val() + '').matches(/^-?(0|[1-9][0-9]{0,2})$/) && ", ''],
  ['x bound 480 -> 500', IN.concat('x'), '.validate', 'newData.val() <= 480', 'newData.val() <= 500'],
  ['input: own uid check dropped', IN, '.write', '$uid === auth.uid && ', ''],
  ['input: member check dropped', IN, '.write', "root.child('rooms').child($code).child('members').child(auth.uid).exists() && ", ''],
  ['input: cfg player check dropped', IN, '.write', "root.child('rooms').child($code).child('bball').child('cfg').child('players').child(auth.uid).exists() && ", ''],
  ['input: not-left check dropped', IN, '.write', "!root.child('rooms').child($code).child('bball').child('l').child(auth.uid).exists() && ", ''],
  ['input: status active dropped', IN, '.write', " && root.child('rooms').child($code).child('games').child('current').child('status').val() === 'active'", ''],
  ['input: type bball dropped', IN, '.write', "root.child('rooms').child($code).child('games').child('current').child('type').val() === 'bball' && ", ''],
  ['input: deletes allowed', IN, '.write', 'newData.exists() && ', ''],
  ['input: overwrite allowed (!data.exists())', IN, '.validate', '!data.exists() && ', ''],
  ['input: extra fields allowed', IN.concat('$other'), '.validate', false, true],
  ['input: at === now -> any number', IN.concat('at'), '.validate', 'newData.val() === now', 'newData.isNumber()'],
  ['input: $s pattern dropped', IN, '.validate', "$s.matches(/^(0|[1-9][0-9]{0,2})$/) && ", ''],
  ['input: q.i === $s dropped', IN, '.validate', ".child('i').val() + '' === $s && ", ".child('i').val() + '' !== null && "],
  ['input: q.n advance check dropped', IN, '.validate', ".child('n').val() === (", ".child('n').val() >= 0 * ("],
  ['q: launch-in-same-update check dropped', Q, '.validate', "newData.parent().parent().child('in').child(auth.uid).child(newData.child('i').val() + '').exists() && ", ''],
  ['q: n = old + 1 dropped', Q.concat('n'), '.validate', "newData.val() === (data.exists() ? data.val() + 1 : 1) && ", ''],
  ['q: cap burst 6 -> 60', Q.concat('n'), '.validate', '<= 6 + ', '<= 60 + '],
  ['q: s increasing dropped', Q.concat('i'), '.validate', ' && (!data.exists() || newData.val() > data.val())', ''],
  ['q: k tag check dropped', Q.concat('k'), '.validate', "newData.val() === 'l'", 'true'],
  ['cfg: write-once dropped', CFG, '.validate', '!data.exists() && ', ''],
  ['cfg: t0 === now -> any number', CFG.concat('t0'), '.validate', 'newData.val() === now', 'newData.isNumber()'],
  ['cfg: status active dropped', CFG, '.validate', " && newData.parent().parent().child('games').child('current').child('status').val() === 'active'", ''],
  ['cfg: type bball dropped', CFG, '.validate', "newData.parent().parent().child('games').child('current').child('type').val() === 'bball' && ", ''],
  ['cfg: host check dropped', CFG, '.write', " && root.child('rooms').child($code).child('meta').child('host').val() === auth.uid", ''],
  ['cfg: n 2..4 -> 1..8', CFG.concat('n'), '.validate', '[2-4]', '[1-8]'],
  ['cfg: ver check dropped', CFG.concat('ver'), '.validate', ' && newData.val() === 1', ''],
  ['cfg: joined check dropped', CFG.concat('players', '$uid'), '.validate', "root.child('rooms').child($code).child('games').child('current').child('joined').child($uid).exists() && ", ''],
  ['cfg: members check dropped', CFG.concat('players', '$uid'), '.validate', " && root.child('rooms').child($code).child('members').child($uid).exists()", ''],
  ['cfg: player i < n dropped', CFG.concat('players', '$uid', 'i'), '.validate', " && newData.val() < newData.parent().parent().parent().child('n').val()", ''],
  ['wipe: time gate 139000 -> 0', B, '.write', '+ 139000', '+ 0'],
  ['wipe: host check dropped', B, '.write', "root.child('rooms').child($code).child('meta').child('host').val() === auth.uid && ", 'auth != null && '],
  ['wipe: host may write in/ via bball/', B, '.write', "!newData.child('in').exists() && ", ''],
  ['leave: write-once dropped', ['bball', 'l', '$uid'], '.validate', '!data.exists() && ', ''],
  ['leave: own uid dropped', ['bball', 'l', '$uid'], '.write', '$uid === auth.uid && ', ''],
  ['leave: cfg player dropped', ['bball', 'l', '$uid'], '.write', " && root.child('rooms').child($code).child('bball').child('cfg').child('players').child(auth.uid).exists()", ''],
  ['leave: extra fields allowed', ['bball', 'l', '$uid', '$other'], '.validate', false, true],
  ['fh: lower time bound dropped', ['bball', 'fh', '$uid'], '.validate', "now >= root.child('rooms').child($code).child('bball').child('cfg').child('t0').val() + 127000 && ", ''],
  ['fh: upper time bound dropped', ['bball', 'fh', '$uid'], '.validate', " && now <= root.child('rooms').child($code).child('bball').child('cfg').child('t0').val() + 139000", ''],
  ['fh: hex pattern loosened', ['bball', 'fh', '$uid'], '.validate', '/^[0-9a-f]{8}$/', '/^.{1,9}$/'],
  ['fh: own uid dropped', ['bball', 'fh', '$uid'], '.write', '$uid === auth.uid && ', ''],
  ['fh: write-once dropped', ['bball', 'fh', '$uid'], '.validate', '!data.exists() && ', ''],
  ['fh: not-left dropped', ['bball', 'fh', '$uid'], '.write', " && !root.child('rooms').child($code).child('bball').child('l').child(auth.uid).exists()", ''],
  ['bball/$other allowed', ['bball', '$other'], '.validate', false, true],
  ["games/current/type 'bball' removed", ['games', 'current', 'type'], '.validate', " || newData.val() === 'bball'", ''],
  ["games/pick/t 'bball' removed", ['games', 'pick', 't'], '.validate', '|dig|bball)', '|dig)'],
  ['games/current/bballResult: host may write it', ['games', 'current', 'bballResult'], '.write', '!newData.exists() && ', '']
];
// Several properties are checked on BOTH nodes of the launch update (in/$uid/$s and q/$uid): one side alone is an equivalent mutant
// (the other still refuses the update). These drop the property on both sides at once; each must be killed.
const MEMB = "root.child('rooms').child($code).child('members').child(auth.uid).exists() && ";
const PLAY = "root.child('rooms').child($code).child('bball').child('cfg').child('players').child(auth.uid).exists() && ";
const ACT = " && root.child('rooms').child($code).child('games').child('current').child('status').val() === 'active'";
const BOTH = [
  ['BOTH in+q: member check dropped', [[IN, '.write', MEMB, ''], [Q, '.write', MEMB, '']]],
  ['BOTH in+q: cfg player check dropped', [[IN, '.write', PLAY, ''], [Q, '.write', PLAY, '']]],
  ['BOTH in+q: status active dropped', [[IN, '.write', ACT, ''], [Q, '.write', ACT, '']]],
  ['BOTH in+q: overwrite allowed (in !data.exists + q launch-is-new)', [[IN, '.validate', '!data.exists() && ', ''],
    [Q, '.validate', " && !root.child('rooms').child($code).child('bball').child('in').child(auth.uid).child(newData.child('i').val() + '').exists()", '']]],
  ['BOTH in+q: s pattern dropped', [[IN, '.validate', "$s.matches(/^(0|[1-9][0-9]{0,2})$/) && ", ''], [Q.concat('i'), '.validate', "(newData.val() + '').matches(/^(0|[1-9][0-9]{0,2})$/) && ", '']]],
  ['BOTH in+q: n = old + 1 dropped', [[IN, '.validate', ".child('n').val() === (", ".child('n').val() >= 0 * ("], [Q.concat('n'), '.validate', "newData.val() === (data.exists() ? data.val() + 1 : 1) && ", '']]],
  ['BOTH in+q: k tag dropped', [[IN, '.validate', ".child('k').val() === 'l' && ", ".child('k').val() !== null && "], [Q.concat('k'), '.validate', "newData.val() === 'l'", 'true']]],
  ['BOTH in+q: s increasing dropped + overwrite (in !data.exists)', [[IN, '.validate', '!data.exists() && ', ''], [Q.concat('i'), '.validate', ' && (!data.exists() || newData.val() > data.val())', '']]],
  ['BOTH in+q: own uid dropped', [[IN, '.write', '$uid === auth.uid && ', ''], [Q, '.write', '$uid === auth.uid && ', '']]],
  ['BOTH in+q: not-left dropped', [[IN, '.write', "!root.child('rooms').child($code).child('bball').child('l').child(auth.uid).exists() && ", ''], [Q, '.write', "!root.child('rooms').child($code).child('bball').child('l').child(auth.uid).exists() && ", '']]],
  ['BOTH in+q: type bball dropped', [[IN, '.write', "root.child('rooms').child($code).child('games').child('current').child('type').val() === 'bball' && ", ''], [Q, '.write', "root.child('rooms').child($code).child('games').child('current').child('type').val() === 'bball' && ", '']]],
  ['ALL THREE overwrite guards dropped (in !data.exists, q launch-is-new, q s increasing)', [[IN, '.validate', '!data.exists() && ', ''],
    [Q, '.validate', " && !root.child('rooms').child($code).child('bball').child('in').child(auth.uid).child(newData.child('i').val() + '').exists()", ''],
    [Q.concat('i'), '.validate', ' && (!data.exists() || newData.val() > data.val())', '']]],
  ['x bound AND pull circle dropped', [[IN.concat('x'), '.validate', 'newData.val() <= 480', 'newData.val() <= 500'], [IN, '.validate', ' <= 230400', ' <= 1e9']]]
];
BOTH.forEach((b) => M.push(b));
// Equivalent mutants: the property is still enforced by another rule, so no write can tell them apart. Each one's killing counterpart is
// listed; a survivor NOT in this list fails the run.
const EQUIV = {
  'x bound 480 -> 500': 'x^2 + y^2 <= 480^2 with y >= 0 already implies |x| <= 480 (killed: "x bound AND pull circle dropped")',
  'input: own uid check dropped': 'q/$uid .write has the same check, and in/ and q/ name each other through auth.uid (killed: BOTH own uid)',
  'input: member check dropped': 'q/$uid .write has the same check (killed: BOTH member)',
  'input: cfg player check dropped': 'q/$uid .write has the same check (killed: BOTH cfg player)',
  'input: not-left check dropped': 'q/$uid .write has the same check (killed: BOTH not-left)',
  'input: status active dropped': 'q/$uid .write has the same check (killed: BOTH status active)',
  'input: type bball dropped': 'q/$uid .write has the same check (killed: BOTH type bball)',
  'input: overwrite allowed (!data.exists())': 'q requires the named launch to be new, and q.i to increase (killed: ALL THREE overwrite guards)',
  'BOTH in+q: overwrite allowed (in !data.exists + q launch-is-new)': 'q.i must still increase, so the same s cannot be reused (killed: ALL THREE overwrite guards)',
  'input: $s pattern dropped': 'q.i (+ "" === $s) has the same pattern (killed: BOTH s pattern)',
  'input: q.n advance check dropped': 'q/$uid/n has the same check (killed: BOTH n = old + 1)',
  'q: n = old + 1 dropped': 'the launch validates q.n = old + 1 too (killed: BOTH n = old + 1)',
  'q: k tag check dropped': "the launch validates q.k === 'l' too (killed: BOTH k tag)",
  'wipe: host may write in/ via bball/': 'an input still validates only with its q in the same update (q is still blocked) and a live k window'
};

function apply(rules, m) {
  if (Array.isArray(m[1]) && Array.isArray(m[1][0])) { m[1].forEach((part) => apply(rules, [m[0]].concat(part))); return; }
  const [label, p, key, from, to] = m;
  let node = rules.rules.rooms.$code;
  for (const k of p) { node = node[k]; if (!node) throw new Error(label + ': no node ' + p.join('/')); }
  const cur = node[key];
  if (typeof from === 'boolean') { if (cur !== from) throw new Error(label + ': ' + key + ' is not ' + from); node[key] = to; return; }
  if (typeof cur !== 'string' || cur.split(from).length !== 2) throw new Error(label + ': pattern not found exactly once in ' + p.join('/') + '/' + key);
  node[key] = cur.replace(from, to);
}

const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',').map(Number) : null; })();
const base = fs.readFileSync(RULES_FILE, 'utf8');
if (process.argv.includes('--dry')) { M.forEach((m) => apply(JSON.parse(base), m)); console.log(M.length + ' mutants apply cleanly'); process.exit(0); }
let killed = 0, survived = [], equiv = [], ran = 0;
M.forEach((m, ix) => {
  if (only && only.indexOf(ix + 1) < 0) return;
  const rules = JSON.parse(base);
  apply(rules, m);
  fs.writeFileSync(TMP, JSON.stringify(rules));
  const r = spawnSync(process.execPath, [TEST], { env: Object.assign({}, process.env, { BBALL_RULES_FILE: TMP }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = r.stdout || '';
  const sum = /(\d+) cases, (\d+) passed, (\d+) failed/.exec(out);
  const failedLines = out.split('\n').filter((l) => l.startsWith('  FAILED: ')).map((l) => l.slice(10));
  ran++;
  const isKilled = r.status === 1 && sum && +sum[3] > 0;
  const eq = EQUIV[m[0]];
  if (isKilled) killed++; else if (eq) equiv.push(m[0]); else survived.push(m[0]);
  console.log((isKilled ? 'KILLED  ' : eq ? 'EQUIV   ' : 'SURVIVED') + ' | #' + (ix + 1) + ' ' + m[0] + ' | ' + (sum ? sum[3] + ' failing' : 'exit ' + r.status) +
    (failedLines.length ? ' | e.g. ' + failedLines.slice(0, 2).join(' ; ') : '') + (!isKilled && eq ? ' | ' + eq : ''));
});
try { fs.unlinkSync(TMP); } catch (e) {}
console.log('\n' + ran + ' mutants: ' + killed + ' killed, ' + equiv.length + ' equivalent (survived as expected), ' + survived.length + ' unexpected survivors' + (survived.length ? ': ' + survived.join(' | ') : ''));
process.exit(survived.length ? 1 : 0);
