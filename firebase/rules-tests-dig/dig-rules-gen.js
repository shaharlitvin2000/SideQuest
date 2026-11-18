// Generates the RTDB rules for rooms/$code/dig from ONE table of bounds (DIG_BOUNDS below).
//
//   node dig-rules-gen.js           print the dig subtree, indented to paste into FIREBASE_RULES_PRODUCTION.json
//   node dig-rules-gen.js --check   exit 1 if the rules file or games/dig.js has drifted from DIG_BOUNDS
//
// Re-sync procedure when games/dig.js changes: update DIG_BOUNDS, run this script, paste its output over
// rooms.$code.dig in FIREBASE_RULES_PRODUCTION.json, then run test-dig-rules.js (it runs --check first).
// The rules cannot parse a key into a number, loop, count siblings or see the terrain. Everything here is
// closed-form in server time (now) and the stored data. The Cloud Function audit covers the rest (see the
// list at the end of test-dig-rules.js).
//
// Data layout of rooms/$code/dig (every timestamp is ServerValue.TIMESTAMP, checked === now):
//   cfg            {seed, t0, n, ver, players:{uid:{i,name}}}   host, once, together with games/current/status='active'
//   h/$uid         "<world hash>"                                once per player
//   p/$uid         {x, y, fx, fy, f, at}                         latest pose only (speed/band/spawn bounded)
//   c/$id/$uid     {i, at, x, y}                                 item claim. MULTI-CLAIMANT: one per (id, uid), write-once.
//                                                                Winner = earliest VALID claim by (at, uid); judged by
//                                                                clients and the Cloud Function, never by these rules.
//   o/$id/$uid     {at, x, y}                                    pop-out, multi-claimant like c (base ids only)
//   e/$uid/$src    {k, at, x, y, fx, fy}                         power use, once per (uid, bubble); needs own claim on $src
//   q/$uid         {n, at, k, i}                                 per-player event counter. Every c / o / e write must be in
//                                                                the SAME multi-path update as q/$uid with n = old n + 1
//                                                                (first n = 1), k = 'c'|'o'|'e', i = that event's id, and
//                                                                n <= Q_BURST + (now - t0) / Q_EVERY_MS. One event per update.
//   l/$uid         {at, won}                                     explicit leave, once
// Nothing under dig/ can be deleted by a player; the host may wipe dig/ only after the end + WIPE_GRACE_MS.
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const RULES_FILE = path.join(REPO, 'FIREBASE_RULES_PRODUCTION.json');
// the game constants live in games/dig-core.js (split out of dig.js); --check reads both files as one source
const DIG_NET = path.join(REPO, 'games', 'dig-net.js');
const FN_INDEX = path.join(REPO, 'firebase', 'functions', 'index.js');
const DIG_SRC = [path.join(REPO, 'games', 'dig-core.js'), path.join(REPO, 'games', 'dig.js')];

// ───────────────────────────── DIG_BOUNDS: the single place to re-sync ─────────────────────────────
// Values copied from games/dig.js (2026-11-14, narrow world: COLS 24, W 480). --check verifies each one.
const DIG_BOUNDS = {
  // world
  CELL: 20, COLS: 24, ROWS: 510,             // W = COLS*CELL = 480
  R_BODY: 9, SPAWN_Y: 80,                    // SPAWN_Y = 4*CELL; spawn x = W*(i+1)/(n+1)
  ZONE_H: 520, PUSH_BAND: 64, PUSH_GAIN: 2,
  // ceilY(t) = 30t + t^2/12, ceilSpeed(t) = 30 + t/6 (px, px/s); t in seconds of match time
  CEIL_V0: 30, CEIL_QDIV: 12, CEIL_SPEED_DIV: 6,
  // drill speed: SPEED[face] (px/s), digging up is up to (1+UP_EASE) faster on non-open faces, boost multiplies
  SPEED: [200, 100, 50, 20], UP_EASE: 0.15, BOOST_MULT: 1.7,
  // match clock
  LEAD_MS: 6000,                             // plan sect. 1.3: match t=0 is cfg/t0 + LEAD_MS
  MATCH_SEC: 180,
  // items (ids)
  WAVE_EVERY: 1.5, WAVE_SEC: 0.55, REF_COLS: 44, WAVE_N: 3,   // wave k: ids 100000+k*8+j, readyAt 1.5k+0.55
  RUSH_N: 14, RUSH_BIG: 2,                   // gold k: ids 200000+k*64+j, readyAt at+0.5+0.02j
  SURGE_BASE: 6, SURGE_STAGGER: 0.07,        // surge k: ids 300000+k*64+j, j < 6+n, readyAt at+0.5+0.07j
  JACKPOT_DELAY: 0.5, JACKPOT_GROW: 0.6,     // jackpot k: id 400000+k, readyAt at+1.1
  POP_SEC: 0.42,
  EVENTS: [{ kind: 'gold', at: 28 }, { kind: 'surge', at: 52 }, { kind: 'jackpot', at: 76 }, { kind: 'gold', at: 100 }, { kind: 'surge', at: 124 }, { kind: 'gold', at: 146 }],
  // network tolerances (not in dig.js; plan sect. 4)
  POSE_FROM_MS: 3000,                        // first accepted pose: t0 + 3 s (during the lead-in)
  END_GRACE_MS: 1500,                        // writes accepted until match t = 181.5 s
  WIPE_GRACE_MS: 10000,                      // host may clear a stale dig/ only after the end + this
  READY_SLACK_MS: 150,                       // claims may arrive this early vs readyAt (clock offset error)
  POSE_SLACK_PX: 40,                         // jitter/rounding slack on every speed bound and spawn box
  BAND_SLACK_PX: 24,                         // pose y may sit this far outside [ceilY, ceilY + ZONE_H]
  CLAIM_NEAR_PX: 60,                         // claim / power x,y within this of the claimant's stored pose
  POSE_FRESH_MS: 1500,                       // a claim needs a pose accepted in the last 1.5 s
  Q_BURST: 30, Q_EVERY_MS: 200,              // per-player cap on claims + pop-outs + power uses: n <= 30 + (now - t0)/200
  NAME_MAX: 40, HASH_MAX: 16,
  DIG_VER: 2                                 // cfg.ver: must equal VER in games/dig-net.js and DIG_VER in firebase/functions/index.js (--check verifies both)
};
// ────────────────────────────────────────────────────────────────────────────────────────────────

const ms = (sec) => Math.round(sec * 1000);           // seconds -> integer ms (0.07*1000 is not 70 in floats)
const r6 = (x) => Math.round(x * 1e6) / 1e6;

function derived(B) {
  const W = B.COLS * B.CELL;
  const endMs = B.LEAD_MS + B.MATCH_SEC * 1000 + B.END_GRACE_MS;
  // fastest own drive on any face, per axis (input is normalised to length <= 1)
  let vOwn = 0;
  B.SPEED.forEach((s, f) => { vOwn = Math.max(vOwn, s * (f ? 1 + B.UP_EASE : 1) * B.BOOST_MULT); });
  const vPush = B.PUSH_GAIN * (B.CEIL_V0 + B.MATCH_SEC / B.CEIL_SPEED_DIV);   // cave-in carry at its fastest (t = 180)
  // base items: diamonds at most one per cell in rows 8..ROWS-3, cols 1..COLS-2; bubbles every >= 6 rows from 9 to ROWS-5
  const baseCount = (B.ROWS - 10) * (B.COLS - 2) + Math.floor((B.ROWS - 4 - 1 - 9) / 6) + 1;
  const waveJ = B.WAVE_N;   // diamonds per wave, the same at every player count (genWave: j < WAVE_N)
  return {
    W, endMs,
    vSide: r6(vOwn / 1000), vUp: r6(vOwn / 1000), vDown: r6((vOwn + vPush) / 1000),   // px per ms
    baseMax: baseCount - 1,
    waveKMax: Math.floor(B.MATCH_SEC / B.WAVE_EVERY),
    waveJMax: waveJ - 1,
    rushJMax: B.RUSH_N + B.RUSH_BIG - 1
  };
}

function build(B) {
  const X = derived(B);
  if (X.waveJMax > 7) throw new Error('wave j no longer fits in k*8+j');
  const R = "root.child('rooms').child($code)";
  const D = R + ".child('dig')";
  const T0 = D + ".child('cfg').child('t0').val()";
  const HOST = R + ".child('meta').child('host').val() === auth.uid";
  const GC = R + ".child('games').child('current')";
  const ACTIVE = GC + ".child('type').val() === 'dig' && " + GC + ".child('status').val() === 'active'";
  const MEMBER = R + ".child('members').child(auth.uid).exists()";
  const PLAYER = D + ".child('cfg').child('players').child(auth.uid).exists()";
  const NOTLEFT = '!' + D + ".child('l').child(auth.uid).exists()";
  const TM = '(now - ' + T0 + ' - ' + B.LEAD_MS + ')';                       // match time in ms
  const CEIL = '(' + (B.CEIL_V0 / 1000) + ' * ' + TM + ' + ' + TM + ' * ' + TM + ' / ' + (B.CEIL_QDIV * 1e6) + ')';
  const MATCH_WIN = 'now >= ' + T0 + ' + ' + B.LEAD_MS + ' && now <= ' + T0 + ' + ' + X.endMs;
  const POSE = D + ".child('p').child(auth.uid)";
  const near = (field) => "newData.isNumber() && newData.val() - " + POSE + ".child('" + field + "').val() <= " + B.CLAIM_NEAR_PX +
    ' && ' + POSE + ".child('" + field + "').val() - newData.val() <= " + B.CLAIM_NEAR_PX;
  const unit = 'newData.isNumber() && newData.val() >= -1 && newData.val() <= 1';
  const isNow = 'newData.val() === now';
  const WRITER = 'newData.exists() && ' + MEMBER + ' && ' + PLAYER + ' && ' + NOTLEFT + ' && ' + ACTIVE;   // no deletes, members only

  // claim id classes, judged on the numeric copy i (the rules cannot parse $id; i + '' === $id pins it)
  const N = 'newData.val()';
  const ready = (ms) => TM + ' >= ' + ms;
  const cls = [];
  cls.push('(' + N + ' <= ' + X.baseMax + ')');
  const WB = 100000, wk = '((' + N + ' - ' + WB + ' - (' + N + ' - ' + WB + ') % 8) / 8)';
  cls.push('(' + N + ' >= ' + (WB + 8) + ' && ' + N + ' <= ' + (WB + 8 * X.waveKMax + X.waveJMax) + ' && (' + N + ' - ' + WB + ') % 8 <= ' + X.waveJMax +
    ' && ' + TM + ' >= ' + ms(B.WAVE_EVERY) + ' * ' + wk + ' + ' + (ms(B.WAVE_SEC) - B.READY_SLACK_MS) + ')');
  B.EVENTS.forEach((ev, k) => {
    const at = ms(ev.at);
    if (ev.kind === 'gold') {
      const b = 200000 + k * 64;
      cls.push('(' + N + ' >= ' + b + ' && ' + N + ' <= ' + (b + X.rushJMax) + ' && ' + TM + ' >= ' + (at + 500 - B.READY_SLACK_MS) + ' + 20 * (' + N + ' - ' + b + '))');
    } else if (ev.kind === 'surge') {
      const b = 300000 + k * 64;
      cls.push('(' + N + ' >= ' + b + ' && ' + N + ' - ' + b + ' < ' + B.SURGE_BASE + ' + ' + D + ".child('cfg').child('n').val()" +
        ' && ' + TM + ' >= ' + (at + 500 - B.READY_SLACK_MS) + ' + ' + ms(B.SURGE_STAGGER) + ' * (' + N + ' - ' + b + '))');
    } else if (ev.kind === 'jackpot') {
      cls.push('(' + N + ' === ' + (400000 + k) + ' && ' + ready(at + ms(B.JACKPOT_DELAY) + ms(B.JACKPOT_GROW) - B.READY_SLACK_MS) + ')');
    } else throw new Error('unknown event kind ' + ev.kind);
  });

  const SPX = '(' + X.W + ' * (' + D + ".child('cfg').child('players').child(auth.uid).child('i').val() + 1) / (" + D + ".child('cfg').child('n').val() + 1))";
  const nx = "newData.child('x').val()", ny = "newData.child('y').val()", ox = "data.child('x').val()", oy = "data.child('y').val()";
  const dt = "(now - data.child('at').val())";
  const SPEEDOK = nx + ' - ' + ox + ' <= ' + X.vSide + ' * ' + dt + ' + ' + B.POSE_SLACK_PX + ' && ' + ox + ' - ' + nx + ' <= ' + X.vSide + ' * ' + dt + ' + ' + B.POSE_SLACK_PX +
    ' && ' + ny + ' - ' + oy + ' <= ' + X.vDown + ' * ' + dt + ' + ' + B.POSE_SLACK_PX + ' && ' + oy + ' - ' + ny + ' <= ' + X.vUp + ' * ' + dt + ' + ' + B.POSE_SLACK_PX;
  const SPAWN = nx + ' - ' + SPX + ' <= ' + B.POSE_SLACK_PX + ' && ' + SPX + ' - ' + nx + ' <= ' + B.POSE_SLACK_PX +
    ' && (' + ny + ' <= ' + (B.SPAWN_Y + B.POSE_SLACK_PX) + ' || ' + ny + ' <= ' + CEIL + ' + ' + (B.R_BODY + B.PUSH_BAND + B.POSE_SLACK_PX) + ')';
  const OFF = { '.validate': false };
  const BASE_ID = '/^(0|[1-9][0-9]{0,4})$/';

  // Event counter q/$uid. Multi-path updates are validated against the merged post-update tree: newData.parent()...
  // sees every other path of the same update, root / data see the tree before it (verified in test-dig-rules.js).
  // From an event node (c/$id/$uid, o/$id/$uid, e/$uid/$src) the new dig/ node is three parents up.
  const ND3 = 'newData.parent().parent().parent()';
  const QOLD = D + ".child('q').child(auth.uid)";
  const qBound = (kind, key) => {
    const q = ND3 + ".child('q').child(auth.uid)";
    return q + ".child('k').val() === '" + kind + "' && " + q + ".child('i').val() + '' === " + key +
      ' && ' + q + ".child('n').val() === (" + QOLD + '.exists() ? ' + QOLD + ".child('n').val() + 1 : 1)";
  };
  // from q/$uid: the event named by (k, i) must be created by this same update
  const QI = "newData.child('i').val() + ''", QK = "newData.child('k').val()", ND2 = 'newData.parent().parent()';
  const evNew = (p) => ND2 + p + '.exists() && !' + D + p + '.exists()';
  const Q_EVENT = '(' + QK + " === 'c' && " + evNew(".child('c').child(" + QI + ').child(auth.uid)') + ') || (' +
    QK + " === 'o' && " + evNew(".child('o').child(" + QI + ').child(auth.uid)') + ') || (' +
    QK + " === 'e' && " + evNew(".child('e').child(auth.uid).child(" + QI + ')') + ')';

  return {
    '.write': HOST + " && !newData.child('p').exists() && !newData.child('c').exists() && !newData.child('o').exists() && !newData.child('e').exists() && !newData.child('q').exists() && !newData.child('l').exists() && !newData.child('h').exists()" +
      " && (!data.child('cfg').exists() || now > data.child('cfg').child('t0').val() + " + (X.endMs + B.WIPE_GRACE_MS) + ')',
    cfg: {
      '.write': 'newData.exists() && ' + HOST,
      '.validate': "!data.exists() && newData.hasChildren(['seed','t0','n','ver','players']) && newData.parent().parent().child('games').child('current').child('type').val() === 'dig' && newData.parent().parent().child('games').child('current').child('status').val() === 'active'",
      seed: { '.validate': 'newData.isNumber()' },
      t0: { '.validate': isNow },
      n: { '.validate': "newData.isNumber() && (newData.val() + '').matches(/^[2-8]$/)" },
      ver: { '.validate': 'newData.isNumber() && newData.val() === ' + B.DIG_VER },
      players: {
        $uid: {
          '.validate': "newData.hasChildren(['i','name']) && " + R + ".child('games').child('current').child('joined').child($uid).exists() && " + R + ".child('members').child($uid).exists()",
          i: { '.validate': "newData.isNumber() && (newData.val() + '').matches(/^[0-7]$/) && newData.val() < newData.parent().parent().parent().child('n').val()" },
          name: { '.validate': 'newData.isString() && newData.val().length <= ' + B.NAME_MAX },
          $other: OFF
        }
      },
      $other: OFF
    },
    h: {
      $uid: {
        '.write': '$uid === auth.uid && ' + WRITER,
        '.validate': '!data.exists() && newData.isString() && newData.val().length <= ' + B.HASH_MAX + ' && now <= ' + T0 + ' + ' + X.endMs
      }
    },
    p: {
      $uid: {
        '.write': '$uid === auth.uid && ' + WRITER,
        '.validate': "newData.hasChildren(['x','y','fx','fy','f','at']) && now >= " + T0 + ' + ' + B.POSE_FROM_MS + ' && now <= ' + T0 + ' + ' + X.endMs +
          ' && (data.exists() ? (' + SPEEDOK + ') : (' + SPAWN + '))',
        x: { '.validate': 'newData.isNumber() && newData.val() >= 0 && newData.val() <= ' + X.W },
        y: { '.validate': 'newData.isNumber() && newData.val() >= ' + CEIL + ' - ' + B.BAND_SLACK_PX + ' && newData.val() <= ' + CEIL + ' + ' + (B.ZONE_H + B.BAND_SLACK_PX) },
        fx: { '.validate': unit },
        fy: { '.validate': unit },
        f: { '.validate': 'newData.isNumber() && newData.val() >= 0 && newData.val() <= 255' },
        at: { '.validate': isNow },
        $other: OFF
      }
    },
    c: {
      $id: {
        $uid: {
          '.write': '$uid === auth.uid && ' + WRITER,
          '.validate': "!data.exists() && newData.hasChildren(['i','at','x','y']) && $id.matches(/^[0-9]{1,6}$/) && " + MATCH_WIN +
            ' && ' + POSE + ".child('at').val() >= now - " + B.POSE_FRESH_MS + ' && ' + qBound('c', '$id'),
          at: { '.validate': isNow },
          x: { '.validate': near('x') },
          y: { '.validate': near('y') },
          i: { '.validate': "newData.isNumber() && newData.val() + '' === $id && (" + cls.join(' || ') + ')' },
          $other: OFF
        }
      }
    },
    o: {
      $id: {
        $uid: {
          '.write': '$uid === auth.uid && ' + WRITER,
          '.validate': "!data.exists() && newData.hasChildren(['at','x','y']) && $id.matches(" + BASE_ID + ') && ' + MATCH_WIN +
            ' && ' + POSE + ".child('at').val() >= now - " + B.POSE_FRESH_MS + ' && ' + qBound('o', '$id'),
          at: { '.validate': isNow },
          x: { '.validate': near('x') },
          y: { '.validate': near('y') },
          $other: OFF
        }
      }
    },
    e: {
      $uid: {
        $src: {
          '.write': '$uid === auth.uid && ' + WRITER,
          '.validate': "!data.exists() && newData.hasChildren(['k','at','x','y','fx','fy']) && $src.matches(/^(0|[1-9][0-9]{0,4}|3[0-9]{5})$/) && " +
            D + ".child('c').child($src).child(auth.uid).exists() && " + MATCH_WIN + ' && ' + POSE + ".child('at').val() >= now - " + B.POSE_FRESH_MS +
            ' && ' + qBound('e', '$src'),
          k: { '.validate': "newData.val() === 'boost' || newData.val() === 'shield' || newData.val() === 'bomb' || newData.val() === 'magnet'" },
          at: { '.validate': isNow },
          x: { '.validate': near('x') },
          y: { '.validate': near('y') },
          fx: { '.validate': unit },
          fy: { '.validate': unit },
          $other: OFF
        }
      }
    },
    q: {
      $uid: {
        '.write': '$uid === auth.uid && ' + WRITER,
        '.validate': "newData.hasChildren(['n','at','k','i']) && (" + Q_EVENT + ')',
        n: { '.validate': 'newData.isNumber() && newData.val() === (data.exists() ? data.val() + 1 : 1) && newData.val() <= ' + B.Q_BURST + ' + (now - ' + T0 + ') / ' + B.Q_EVERY_MS },
        at: { '.validate': isNow },
        k: { '.validate': "newData.val() === 'c' || newData.val() === 'o' || newData.val() === 'e'" },
        i: { '.validate': 'newData.isNumber()' },
        $other: OFF
      }
    },
    l: {
      $uid: {
        '.write': 'newData.exists() && $uid === auth.uid && ' + PLAYER,
        '.validate': "!data.exists() && newData.hasChildren(['at','won'])",
        at: { '.validate': isNow },
        won: { '.validate': 'newData.isBoolean()' },
        $other: OFF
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

// games/dig.js must still say what DIG_BOUNDS assumes. Each entry: [label, regex that must match].
function sourceChecks(B) {
  const ev = B.EVENTS.map((e) => "\\{ kind: '" + e.kind + "', at: " + e.at + ', live: [0-9.]+ \\}').join(', ');
  const n = (x) => String(x).replace('.', '\\.');
  return [
    ['CELL/COLS/ROWS', new RegExp('var CELL = ' + B.CELL + ', COLS = ' + B.COLS + ', ROWS = ' + B.ROWS + ';')],
    ['REF_COLS', new RegExp('var REF_COLS = ' + B.REF_COLS + ';')],
    ['R_BODY', new RegExp('var R_BODY = ' + B.R_BODY + ',')],
    ['SPEED', new RegExp('var SPEED = \\[' + B.SPEED.join(', ') + '\\]')],
    ['UP_EASE', new RegExp('var UP_EASE = ' + n(B.UP_EASE) + ',')],
    ['BOOST_MULT', new RegExp('var BOOST_MULT = ' + n(B.BOOST_MULT) + ',')],
    ['EVENTS', new RegExp('var EVENTS = \\[' + ev + '\\];')],
    ['RUSH_N/RUSH_BIG', new RegExp('RUSH_N = ' + B.RUSH_N + ', RUSH_BIG = ' + B.RUSH_BIG + ',')],
    ['SURGE_BASE/STAGGER', new RegExp('var SURGE_BASE = ' + B.SURGE_BASE + ',.*SURGE_STAGGER = ' + n(B.SURGE_STAGGER) + ';')],
    ['JACKPOT_DELAY/GROW', new RegExp('JACKPOT_DELAY = ' + n(B.JACKPOT_DELAY) + ', JACKPOT_GROW = ' + n(B.JACKPOT_GROW) + ',')],
    ['PUSH_BAND/GAIN', new RegExp('var PUSH_BAND = ' + B.PUSH_BAND + ', PUSH_GAIN = ' + B.PUSH_GAIN + ';')],
    ['POP_SEC', new RegExp('POP_SEC = ' + n(B.POP_SEC) + ';')],
    ['WAVE_EVERY/WAVE_SEC', new RegExp('var WAVE_EVERY = ' + n(B.WAVE_EVERY) + ', WAVE_SEC = ' + n(B.WAVE_SEC) + ';')],
    ['MATCH_SEC', new RegExp('var MATCH_SEC = ' + B.MATCH_SEC + ',')],
    ['SPAWN_Y', new RegExp('var SPAWN_Y = ' + (B.SPAWN_Y / B.CELL) + ' \\* CELL;')],
    ['ZONE_H', new RegExp('var ZONE_H = ' + B.ZONE_H + ';')],
    ['ceilSpeed', new RegExp('function ceilSpeed\\(t\\) \\{ return ' + B.CEIL_V0 + ' \\+ t / ' + B.CEIL_SPEED_DIV + '; \\}')],
    ['ceilY', new RegExp('function ceilY\\(t\\) \\{ return ' + B.CEIL_V0 + ' \\* t \\+ t \\* t / ' + B.CEIL_QDIV + '; \\}')],
    ['spawn x', /x: W \* \((?:ix|i) \+ 1\) \/ \(n \+ 1\), y: SPAWN_Y/],   // dig.js seats online players by their cfg index: ix
    ['drill move', /var sp = SPEED\[p\.face\] \* .*\(p\.face \? 1 \+ UP_EASE \* \(1 - p\.fy\) \/ 2 : 1\) \* \(p\.boostT > 0 \? BOOST_MULT : 1\);/],
    ['cave-in push', /p\.y \+= PUSH_GAIN \* ceilSpeed\(t\) \* p\.push \* dt;/],
    ['base diamond loop', /for \(r = 8; r < ROWS - 2; r\+\+\) for \(c = 1; c < COLS - 1; c\+\+\)/],
    ['base bubble loop', /for \(r = 9; r < ROWS - 4; r \+= 6 \+ /],
    ['base ids = index', /var it = \{ id: items\.length,/],
    ['WAVE_N', new RegExp('var WAVE_N = ' + B.WAVE_N + ';')],
    ['wave count', /for \(j = 0; j < WAVE_N; j\+\+\)/],
    ['wave id/ready', /id: 100000 \+ k \* 8 \+ j,.*readyAt: tk \+ WAVE_SEC/],
    ['wave k', /while \(waveK < Math\.floor\(t \/ WAVE_EVERY\)\)/],
    ['gold count', /n = RUSH_N \+ RUSH_BIG/],
    ['gold ready', /kw = 0\.5 \+ 0\.02 \* j;/],
    ['gold id', /id: 200000 \+ k \* 64 \+ j,.*readyAt: ta \+ kw/],
    ['surge count', /n = SURGE_BASE \+ nPlayers/],
    ['surge ready', /kw = 0\.5 \+ SURGE_STAGGER \* j;/],
    ['surge id', /id: 300000 \+ k \* 64 \+ j,.*readyAt: ta \+ kw/],
    ['jackpot id/ready', /id: 400000 \+ k,.*readyAt: ta \+ JACKPOT_DELAY \+ JACKPOT_GROW/],
    ['pop ready', /it\.readyAt = \(atT === undefined \? t : atT\) \+ POP_SEC;/]   // the landing time may be the first valid pop-out's server time (atT)
  ];
}

function check() {
  const problems = [];
  const src = DIG_SRC.filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  sourceChecks(DIG_BOUNDS).forEach(([label, re]) => { if (!re.test(src)) problems.push('games/dig-core.js + dig.js drifted from DIG_BOUNDS: ' + label); });
  const netVer = /^var VER = ([0-9]+);/m.exec(fs.readFileSync(DIG_NET, 'utf8'));
  if (!netVer || Number(netVer[1]) !== DIG_BOUNDS.DIG_VER) problems.push('games/dig-net.js VER (' + (netVer ? netVer[1] : 'not found') + ') differs from DIG_BOUNDS.DIG_VER (' + DIG_BOUNDS.DIG_VER + ')');
  const fnVer = /^const DIG_VER = ([0-9]+);/m.exec(fs.readFileSync(FN_INDEX, 'utf8'));
  if (!fnVer || Number(fnVer[1]) !== DIG_BOUNDS.DIG_VER) problems.push('firebase/functions/index.js DIG_VER (' + (fnVer ? fnVer[1] : 'not found') + ') differs from DIG_BOUNDS.DIG_VER (' + DIG_BOUNDS.DIG_VER + ')');
  const rules = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')).rules;
  const code = rules.rooms.$code;
  if (JSON.stringify(code.dig) !== JSON.stringify(build(DIG_BOUNDS))) problems.push('FIREBASE_RULES_PRODUCTION.json rooms.$code.dig differs from the generator output');
  if (!/newData\.val\(\) === 'dig'/.test(code.games.current.type['.validate'])) problems.push("games/current/type does not accept 'dig'");
  if (!code.games.current.digResult) problems.push('games/current/digResult rule missing');
  return problems;
}

module.exports = { DIG_BOUNDS, derived, build, check };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const p = check();
    p.forEach((m) => console.log('DRIFT — ' + m));
    console.log(p.length ? 'check FAILED' : 'check OK: rules and games/dig-core.js + dig.js match DIG_BOUNDS');
    process.exit(p.length ? 1 : 0);
  }
  console.log('        "dig": ' + fmt(build(DIG_BOUNDS), 8));
}
