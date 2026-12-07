// Generates the RTDB rules for rooms/$code/bball (Hoops) from games/bball-core.js (the game constants) plus NET below (network tolerances).
//
//   node bball-rules-gen.js           print the bball subtree, indented to paste over rooms.$code.bball in FIREBASE_RULES_PRODUCTION.json
//   node bball-rules-gen.js --check   exit 1 if the rules file, games/bball-net.js or bball-core.js has drifted from what this file assumes
//
// Re-sync when bball-core.js timing / pull constants change: run this script, paste its output over rooms.$code.bball, run test-bball-rules.js
// (it runs --check first). Everything here is closed-form in server time (now) and stored data; the rules cannot parse a key into a number,
// loop or count siblings. The deterministic resolver (BballCore.resolveMatch, phase 4 Cloud Function) re-checks every record anyway.
//
// Data layout of rooms/$code/bball (every timestamp is ServerValue.TIMESTAMP, checked === now):
//   cfg            {seed, t0, n, ver, players:{uid:{i,name}}}   host, once, together with games/current/{type:'bball', status:'active'}
//   in/$uid/$s     {k, x, y, at}                                 one launch, write-once, in the SAME multi-path update as q/$uid
//                                                                k window: t0 + LEAD_MS + STEP_MS*k in [now - LATE_MS, now + WINDOW_MS], 0 <= k <= MATCH_TICKS
//                                                                gap: k >= k of my previous stored launch (named by the old q/$uid/i) + MIN_GAP_TICKS
//                                                                pull: integers, -MAXP <= x <= MAXP, 0 <= y <= MAXP, x*x + y*y <= MAXP^2
//   q/$uid         {n, at, k:'l', i}                             n = old n + 1 (first 1), n <= Q_BURST + (now - t0)/Q_EVERY_MS, i = the launch's s,
//                                                                i > old i (s strictly increasing), the launch in/$uid/<i> is created by this update
//   l/$uid         {at}                                          explicit leave, once; no input or hash after it
//   fh/$uid        "<8 lowercase hex>"                           final stateHash, once, during [t0 + INPUT_END_MS, t0 + WIPE_AFTER_MS]
// Nothing under bball/ can be deleted by a player; the host may wipe bball/ only when it has no cfg or after t0 + WIPE_AFTER_MS.
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const RULES_FILE = path.join(REPO, 'FIREBASE_RULES_PRODUCTION.json');
const NET_FILE = path.join(REPO, 'games', 'bball-net.js');
const CORE = require(path.join(REPO, 'games', 'bball-core.js'));

// ── NET: network tolerances (not in bball-core.js). The game constants come from the core itself, so they cannot drift. ──
const NET = {
  Q_BURST: 6, Q_EVERY_MS: 1000,   // per-player launch counter cap: n <= 6 + (now - t0)/1000 (the k gap below binds first; this is defence in depth)
  S_MAX_DIGITS: 3,                // $s is '0'..'999' (BballCore.parseS accepts exactly this)
  END_GRACE_MS: 10000,            // the host may wipe bball/ only after the last simulated tick + this (= t0 + 139 s; 10 s like Dig)
  LATE_MS: 1000,                  // a launch may reach the server up to this late for its tick (k window [now - LATE_MS, now + WINDOW_MS]): a phone schedules
                                  // k only WINDUP (~350 ms) ahead of its clock, which already lags the server by its downlink, so any RTT above ~350 ms used to
                                  // refuse every launch. Late launches reach the other phones through rollback. Must stay <= core AT_SLACK_MS (--check).
  NAME_MAX: 40, N_MIN: 2, N_MAX: 4,
  BBALL_VER: 3                    // cfg.ver: must equal VER in games/bball-net.js (--check verifies)
};

function derived(K, B) {
  const inputEndMs = K.LEAD_MS + K.MATCH_TICKS * K.STEP_MS + B.LATE_MS;   // 127000: the last moment any launch can be written (k = MATCH_TICKS, LATE_MS late)
  const simEndMs = K.LEAD_MS + K.END_TICK * K.STEP_MS;               // 129000: the last simulated tick
  return { inputEndMs, simEndMs, wipeAfterMs: simEndMs + B.END_GRACE_MS, maxp2: K.MAXP * K.MAXP };
}

function build(K, B) {
  const X = derived(K, B);
  const R = "root.child('rooms').child($code)";
  const D = R + ".child('bball')";
  const T0 = D + ".child('cfg').child('t0').val()";
  const HOST = R + ".child('meta').child('host').val() === auth.uid";
  const GC = R + ".child('games').child('current')";
  const TYPE = GC + ".child('type').val() === 'bball'";
  const ACTIVE = TYPE + ' && ' + GC + ".child('status').val() === 'active'";
  const MEMBER = R + ".child('members').child(auth.uid).exists()";
  const PLAYER = D + ".child('cfg').child('players').child(auth.uid).exists()";
  const NOTLEFT = '!' + D + ".child('l').child(auth.uid).exists()";
  const WRITER = 'newData.exists() && ' + MEMBER + ' && ' + PLAYER + ' && ' + NOTLEFT + ' && ' + ACTIVE;   // no deletes, members only
  const isNow = 'newData.val() === now';
  const intRe = (neg) => '/^' + (neg ? '-?' : '') + '(0|[1-9][0-9]{0,' + (String(K.MAXP).length - 1) + '})$/';
  const kDigits = String(K.MATCH_TICKS).length;
  const OFF = { '.validate': false };

  // from in/$uid/$s: the new bball/ node is three parents up; root (D) is the tree before the update (verified in test-bball-rules.js)
  const QNEW = "newData.parent().parent().parent().child('q').child(auth.uid)";
  const QOLD = D + ".child('q').child(auth.uid)";
  const PREVK = D + ".child('in').child(auth.uid).child(" + QOLD + ".child('i').val() + '').child('k').val()";
  const nx = "newData.child('x').val()", ny = "newData.child('y').val()";
  const TK = '(' + T0 + ' + ' + K.LEAD_MS + ' + ' + K.STEP_MS + ' * newData.val())';   // server ms of launch tick k

  return {
    '.write': HOST + " && !newData.child('in').exists() && !newData.child('q').exists() && !newData.child('l').exists() && !newData.child('fh').exists()" +
      " && (!data.child('cfg').exists() || now > data.child('cfg').child('t0').val() + " + X.wipeAfterMs + ')',
    cfg: {
      '.write': 'newData.exists() && ' + HOST,
      '.validate': "!data.exists() && newData.hasChildren(['seed','t0','n','ver','players']) && newData.parent().parent().child('games').child('current').child('type').val() === 'bball' && newData.parent().parent().child('games').child('current').child('status').val() === 'active'",
      seed: { '.validate': 'newData.isNumber()' },
      t0: { '.validate': isNow },
      n: { '.validate': "newData.isNumber() && (newData.val() + '').matches(/^[" + B.N_MIN + '-' + B.N_MAX + "]$/)" },
      ver: { '.validate': 'newData.isNumber() && newData.val() === ' + B.BBALL_VER },
      players: {
        $uid: {
          '.validate': "newData.hasChildren(['i','name']) && " + R + ".child('games').child('current').child('joined').child($uid).exists() && " + R + ".child('members').child($uid).exists()",
          i: { '.validate': "newData.isNumber() && (newData.val() + '').matches(/^[0-" + (B.N_MAX - 1) + "]$/) && newData.val() < newData.parent().parent().parent().child('n').val()" },
          name: { '.validate': 'newData.isString() && newData.val().length <= ' + B.NAME_MAX },
          $other: OFF
        }
      },
      $other: OFF
    },
    in: {
      $uid: {
        $s: {
          '.write': '$uid === auth.uid && ' + WRITER,
          '.validate': "!data.exists() && newData.hasChildren(['k','x','y','at']) && $s.matches(/^(0|[1-9][0-9]{0," + (B.S_MAX_DIGITS - 1) + '})$/)' +
            ' && ' + QNEW + ".child('i').val() + '' === $s && " + QNEW + ".child('k').val() === 'l' && " +
            QNEW + ".child('n').val() === (" + QOLD + '.exists() ? ' + QOLD + ".child('n').val() + 1 : 1)" +
            ' && (!' + QOLD + ".exists() || newData.child('k').val() >= " + PREVK + ' + ' + K.MIN_GAP_TICKS + ')' +
            ' && ' + nx + ' * ' + nx + ' + ' + ny + ' * ' + ny + ' <= ' + X.maxp2,
          k: { '.validate': "newData.isNumber() && (newData.val() + '').matches(/^(0|[1-9][0-9]{0," + (kDigits - 1) + '})$/) && newData.val() <= ' + K.MATCH_TICKS +
            ' && ' + TK + ' >= now - ' + B.LATE_MS + ' && ' + TK + ' <= now + ' + K.WINDOW_MS },
          x: { '.validate': "newData.isNumber() && (newData.val() + '').matches(" + intRe(true) + ') && newData.val() >= -' + K.MAXP + ' && newData.val() <= ' + K.MAXP },
          y: { '.validate': "newData.isNumber() && (newData.val() + '').matches(" + intRe(false) + ') && newData.val() <= ' + K.MAXP },
          at: { '.validate': isNow },
          $other: OFF
        }
      }
    },
    q: {
      $uid: {
        '.write': '$uid === auth.uid && ' + WRITER,
        '.validate': "newData.hasChildren(['n','at','k','i']) && newData.parent().parent().child('in').child(auth.uid).child(newData.child('i').val() + '').exists() && !" +
          D + ".child('in').child(auth.uid).child(newData.child('i').val() + '').exists()",
        n: { '.validate': 'newData.isNumber() && newData.val() === (data.exists() ? data.val() + 1 : 1) && newData.val() <= ' + B.Q_BURST + ' + (now - ' + T0 + ') / ' + B.Q_EVERY_MS },
        at: { '.validate': isNow },
        k: { '.validate': "newData.val() === 'l'" },
        i: { '.validate': "newData.isNumber() && (newData.val() + '').matches(/^(0|[1-9][0-9]{0," + (B.S_MAX_DIGITS - 1) + "})$/) && (!data.exists() || newData.val() > data.val())" },
        $other: OFF
      }
    },
    l: {
      $uid: {
        '.write': 'newData.exists() && $uid === auth.uid && ' + PLAYER,
        '.validate': "!data.exists() && newData.hasChildren(['at'])",
        at: { '.validate': isNow },
        $other: OFF
      }
    },
    fh: {
      $uid: {
        '.write': '$uid === auth.uid && newData.exists() && ' + MEMBER + ' && ' + PLAYER + ' && ' + NOTLEFT + ' && ' + TYPE,
        '.validate': '!data.exists() && newData.isString() && newData.val().matches(/^[0-9a-f]{8}$/) && now >= ' + T0 + ' + ' + X.inputEndMs + ' && now <= ' + T0 + ' + ' + X.wipeAfterMs
      }
    },
    $other: OFF
  };
}

// Print in the rules file's style: 2-space indent, leaf objects on one line as { ".validate": ... }.
function fmt(v, ind) {
  const pad = ' '.repeat(ind);
  const keys = Object.keys(v);
  if (keys.every((k) => typeof v[k] !== 'object')) return '{ ' + keys.map((k) => JSON.stringify(k) + ': ' + JSON.stringify(v[k])).join(', ') + ' }';
  return '{\n' + keys.map((k) => pad + '  ' + JSON.stringify(k) + ': ' + (typeof v[k] === 'object' ? fmt(v[k], ind + 2) : JSON.stringify(v[k]))).join(',\n') + '\n' + pad + '}';
}

function check() {
  const problems = [];
  const K = CORE;
  // the rules use k*STEP_MS as integer ms and assume the core's own window / gap / pull definitions
  if (!Number.isInteger(K.STEP_MS) || !Number.isInteger(K.LEAD_MS)) problems.push('STEP_MS / LEAD_MS are no longer integers');
  if (!(K.AT_SLACK_MS >= NET.LATE_MS)) problems.push('core at-slack [at - AT_SLACK_MS, at + WINDOW_MS + AT_SLACK_MS] no longer contains the rules window [at - LATE_MS, at + WINDOW_MS]');
  if (K.parseS('999') !== 999 || K.parseS('1000') !== null || K.parseS('01') !== null) problems.push('BballCore.parseS no longer matches the rules $s pattern (0..999, no leading zero)');
  const net = fs.readFileSync(NET_FILE, 'utf8');
  const ver = /^var VER = ([0-9]+);/m.exec(net);
  if (!ver || Number(ver[1]) !== NET.BBALL_VER) problems.push('games/bball-net.js VER (' + (ver ? ver[1] : 'not found') + ') differs from NET.BBALL_VER (' + NET.BBALL_VER + ')');
  const q = /^var Q_BURST = ([0-9]+), Q_EVERY_MS = ([0-9]+), S_MAX = ([0-9]+), NAME_MAX = ([0-9]+);/m.exec(net);
  if (!q || +q[1] !== NET.Q_BURST || +q[2] !== NET.Q_EVERY_MS || +q[3] !== Math.pow(10, NET.S_MAX_DIGITS) - 1 || +q[4] !== NET.NAME_MAX) problems.push('games/bball-net.js Q_BURST / Q_EVERY_MS / S_MAX / NAME_MAX differ from NET');
  const rules = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')).rules;
  const code = rules.rooms.$code;
  if (JSON.stringify(code.bball) !== JSON.stringify(build(K, NET))) problems.push('FIREBASE_RULES_PRODUCTION.json rooms.$code.bball differs from the generator output');
  if (!/newData\.val\(\) === 'bball'/.test(code.games.current.type['.validate'])) problems.push("games/current/type does not accept 'bball'");
  if (!/\|bball\b/.test(code.games.pick.t['.validate'])) problems.push("games/pick/t does not accept 'bball'");
  if (!code.games.current.bballResult) problems.push('games/current/bballResult rule missing');
  return problems;
}

module.exports = { NET, CORE, derived: () => derived(CORE, NET), build: () => build(CORE, NET), check, fmt };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const p = check();
    p.forEach((m) => console.log('DRIFT — ' + m));
    console.log(p.length ? 'check FAILED' : 'check OK: rules, games/bball-net.js and games/bball-core.js agree');
    process.exit(p.length ? 1 : 0);
  }
  console.log('        "bball": ' + fmt(build(CORE, NET), 8));
}
