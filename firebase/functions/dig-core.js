/* Side Quest — Dig: the deterministic core. Pure and DOM-free: window.DigCore in the browser, module.exports under node.
 *
 * Everything that every client must compute identically lives here: the constants, the seeded world, the waves and events, the cave-in band, the bomb flight,
 * the cell rules, the item-id ranges and the world hash. Rule for this file: nothing here may depend on the JS engine.
 * Allowed: + - * / comparisons, floor / ceil / round / abs / min / max, sqrt (correctly rounded by the spec), Math.imul and bit operations.
 * Not allowed: the engine's own sin, cos, tan, atan, atan2, hypot, pow, exp, log (their last bit can differ between V8, JavaScriptCore and SpiderMonkey,
 * and one flipped cave cell shifts every later item id), random numbers, and clocks. dsin / dcos / hyp below replace the first ones.
 * No number is ever turned into text or parsed from text here, so float formatting cannot matter either.
 */
(function (root) {
'use strict';

// ── tuning (state-affecting constants) ───────────────────────────────────────────────────────────────────────
var CELL = 20, COLS = 24, ROWS = 510;            // world is 480 x 10200 px: narrow enough that a phone shows the whole shaft across (retune COLS here only; 26-28 is the fallback)
var REF_COLS = 44;                               // the original width: per-wave diamond counts and tunnel counts are scaled by COLS / REF_COLS to keep the density per area
var W = COLS * CELL, H = ROWS * CELL;
var EMPTY = 0, DIRT = 1, STONE = 2, ROCK = 3;   // the id is the hardness; everything is diggable, harder ground just digs slower
var R_BODY = 9, R_DIG = 14.2, R_PICK = 17;       // R_DIG just over half a cell diagonal, so a drill always clears its own path
var SPEED = [200, 100, 50, 20];                  // px/s digging straight down, by cell type: open tunnel, dirt, stone, rock
var UP_EASE = 0.15, LOOK = 28;                   // digging up is 15% faster than down; LOOK = how far ahead (px) the drill checks for what it is about to open
// Depth biomes: topsoil, stone depths, the deep. Mostly a palette change per row band (see terrain rendering); the one material change is that
// dirt in the deep is packed and digs at PACK_MULT speed (80 px/s, still above 1.3 x the 60 px/s max scroll). A pure function of the drill's row.
var BIOME_ROW = [142, 286], BIOME_HALF = 16, PACK_MULT = 0.8;   // centre rows of the two soft boundaries; each blends over 2 x BIOME_HALF rows (32)
var BOOST_MULT = 1.7, BOOST_SEC = 4.5, SHIELD_SEC = 7;   // Dec 2026: powers made stronger at Shahar's request (boost 3 -> 4.5 s, shield 5 -> 7 s); BOOST_MULT stays 1.7 because the rules cap drill speed with it
var MAGNET_R = 90, MAGNET_SEC = 4, MAGNET_GAP = 0.2, MAGNET_RUSH_CAP = 4, PULL_SEC = 0.35;   // magnet: while active it claims the nearest diamond (never a power bubble) within MAGNET_R every MAGNET_GAP s (5 a second at most, so 20 per use; weakened from 130 px / 5 s / 8 per s at Shahar's request, then lengthened 3 -> 4 s in Dec 2026 when he asked for stronger powers); each flies in over PULL_SEC. One use takes at most MAGNET_RUSH_CAP diamonds of a Gold Rush cluster, and never one a rival is touching
// Events: a generic schedule. Each arrives at `at` (the event time T); its title comes RUSH_LEAD s earlier, then a 3-2-1 (T-3, T-2, T-1); `live` is how long
// its scene effect and its 'still live' chevron last. Windows (T-RUSH_LEAD .. T+live) never overlap each other or the 'Final 20 seconds' line at 160 s.
var EVENTS = [{ kind: 'gold', at: 28, live: 10 }, { kind: 'surge', at: 52, live: 10 }, { kind: 'jackpot', at: 76, live: 8 }, { kind: 'gold', at: 100, live: 10 }, { kind: 'surge', at: 124, live: 10 }, { kind: 'gold', at: 146, live: 10 }];
var RUSH_LEAD = 5, RUSH_TITLE = 1.5, RUSH_LIVE = 25, RUSH_N = 14, RUSH_BIG = 2, RUSH_R = 110, RUSH_CR = 42;   // Gold Rush (RUSH_LIVE: how long the bots still count its diamonds worth a detour): 16 diamonds in 3 clusters of radius RUSH_CR; RUSH_R is kept for the bots' detour test around the middle cluster
var WAVE_N = 3;   // diamonds per wave at every player count; the rules accept wave ids 100000 + k * 8 + j for j 0..2 only, so this must stay <= 3 until the rules are regenerated
var BASE_X = 1.1, BASE_MID = 2.1;   // base diamond density: threshold x BASE_X x (1 + BASE_MID x t), t = 0 in the outer columns rising to ~1 in the middle ones (middle ~3x the edges)
var SURGE_BASE = 6, SURGE_RX = 0.3 * W, SURGE_RY = 80, SURGE_STAGGER = 0.07;   // Power Surge: 6 + players orbs within +-SURGE_RX px (0.3 of the shaft width) of a centre, in a band 35-65% down the zone (ry ~ half that band)
var JACKPOT_VALUE = 15, JACKPOT_R = 40, JACKPOT_DELAY = 0.5, JACKPOT_GROW = 0.6, JACKPOT_PICK = 10;   // Jackpot: one gem worth 15, appears JACKPOT_DELAY s after T and grows in for JACKPOT_GROW s; the ring marks it within JACKPOT_R
var BOMB_R = 84, BOMB_STUN_R = 135, STUN_SEC = 2;   // Dec 2026: was 72 / 115 / 1.2 s; made stronger at Shahar's request
var BOMB_THROW = 150, BOMB_FLIGHT = 0.55, BOMB_HOP = 24;   // a thrown bomb lands this far ahead after this long; the hop is only a visual arc
// The cave-in pushes, it does not drag. Within PUSH_BAND px below its front a drill is carried down at PUSH_GAIN x the
// scroll speed x how deep it is buried (0 at the edge of the band, 1 at the front). Left alone it settles where the push
// equals the scroll and rides down smoothly; the push adds to the drill's own drive and never subtracts, so steering
// down through dirt always drives it clear. Only diamonds in the top STRIP_BAND px of it (right under the front) cannot be collected,
// so a diamond fairly high up is still worth reaching for.
var PUSH_BAND = 64, PUSH_GAIN = 2, STRIP_BAND = 16;
var POP_CHANCE = 0.7, POP_SEC = 0.42;            // most diamonds pop out and land below when a drill reaches them, so a drill has to keep chasing them down
var WAVE_EVERY = 1.5, WAVE_SEC = 0.55;           // fresh diamonds all match long: most shoot up from the floor of the zone, some appear mid-zone
var MATCH_SEC = 180, COUNTDOWN_SEC = 3, STEP = 1 / 60;
var SPAWN_Y = 4 * CELL;
var POWERS = ['boost', 'shield', 'bomb', 'magnet'];

// The play zone is one band of constant height that slides down the world: the cave-in is its ceiling and locked bedrock
// is its floor. Both are pure functions of the match clock, so every player sees the same band with nothing to synchronise.
var ZONE_H = 520;                                                           // band height in world px, the same on every device
function ceilSpeed(t) { return 30 + t / 6; }                                // scroll speed: 30 px/s rising to 60 px/s, running from t = 0
function ceilY(t) { return 30 * t + t * t / 12; }                           // integral of ceilSpeed: 8100px at 180s
function floorY(t) { return Math.min(H - CELL, ceilY(t) + ZONE_H); }

// deterministic middle bias for a uniform draw u in [0,1): maps to [0,1] with ~3x the density at 0.5 as at the ends (slope 0.25 in the middle, 0.75 at the ends)
function midBias(u) { var d = 2 * u - 1; return 0.5 + 0.5 * d * (0.5 + 0.5 * Math.abs(d)); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
// sqrt is correctly rounded on every engine, hypot is not: this is the only distance function the synced code may use
function hyp(x, y) { return Math.sqrt(x * x + y * y); }

// ── portable sin / cos ───────────────────────────────────────────────────────────────────────────────────────
// The argument is reduced to [-pi, pi] with fixed constants, then a Taylor series is summed in a fixed (nested, Horner-like) order, using only + - * /, which
// IEEE-754 rounds identically in every engine. 12 terms: the truncation error at pi is about 1e-12, and it is far smaller nearer 0, so the result agrees with the
// engine's sin / cos to about 1e-9 or better; what matters is that it is the SAME number everywhere, not that it is the nearest one.
var TWO_PI = 6.283185307179586, PI = 3.141592653589793;
function reduce(x) { return x - TWO_PI * Math.round(x / TWO_PI); }
function dsin(x) {
  x = reduce(x);
  var x2 = x * x, r = 1, n;
  for (n = 11; n >= 1; n--) r = 1 - x2 / ((2 * n) * (2 * n + 1)) * r;   // sin x = x (1 - x^2/(2*3) (1 - x^2/(4*5) (1 - ...)))
  return x * r;
}
function dcos(x) {
  x = reduce(x);
  var x2 = x * x, r = 1, n;
  for (n = 11; n >= 1; n--) r = 1 - x2 / ((2 * n - 1) * (2 * n)) * r;   // cos x = 1 - x^2/(1*2) (1 - x^2/(3*4) (1 - ...))
  return r;
}

function rng32(seed) { // mulberry32: small deterministic generator, same sequence on every device
  return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// Where and when a bomb thrown at clock t lands: a straight line BOMB_THROW px along the facing (down if there is none), kept inside the shaft,
// above the locked floor and below the cave-in front as it will be on landing. Pure, so every device agrees on it.
function bombThrow(x, y, fx, fy, t, owner) {
  var m = hyp(fx, fy); if (m < 0.01) { fx = 0; fy = 1; m = 1; }
  return { x0: x, y0: y, x1: clamp(x + fx / m * BOMB_THROW, R_BODY, W - R_BODY), y1: clamp(y + fy / m * BOMB_THROW, ceilY(t + BOMB_FLIGHT) + R_BODY + 2, floorY(t) - R_BODY), t0: t, fuse: BOMB_FLIGHT, owner: owner };
}

// ── cell rules (on a cells array: Uint8Array of COLS x ROWS) ────────────────────────────────────────────────
// the hardest cell the drill would open over the next LOOK px along its heading (type ids are in hardness order), 0 = open ground
function face(cells, x, y, fx, fy) {
  var R = R_DIG + LOOK, c0 = Math.max(0, Math.floor((x - R) / CELL)), c1 = Math.min(COLS - 1, Math.floor((x + R) / CELL)), r0 = Math.max(0, Math.floor((y - R) / CELL)), r1 = Math.min(ROWS - 1, Math.floor((y + R) / CELL)), c, r, hard = 0;
  for (r = r0; r <= r1; r++) for (c = c0; c <= c1; c++) {
    var v = cells[r * COLS + c]; if (v <= hard) continue;
    var dx = (c + 0.5) * CELL - x, dy = (r + 0.5) * CELL - y, k = clamp(dx * fx + dy * fy, 0, LOOK), ex = dx - fx * k, ey = dy - fy * k;
    if (ex * ex + ey * ey <= R_DIG * R_DIG) hard = v;
  }
  return hard;
}
// open every cell whose centre is within `rad`, whatever it is made of; returns the list of [c, r] opened (empty if none)
function carveCells(cells, x, y, rad) {
  var c0 = Math.max(0, Math.floor((x - rad) / CELL)), c1 = Math.min(COLS - 1, Math.floor((x + rad) / CELL)), r0 = Math.max(0, Math.floor((y - rad) / CELL)), r1 = Math.min(ROWS - 1, Math.floor((y + rad) / CELL)), c, r, opened = [];
  for (r = r0; r <= r1; r++) for (c = c0; c <= c1; c++) {
    var v = cells[r * COLS + c]; if (v === EMPTY) continue;
    var dx = (c + 0.5) * CELL - x, dy = (r + 0.5) * CELL - y;
    if (dx * dx + dy * dy <= rad * rad) { cells[r * COLS + c] = EMPTY; opened.push([c, r]); }
  }
  return opened;
}

// ── world generation (deterministic from the seed) ───────────────────────────────────────────────────────────
// The nearest cell to (c, r) that is not rock and not in `occ` (a Set of cell indexes already holding an item), searched in rings
// of growing Chebyshev distance in a fixed order, so every device lands on the same cell. No random numbers are used.
function freeCell(cells, occ, c, r, rad, c0, c1, r0, r1, pts) {
  var d, dr, dc, cc, rr, j;
  for (d = 0; d <= rad; d++) for (dr = -d; dr <= d; dr++) for (dc = -d; dc <= d; dc++) {
    if (Math.max(Math.abs(dr), Math.abs(dc)) !== d) continue;
    cc = c + dc; rr = r + dr;
    if (cc < c0 || cc > c1 || rr < r0 || rr > r1) continue;
    if (cells[rr * COLS + cc] === ROCK || occ.has(rr * COLS + cc)) continue;
    for (j = 0; pts && j < pts.length; j++) if (hyp(pts[j].x - (cc + 0.5) * CELL, pts[j].y - (rr + 0.5) * CELL) < 16) break;   // keep clear of where pop-out diamonds land
    if (!pts || j === pts.length) return { c: cc, r: rr };
  }
  return { c: c, r: r };
}
function genWorld(seed) {
  var rnd = rng32(seed), cells = new Uint8Array(COLS * ROWS), c, r, i, k;
  cells.fill(DIRT);
  // harder ground in blobs: n blobs of `type`, half-width wMin..wMin+wRange cells, half-height hMin..hMin+hRange cells
  function blobs(n, type, wMin, wRange, hMin, hRange) {
    for (var k = Math.floor(n); k > 0; k--) {
      var bx = rnd() * COLS, by = 9 + rnd() * (ROWS - 11), bw = wMin + rnd() * wRange, bh = hMin + rnd() * hRange;
      for (var r = Math.floor(by - bh); r <= by + bh; r++) for (var c = Math.floor(bx - bw); c <= bx + bw; c++) {
        if (c < 0 || c >= COLS || r < 0 || r >= ROWS) continue;
        var ex = (c + 0.5 - bx) / bw, ey = (r + 0.5 - by) / bh;
        if (ex * ex + ey * ey <= 1) cells[r * COLS + c] = type;
      }
    }
  }
  blobs(COLS * ROWS / 240, STONE, 3, 5, 0.8, 1.2);   // wide lenses of stone: slow, but you cross them
  blobs(COLS * ROWS / 170, ROCK, 0.8, 2.2, 0.6, 1.4); // lumps of hard rock: a crawl, so you go round them or bomb them
  // caves: winding open tunnels that give fast lanes (they cut through rock too, so rock never seals an area off)
  for (k = Math.floor(ROWS * COLS / (7 * REF_COLS)); k > 0; k--) {
    var x = rnd() * COLS, y = 7 + rnd() * (ROWS - 9), ang = rnd() * PI * 2, len = 14 + rnd() * 40;
    for (i = 0; i < len; i++) {
      c = Math.floor(x); r = Math.floor(y);
      if (c >= 0 && c < COLS && r >= 6 && r < ROWS) {
        cells[r * COLS + c] = EMPTY;
        if (rnd() < 0.5) { if (c + 1 < COLS) cells[r * COLS + c + 1] = EMPTY; } else if (r + 1 < ROWS) cells[(r + 1) * COLS + c] = EMPTY;
      }
      ang += (rnd() - 0.5) * 0.9; x += dcos(ang) * 0.9; y += dsin(ang) * 0.6;
      if (x < 1 || x > COLS - 1) ang = PI - ang;
    }
  }
  for (r = 2; r <= 5; r++) for (c = 0; c < COLS; c++) cells[r * COLS + c] = EMPTY; // starting cavern
  // diamonds get denser with depth; big ones (worth 5) are rarer and mostly deep
  var colMul = [];
  for (c = 0; c < COLS; c++) colMul.push(BASE_X * (1 + BASE_MID * clamp(1 - Math.abs(c + 0.5 - COLS / 2) / (COLS / 2 - 1.5), 0, 1)));   // per-column multiplier on the threshold: no new random draws
  var items = [], byRow = [], occ = new Set();   // occ: cells holding a diamond, its pop-out landing spot or a power-up bubble
  for (r = 0; r < ROWS; r++) byRow.push([]);
  function add(type, cx, cy, value) { var it = { id: items.length, type: type, x: cx, y: cy, value: value || 0, taken: false }; items.push(it); byRow[Math.floor(cy / CELL)].push(it); }
  for (r = 8; r < ROWS - 2; r++) for (c = 1; c < COLS - 1; c++) {
    var depth = r / ROWS, roll = rnd(), big = rnd(), pop = rnd(), pa = rnd(), pd = rnd();
    if (cells[r * COLS + c] === ROCK || roll >= (0.020 + 0.025 * depth) * colMul[c]) continue;
    if (big < 0.04 + 0.07 * depth) add('big', (c + 0.5) * CELL, (r + 0.5) * CELL, 5); else add('gem', (c + 0.5) * CELL, (r + 0.5) * CELL, 1);
    occ.add(r * COLS + c);
    if (pop >= POP_CHANCE) continue;
    // this one pops out when first reached: fix where it lands now (mostly straight down, within ~30 degrees either side,
    // never inside rock), so every device agrees on it without sending anything
    var it = items[items.length - 1], a2 = (0.33 + 0.34 * pa) * PI, dist = 60 + 50 * pd, tries;
    for (tries = 0; tries < 2; tries++) {
      var lx = clamp(it.x + dcos(a2) * dist, CELL, W - CELL), ly = Math.min(it.y + dsin(a2) * dist, H - 2 * CELL);
      if (cells[Math.floor(ly / CELL) * COLS + Math.floor(lx / CELL)] !== ROCK) { it.pop = true; it.lx = lx; it.ly = ly; occ.add(Math.floor(ly / CELL) * COLS + Math.floor(lx / CELL)); break; }
      a2 = PI - a2;
    }
  }
  // power-up bubbles: one every 6–11 rows
  for (r = 9; r < ROWS - 4; r += 6 + Math.floor(rnd() * 6)) {
    c = 2 + Math.floor(rnd() * (COLS - 4));
    if (cells[r * COLS + c] === ROCK) cells[r * COLS + c] = EMPTY;
    var pt = POWERS[Math.floor(rnd() * POWERS.length)], at = freeCell(cells, occ, c, r, 6, 2, COLS - 3, 9, ROWS - 5, items.filter(function (o) { return o.pop; }).map(function (o) { return { x: o.lx, y: o.ly }; }));   // a bubble never shares a cell with a diamond or another bubble
    occ.add(at.r * COLS + at.c); add(pt, (at.c + 0.5) * CELL, (at.r + 0.5) * CELL);
  }
  return { cells: cells, base: cells.slice(), items: items, byRow: byRow, occ: occ, seed: seed };
}
// The new diamonds of wave k: most shoot up from the floor, some appear in the middle of the zone. A pure function of the
// seed, the wave number and the player count, checked against the untouched terrain, so it too is identical everywhere.
function genWave(world, seed, k, nPlayers) {
  var rnd = rng32((seed * 31 + k * 7919) | 0), tk = k * WAVE_EVERY, fy = floorY(tk), out = [], j, tries;
  for (j = 0; j < WAVE_N; j++) {
    // four draws per diamond in a fixed order, all before any branching, so the stream never depends on the terrain
    var x = CELL + midBias(rnd()) * (W - 2 * CELL), v = rnd(), big = rnd() < 0.08, mid = rnd() < 0.3;
    var ty = mid ? ceilY(tk) + ZONE_H * (0.35 + 0.3 * v) : fy - (30 + v * ZONE_H * 0.22);
    var c = Math.floor(x / CELL), r = Math.floor(ty / CELL);
    for (tries = 0; tries < 3 && r > 0 && world.base[r * COLS + c] === ROCK; tries++) r--;
    if (r < 1 || r >= ROWS || world.base[r * COLS + c] === ROCK) continue;
    var occW = new Set(world.occ); out.forEach(function (o) { occW.add(Math.floor(o.y / CELL) * COLS + Math.floor(o.x / CELL)); });   // only the untouched world and this wave: never what players have taken
    var at = freeCell(world.base, occW, c, r, 2, 1, COLS - 2, 1, ROWS - 2); c = at.c; r = at.r;
    var it = { id: 100000 + k * 8 + j, type: big ? 'big' : 'gem', x: (c + 0.5) * CELL, y: (r + 0.5) * CELL, value: big ? 5 : 1, taken: false, sx: x, sy: fy + 8, readyAt: tk + WAVE_SEC, flight: WAVE_SEC };
    if (mid) { it.sx = it.x; it.sy = it.y; it.appear = true; }   // appears in place instead of flying up from the floor
    out.push(it);
  }
  return out;
}

// Every event shares one shape: { k, kind, t0 (title), ta (arrives), spawnAt (its items appear), live, x, y (centre of its ground marker), rx, ry (marker size), items, spawned }.
// Each generator is a pure function of the seed, the event index k (an index into EVENTS) and, for the surge, the player count frozen at the start. They use their own
// random streams (never the world's or the waves'), are checked against the untouched terrain, the base items and every wave that could be in the air meanwhile
// (never against what players have taken), and nudge deterministically, so every device builds the same event.
function nearbyWaves(world, seed, ta, live, occ) {
  for (var kk = Math.max(1, Math.floor((ta - 16) / WAVE_EVERY)); kk <= Math.ceil((ta + live) / WAVE_EVERY); kk++)   // keep clear of the waves that share the zone
    genWave(world, seed, kk, 7).forEach(function (o) { occ.add(Math.floor(o.y / CELL) * COLS + Math.floor(o.x / CELL)); });
}
// Gold Rush: 16 diamonds in three clusters that appear at the event time, centred 50-60% of the way down the zone as it will be at that moment. ids 200000 + k * 64 + j.
function goldRush(world, seed, k) {
  var ev = EVENTS[k], rnd = rng32((seed * 53 + k * 15485863 + 11) | 0), ta = ev.at, cy = ceilY(ta), fy = floorY(ta), n = RUSH_N + RUSH_BIG, j, kw, occ = new Set(world.occ), items = [];
  // three clusters in the same depth band: one near the middle, one either side (the side ones lean towards the middle); the two big gems sit in the middle and right clusters
  var y0 = cy + ZONE_H * (0.5 + 0.1 * rnd()), u0 = rnd(), u1 = rnd(), u2 = rnd(), draw = [];
  var cxs = [W / 2 + (u0 * 2 - 1) * 40, 150 - 100 * u1 * u1, 330 + 100 * u2 * u2], cys = [y0, y0 - 20, y0 + 20];
  for (j = 0; j < n; j++) draw.push([rnd(), rnd()]);   // two draws per diamond, all before any branching
  nearbyWaves(world, seed, ta, RUSH_LIVE, occ);
  for (j = 0; j < n; j++) {
    var big = j < RUSH_BIG, cl = big ? j * 2 : j % 3, a = draw[j][0] * 6.2832, rr = (big ? RUSH_CR * 0.3 : RUSH_CR) * Math.sqrt(draw[j][1]);
    var c = Math.floor(clamp(cxs[cl] + dcos(a) * rr, 2 * CELL, W - 2 * CELL) / CELL), r = Math.floor((cys[cl] + dsin(a) * rr) / CELL);
    if (world.base[r * COLS + c] === ROCK || occ.has(r * COLS + c)) { var at = freeCell(world.base, occ, c, r, 6, 1, COLS - 2, 1, ROWS - 2); c = at.c; r = at.r; }
    occ.add(r * COLS + c);
    kw = 0.5 + 0.02 * j;   // flight time: they land staggered, not all at once
    items.push({ id: 200000 + k * 64 + j, type: big ? 'big' : 'gem', x: (c + 0.5) * CELL, y: (r + 0.5) * CELL, value: big ? 5 : 1, taken: false, sx: (c + 0.5) * CELL, sy: fy + 8, readyAt: ta + kw, flight: kw, rush: k });
  }
  // the one ground marker (dig.js draws an ellipse x, y, rx, ry) is a wide band across the whole shaft over all three clusters; `clusters` lists the individual centres
  return { k: k, kind: 'gold', t0: ta - RUSH_LEAD, ta: ta, spawnAt: ta, live: ev.live, x: W / 2, y: y0, rx: W / 2 - 30, ry: RUSH_CR + 28, clusters: [{ x: cxs[0], y: cys[0] }, { x: cxs[1], y: cys[1] }, { x: cxs[2], y: cys[2] }], items: items, spawned: false };
}
// Power Surge: 6 + nPlayers power orbs (equal odds of each of the four powers) within +-SURGE_RX px of a centre, 35-65% down the zone at T. They fly in from the floor,
// staggered (orb j lands 0.5 + 0.07 j s after T), and are picked up like any bubble: only into an empty slot. ids 300000 + k * 64 + j.
function powerSurge(world, seed, k, nPlayers) {
  var ev = EVENTS[k], rnd = rng32((seed * 67 + k * 32452843 + 23) | 0), ta = ev.at, cy = ceilY(ta), fy = floorY(ta), n = SURGE_BASE + nPlayers, j, kw, occ = new Set(world.occ), items = [], draw = [];
  var cx = SURGE_RX + 2 * CELL + rnd() * (W - 2 * (SURGE_RX + 2 * CELL));
  for (j = 0; j < n; j++) draw.push([rnd(), rnd(), rnd()]);   // x, y and power: three draws per orb, all before any branching
  nearbyWaves(world, seed, ta, ev.live, occ);
  for (j = 0; j < n; j++) {
    var x = clamp(cx + (draw[j][0] * 2 - 1) * SURGE_RX, 2 * CELL, W - 2 * CELL), y = cy + ZONE_H * (0.35 + 0.3 * draw[j][1]), c = Math.floor(x / CELL), r = Math.floor(y / CELL);
    if (world.base[r * COLS + c] === ROCK || occ.has(r * COLS + c)) { var at = freeCell(world.base, occ, c, r, 6, 1, COLS - 2, 1, ROWS - 2); c = at.c; r = at.r; }
    occ.add(r * COLS + c);
    kw = 0.5 + SURGE_STAGGER * j;
    items.push({ id: 300000 + k * 64 + j, type: POWERS[Math.floor(draw[j][2] * POWERS.length)], x: (c + 0.5) * CELL, y: (r + 0.5) * CELL, value: 0, taken: false, sx: (c + 0.5) * CELL, sy: fy + 8, readyAt: ta + kw, flight: kw, surge: k });
  }
  return { k: k, kind: 'surge', t0: ta - RUSH_LEAD, ta: ta, spawnAt: ta, live: ev.live, x: cx, y: cy + ZONE_H * 0.5, rx: SURGE_RX, ry: SURGE_RY, items: items, spawned: false };
}
// Jackpot: exactly one giant gem worth 15, 40-60% down the zone, nudged off rock. It appears JACKPOT_DELAY s after T and grows in place; the first drill to touch it
// takes it. The ground marker is centred a little off the gem (a pure offset) so the preview points at the spot without giving the gem away. id 400000 + k.
function jackpot(world, seed, k) {
  var ev = EVENTS[k], rnd = rng32((seed * 71 + k * 49979687 + 5) | 0), ta = ev.at, cy = ceilY(ta), occ = new Set(world.occ);
  var u = rnd(), v = rnd(), ox = rnd(), oy = rnd();   // all draws first
  var x = 3 * CELL + u * (W - 6 * CELL), y = cy + ZONE_H * (0.4 + 0.2 * v), c = Math.floor(x / CELL), r = Math.floor(y / CELL);
  nearbyWaves(world, seed, ta, ev.live, occ);
  if (world.base[r * COLS + c] === ROCK || occ.has(r * COLS + c)) { var at = freeCell(world.base, occ, c, r, 6, 1, COLS - 2, 1, ROWS - 2); c = at.c; r = at.r; }
  var it = { id: 400000 + k, type: 'jackpot', x: (c + 0.5) * CELL, y: (r + 0.5) * CELL, value: JACKPOT_VALUE, taken: false, sx: (c + 0.5) * CELL, sy: (r + 0.5) * CELL, appear: true, readyAt: ta + JACKPOT_DELAY + JACKPOT_GROW, flight: JACKPOT_GROW };
  return { k: k, kind: 'jackpot', t0: ta - RUSH_LEAD, ta: ta, spawnAt: ta + JACKPOT_DELAY, live: ev.live, x: it.x + (ox * 2 - 1) * 18, y: it.y + (oy * 2 - 1) * 18, rx: JACKPOT_R, ry: JACKPOT_R, items: [it], spawned: false };
}
function makeEvent(world, seed, k, nPlayers) { var kind = EVENTS[k].kind; return kind === 'gold' ? goldRush(world, seed, k) : kind === 'surge' ? powerSurge(world, seed, k, nPlayers) : jackpot(world, seed, k); }

// ── item ids ─────────────────────────────────────────────────────────────────────────────────────────────────
// base items: 0..99999 (index in the world's item list); wave k: 100000 + k * 8 + j; gold rush (event k): 200000 + k * 64 + j; power surge: 300000 + k * 64 + j; jackpot: 400000 + k.
// originOfId: where an id comes from; k = wave number or event index (0 for base items), j = index within it (the id itself for base items).
function originOfId(id) {
  if (id < 100000) return { kind: 'base', k: 0, j: id };
  if (id < 200000) return { kind: 'wave', k: Math.floor((id - 100000) / 8), j: (id - 100000) % 8 };
  if (id < 300000) return { kind: 'gold', k: Math.floor((id - 200000) / 64), j: (id - 200000) % 64 };
  if (id < 400000) return { kind: 'surge', k: Math.floor((id - 300000) / 64), j: (id - 300000) % 64 };
  return { kind: 'jackpot', k: id - 400000, j: 0 };
}
// the clock time from which the item can be collected (0 for base items: they are there from the start)
function readyAtOfId(id) {
  var o = originOfId(id), ta;
  if (o.kind === 'base') return 0;
  if (o.kind === 'wave') return o.k * WAVE_EVERY + WAVE_SEC;
  ta = EVENTS[o.k].at;
  return o.kind === 'gold' ? ta + 0.5 + 0.02 * o.j : o.kind === 'surge' ? ta + 0.5 + SURGE_STAGGER * o.j : ta + JACKPOT_DELAY + JACKPOT_GROW;
}

// ── hashes: two clients compare these at match start to detect a world that diverged ─────────────────────────
// FNV-1a over 32-bit integers only (cell indexes, never float positions), so engine float quirks cannot enter. 8 hex characters.
var TYPE_CODE = { gem: 1, big: 2, boost: 3, shield: 4, bomb: 5, magnet: 6, jackpot: 7 };
function hashInit() { return 0x811C9DC5 | 0; }
function hashInt(h, v) {   // 4 bytes, little end first
  for (var s = 0; s < 32; s += 8) h = Math.imul(h ^ ((v >>> s) & 255), 16777619);
  return h;
}
function hashHex(h) { return ('00000000' + (h >>> 0).toString(16)).slice(-8); }
function hashItem(h, it) {
  h = hashInt(h, it.id); h = hashInt(h, TYPE_CODE[it.type] || 0);
  h = hashInt(h, Math.floor(it.y / CELL)); h = hashInt(h, Math.floor(it.x / CELL));
  h = hashInt(h, it.pop ? 1 : 0);
  return hashInt(h, it.pop ? Math.floor(it.ly / CELL) * COLS + Math.floor(it.lx / CELL) : -1);
}
// the untouched terrain (world.base, never the live cells) and every initial item in id order
function worldHash(world) {
  var h = hashInit(), i;
  for (i = 0; i < world.base.length; i++) h = Math.imul(h ^ world.base[i], 16777619);
  var n = 0; while (n < world.items.length && world.items[n].id < 100000) n++;   // base items come first; waves and events add to the list later
  h = hashInt(h, n);
  for (i = 0; i < n; i++) h = hashItem(h, world.items[i]);
  return hashHex(h);
}
// one generated wave (kind 'wave', k = wave number, nPlayers used) or one scheduled event (kind 'event', k = index into EVENTS, nPlayers used by the surge)
function eventHash(world, seed, kind, k, nPlayers) {
  var items = kind === 'wave' ? genWave(world, seed, k, nPlayers) : makeEvent(world, seed, k, nPlayers).items, h = hashInit(), i;
  h = hashInt(h, items.length);
  for (i = 0; i < items.length; i++) h = hashInt(hashItem(h, items[i]), items[i].value);
  return hashHex(h);
}
// everything a match will ever generate, in one string: the world, waves 1..120 and all events
function matchHash(world, seed, nPlayers) {
  var h = hashInit(), s = worldHash(world), k, i;
  for (i = 0; i < 8; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  for (k = 1; k <= 120; k++) { s = eventHash(world, seed, 'wave', k, nPlayers); for (i = 0; i < 8; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); }
  for (k = 0; k < EVENTS.length; k++) { s = eventHash(world, seed, 'event', k, nPlayers); for (i = 0; i < 8; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); }
  return hashHex(h);
}

// ── match resolution: the authoritative result. The Cloud Function finishDigGame runs THIS file (a verbatim copy made by
// firebase/functions/sync-dig-core.js), and the clients can run it for their provisional board, so both judge alike. ──────
var LEAD_MS = 6000;            // match clock 0 = cfg.t0 + LEAD_MS (load + the visible 3-2-1)
var END_GRACE_MS = 1500;       // the rules accept writes until match t = MATCH_SEC + 1.5 s
var LEFT_STALE_MS = 20000;     // no pose in the last 20 s of the match (or at a leave) = left
var READY_SLACK = 0.15;        // s: a claim may arrive this much before readyAt / the pop landing (clock offset error)
var SLACK = 8;                 // px on every reach check: 0.1 px rounding of x/y plus one sim step at the fastest carry (460 px/s / 60); measured honest max excess 0.053 px (300 matches, 136k claims)
var LAG_SLACK = 1;             // s: server time trails the sender's clock by its latency (plus a power use waiting one round trip for its claim's ack), so the cave-in strip is judged at t - LAG_SLACK and magnet/shield windows end LAG_SLACK late. Measured: 0.5 s rejected 29 of 190k honest events, 0.75 s 6, 1 s none
var Q_BURST = 30, Q_EVERY_MS = 200;   // the rules' per-player event cap: the k-th event (by time) needs k <= Q_BURST + (at - t0) / Q_EVERY_MS
var BURST_MAX = 25;            // at most this many accepted claims per player in any 1000 ms (measured honest max: 11)
var KIND_ORDER = { e: 0, o: 1, c: 2 };   // tie order for one player at the same server ms: a power use first (a magnet's first pop or claim is made in the same step as its use)

// the untouched-world caches of generated waves / events, per player count (the resolver asks for many ids of the same wave)
function genCache(world, n) {
  var all = world.__gen || (world.__gen = []);
  return all[n] || (all[n] = { wave: [], ev: [] });
}
// One item by id, as it is at the start (pops not applied): { id, origin, k, type, x, y, value, readyAt, pop, lx, ly, isPower }, or null if the
// id does not exist for this seed and player count. `world` must be an UNTOUCHED genWorld(seed) result (a live match world has popped items moved).
function itemAt(world, id, nPlayers) {
  if (typeof id !== 'number' || id !== Math.floor(id) || id < 0 || id >= 400000 + EVENTS.length) return null;
  var o = originOfId(id), it = null, list, i, g;
  if (o.kind === 'base') {
    it = id < world.items.length ? world.items[id] : null;
    if (!it || it.id !== id) return null;
  } else {
    g = genCache(world, nPlayers);
    if (o.kind === 'wave') {
      if (o.k < 1 || o.k > Math.floor(MATCH_SEC / WAVE_EVERY)) return null;
      list = g.wave[o.k] || (g.wave[o.k] = genWave(world, world.seed, o.k, nPlayers));
    } else {
      if (o.k >= EVENTS.length || EVENTS[o.k].kind !== o.kind) return null;
      list = g.ev[o.k] || (g.ev[o.k] = makeEvent(world, world.seed, o.k, nPlayers).items);
    }
    for (i = 0; i < list.length; i++) if (list[i].id === id) { it = list[i]; break; }
    if (!it) return null;
  }
  return { id: id, origin: o.kind, k: o.k, type: it.type, x: it.x, y: it.y, value: it.value, readyAt: it.readyAt || 0, pop: !!it.pop,
    lx: it.pop ? it.lx : null, ly: it.pop ? it.ly : null, isPower: !it.value && POWERS.indexOf(it.type) >= 0 };
}

function isNum(v) { return typeof v === 'number' && isFinite(v); }
function parseId(key) {   // '0' or a digit string without a leading zero, at most 6 digits; anything else is garbage
  if (typeof key !== 'string' || key.length < 1 || key.length > 6 || (key.length > 1 && key.charCodeAt(0) === 48)) return null;
  var v = 0, i, ch;
  for (i = 0; i < key.length; i++) { ch = key.charCodeAt(i) - 48; if (ch < 0 || ch > 9) return null; v = v * 10 + ch; }
  return v;
}
function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function strCmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }   // code-unit order, never localeCompare

// ── GAME-AGNOSTIC MATCH JUDGE (no Dig constants or rules below this line until resolveMatch) ────────────────────────────────
// Reusable by any multiplayer game that stores a write-once event log keyed by server time: total order, earliest valid claim
// wins, left / stale rule, stayers-first ranking, a tie at the top = every tied player wins. The game supplies the validator.
function leaveAtOf(Lv, uid) { var r = own(Lv, uid) ? Lv[uid] : null; return r && isNum(r.at) ? r.at : null; }
// one total order for the event log: (at, uid by code unit, kindOrder, id)
function orderEvents(events, kindOrder) {
  return events.sort(function (a, b) { return a.at - b.at || strCmp(a.uid, b.uid) || kindOrder[a.kind] - kindOrder[b.kind] || a.id - b.id; });
}
// Walk the ordered events. Per player: the rules' event-counter cap (the k-th event needs k <= qBurst + (at - t0) / qEveryMs) and nothing
// after its leave record. Then validate(ev, pl, winner) returns a reject reason or null; an accepted event of kind opts.claimKind takes
// its id (winner[id] = uid, so the earliest valid claim wins) and onWin(ev, pl) books it. rej(kind, id, uid, reason) records rejects.
function judgeEvents(events, P, opts, validate, onWin, rej) {
  var winner = {}, i, ev, pl, la, why;
  for (i = 0; i < events.length; i++) {
    ev = events[i]; pl = P[ev.uid]; la = leaveAtOf(opts.leaves, ev.uid);
    pl.nEv = (pl.nEv || 0) + 1;
    if (pl.nEv > opts.qBurst + (ev.at - opts.t0) / opts.qEveryMs) { rej(ev.kind, ev.id, ev.uid, 'q-cap'); continue; }
    if (la !== null && ev.at > la) { rej(ev.kind, ev.id, ev.uid, 'after-leave'); continue; }
    why = validate(ev, pl, winner);
    if (why) { rej(ev.kind, ev.id, ev.uid, why); continue; }
    if (ev.kind === opts.claimKind) { winner[ev.id] = ev.uid; onWin(ev, pl); }
  }
  return winner;
}
// Standings from per-player { idx, score, lastWinAt } (P, in order), the leave records (Lv: uid -> {at}), the last pose times (Pz: uid -> {at})
// and hash flags (bad: uid -> true). See resolveMatch for the exact left / alone / ranking / winner rules.
function matchStandings(order, P, opts) {
  var Lv = opts.leaves || {}, Pz = opts.poses || {}, bad = opts.hashMismatch || {}, t0 = opts.t0, endAt = opts.endAt, stale = opts.staleMs;
  var rows = order.map(function (uid) {
    var pl = P[uid], la = leaveAtOf(Lv, uid), pa = own(Pz, uid) && Pz[uid] && isNum(Pz[uid].at) ? Pz[uid].at : null;
    var explicit = la !== null && la < endAt, isStale = pa === null || pa < endAt - stale;
    return { uid: uid, idx: pl.idx, score: pl.score, lastWinAt: pl.lastWinAt, left: explicit || isStale, leftAt: explicit ? la : isStale ? (pa === null ? t0 : pa) : null,
      wonAlone: false, hashMismatch: !!(own(bad, uid) && bad[uid]), rank: 0, _la: explicit ? la : null, _pa: pa };
  });
  rows.forEach(function (r) {
    if (r._la === null) return;
    r.wonAlone = rows.every(function (q) {
      if (q === r) return true;
      if (q._la !== null && q._la < r._la) return true;                               // left before
      var seen = q._pa === null ? t0 : q._pa;
      return seen <= r._la - stale;                                                   // stale at that moment (a later pose means it was back)
    });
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
    delete r._la; delete r._pa;
  });
  return { ranking: rows, winners: winners };
}
function sortRejected(rejected) {
  return rejected.sort(function (a, b) { return strCmp(a.kind, b.kind) || (typeof a.id === 'number' ? (typeof b.id === 'number' ? a.id - b.id : -1) : typeof b.id === 'number' ? 1 : strCmp(a.id, b.id)) || strCmp(a.uid, b.uid) || strCmp(a.reason, b.reason); });
}
// ── end of the game-agnostic part ──────────────────────────────────────────────────────────────────────────────────────

// DIG: the authoritative match result. input = { seed, n, t0, leadMs, matchSec?, players:[{uid, idx}], c, o, e, l, p, endAt?, hashMismatch? }
//   c, o, e, l exactly as stored under rooms/$code/dig (c/<id>/<uid>, o/<id>/<uid>, e/<uid>/<src>, l/<uid>); p = {<uid>: {at}} (the last pose's server time);
//   endAt = server time of the match end (default t0 + leadMs + matchSec * 1000); hashMismatch = {<uid>: true} for players whose world hash differs.
// Returns { ranking:[{uid, idx, score, lastWinAt, left, leftAt, wonAlone, hashMismatch, rank}], winners:[uid], claims:{<id>: uid}, rejected:[{kind, id, uid, reason}] }.
// Claim model: every event is judged in one total order (at, uid, kind, id); for each id the EARLIEST VALID claim wins.
// Left: an explicit leave record before endAt, or no pose in the last LEFT_STALE_MS of the match. wonAlone: an explicit leave (before endAt) at a moment when
// every other player had already left explicitly (strictly earlier) or had no pose in the LEFT_STALE_MS before it; the client's `won` flag is never read.
// Ranking: stayers by score desc, lastWinAt asc (no win last), uid; then leavers (alone-winners first) by the same keys; then hash-mismatch players.
// Winners: every stayer tied on the top stayer score if it is > 0, plus every alone-winner; never a hash-mismatch player. Players with equal
// (group, wonAlone, score) share a rank. Leavers who tie never win unless they left alone (two alone-leaves cannot both happen: each needs the other gone first).
function resolveMatch(input) {
  var seed = input.seed, n = input.n, t0 = input.t0, lead = isNum(input.leadMs) ? input.leadMs : LEAD_MS;
  var matchSec = isNum(input.matchSec) ? input.matchSec : MATCH_SEC;
  var endAt = isNum(input.endAt) ? input.endAt : t0 + lead + matchSec * 1000;
  var C = input.c || {}, O = input.o || {}, E = input.e || {}, Lv = input.l || {}, Pz = input.p || {}, bad = input.hashMismatch || {};
  var world = genWorld(seed), P = {}, order = [], rejected = [], events = [], i, j, k, u, id, rec, key, list, ev;
  (input.players || []).forEach(function (pl) {
    if (!pl || typeof pl.uid !== 'string' || own(P, pl.uid)) return;
    P[pl.uid] = { uid: pl.uid, idx: pl.idx, score: 0, held: null, magnetUntil: -1e9, shieldUntil: -1e9, lastWinAt: null, recent: [] };
    order.push(pl.uid);
  });
  function rej(kind, id, uid, reason) { rejected.push({ kind: kind, id: id, uid: uid, reason: reason }); }
  function collect(kind, idKey, uid, r) {
    var idn = parseId(idKey);
    if (idn === null) return rej(kind, idKey, uid, 'bad-id');
    if (!own(P, uid)) return rej(kind, idn, uid, 'not-player');
    if (!r || typeof r !== 'object' || !isNum(r.at) || !isNum(r.x) || !isNum(r.y) || (kind === 'e' && typeof r.k !== 'string')) return rej(kind, idn, uid, 'malformed');
    events.push({ kind: kind, id: idn, uid: uid, at: r.at, x: r.x, y: r.y, k: r.k });
  }
  for (key in C) if (own(C, key) && C[key] && typeof C[key] === 'object') for (u in C[key]) if (own(C[key], u)) collect('c', key, u, C[key][u]);
  for (key in O) if (own(O, key) && O[key] && typeof O[key] === 'object') for (u in O[key]) if (own(O[key], u)) collect('o', key, u, O[key][u]);
  for (u in E) if (own(E, u) && E[u] && typeof E[u] === 'object') for (key in E[u]) if (own(E[u], key)) collect('e', key, u, E[u][key]);
  orderEvents(events, KIND_ORDER);

  // the Dig validator: everything Dig-specific about one event (items, reach, cave-in strip, magnet / shield windows, pops, one power slot)
  var popLand = {}, popPos = {}, cache = {};
  function item(id) { return own(cache, id) ? cache[id] : (cache[id] = itemAt(world, id, n)); }
  function validate(ev, pl, winner) {
    var t = (ev.at - t0 - lead) / 1000;
    if (t < 0 || t > matchSec + END_GRACE_MS / 1000) return 'time';
    var it = item(ev.id);
    if (!it) return 'no-item';
    var pos = own(popPos, ev.id) ? popPos[ev.id] : it, dx = ev.x - pos.x, dy = ev.y - pos.y, d = hyp(dx, dy);
    var strip = pos.y < ceilY(t - LAG_SLACK) + R_BODY + STRIP_BAND && !(t < pl.shieldUntil + LAG_SLACK);
    var magnet = t < pl.magnetUntil + LAG_SLACK && it.value > 0 && it.type !== 'jackpot';
    var reach = R_PICK + (it.type === 'big' ? 4 : it.type === 'jackpot' ? JACKPOT_PICK : 0);
    if (magnet) reach = MAGNET_R;
    if (ev.kind === 'o') {
      if (!it.pop) return 'not-pop';
      if (own(popLand, ev.id) || own(winner, ev.id)) return 'already-popped';
      if (d > reach + SLACK) return 'reach';
      if (strip) return 'strip';
      popLand[ev.id] = t + POP_SEC; popPos[ev.id] = { x: it.lx, y: it.ly };
      return null;
    }
    if (ev.kind === 'c') {
      if (own(winner, ev.id)) return 'taken';
      if (t < it.readyAt - READY_SLACK) return 'early';
      if (it.pop && (!own(popLand, ev.id) || t < popLand[ev.id] - READY_SLACK)) return 'pop-not-landed';
      if (strip) return 'strip';
      if (d > reach + SLACK) return 'reach';
      // at most BURST_MAX accepted claims in any 1000 ms
      var list = pl.recent; while (list.length && list[0] <= ev.at - 1000) list.shift();
      if (list.length >= BURST_MAX) return 'burst';
      list.push(ev.at);
      return null;
    }
    if (pl.held !== ev.id || ev.k !== it.type) return 'not-held';
    pl.held = null;
    if (ev.k === 'magnet') pl.magnetUntil = t + MAGNET_SEC;
    else if (ev.k === 'shield') pl.shieldUntil = t + SHIELD_SEC;
    return null;
  }
  function onWin(ev, pl) {
    var it = item(ev.id);
    pl.score += it.value;
    if (it.value > 0) pl.lastWinAt = ev.at;
    if (it.isPower) pl.held = ev.id;
  }
  var winner = judgeEvents(events, P, { t0: t0, leaves: Lv, qBurst: Q_BURST, qEveryMs: Q_EVERY_MS, claimKind: 'c' }, validate, onWin, rej);
  var st = matchStandings(order, P, { t0: t0, endAt: endAt, staleMs: LEFT_STALE_MS, leaves: Lv, poses: Pz, hashMismatch: bad });  var claims = {};
  for (key in winner) if (own(winner, key)) claims[key] = winner[key];
  sortRejected(rejected);
  return { ranking: st.ranking, winners: st.winners, claims: claims, rejected: rejected };
}

var DigCore = {
  LEAD_MS: LEAD_MS, END_GRACE_MS: END_GRACE_MS, LEFT_STALE_MS: LEFT_STALE_MS, READY_SLACK: READY_SLACK, SLACK: SLACK, LAG_SLACK: LAG_SLACK, Q_BURST: Q_BURST, Q_EVERY_MS: Q_EVERY_MS, BURST_MAX: BURST_MAX,
  itemAt: itemAt, resolveMatch: resolveMatch, orderEvents: orderEvents, judgeEvents: judgeEvents, matchStandings: matchStandings,
  CELL: CELL, COLS: COLS, ROWS: ROWS, REF_COLS: REF_COLS, W: W, H: H, EMPTY: EMPTY, DIRT: DIRT, STONE: STONE, ROCK: ROCK, R_BODY: R_BODY, R_DIG: R_DIG, R_PICK: R_PICK, SPEED: SPEED, UP_EASE: UP_EASE, LOOK: LOOK,
  BIOME_ROW: BIOME_ROW, BIOME_HALF: BIOME_HALF, PACK_MULT: PACK_MULT, BOOST_MULT: BOOST_MULT, BOOST_SEC: BOOST_SEC, SHIELD_SEC: SHIELD_SEC,
  MAGNET_R: MAGNET_R, MAGNET_SEC: MAGNET_SEC, MAGNET_GAP: MAGNET_GAP, MAGNET_RUSH_CAP: MAGNET_RUSH_CAP, PULL_SEC: PULL_SEC, EVENTS: EVENTS,
  RUSH_LEAD: RUSH_LEAD, RUSH_TITLE: RUSH_TITLE, RUSH_LIVE: RUSH_LIVE, RUSH_N: RUSH_N, RUSH_BIG: RUSH_BIG, RUSH_R: RUSH_R, RUSH_CR: RUSH_CR, WAVE_N: WAVE_N, BASE_X: BASE_X, BASE_MID: BASE_MID, midBias: midBias, SURGE_BASE: SURGE_BASE, SURGE_RX: SURGE_RX, SURGE_RY: SURGE_RY, SURGE_STAGGER: SURGE_STAGGER,
  JACKPOT_VALUE: JACKPOT_VALUE, JACKPOT_R: JACKPOT_R, JACKPOT_DELAY: JACKPOT_DELAY, JACKPOT_GROW: JACKPOT_GROW, JACKPOT_PICK: JACKPOT_PICK,
  BOMB_R: BOMB_R, BOMB_STUN_R: BOMB_STUN_R, STUN_SEC: STUN_SEC, BOMB_THROW: BOMB_THROW, BOMB_FLIGHT: BOMB_FLIGHT, BOMB_HOP: BOMB_HOP, PUSH_BAND: PUSH_BAND, STRIP_BAND: STRIP_BAND, PUSH_GAIN: PUSH_GAIN,
  POP_CHANCE: POP_CHANCE, POP_SEC: POP_SEC, WAVE_EVERY: WAVE_EVERY, WAVE_SEC: WAVE_SEC, MATCH_SEC: MATCH_SEC, COUNTDOWN_SEC: COUNTDOWN_SEC, STEP: STEP, SPAWN_Y: SPAWN_Y, POWERS: POWERS, ZONE_H: ZONE_H,
  ceilSpeed: ceilSpeed, ceilY: ceilY, floorY: floorY, clamp: clamp, hyp: hyp, dsin: dsin, dcos: dcos, rng32: rng32, bombThrow: bombThrow, face: face, carveCells: carveCells, freeCell: freeCell,
  genWorld: genWorld, genWave: genWave, nearbyWaves: nearbyWaves, goldRush: goldRush, powerSurge: powerSurge, jackpot: jackpot, makeEvent: makeEvent,
  originOfId: originOfId, readyAtOfId: readyAtOfId, worldHash: worldHash, eventHash: eventHash, matchHash: matchHash
};
if (typeof module !== 'undefined' && module.exports) module.exports = DigCore;
root.DigCore = DigCore;
})(typeof window !== 'undefined' ? window : globalThis);
