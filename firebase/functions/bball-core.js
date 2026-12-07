/* Hoops (room game `bball`): the deterministic core. Pure and DOM-free: window.BballCore in the browser, module.exports under node.
 *
 * Every phone and the Cloud Function finishBballGame run THIS file (the functions folder gets a verbatim copy), so the same
 * (cfg, launch inputs) always give the same match, bit for bit. Rule for this file: nothing here may depend on the JS engine.
 * Allowed: + - * / comparisons, floor / ceil / round / abs / min / max, Math.sqrt (correctly rounded by the spec), Math.imul and bit
 * operations. Not allowed: the engine's sin, cos, tan, atan2, hypot, pow, the ** operator, exp, log, random numbers, clocks,
 * number <-> text inside the simulation, and anything that depends on object-key order. dsin / dcos / hyp / rng32 are copies of the
 * ones in dig-core.js (copied, not imported, so each core stays self-contained for the functions copy).
 *
 * MODEL. The only input is a launch {k, x, y, at} stored at bball/in/<uid>/<s>:
 *   k  = the tick the ball leaves the launcher (the client picks its clock + the ~350 ms windup), 0 <= k <= MATCH_TICKS
 *   x,y = the integer pull vector in quarter units, y >= 0, x*x + y*y <= MAXP*MAXP; velocity = -(x, y) * K (so the shot goes up)
 *   at = the server time of the write (only used for a 2 s sanity check and the after-leave check)
 * Acceptance (acceptInputs) reads ONLY that player's own records (never the simulation), so a late input from someone else can
 * never turn my launch valid or invalid after a rollback: canonical order (k, s) per player, then k >= prevAcceptedK + MIN_GAP_TICKS.
 * One ball per player. A launch at tick k retires the player's previous ball if it is still flying (that counts as a miss).
 *
 * TICK. Tick t runs these phases in this fixed order (each list in canonical order: seats 0..n-1, hoop slots 0..3, colliders and
 * pickup spots by index):
 *   0 golden hoop (expiry, new event)   1 launches at k === t (retire the old ball)   2 forces (gravity, updrafts, then cloud drag, then the VMAX clamp)
 *   3 move   4 static colliders (banks, ceiling, platforms, bumpers)   5 hoop rims in the hoop's frame   6 ball-ball nudges (Jacobi pass)
 *   7 pickups (spawn, then take)   8 scoring against the hoop state at the start of the tick, for ALL balls
 *   9 streak + points, then one respawn per scored slot   10 ball endings
 * Power-ups: lightning only (every orb): velocity x1.5, low gravity for 0.8 s, +1 on that ball's basket. Basket = tier + min(streak - 1, 4) + lightning
 * (x GOLD_MULT on a gold hoop).
 * A ball that scored keeps falling and bouncing naturally (no nudges or pickups; it can still score on another hoop) until a normal ending, its owner's next
 * launch (never a miss), or SCORE_LINGER ticks after the basket.
 * Golden hoop: 4 events per match at fixed ticks (see GOLD_*); the chosen slot's instance scores x3 (the whole basket) for 6 s or until scored.
 * Log-only events for the renderer: 'goldwarn' (2 s ahead), 'gold', 'goldend' {taken}, 'near' (a pass just beside the opening).
 * Ticks 0 .. END_TICK (= MATCH_TICKS + BUZZER_TICKS) are simulated; launches only up to MATCH_TICKS. A ball still flying after the
 * last tick neither scores nor breaks its streak.
 *
 * API (all pure; a world is plain data):
 *   effSeedOf(seed, t0) -> uint32          mapOf(seed) -> map index (seed only: the room picks the map before t0 exists)        seatXs(effSeed, n) -> launcher x per seat index
 *   acceptInputs({t0, n, players, in, l}) -> {accepted:[{k, seat, s, x, y, uid}] in (k, seat, s) order, rejected:[{kind:'l', id, uid, reason}]}
 *   createWorld({seed, t0, n, players, inputs?, map?}) -> world   (`map` forces a map: tests / prototype only, resolveMatch never passes it)
 *   setInputs(world, accepted)   step(world)   runTo(world, tick)   runToEnd(world)
 *   snapshot(world) -> snap      restore(world, snap)      stateHash(world) -> 8 hex characters (the `fh` value)
 *   inst(effSeed, map, slot, c) -> {c, anc, tier, ph}      hoopPos(map, slot, hoop, t, out)
 *   ballState(world, seat) -> 'ready' | 'windup' | 'flying'      previewPath(map, x0, y0, pullX, pullY, maxTicks?) -> {pts:[x,y,...], hit}
 *   resolveMatch({seed, t0, n, players, in, l, fh?, hashMismatch?}) -> {ranking, rows (same array), winners, rejected, finalHash, map, fhMismatch}
 *   world.log: set it to [] to receive render events {t, e:'launch'|'end'|'score'|'blocked'|'near'|'pick'|'nudge'|'hoop'|'goldwarn'|'gold'|'goldend', ...}; never read by the sim.
 */
(function (root) {
'use strict';

// ── CONSTANTS (state-affecting: changing any of these changes every replay; bump cfg.ver with them) ──────────────────────
var STEP_MS = 8, DT = STEP_MS / 1000;                 // 125 Hz, an integer number of ms so the rules can use k*8
var LEAD_MS = 6000;                                   // tick 0 = cfg.t0 + LEAD_MS
var MATCH_TICKS = 15000;                              // 120 s; the last tick a launch may use
var BUZZER_TICKS = 375;                               // 3 s after 0:00 during which balls already in the air still score
var END_TICK = MATCH_TICKS + BUZZER_TICKS;            // the last simulated tick (inclusive)
var W = 400, H = 720, MID_X = 200, BALL_R = 11;
var GRAV = 1100, VMAX = 1500, LAUNCH_V = 1000, MAXP = 480;   // units/s^2, units/s, full-pull speed, max pull (quarter units)
// full pull straight up rises LAUNCH_V^2 / (2 GRAV) = 455 units (63% of the arena); lightning x1.5 = 1500 = VMAX exactly
var G_T = GRAV * DT * DT, VMAX_T = VMAX * DT, K_T = LAUNCH_V / MAXP * DT;   // per-tick forms: velocity is stored in units per tick
var LAUNCH_Y = 676;                                   // launcher (ball centre) height
var SEAT_X = { 2: [120, 280], 3: [80, 200, 320], 4: [50, 150, 250, 350] };
var BANK_X = 8, E_BANK = 0.6;                         // side banks: inner faces at x = 8 and x = 392 over the whole height
var CEIL_Y = 0, E_CEIL = 0.5;                         // cloud ceiling: a solid face at y = 0 over the full width; nothing leaves through the top
var E_PLAT = 0.72, DAMP_PLAT = 0.98;                  // platforms: restitution, tangential damping per contact
var E_BUMP = 0.88;                                    // bumpers: deflect, never add energy (speed still clamped to VMAX)
var RIM_R = 3, E_RIM = 0.55;                          // each hoop rim end is a small circle
var CLOUD_DRAG = 0.985, UPDRAFT_A = 900, UP_T = UPDRAFT_A * DT * DT;
var MIN_GAP_TICKS = 125;                              // 1.0 s between a player's own accepted launches
var NUDGE_CAP = 110, NUDGE_CAP_T = NUDGE_CAP * DT, NUDGE_GAIN = 0.6, NUDGE_SEP = 2, NUDGE_COOL = 15;
var LIFE_TICKS = 750;                                 // 6 s of flight at most
var REST_V = 15, REST_T = REST_V * DT, REST_TICKS = 50;   // below 15 units/s for 0.4 s = at rest
var OUT_BOTTOM = H + 30, OUT_TOP = -400;               // OUT_TOP is unused since the ceiling (kept for old callers)
var SCORE_LINGER = 150;                               // a scored ball keeps falling and bouncing naturally (normal endings still apply); hard cap 1.2 s after the basket
var HOOP_GAP = 75, GHOST_TICKS = 38;                  // 0.6 s gap after a basket; 0.3 s without rims / scoring after it appears
var ZONE_MIN = 60;                                    // up-pass taint clears once the ball is farther than max(2 * half, 60) from the hoop centre
// Golden hoop: events at fixed ticks GOLD_FIRST + i * GOLD_PERIOD (20 s, 45 s, 70 s, 95 s), never at or after MATCH_TICKS - GOLD_QUIET (last 10 s).
// Event i makes slot floor(rng32(mix32(effSeed, GOLD_SALT + i))() * 4) gold: the instance currently in that slot (counter c), so when the slot
// is in its respawn gap the instance about to appear is the gold one. It stays gold until GOLD_TICKS after the event tick or until it is
// scored (every ball crossing on that first scoring tick gets gold; then it is used up). Gold basket = GOLD_MULT (3) x (tier + streak bonus + lightning).
var GOLD_FIRST = 2500, GOLD_PERIOD = 3125, GOLD_TICKS = 750, GOLD_WARN = 250, GOLD_QUIET = 1250, GOLD_MULT = 3, GOLD_SALT = 0x601D;
var NEAR_X = 6;                                       // 'near' log event: a downward crossing outside the scoring line, up to NEAR_X beyond the rim's outer contact line (half + RIM_R + r)
// tiers: rim half-width (the rim end circles sit at +-half, so a ball centre can pass within +-(half - RIM_R - BALL_R)), motion amplitude (x, y), period in ticks, points. T3 / T4 x amplitudes are smaller than the plan's 70 / 110
// so a sky hoop always stays inside its own half (S0 and S1 are mirrors and would otherwise meet in the middle).
var TIERS = [
  { half: 38, ax: 0, ay: 0, per: 1, pts: 2 },         // T1 big, static        (usable half-opening 24)
  { half: 31, ax: 30, ay: 0, per: 750, pts: 3 },      // T2 small, slow drift, 6 s   (17)
  { half: 28, ax: 50, ay: 40, per: 500, pts: 5 },     // T3 drone, 4 s            (14)
  { half: 25, ax: 60, ay: 50, per: 325, pts: 8 }      // T4 gold, 2.6 s, `hi` sky anchors only   (11)
];
var HOME_W = [60, 40], SKY_W = [45, 40, 15];          // tier weights: home T1/T2, sky T2/T3/T4
var PICK_FIRST = 625, PICK_RESPAWN = 1250, PICK_R = 18;   // first at 5 s, respawn 10 s after taken (one kind only: tuned so lightning is ~13% of points)
var LIGHTNING = 2;                                    // the only pickup kind (id kept at 2 so old logs / renderers stay readable)
var LIGHT_VMUL = 1.5, LIGHT_GMUL = 0.4, LIGHT_TICKS = 100;   // lightning: velocity x1.5 (clamped), gravity x0.4 for 0.8 s, +1 if that ball scores
var STREAK_CAP = 4;                                   // streak bonus = min(s - 1, 4)
var AT_SLACK_MS = 2000, WINDOW_MS = 1500;             // the rules pin k*8 + BASE into [at, at + 1500]; the core allows 2 s either side
var WINDUP_TICKS = 44;                                // ~350 ms; display only (ballState)
var PREVIEW_TICKS = 62;                               // aim preview: at most 0.5 s

// ── portable math (copied from dig-core.js) ─────────────────────────────────────────────────────────────────────────
function hyp(x, y) { return Math.sqrt(x * x + y * y); }
var TWO_PI = 6.283185307179586, PI = 3.141592653589793;
function reduce(x) { return x - TWO_PI * Math.round(x / TWO_PI); }
function dsin(x) {
  x = reduce(x);
  var x2 = x * x, r = 1, n;
  for (n = 11; n >= 1; n--) r = 1 - x2 / ((2 * n) * (2 * n + 1)) * r;
  return x * r;
}
function dcos(x) {
  x = reduce(x);
  var x2 = x * x, r = 1, n;
  for (n = 11; n >= 1; n--) r = 1 - x2 / ((2 * n - 1) * (2 * n)) * r;
  return r;
}
function rng32(seed) { // mulberry32
  return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
// integer mixing (murmur3 finaliser step); h and v are taken as int32
function mix32(h, v) { h = Math.imul(h ^ (v | 0), 0x85EBCA6B); h ^= h >>> 13; h = Math.imul(h, 0xC2B2AE35); return h ^ (h >>> 16); }
// low / high 32 bits of an integer-valued double (exact below 2^53); non-integers are floored first
function lo32(v) { v = Math.floor(v); return (v - Math.floor(v / 4294967296) * 4294967296) | 0; }
function hi32(v) { return Math.floor(Math.floor(v) / 4294967296) | 0; }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function isInt(v) { return isNum(v) && Math.floor(v) === v; }
function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function strCmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

// ── MAPS ────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Each map is authored as its LEFT half plus self-symmetric MIDDLE elements; the right half is generated by x -> 400 - x, so
// every map is mirror-symmetric around x = 200 by construction (and the tests check the compiled result anyway).
// polys: convex polygons (any winding); bumpers [x, y, r]; clouds [cx, cy, rx, ry]; updrafts [x0, y0, x1, y1];
// home: 6 hoop anchors for H0 (H1 = mirrors); sky: 4 anchors for S0 [x, y, hi] (S1 = mirrors; hi = T4 allowed); pickups: 3 spots (pairs).
// Shared hoop pools (left side). The whole layout sits below the full-power apex (y ~ 221): home hoops low and easy, sky hoops above them.
var HOME_ANCHORS = [[80, 398], [118, 386], [96, 420], [76, 440], [128, 428], [104, 378]];
var SKY_ANCHORS = [[100, 305, 1], [110, 292, 1], [95, 320, 0], [115, 332, 0]];
var MAP_DEFS = [
  { name: 'islands', bg: 0,
    mid: { polys: [[[178, 560], [222, 560], [214, 578], [186, 578]]] },
    left: { polys: [[[8, 566], [32, 572], [29, 586], [8, 584]]] },
    home: HOME_ANCHORS, sky: SKY_ANCHORS,
    pickups: [[36, 450], [150, 525], [176, 350]] },
  { name: 'balloons', bg: 1,
    mid: { clouds: [[200, 450, 55, 30]] },                   // below the hoop bands, so it slows crossing shots without smothering the hoops
    left: { bumpers: [[24, 500, 9], [176, 570, 9]] },         // 4 small balloons, off the launcher lanes
    home: HOME_ANCHORS, sky: SKY_ANCHORS,
    pickups: [[36, 450], [150, 525], [176, 350]] },
  { name: 'towers', bg: 2,
    mid: {},
    left: { polys: [[[174, 480], [181, 492], [181, 630], [167, 630], [167, 492]]], updrafts: [[30, 440, 110, 640]] },
    home: HOME_ANCHORS, sky: SKY_ANCHORS,
    pickups: [[36, 450], [150, 525], [176, 350]] }
];

function compilePoly(pts) {
  var n = pts.length, P = { n: n, ax: [], ay: [], ex: [], ey: [], l2: [], nx: [], ny: [], x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 }, cx = 0, cy = 0, i;
  for (i = 0; i < n; i++) { cx += pts[i][0]; cy += pts[i][1]; }
  cx /= n; cy /= n;
  for (i = 0; i < n; i++) {
    var a = pts[i], b = pts[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], l = hyp(ex, ey), nx = ey / l, ny = -ex / l;
    if ((a[0] - cx) * nx + (a[1] - cy) * ny < 0) { nx = -nx; ny = -ny; }   // outward, whatever the authored winding
    P.ax.push(a[0]); P.ay.push(a[1]); P.ex.push(ex); P.ey.push(ey); P.l2.push(ex * ex + ey * ey); P.nx.push(nx); P.ny.push(ny);
    P.x0 = Math.min(P.x0, a[0]); P.y0 = Math.min(P.y0, a[1]); P.x1 = Math.max(P.x1, a[0]); P.y1 = Math.max(P.y1, a[1]);
  }
  P.pts = pts;
  return P;
}
function mirrorPts(pts) { var out = [], i; for (i = pts.length - 1; i >= 0; i--) out.push([W - pts[i][0], pts[i][1]]); return out; }
function compileMap(d, idx) {
  var L = d.left || {}, M = d.mid || {}, m = { idx: idx, name: d.name, bg: d.bg, polys: [], bumpers: [], clouds: [], updrafts: [], home: [[], []], sky: [[], []], pickups: [] };
  (M.polys || []).forEach(function (p) { m.polys.push(compilePoly(p)); });
  (L.polys || []).forEach(function (p) { m.polys.push(compilePoly(p)); m.polys.push(compilePoly(mirrorPts(p))); });
  (M.bumpers || []).forEach(function (b) { m.bumpers.push({ x: b[0], y: b[1], r: b[2] }); });
  (L.bumpers || []).forEach(function (b) { m.bumpers.push({ x: b[0], y: b[1], r: b[2] }); m.bumpers.push({ x: W - b[0], y: b[1], r: b[2] }); });
  (M.clouds || []).forEach(function (c) { m.clouds.push({ x: c[0], y: c[1], rx: c[2], ry: c[3] }); });
  (L.clouds || []).forEach(function (c) { m.clouds.push({ x: c[0], y: c[1], rx: c[2], ry: c[3] }); m.clouds.push({ x: W - c[0], y: c[1], rx: c[2], ry: c[3] }); });
  (M.updrafts || []).forEach(function (u) { m.updrafts.push({ x0: u[0], y0: u[1], x1: u[2], y1: u[3] }); });
  (L.updrafts || []).forEach(function (u) { m.updrafts.push({ x0: u[0], y0: u[1], x1: u[2], y1: u[3] }); m.updrafts.push({ x0: W - u[2], y0: u[1], x1: W - u[0], y1: u[3] }); });
  d.home.forEach(function (a) { m.home[0].push({ x: a[0], y: a[1], hi: 0 }); m.home[1].push({ x: W - a[0], y: a[1], hi: 0 }); });
  d.sky.forEach(function (a) { m.sky[0].push({ x: a[0], y: a[1], hi: a[2] ? 1 : 0 }); m.sky[1].push({ x: W - a[0], y: a[1], hi: a[2] ? 1 : 0 }); });
  d.pickups.forEach(function (p) { m.pickups.push({ x: p[0], y: p[1] }); m.pickups.push({ x: W - p[0], y: p[1] }); });   // spot 2p = left, 2p+1 = its mirror
  return m;
}
var MAPS = MAP_DEFS.map(compileMap);
function poolOf(map, slot) { return slot < 2 ? map.home[slot & 1] : map.sky[slot & 1]; }

// ── seeds, seats, hoop instances ────────────────────────────────────────────────────────────────────────────────────
function effSeedOf(seed, t0) {
  var s = isNum(seed) ? seed : 0, t = isNum(t0) ? t0 : 0;
  return mix32(mix32(mix32(mix32(0x2545F491, lo32(s)), hi32(s)), lo32(t)), hi32(t)) >>> 0;
}
// the map depends on the seed ALONE (not t0): the waiting room shows the match's map before the server's t0 exists (cfg.ver 3)
function mapOf(seed) { var s = isNum(seed) ? seed : 0; return (mix32(mix32(0x6D2B79F5, lo32(s)), hi32(s)) >>> 0) % MAPS.length; }
function clampN(n) { n = isInt(n) ? n : 2; return n < 2 ? 2 : n > 4 ? 4 : n; }
// launcher x for each seat index 0..n-1: a seeded permutation of SEAT_X[n]
function seatXs(effSeed, n) {
  n = clampN(n);
  var rnd = rng32(mix32(effSeed, 0x5EA7)), perm = [], i, j, tmp, out = [];
  for (i = 0; i < n; i++) perm.push(i);
  for (i = n - 1; i > 0; i--) { j = Math.floor(rnd() * (i + 1)); tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp; }
  for (i = 0; i < n; i++) out.push(SEAT_X[n][perm[i]]);
  return out;
}
function tierAllowed(tier, slot, a) { return slot < 2 ? tier <= 1 : tier >= 1 && (tier < 3 || a.hi === 1); }
// Instance c of a slot, given the anchor index of instance c - 1 (-1 for c = 0). Pure. At c = 0 both slots of a pair use the same
// draws, so H1 mirrors H0 and S1 mirrors S0 exactly (anchor, tier and phase; motion x is mirrored by the slot's direction).
function instNext(effSeed, mapIdx, slot, c, prevAnc) {
  var sky = slot >= 2, side = slot & 1, pool = poolOf(MAPS[mapIdx], slot);
  var rnd = rng32(mix32(mix32(mix32(mix32(effSeed, 0x4000 + mapIdx), sky ? 2 : 1), c), c === 0 ? 0 : side + 1));
  var u1 = rnd(), u2 = rnd(), u3 = rnd(), w = u1 * 100, tier, cands = [], i;
  tier = sky ? (w < SKY_W[0] ? 1 : w < SKY_W[0] + SKY_W[1] ? 2 : 3) : (w < HOME_W[0] ? 0 : 1);
  for (i = 0; i < pool.length; i++) if (i !== prevAnc && tierAllowed(tier, slot, pool[i])) cands.push(i);
  if (!cands.length) { tier = 2; for (i = 0; i < pool.length; i++) if (i !== prevAnc) cands.push(i); }   // T4 but the only hi anchor was the previous one
  return { c: c, anc: cands[Math.floor(u2 * cands.length)], tier: tier, ph: Math.floor(u3 * 64) * (TWO_PI / 64) };
}
function inst(effSeed, mapIdx, slot, c) {
  var h = instNext(effSeed, mapIdx, slot, 0, -1), k;
  for (k = 1; k <= c; k++) h = instNext(effSeed, mapIdx, slot, k, h.anc);
  return h;
}
// position of hoop instance h (with h.appear) at tick t, into out {x, y}
function hoopPos(map, slot, h, t, out) {
  var a = poolOf(map, slot)[h.anc], T = TIERS[h.tier];
  if (T.ax === 0 && T.ay === 0) { out.x = a.x; out.y = a.y; return out; }
  var tau = t - h.appear, ang = TWO_PI * tau / T.per + h.ph;
  out.x = a.x + ((slot & 1) ? -T.ax : T.ax) * dsin(ang);
  out.y = T.ay === 0 ? a.y : a.y + T.ay * dsin(2 * ang - h.ph);   // = Ay sin(4 pi tau / P + phase)
  return out;
}
// Every orb is lightning. The kind is a constant, so pickups consume no random numbers at all (the mirrored pairs are trivially equal);
// the (effSeed, pair, count) signature is kept so a second kind can come back later without changing any caller.
function pickKind(effSeed, pair, cnt) { return LIGHTNING; }
// golden-hoop schedule: the event index at tick t (or -1), the list of event ticks, and the slot of event i (pure)
function goldEventAt(t) { var d = t - GOLD_FIRST; if (d < 0 || d % GOLD_PERIOD !== 0 || t >= MATCH_TICKS - GOLD_QUIET) return -1; return d / GOLD_PERIOD; }
function goldTicks() { var out = [], t; for (t = GOLD_FIRST; t < MATCH_TICKS - GOLD_QUIET; t += GOLD_PERIOD) out.push(t); return out; }
function goldSlot(effSeed, i) { return Math.floor(rng32(mix32(effSeed, GOLD_SALT + i))() * 4); }

// ── input acceptance: a pure function of each player's OWN records ──────────────────────────────────────────────────
// '0' or a digit string without a leading zero, at most 3 digits (the rules' $s pattern); anything else is garbage
function parseS(key) {
  if (typeof key !== 'string' || key.length < 1 || key.length > 3 || (key.length > 1 && key.charCodeAt(0) === 48)) return null;
  var v = 0, i, ch;
  for (i = 0; i < key.length; i++) { ch = key.charCodeAt(i) - 48; if (ch < 0 || ch > 9) return null; v = v * 10 + ch; }
  return v;
}
function leaveAtOf(Lv, uid) { var r = Lv && own(Lv, uid) ? Lv[uid] : null; return r && isNum(r.at) ? r.at : null; }
// players: [{uid, idx}] or {uid: {i}} -> [{uid, idx}] by idx, idx integer 0..n-1, one uid per idx (lowest uid by code unit wins)
function normPlayers(players, n) {
  var byIdx = [], list = [], i, u, p;
  if (Array.isArray(players)) { for (i = 0; i < players.length; i++) { p = players[i]; if (p && typeof p.uid === 'string') list.push({ uid: p.uid, idx: p.idx }); } }
  else if (players && typeof players === 'object') { for (u in players) if (own(players, u) && players[u]) list.push({ uid: u, idx: players[u].i }); }
  var seen = Object.create(null);   // uid-keyed maps have no prototype, so a uid like '__proto__' is just a key
  for (i = 0; i < list.length; i++) {
    p = list[i];
    if (!isInt(p.idx) || p.idx < 0 || p.idx >= n || own(seen, p.uid)) continue;
    if (byIdx[p.idx] === undefined || strCmp(p.uid, byIdx[p.idx]) < 0) byIdx[p.idx] = p.uid;
  }
  var out = [];
  for (i = 0; i < n; i++) if (byIdx[i] !== undefined && !own(seen, byIdx[i])) { seen[byIdx[i]] = 1; out.push({ uid: byIdx[i], idx: i }); }
  return out;
}
function acceptInputs(opts) {
  var t0 = opts.t0, n = clampN(opts.n), players = normPlayers(opts.players, n), IN = opts.in || {}, Lv = opts.l || {};
  var seatOf = Object.create(null), acc = [], rejected = [], base = t0 + LEAD_MS, uid, key, i;
  players.forEach(function (p) { seatOf[p.uid] = p.idx; });
  function rej(id, uid, reason) { rejected.push({ kind: 'l', id: id, uid: uid, reason: reason }); }
  for (uid in IN) {
    if (!own(IN, uid)) continue;
    var rec = IN[uid];
    if (!own(seatOf, uid)) { if (rec && typeof rec === 'object') { for (key in rec) if (own(rec, key)) rej(key, uid, 'not-player'); } else rej('', uid, 'not-player'); continue; }
    if (!rec || typeof rec !== 'object') { rej('', uid, 'malformed'); continue; }
    var seat = seatOf[uid], la = leaveAtOf(Lv, uid), mine = [];
    for (key in rec) {
      if (!own(rec, key)) continue;
      var s = parseS(key), r = rec[key];
      if (s === null) { rej(key, uid, 'bad-id'); continue; }
      if (!r || typeof r !== 'object' || !isInt(r.k) || !isInt(r.x) || !isInt(r.y) || !isNum(r.at)) { rej(s, uid, 'malformed'); continue; }
      if (r.k < 0 || r.k > MATCH_TICKS) { rej(s, uid, 'time'); continue; }
      if (r.y < 0 || r.x * r.x + r.y * r.y > MAXP * MAXP) { rej(s, uid, 'pull'); continue; }
      var ms = base + r.k * STEP_MS;
      if (ms < r.at - AT_SLACK_MS || ms > r.at + WINDOW_MS + AT_SLACK_MS) { rej(s, uid, 'at-slack'); continue; }
      if (la !== null && r.at > la) { rej(s, uid, 'after-leave'); continue; }
      mine.push({ k: r.k, seat: seat, s: s, x: r.x, y: r.y, uid: uid });
    }
    mine.sort(function (a, b) { return a.k - b.k || a.s - b.s; });
    var prev = null;
    for (i = 0; i < mine.length; i++) {
      if (prev !== null && mine[i].k < prev + MIN_GAP_TICKS) { rej(mine[i].s, uid, 'gap'); continue; }
      acc.push(mine[i]); prev = mine[i].k;
    }
  }
  acc.sort(function (a, b) { return a.k - b.k || a.seat - b.seat || a.s - b.s; });
  rejected.sort(function (a, b) {
    return strCmp(a.uid, b.uid) || (typeof a.id === 'number' ? (typeof b.id === 'number' ? a.id - b.id : -1) : typeof b.id === 'number' ? 1 : strCmp(a.id, b.id)) || strCmp(a.reason, b.reason);
  });
  return { accepted: acc, rejected: rejected, players: players };
}

// ── world ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// up[s] = the instance counter c of hoop slot s whose opening this ball last passed UP through and has not yet left the zone of (-1 = none):
// while it is set the ball cannot score on that instance (it would be falling straight back through)
function newBall() { return { on: 0, s: -1, x: 0, y: 0, vx: 0, vy: 0, px: 0, py: 0, born: 0, scored: 0, scoredAt: -1, slot: -1, sm: 0, light: 0, lightUntil: -1, rest: 0, up: [-1, -1, -1, -1] }; }
function newPlayer() { return { score: 0, streak: 0, best: 0, baskets: 0, shots: 0, misses: 0, lastWinTick: -1 }; }
function createWorld(cfg) {
  var n = clampN(cfg.n), eff = effSeedOf(cfg.seed, cfg.t0), mapIdx = isInt(cfg.map) && cfg.map >= 0 && cfg.map < MAPS.length ? cfg.map : mapOf(cfg.seed);
  var w = { n: n, effSeed: eff, mapIdx: mapIdx, map: MAPS[mapIdx], t0: cfg.t0, seatX: seatXs(eff, n), players: normPlayers(cfg.players, n), inputs: [], log: null,
    hOn: [0, 0, 0, 0], hx: [0, 0, 0, 0], hy: [0, 0, 0, 0], hlx: [0, 0, 0, 0], hly: [0, 0, 0, 0], hit: [0, 0, 0, 0],
    dvx: [], dvy: [], dpx: [], dpy: [], _p: { x: 0, y: 0 } };
  var st = { tick: 0, balls: [], pl: [], hoops: [], spots: [], pair: [], gold: { slot: -1, c: -1, until: -1 } }, i;
  for (i = 0; i < n; i++) { st.balls.push(newBall()); st.pl.push(newPlayer()); w.dvx.push(0); w.dvy.push(0); w.dpx.push(0); w.dpy.push(0); }
  for (i = 0; i < 4; i++) { var h = instNext(eff, mapIdx, i, 0, -1); h.appear = -GHOST_TICKS; st.hoops.push(h); }   // live from tick 0
  for (i = 0; i < w.map.pickups.length; i++) st.spots.push({ on: 0, kind: 0, next: PICK_FIRST, cnt: 0 });
  for (i = 0; i < 16; i++) st.pair.push(-1000);
  w.st = st; w.nearSeen = [];
  for (i = 0; i < n * 4; i++) w.nearSeen.push(-1);
  if (cfg.inputs) setInputs(w, cfg.inputs);
  return w;
}
// the accepted launch list (from acceptInputs), kept in (k, seat, s) order
function setInputs(w, list) {
  w.inputs = list.slice().sort(function (a, b) { return a.k - b.k || a.seat - b.seat || a.s - b.s; });
}
function firstAt(list, k) { var lo = 0, hi = list.length, m; while (lo < hi) { m = (lo + hi) >> 1; if (list[m].k < k) lo = m + 1; else hi = m; } return lo; }
function emit(w, ev) { if (w.log) w.log.push(ev); }
function clampV(b) { var s2 = b.vx * b.vx + b.vy * b.vy; if (s2 > VMAX_T * VMAX_T) { var f = VMAX_T / Math.sqrt(s2); b.vx *= f; b.vy *= f; } }
function miss(w, seat, t, why) { var p = w.st.pl[seat]; p.streak = 0; p.misses++; emit(w, { t: t, e: 'end', seat: seat, why: why, miss: 1 }); }

// circle contact in a frame moving with (ux, uy) per tick: push out to rr, reflect the relative normal speed with restitution e
function hitCircle(b, cx, cy, rr, e, ux, uy) {
  var dx = b.x - cx, dy = b.y - cy, d2 = dx * dx + dy * dy;
  if (d2 >= rr * rr) return 0;
  var d = Math.sqrt(d2), nx, ny;
  if (d < 1e-9) { nx = 0; ny = -1; } else { nx = dx / d; ny = dy / d; }
  b.x = cx + nx * rr; b.y = cy + ny * rr;
  var rvx = b.vx - ux, rvy = b.vy - uy, vn = rvx * nx + rvy * ny;
  if (vn < 0) { b.vx = rvx - (1 + e) * vn * nx + ux; b.vy = rvy - (1 + e) * vn * ny + uy; }
  return 1;
}
// convex polygon contact; returns 1 on contact. Penetration after one move is at most about 1 unit (VMAX_T < BALL_R + 1), so the
// least-penetration face is always the face the ball came through: no tunnelling through a platform at VMAX.
function polyContact(P, x, y, out) {
  if (x < P.x0 - BALL_R || x > P.x1 + BALL_R || y < P.y0 - BALL_R || y > P.y1 + BALL_R) return 0;
  var best = -1e18, bi = 0, i, d;
  for (i = 0; i < P.n; i++) { d = (x - P.ax[i]) * P.nx[i] + (y - P.ay[i]) * P.ny[i]; if (d > best) { best = d; bi = i; } }
  if (best >= BALL_R) return 0;
  if (best <= 0) { out.nx = P.nx[bi]; out.ny = P.ny[bi]; out.pen = BALL_R - best; return 1; }
  var md2 = 1e18, qx = 0, qy = 0, u;
  for (i = 0; i < P.n; i++) {
    u = ((x - P.ax[i]) * P.ex[i] + (y - P.ay[i]) * P.ey[i]) / P.l2[i];
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    var cx = P.ax[i] + u * P.ex[i], cy = P.ay[i] + u * P.ey[i], e2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
    if (e2 < md2) { md2 = e2; qx = cx; qy = cy; }
  }
  if (md2 >= BALL_R * BALL_R) return 0;
  d = Math.sqrt(md2);
  if (d < 1e-9) { out.nx = P.nx[bi]; out.ny = P.ny[bi]; out.pen = BALL_R; }
  else { out.nx = (x - qx) / d; out.ny = (y - qy) / d; out.pen = BALL_R - d; }
  return 1;
}
var PC = { nx: 0, ny: 0, pen: 0 };
function collideStatic(map, b) {
  var i, hit = 0;
  if (b.x < BANK_X + BALL_R) { b.x = BANK_X + BALL_R; if (b.vx < 0) b.vx = -b.vx * E_BANK; hit = 1; }
  if (b.x > W - BANK_X - BALL_R) { b.x = W - BANK_X - BALL_R; if (b.vx > 0) b.vx = -b.vx * E_BANK; hit = 1; }
  if (b.y < CEIL_Y + BALL_R) { b.y = CEIL_Y + BALL_R; if (b.vy < 0) b.vy = -b.vy * E_CEIL; hit = 1; }
  for (i = 0; i < map.polys.length; i++) {
    if (!polyContact(map.polys[i], b.x, b.y, PC)) continue;
    hit = 1;
    b.x += PC.nx * PC.pen; b.y += PC.ny * PC.pen;
    var vn = b.vx * PC.nx + b.vy * PC.ny;
    if (vn < 0) { var tx = b.vx - vn * PC.nx, ty = b.vy - vn * PC.ny; b.vx = tx * DAMP_PLAT - E_PLAT * vn * PC.nx; b.vy = ty * DAMP_PLAT - E_PLAT * vn * PC.ny; }
  }
  for (i = 0; i < map.bumpers.length; i++) {
    var q = map.bumpers[i];
    if (hitCircle(b, q.x, q.y, q.r + BALL_R, E_BUMP, 0, 0)) { clampV(b); hit = 1; }
  }
  return hit;
}

function step(w) {
  var st = w.st, t = st.tick, map = w.map, n = w.n, i, j, s, b, h, T;
  if (t > END_TICK) return false;
  // hoop positions at t and t - 1 (0 absent, 1 ghost, 2 live), fixed for the whole tick
  for (s = 0; s < 4; s++) {
    h = st.hoops[s]; w.hit[s] = 0;
    if (t < h.appear) { w.hOn[s] = 0; continue; }
    w.hOn[s] = t < h.appear + GHOST_TICKS ? 1 : 2;
    hoopPos(map, s, h, t, w._p); w.hx[s] = w._p.x; w.hy[s] = w._p.y;
    hoopPos(map, s, h, t - 1, w._p); w.hlx[s] = w._p.x; w.hly[s] = w._p.y;
  }
  // 0 golden hoop (start of tick): expiry, then a new event; the 2 s warning is a log event only
  var G = st.gold;
  if (G.slot >= 0 && t > G.until) { emit(w, { t: t, e: 'goldend', slot: G.slot, taken: 0 }); G.slot = -1; G.c = -1; G.until = -1; }
  var ge = goldEventAt(t + GOLD_WARN); if (ge >= 0) emit(w, { t: t, e: 'goldwarn', slot: goldSlot(w.effSeed, ge), at: t + GOLD_WARN });
  ge = goldEventAt(t);
  if (ge >= 0) { G.slot = goldSlot(w.effSeed, ge); G.c = st.hoops[G.slot].c; G.until = t + GOLD_TICKS; emit(w, { t: t, e: 'gold', slot: G.slot, c: G.c, until: G.until }); }
  // 1 launches
  if (t <= MATCH_TICKS) {
    for (i = firstAt(w.inputs, t); i < w.inputs.length && w.inputs[i].k === t; i++) {
      var inp = w.inputs[i]; if (inp.seat < 0 || inp.seat >= n) continue;
      b = st.balls[inp.seat];
      if (b.on) { if (!b.scored) miss(w, inp.seat, t, 'retire'); else emit(w, { t: t, e: 'end', seat: inp.seat, why: 'retire', miss: 0 }); }
      b.on = 1; b.s = inp.s; b.x = w.seatX[inp.seat]; b.y = LAUNCH_Y; b.vx = -inp.x * K_T; b.vy = -inp.y * K_T; b.px = b.x; b.py = b.y;
      b.born = t; b.scored = 0; b.scoredAt = -1; b.slot = -1; b.sm = 0; b.light = 0; b.lightUntil = -1; b.rest = 0; b.up = [-1, -1, -1, -1];
      st.pl[inp.seat].shots++;
      emit(w, { t: t, e: 'launch', seat: inp.seat, s: inp.s });
    }
  }
  // 2 forces (gravity, lowered during lightning; updrafts; then cloud drag; then the VMAX clamp)
  for (i = 0; i < n; i++) {
    b = st.balls[i]; if (!b.on) continue;
    var ax = 0, ay = t < b.lightUntil ? G_T * LIGHT_GMUL : G_T;
    for (j = 0; j < map.updrafts.length; j++) { var u = map.updrafts[j]; if (b.x >= u.x0 && b.x <= u.x1 && b.y >= u.y0 && b.y <= u.y1) ay -= UP_T; }
    b.vx += ax; b.vy += ay;
    for (j = 0; j < map.clouds.length; j++) { var c = map.clouds[j], ex = (b.x - c.x) / c.rx, ey = (b.y - c.y) / c.ry; if (ex * ex + ey * ey < 1) { b.vx *= CLOUD_DRAG; b.vy *= CLOUD_DRAG; } }
    clampV(b);
  }
  // 3 move
  for (i = 0; i < n; i++) { b = st.balls[i]; if (!b.on) continue; b.px = b.x; b.py = b.y; b.x += b.vx; b.y += b.vy; }
  // 4 static colliders
  for (i = 0; i < n; i++) { b = st.balls[i]; if (b.on) collideStatic(map, b); }
  // 5 hoop rims, in the hoop's frame
  for (s = 0; s < 4; s++) {
    if (w.hOn[s] !== 2) continue;
    var half = TIERS[st.hoops[s].tier].half, ux = w.hx[s] - w.hlx[s], uy = w.hy[s] - w.hly[s];
    for (i = 0; i < n; i++) {
      b = st.balls[i]; if (!b.on) continue;
      hitCircle(b, w.hx[s] - half, w.hy[s], BALL_R + RIM_R, E_RIM, ux, uy);
      hitCircle(b, w.hx[s] + half, w.hy[s], BALL_R + RIM_R, E_RIM, ux, uy);
    }
  }
  // 6 ball-ball nudges: Jacobi (all pairs read the state as it is now, then every change is applied), seat pairs i < j,
  // flying balls that have not scored; each ball belongs to a different player by construction (one ball per seat)
  for (i = 0; i < n; i++) { w.dvx[i] = 0; w.dvy[i] = 0; w.dpx[i] = 0; w.dpy[i] = 0; }
  for (i = 0; i < n; i++) {
    var bi = st.balls[i]; if (!bi.on || bi.scored) continue;
    for (j = i + 1; j < n; j++) {
      var bj = st.balls[j]; if (!bj.on || bj.scored) continue;
      if (t - st.pair[i * 4 + j] < NUDGE_COOL) continue;
      var nx = bj.x - bi.x, ny = bj.y - bi.y, d2 = nx * nx + ny * ny;
      if (d2 >= 4 * BALL_R * BALL_R || d2 < 1e-18) continue;
      var d = Math.sqrt(d2); nx /= d; ny /= d;
      var vn = (bi.vx - bj.vx) * nx + (bi.vy - bj.vy) * ny;
      if (vn <= 0) continue;
      var J = Math.min(NUDGE_GAIN * vn, NUDGE_CAP_T) * 0.5, sep = Math.min((2 * BALL_R - d) * 0.5, NUDGE_SEP) * 0.5;
      w.dvx[i] -= J * nx; w.dvy[i] -= J * ny; w.dvx[j] += J * nx; w.dvy[j] += J * ny;
      w.dpx[i] -= sep * nx; w.dpy[i] -= sep * ny; w.dpx[j] += sep * nx; w.dpy[j] += sep * ny;
      st.pair[i * 4 + j] = t;
      emit(w, { t: t, e: 'nudge', a: i, b: j });
    }
  }
  for (i = 0; i < n; i++) { b = st.balls[i]; if (!b.on) continue; b.vx += w.dvx[i]; b.vy += w.dvy[i]; b.x += w.dpx[i]; b.y += w.dpy[i]; }
  // 7 pickups: spawn due orbs, then the first ball in seat order touching an orb takes it
  for (j = 0; j < st.spots.length; j++) {
    var sp = st.spots[j];
    if (!sp.on && t >= sp.next) { sp.on = 1; sp.kind = pickKind(w.effSeed, j >> 1, sp.cnt); sp.cnt++; }
    if (!sp.on) continue;
    var px = map.pickups[j].x, py = map.pickups[j].y, rr = PICK_R + BALL_R;
    for (i = 0; i < n; i++) {
      b = st.balls[i]; if (!b.on || b.scored) continue;
      if ((b.x - px) * (b.x - px) + (b.y - py) * (b.y - py) >= rr * rr) continue;
      b.light = 1; b.lightUntil = t + LIGHT_TICKS; b.vx *= LIGHT_VMUL; b.vy *= LIGHT_VMUL; clampV(b);   // lightning (the only kind)
      emit(w, { t: t, e: 'pick', seat: i, spot: j, kind: sp.kind });
      sp.on = 0; sp.next = t + PICK_RESPAWN;
      break;
    }
  }
  // 8 scoring: downward crossing of the rim line in the hoop's frame, against the hoop state fixed at the start of the tick;
  // every ball is checked against every live hoop before anything respawns. A ball can score on several hoops in one flight
  // (at most one basket per hoop slot per flight: b.sm holds every slot it scored on since launch, b.slot the last one;
  // nowM[i] the slots ball i scored on this tick).
  // Up-pass taint: an UPWARD crossing within the same opening (also while the hoop is a ghost) taints the ball for that hoop
  // instance, and a tainted ball cannot score on it. The taint clears when the ball is farther than ZONE = max(2 * half, ZONE_MIN)
  // from the hoop centre (squared distance, checked first each tick, current positions), or when the slot respawns (c + 1).
  // So falling straight back through is not a basket, but leaving the hoop's area and coming down through it later is.
  var nowM = [0, 0, 0, 0, 0, 0, 0, 0];
  for (s = 0; s < 4; s++) {
    if (w.hOn[s] === 0) continue;
    var hc = st.hoops[s].c, half8 = TIERS[st.hoops[s].tier].half, lim = half8 - 0.5 * BALL_R, zone = Math.max(2 * half8, ZONE_MIN);
    for (i = 0; i < n; i++) {
      b = st.balls[i]; if (!b.on || ((b.sm >> s) & 1)) continue;
      if (b.up[s] === hc) { var zx = b.x - w.hx[s], zy = b.y - w.hy[s]; if (zx * zx + zy * zy > zone * zone) b.up[s] = -1; }
      var ry0 = b.py - w.hly[s], ry1 = b.y - w.hy[s], down = ry0 < 0 && ry1 >= 0;
      if (!down && !(ry0 >= 0 && ry1 < 0)) continue;
      var rx0 = b.px - w.hlx[s], rx1 = b.x - w.hx[s], f = -ry0 / (ry1 - ry0), rx = rx0 + f * (rx1 - rx0);
      if (Math.abs(rx) > lim) {
        // display only: a clean downward pass just beside the opening ('rim out'); once per ball per hoop instance; never tainted / ghost
        if (down && w.log && w.hOn[s] === 2 && b.up[s] !== hc && Math.abs(rx) <= half8 + RIM_R + BALL_R + NEAR_X && w.nearSeen[i * 4 + s] !== b.born * 4096 + hc) {
          w.nearSeen[i * 4 + s] = b.born * 4096 + hc; emit(w, { t: t, e: 'near', seat: i, slot: s });
        }
        continue;
      }
      if (!down) { b.up[s] = hc; continue; }
      if (w.hOn[s] !== 2) continue;
      if (b.up[s] === hc) { emit(w, { t: t, e: 'blocked', seat: i, slot: s }); continue; }
      b.scored = 1; b.scoredAt = t; b.slot = s; b.sm |= 1 << s; nowM[i] |= 1 << s; w.hit[s] = 1;
    }
  }
  // 9 streak + points (seat order within a slot), then ONE respawn per scored slot
  for (s = 0; s < 4; s++) {
    if (!w.hit[s]) continue;
    h = st.hoops[s]; T = TIERS[h.tier];
    var gold = G.slot === s && G.c === h.c && t <= G.until ? 1 : 0;
    for (i = 0; i < n; i++) {
      b = st.balls[i]; if (!b.on || !((nowM[i] >> s) & 1)) continue;
      var p = st.pl[i];
      p.streak++; if (p.streak > p.best) p.best = p.streak;
      var bonus = Math.min(p.streak - 1, STREAK_CAP), pts = (T.pts + bonus + (b.light ? 1 : 0)) * (gold ? GOLD_MULT : 1);   // basket = tier + streak bonus + lightning, all x GOLD_MULT on a gold hoop
      p.score += pts; p.baskets++; p.lastWinTick = t;
      emit(w, { t: t, e: 'score', seat: i, slot: s, tier: h.tier, pts: pts, bonus: bonus, streak: p.streak, light: b.light, gold: gold });
    }
    if (gold) { emit(w, { t: t, e: 'goldend', slot: s, taken: 1 }); G.slot = -1; G.c = -1; G.until = -1; }
    var nh = instNext(w.effSeed, w.mapIdx, s, h.c + 1, h.anc); nh.appear = t + HOOP_GAP; st.hoops[s] = nh;
    emit(w, { t: t, e: 'hoop', slot: s, c: nh.c, appear: nh.appear });
  }
  // 10 endings
  for (i = 0; i < n; i++) {
    b = st.balls[i]; if (!b.on) continue;
    if (b.vx * b.vx + b.vy * b.vy < REST_T * REST_T) b.rest++; else b.rest = 0;
    var why = b.scored && t - b.scoredAt >= SCORE_LINGER ? 'done' : b.y > OUT_BOTTOM ? 'bottom' : t - b.born >= LIFE_TICKS ? 'time' : b.rest >= REST_TICKS ? 'rest' : null;
    if (!why) continue;
    b.on = 0;
    if (!b.scored) miss(w, i, t, why); else emit(w, { t: t, e: 'end', seat: i, why: why, miss: 0 });
  }
  st.tick = t + 1;
  return true;
}
function runTo(w, tick) { while (w.st.tick < tick && w.st.tick <= END_TICK) step(w); return w; }
function runToEnd(w) { return runTo(w, END_TICK + 1); }

// ── snapshots and the state hash ────────────────────────────────────────────────────────────────────────────────────
function copyBall(b) { return { on: b.on, s: b.s, x: b.x, y: b.y, vx: b.vx, vy: b.vy, px: b.px, py: b.py, born: b.born, scored: b.scored, scoredAt: b.scoredAt, slot: b.slot, sm: b.sm, light: b.light, lightUntil: b.lightUntil, rest: b.rest, up: b.up.slice() }; }
function copyPl(p) { return { score: p.score, streak: p.streak, best: p.best, baskets: p.baskets, shots: p.shots, misses: p.misses, lastWinTick: p.lastWinTick }; }
function copyHoop(h) { return { c: h.c, anc: h.anc, tier: h.tier, ph: h.ph, appear: h.appear }; }
function copySpot(s) { return { on: s.on, kind: s.kind, next: s.next, cnt: s.cnt }; }
function copyState(st) { return { tick: st.tick, balls: st.balls.map(copyBall), pl: st.pl.map(copyPl), hoops: st.hoops.map(copyHoop), spots: st.spots.map(copySpot), pair: st.pair.slice(), gold: { slot: st.gold.slot, c: st.gold.c, until: st.gold.until } }; }
function snapshot(w) { return copyState(w.st); }
function restore(w, snap) { w.st = copyState(snap); for (var i = 0; i < w.nearSeen.length; i++) w.nearSeen[i] = -1; return w; }   // nearSeen is display-only

function hashInt(h, v) { for (var s = 0; s < 32; s += 8) h = Math.imul(h ^ ((v >>> s) & 255), 16777619); return h; }
var HBUF = new DataView(new ArrayBuffer(8));
function hashF(h, v) { HBUF.setFloat64(0, v, true); return hashInt(hashInt(h, HBUF.getUint32(0, true)), HBUF.getUint32(4, true)); }   // the exact bits, no rounding
function hashHex(h) { return ('00000000' + (h >>> 0).toString(16)).slice(-8); }
function stateHash(w) {
  var st = w.st, h = 0x811C9DC5 | 0, i;
  h = hashInt(h, w.effSeed); h = hashInt(h, w.mapIdx); h = hashInt(h, st.tick);
  for (i = 0; i < st.balls.length; i++) {
    var b = st.balls[i]; h = hashInt(h, b.on);
    if (!b.on) continue;
    h = hashInt(h, b.s); h = hashF(h, b.x); h = hashF(h, b.y); h = hashF(h, b.vx); h = hashF(h, b.vy); h = hashF(h, b.px); h = hashF(h, b.py);
    h = hashInt(h, b.born); h = hashInt(h, b.scored); h = hashInt(h, b.scoredAt); h = hashInt(h, b.slot); h = hashInt(h, b.light);
    h = hashInt(h, b.lightUntil); h = hashInt(h, b.rest);
    h = hashInt(h, b.up[0]); h = hashInt(h, b.up[1]); h = hashInt(h, b.up[2]); h = hashInt(h, b.up[3]);
  }
  for (i = 0; i < st.pl.length; i++) { var p = st.pl[i]; h = hashInt(h, p.score); h = hashInt(h, p.streak); h = hashInt(h, p.best); h = hashInt(h, p.baskets); h = hashInt(h, p.shots); h = hashInt(h, p.misses); h = hashInt(h, p.lastWinTick); }
  for (i = 0; i < 4; i++) { var o = st.hoops[i]; h = hashInt(h, o.c); h = hashInt(h, o.anc); h = hashInt(h, o.tier); h = hashF(h, o.ph); h = hashInt(h, o.appear); }
  for (i = 0; i < st.spots.length; i++) { var q = st.spots[i]; h = hashInt(h, q.on); h = hashInt(h, q.kind); h = hashInt(h, q.next); h = hashInt(h, q.cnt); }
  for (i = 0; i < 16; i++) h = hashInt(h, st.pair[i]);
  h = hashInt(h, st.gold.slot); h = hashInt(h, st.gold.c); h = hashInt(h, st.gold.until);
  return hashHex(h);
}

// ── display helpers (never change shared state) ─────────────────────────────────────────────────────────────────────
function ballState(w, seat) {
  var b = w.st.balls[seat], t = w.st.tick, i;
  if (b && b.on) return 'flying';
  for (i = firstAt(w.inputs, t); i < w.inputs.length && w.inputs[i].k <= t + WINDUP_TICKS; i++) if (w.inputs[i].seat === seat) return 'windup';
  return 'ready';
}
// Aim preview: gravity only, one temporary ball, until the first static contact (banks, ceiling, platforms, bumpers) or maxTicks (default 0.5 s). Ignores other balls,
// hoops, zones and pickups. Returns {pts: [x0, y0, x1, y1, ...] one point per tick, hit: true if it stopped on a contact}.
function previewPath(mapIdx, x0, y0, pullX, pullY, maxTicks) {
  var map = MAPS[mapIdx], b = { x: x0, y: y0, vx: -pullX * K_T, vy: -pullY * K_T }, pts = [x0, y0], k, i, m = maxTicks || PREVIEW_TICKS, tmp = { nx: 0, ny: 0, pen: 0 };
  clampV(b);
  for (k = 0; k < m; k++) {
    b.vy += G_T; clampV(b); b.x += b.vx; b.y += b.vy;
    pts.push(b.x, b.y);
    if (b.x < BANK_X + BALL_R || b.x > W - BANK_X - BALL_R || b.y < CEIL_Y + BALL_R) return { pts: pts, hit: true };
    for (i = 0; i < map.polys.length; i++) if (polyContact(map.polys[i], b.x, b.y, tmp)) return { pts: pts, hit: true };
    for (i = 0; i < map.bumpers.length; i++) { var q = map.bumpers[i], dx = b.x - q.x, dy = b.y - q.y, rr = q.r + BALL_R; if (dx * dx + dy * dy < rr * rr) return { pts: pts, hit: true }; }
  }
  return { pts: pts, hit: false };
}

// ── the authoritative result ────────────────────────────────────────────────────────────────────────────────────────
// Left: an explicit leave record (l/<uid> {at}) before the end of play (0:00). There are no poses, so a silent disconnect keeps
// its seat and its score. wonAlone: an explicit leave at a moment when every other player had already left (strictly earlier).
// Ranking: stayers by score desc, lastWinAt asc (no basket last), uid; then leavers (alone-winners first) by the same keys; then
// hash-mismatch players (hashMismatch is passed through for the shared skeleton; bball never writes `h`, so it is always empty).
// Winners: every stayer tied on the top stayer score if it is > 0 (a tie is a shared win, all zero = no winner), plus an alone-winner.
function standings(order, P, endAt, Lv, bad) {
  var rows = order.map(function (uid) {
    var pl = P[uid], la = leaveAtOf(Lv, uid), left = la !== null && la < endAt;
    return { uid: uid, idx: pl.idx, score: pl.score, lastWinAt: pl.lastWinAt, left: left, leftAt: left ? la : null, wonAlone: false,
      hashMismatch: !!(own(bad, uid) && bad[uid]), rank: 0, _la: left ? la : null };
  });
  rows.forEach(function (r) {
    if (r._la === null) return;
    r.wonAlone = rows.every(function (q) { return q === r || (q._la !== null && q._la < r._la); });
  });
  function group(r) { return r.hashMismatch ? 2 : r.left ? 1 : 0; }
  rows.sort(function (a, b) {
    return group(a) - group(b) || (b.wonAlone ? 1 : 0) - (a.wonAlone ? 1 : 0) || b.score - a.score ||
      (a.lastWinAt === null ? 1 : 0) - (b.lastWinAt === null ? 1 : 0) || (a.lastWinAt || 0) - (b.lastWinAt || 0) || strCmp(a.uid, b.uid);
  });
  var winners = [], top = rows.length && group(rows[0]) === 0 ? rows[0].score : 0;
  rows.forEach(function (r, ix) {
    var p = rows[ix - 1];
    r.rank = ix && group(p) === group(r) && p.wonAlone === r.wonAlone && p.score === r.score ? p.rank : ix + 1;
    if (!r.hashMismatch && ((group(r) === 0 && top > 0 && r.score === top) || r.wonAlone)) winners.push(r.uid);
    delete r._la;
  });
  return { ranking: rows, winners: winners };
}
function resolveMatch(input) {
  var n = clampN(input.n), t0 = input.t0, acc = acceptInputs({ t0: t0, n: n, players: input.players, in: input.in, l: input.l });
  var w = createWorld({ seed: input.seed, t0: t0, n: n, players: acc.players, inputs: acc.accepted });
  runToEnd(w);
  var P = Object.create(null), order = [], endAt = t0 + LEAD_MS + MATCH_TICKS * STEP_MS;
  acc.players.forEach(function (p) {
    var s = w.st.pl[p.idx];
    P[p.uid] = { idx: p.idx, score: s.score, lastWinAt: s.lastWinTick >= 0 ? t0 + LEAD_MS + s.lastWinTick * STEP_MS : null };
    order.push(p.uid);
  });
  var st = standings(order, P, endAt, input.l || {}, input.hashMismatch || {}), finalHash = stateHash(w), fhMismatch = [], u, FH = input.fh || {};
  for (u in FH) if (own(FH, u) && FH[u] !== finalHash) fhMismatch.push(u);
  fhMismatch.sort(strCmp);
  return { ranking: st.ranking, rows: st.ranking, winners: st.winners, rejected: acc.rejected, finalHash: finalHash, map: w.mapIdx, mapName: w.map.name, fhMismatch: fhMismatch };
}

var BballCore = {
  STEP_MS: STEP_MS, DT: DT, LEAD_MS: LEAD_MS, MATCH_TICKS: MATCH_TICKS, BUZZER_TICKS: BUZZER_TICKS, END_TICK: END_TICK, W: W, H: H, MID_X: MID_X, BALL_R: BALL_R,
  GRAV: GRAV, VMAX: VMAX, LAUNCH_V: LAUNCH_V, MAXP: MAXP, G_T: G_T, VMAX_T: VMAX_T, K_T: K_T, LAUNCH_Y: LAUNCH_Y, SEAT_X: SEAT_X,
  BANK_X: BANK_X, E_BANK: E_BANK, CEIL_Y: CEIL_Y, E_CEIL: E_CEIL, E_PLAT: E_PLAT, DAMP_PLAT: DAMP_PLAT, E_BUMP: E_BUMP, RIM_R: RIM_R, E_RIM: E_RIM, CLOUD_DRAG: CLOUD_DRAG, UPDRAFT_A: UPDRAFT_A,
  MIN_GAP_TICKS: MIN_GAP_TICKS, NUDGE_CAP: NUDGE_CAP, NUDGE_CAP_T: NUDGE_CAP_T, NUDGE_GAIN: NUDGE_GAIN, NUDGE_SEP: NUDGE_SEP, NUDGE_COOL: NUDGE_COOL,
  LIFE_TICKS: LIFE_TICKS, REST_V: REST_V, REST_TICKS: REST_TICKS, OUT_BOTTOM: OUT_BOTTOM, OUT_TOP: OUT_TOP, SCORE_LINGER: SCORE_LINGER, HOOP_GAP: HOOP_GAP, GHOST_TICKS: GHOST_TICKS, ZONE_MIN: ZONE_MIN, GOLD_FIRST: GOLD_FIRST, GOLD_PERIOD: GOLD_PERIOD, GOLD_TICKS: GOLD_TICKS, GOLD_WARN: GOLD_WARN, GOLD_QUIET: GOLD_QUIET, GOLD_MULT: GOLD_MULT, NEAR_X: NEAR_X, goldEventAt: goldEventAt, goldSlot: goldSlot, goldTicks: goldTicks,
  TIERS: TIERS, HOME_W: HOME_W, SKY_W: SKY_W, PICK_FIRST: PICK_FIRST, PICK_RESPAWN: PICK_RESPAWN, PICK_R: PICK_R, LIGHTNING: LIGHTNING,
  LIGHT_VMUL: LIGHT_VMUL, LIGHT_GMUL: LIGHT_GMUL, LIGHT_TICKS: LIGHT_TICKS, HOME_ANCHORS: HOME_ANCHORS, SKY_ANCHORS: SKY_ANCHORS, STREAK_CAP: STREAK_CAP, AT_SLACK_MS: AT_SLACK_MS, WINDOW_MS: WINDOW_MS,
  WINDUP_TICKS: WINDUP_TICKS, PREVIEW_TICKS: PREVIEW_TICKS, MAP_DEFS: MAP_DEFS, MAPS: MAPS,
  hyp: hyp, dsin: dsin, dcos: dcos, rng32: rng32, mix32: mix32, effSeedOf: effSeedOf, mapOf: mapOf, seatXs: seatXs, inst: inst, instNext: instNext, hoopPos: hoopPos, pickKind: pickKind,
  parseS: parseS, normPlayers: normPlayers, acceptInputs: acceptInputs, createWorld: createWorld, setInputs: setInputs, step: step, runTo: runTo, runToEnd: runToEnd,
  newBall: newBall, snapshot: snapshot, restore: restore, stateHash: stateHash, ballState: ballState, previewPath: previewPath, standings: standings, resolveMatch: resolveMatch
};
if (typeof module !== 'undefined' && module.exports) module.exports = BballCore;
root.BballCore = BballCore;
})(typeof window !== 'undefined' ? window : globalThis);
