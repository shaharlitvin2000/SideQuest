/* Hoops (room game `bball`): the game client. window.Bball. Needs games/bball-core.js (window.BballCore) loaded first.
 *
 * PHASE 2: offline single-device prototype. Everything is split so phase 5 can put the network layer under the same module:
 *   createSim      owns a BballCore world, advances it by REAL elapsed time at fixed 8 ms ticks (accumulator, capped catch-up),
 *                  takes launch records {k,x,y,at} through BballCore.acceptInputs (the same path the networked game will use),
 *                  and supports late inputs: snapshot every 25 ticks + rollback + replay (addInput with k < current tick).
 *   createBots     scripted players, deterministic from the seed; they only ever call sim.fire() like a human does.
 *   createInput    pointer events (touch + mouse): press anywhere, pull, release; quantizes the pull to the core's integers.
 *   createRenderer canvas: pre-rendered static map art + dynamic layer, interpolated between ticks; draws any world state.
 *   createFx / createHud  effects (each one tied to a world.log event) and the DOM HUD.
 *
 * PHASE 3: online mode (opts.online, see games/bball-net.js): the sim follows the server clock, my launches are predicted locally and sent,
 *   every player's stored launches come back through the listener and are applied with rollback; a refused launch of mine is taken back.
 * API: Bball.mount(containerEl, {offline:true, seed, t0, n, map, mySeat, bots, names, onEnd, onRestart}) -> handle
 *      Bball.mount(containerEl, {online: {net, clock, myUid, players: [{uid, idx, name}], roomCode?, finish?}, seed, t0, n, onEnd, onOfficial?, onOfficialFail?, strings?}) -> handle
 *        (strings: any subset of STRINGS, laid over the English defaults for this mount only; online, the end screen has no Play again / map buttons and no hash line)
 *        (cfg from bball/cfg; online.finish = firebase.functions().httpsCallable('finishBballGame'): after the end the official bballResult is
 *        fetched through BballNet.requestFinish and replaces the local result; onOfficialFail(code) when the server cannot give one)
 *        handle: {unmount, sim, debug, seed, map, mapName, fire(x, y)}   (debug: a live object, see updateDebug)
 *      Bball.runFast(opts) -> headless whole match (parity check)     Bball.seedForMap(seed, t0, map) -> seed that lands on that map
 * No sound of any kind. English strings live in STRINGS (i18n comes in phase 6).
 */
(function (root) {
'use strict';
var C = root.BballCore;
if (!C) throw new Error('bball.js: load games/bball-core.js first');

var STRINGS = {
  you: 'You', bots: ['Bot A', 'Bot B', 'Bot C', 'Bot D'], maps: ['Islands', 'Balloons', 'Towers'],
  hint: 'Pull back, release to shoot', go: 'GO!', gold: 'GOLD HOOP!', close: 'Close!', fromBelow: 'From below: no points', notReady: 'Not live yet', final10: 'Final 10 seconds', buzzer: 'Buzzer!',
  results: 'Final result', winner: 'Winner', shared: 'Shared win', noWinner: 'No baskets', playAgain: 'Play again', pickMap: 'Next map',
  hashOk: 'verified', hashBad: 'HASH MISMATCH',
  checking: 'Checking the result…', official: 'Official result', unofficial: 'Not confirmed by the server: this result is unofficial'
};

var STEP = C.STEP_MS, WINDUP = C.WINDUP_TICKS, MIN_GAP = C.MIN_GAP_TICKS, END = C.END_TICK, MATCH = C.MATCH_TICKS, LEAD = C.LEAD_MS;
var W = C.W, H = C.H, MAXP = C.MAXP, LAUNCH_Y = C.LAUNCH_Y, BALL_R = C.BALL_R, TIERS = C.TIERS;
var SNAP_EVERY = 25, SNAP_KEEP = 300, MAX_DT = 16 * STEP;        // catch-up cap: at most 16 ticks per frame
// another player's launch often reaches this phone after its tick (network): the sim takes it in by rollback, so the ball EXISTS already mid-air.
// Display only: such a ball is drawn LAG_MIN+ ticks behind, from the cup along its real path (sim.hist), and catches up at 1 + LAG_CATCH speed.
var HIST_N = 512, LAG_MIN = 4, LAG_MAX = 150, LAG_CATCH = 0.6;
var DEFAULT_T0 = 1700000000000;                                   // offline: a fixed virtual server start, so the seed alone fixes the match
var DEAD_PX = 15, PULL_FRAC = 0.25, PARTICLES = 220;           // full power = 25% of the width of the fitted world
var CEIL_H = 46, BOTTOM_PAD = 0.12, EDGE_PX = 24, MIN_EFF = 0.5;            // 12% of the height stays free under the launchers; 24 px kept clear of the gesture bar; a full pull is never shorter than 50% of the normal one
var PI = Math.PI, TAU = Math.PI * 2;

var SEAT_COL = ['#FF4F6D', '#19B5FE', '#A6E22E', '#B388FF'];
var HOOP_COL = ['#F4F7FB', '#FF9F1C', '#00E0BD', '#E040FB'];      // T1 white (big, static), T2 orange, T3 teal drone, T4 magenta drone; gold is kept for the golden hoop
var NET_WHITE = 'rgba(255,255,255,.92)', NET_GOLD = 'rgba(255,236,150,.95)', NO_COL = '#FF5A5A';   // NO_COL: "this does not count" cues
var GOLD_COL = '#FFD60A', FADE_S = 0.25, IMPACT_MIN = 1.4;      // a ball that ended fades out over 0.25 s; a velocity change above 1.4 units/tick is a hit
var TIER_LABEL = TIERS.map(function (T) { return '+' + T.pts; });
var PAL = [
  { top: '#2B7FD8', mid: '#6DB4F0', bot: '#CFEBFF', far: 'rgba(255,255,255,.42)', far2: '#8CCB7A', near: '#5FAE5A', rock: '#7A5C42', rockEdge: '#63C04D', bank: '#1F4A78', bankEdge: '#A9D9FF', ceil: '#FFFFFF', ceilShade: 'rgba(90,140,200,.55)' },
  { top: '#3A2A78', mid: '#B0527F', bot: '#FFB57C', far: 'rgba(255,225,200,.28)', far2: '#7A4A7E', near: '#55305E', rock: '#4B3466', rockEdge: '#FFD08A', bank: '#2A1C52', bankEdge: '#FFB8CA', ceil: '#FFE6DA', ceilShade: 'rgba(170,90,130,.55)' },
  { top: '#0B1838', mid: '#1E4D78', bot: '#5E9CC6', far: 'rgba(190,220,255,.12)', far2: '#173456', near: '#0E2440', rock: '#3A4C60', rockEdge: '#A3CBEA', bank: '#0A1429', bankEdge: '#6FAADA', ceil: '#A9C4E4', ceilShade: 'rgba(40,80,130,.6)' }
];
var BALLOON_COL = ['#FF5C5C', '#FFC93C', '#4DD0E1'];

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function nowMs() { return (root.performance && performance.now) ? performance.now() : Date.now(); }
function clampN(n) { n = Math.floor(+n); return n >= 2 && n <= 4 ? n : 4; }
function seedForMap(seed, t0, map) {
  if (map === null || map === undefined || map === '') return seed;
  for (var i = 0; i < 1000; i++) if (C.mapOf(seed + i) === map) return seed + i;
  return seed;
}
// the pull (pixels from the press point) -> the core's integer quarter-unit vector; null = cancelled (dead zone)
function quantizePull(dx, dy, maxPx) {
  if (dy < 0) dy = 0;                                   // y >= 0 is required: an upward drag becomes a flat shot
  if (Math.sqrt(dx * dx + dy * dy) < DEAD_PX) return null;
  var f = MAXP / maxPx, x = dx * f, y = dy * f, l = Math.sqrt(x * x + y * y);
  if (l > MAXP) { x *= MAXP / l; y *= MAXP / l; }
  x = Math.round(x); y = Math.round(y);
  while (x * x + y * y > MAXP * MAXP) { if (Math.abs(x) > y) x += x > 0 ? -1 : 1; else y--; }
  return { x: x, y: y };
}

// ── Sim: the world, the clock, the input path, rollback ─────────────────────────────────────────────────────────────
// cfg.players [{uid, idx}] (online: the cfg seats; offline: p0..p{n-1}); cfg.clock() -> server ms (online: the sim follows it instead of frame time)
function createSim(cfg) {
  var n = cfg.n, t0 = cfg.t0, players = cfg.players || [], i;
  if (!cfg.players) for (i = 0; i < n; i++) players.push({ uid: 'p' + i, idx: i });
  var world = C.createWorld({ seed: cfg.seed, t0: t0, n: n, players: players });
  world.log = [];
  var sim = { world: world, n: n, t0: t0, seed: cfg.seed, players: players, rec: {}, l: {}, nextS: [], lastK: [], accN: [], rejN: [], accepted: [], rejected: [],
    clockMs: -LEAD, base: t0 + LEAD, snaps: [], onTick: null, ptr: 0, rollbacks: 0, clock: cfg.clock || null, seatUid: [], uidSeat: {},
    hist: new Float64Array(HIST_N * 4 * 4) };   // per tick and seat: x, y, on, born after that tick (rewritten by a rollback's replay); display only
  for (i = 0; i < n; i++) { sim.nextS.push(0); sim.lastK.push(-1e9); sim.accN.push(0); sim.rejN.push(0); sim.seatUid.push(null); }
  world.players.forEach(function (p) { sim.seatUid[p.idx] = p.uid; sim.uidSeat[p.uid] = p.idx; });

  function stepOnce(hook) {
    var t = world.st.tick;
    if (t % SNAP_EVERY === 0) { var ix = t / SNAP_EVERY; sim.snaps[ix] = C.snapshot(world); if (ix >= SNAP_KEEP) sim.snaps[ix - SNAP_KEEP] = undefined; }
    if (hook && sim.onTick) sim.onTick(t);
    C.step(world);
    var hb = (world.st.tick % HIST_N) * 16, j, bb;
    for (j = 0; j < n; j++) { bb = world.st.balls[j]; sim.hist[hb + j * 4] = bb.x; sim.hist[hb + j * 4 + 1] = bb.y; sim.hist[hb + j * 4 + 2] = bb.on ? 1 : 0; sim.hist[hb + j * 4 + 3] = bb.born; }
    if (hook && sim.afterStep) sim.afterStep(world);
  }
  // advance by real elapsed milliseconds (the caller passes the frame delta); the cap stops a spiral after a stall
  sim.advance = function (dtMs) {
    var dt = dtMs > MAX_DT ? MAX_DT : dtMs < 0 ? 0 : dtMs, guard = 0;
    if (sim.clock) { var c = sim.clock() - sim.base; if (c > sim.clockMs) sim.clockMs = c; }   // online: server time; never runs backwards
    else sim.clockMs += dt;
    while (guard++ < 64 && world.st.tick <= END && world.st.tick * STEP <= sim.clockMs) stepOnce(true);
  };
  sim.runToEnd = function () { if (sim.clockMs < 0) sim.clockMs = 0; while (world.st.tick <= END) stepOnce(true); };
  sim.done = function () { return world.st.tick > END; };
  // where seat's ball `born` was at (fractional) tick td: the cup before it left, null once it ended (or td is out of the history)
  sim.ballAtTick = function (seat, td, born, out) {
    var cur = world.st.tick, k0 = Math.floor(td), f = td - k0, sx = world.seatX[seat], x0, y0, x1, y1, o;
    if (td <= born + 1) { x0 = sx; y0 = LAUNCH_Y; } else { if (k0 > cur || k0 < cur - HIST_N + 2) return null; o = (k0 % HIST_N) * 16 + seat * 4; if (!sim.hist[o + 2] || sim.hist[o + 3] !== born) return null; x0 = sim.hist[o]; y0 = sim.hist[o + 1]; }
    if (k0 + 1 > cur) { out.x = x0; out.y = y0; return out; }
    if (k0 + 1 <= born) { x1 = sx; y1 = LAUNCH_Y; } else { o = ((k0 + 1) % HIST_N) * 16 + seat * 4; if (!sim.hist[o + 2] || sim.hist[o + 3] !== born) return null; x1 = sim.hist[o]; y1 = sim.hist[o + 1]; }
    out.x = x0 + (x1 - x0) * f; out.y = y0 + (y1 - y0) * f; return out;
  };
  sim.alpha = function () { var a = (sim.clockMs - (world.st.tick - 1) * STEP) / STEP; return a < 0 ? 0 : a > 1 ? 1 : a; };

  // late-input rollback: restore the newest snapshot at or before k, drop the log past it, replay to where we were
  function rollbackTo(k) {
    var target = world.st.tick, ix = Math.floor(k / SNAP_EVERY), L = world.log, cut;
    while (ix >= 0 && !sim.snaps[ix]) ix--;
    if (ix < 0) return false;
    C.restore(world, sim.snaps[ix]);
    if (L) { cut = L.length; while (cut > 0 && L[cut - 1].t >= ix * SNAP_EVERY) cut--; L.length = cut; }
    while (world.st.tick < target) stepOnce(false);
    sim.rollbacks++; sim.ptr = 0;
    return true;
  }
  // Re-run the acceptance over every record (sim.rec, sim.l) and hand the result to the world. If the accepted list changed at a tick
  // the world has already simulated, roll back to the earliest changed launch and replay (late remote input, or my own refused one).
  function keyOf(a) { return a.uid + '|' + a.s + '|' + a.k + '|' + a.x + '|' + a.y; }
  function refresh() {
    var res = C.acceptInputs({ t0: t0, n: n, players: players, in: sim.rec, l: sim.l }), j, r, seen = {}, minK = Infinity;
    for (j = 0; j < sim.accepted.length; j++) seen[keyOf(sim.accepted[j])] = sim.accepted[j].k;
    for (j = 0; j < res.accepted.length; j++) { var kk = keyOf(res.accepted[j]); if (seen[kk] !== undefined) delete seen[kk]; else if (res.accepted[j].k < minK) minK = res.accepted[j].k; }
    for (r in seen) if (seen[r] < minK) minK = seen[r];   // dropped since the last refresh
    sim.accepted = res.accepted; sim.rejected = res.rejected;
    for (j = 0; j < n; j++) { sim.accN[j] = 0; sim.rejN[j] = 0; sim.lastK[j] = -1e9; }
    for (j = 0; j < res.accepted.length; j++) { r = res.accepted[j]; sim.accN[r.seat]++; if (r.k > sim.lastK[r.seat]) sim.lastK[r.seat] = r.k; }
    for (j = 0; j < res.rejected.length; j++) { r = sim.uidSeat[res.rejected[j].uid]; if (r !== undefined) sim.rejN[r]++; }
    C.setInputs(world, res.accepted); sim.ptr = 0;
    if (minK < world.st.tick) rollbackTo(minK);
    return res;
  }
  // put / replace one launch record {k, x, y, at} of `uid` under sequence number s (a remote input, the server's copy of mine, or my prediction)
  sim.putRecord = function (uid, s, r) {
    (sim.rec[uid] = sim.rec[uid] || {})['' + s] = { k: r.k, x: r.x, y: r.y, at: r.at };
    var seat = sim.uidSeat[uid]; if (seat !== undefined && s >= sim.nextS[seat]) sim.nextS[seat] = s + 1;
    return refresh();
  };
  sim.dropRecord = function (uid, s) { if (!sim.rec[uid] || !sim.rec[uid]['' + s]) return; delete sim.rec[uid]['' + s]; refresh(); };
  sim.setLeave = function (uid, at) { sim.l[uid] = { at: at }; refresh(); };
  // one launch record through the real acceptance path; returns {ok, reason, s}
  sim.addInput = function (seat, k, x, y) {
    var uid = sim.seatUid[seat], s = sim.nextS[seat], at = sim.clock ? sim.clock() : sim.base + world.st.tick * STEP;   // `at` = (an estimate of) the server time of the write
    var res = sim.putRecord(uid, s, { k: k, x: x, y: y, at: at }), ok = false, j, r, reason = 'rejected';
    for (j = 0; j < res.accepted.length; j++) if (res.accepted[j].uid === uid && res.accepted[j].s === s) ok = true;
    for (j = 0; j < res.rejected.length; j++) { r = res.rejected[j]; if (r.uid === uid && r.id === s) reason = r.reason; }
    return { ok: ok, reason: ok ? '' : reason, s: s };
  };
  // the launch tick a press now gets: windup ahead of the simulated tick, or of the server clock if the sim is lagging behind it
  function fireK() { var t = world.st.tick, c = sim.clock ? Math.ceil(sim.clockMs / STEP) : t; return (c > t ? c : t) + WINDUP; }
  sim.canFire = function (seat) {
    var t = fireK();
    return sim.clockMs >= 0 && !sim.done() && t <= MATCH && t >= sim.lastK[seat] + MIN_GAP;
  };
  // fire at the current tick + windup: the launch goes through acceptInputs/setInputs exactly like a networked one; online, sim.onLaunch sends it
  sim.fire = function (seat, x, y) {
    if (!sim.canFire(seat)) return { ok: false, reason: 'not-ready' };
    var k = fireK(), r = sim.addInput(seat, k, x, y);
    if (sim.onLaunch && (!r.ok || sim.onLaunch(r.s, k, x, y) === false)) { sim.dropRecord(sim.seatUid[seat], r.s); return { ok: false, reason: r.ok ? 'not-sent' : r.reason }; }   // online: only sent launches stay
    return r;
  };
  sim.progress = function (seat) { var p = (world.st.tick + WINDUP - sim.lastK[seat]) / MIN_GAP; return p < 0 ? 0 : p > 1 ? 1 : p; };
  // this seat's queued launch record {k, x, y, ...} (windup in progress), or null; allocation free
  sim.pendingRec = function (seat) {
    var L = world.inputs, t = world.st.tick, i = sim.ptr;
    while (i < L.length && L[i].k < t) i++;
    sim.ptr = i;
    for (; i < L.length && L[i].k <= t + WINDUP; i++) if (L[i].seat === seat) return L[i];
    return null;
  };
  return sim;
}

// ── Bots: deterministic from the seed, only ever call sim.fire ─────────────────────────────────────────────────────
function createBots(sim, seats, seed) {
  var bots = [], tmp = { x: 0, y: 0 }, MAGS = [0.55, 0.7, 0.85, 1.0], ANGS = [], a;
  for (a = -52; a <= 52; a += 4) ANGS.push(a * PI / 180);
  seats.forEach(function (seat) {
    var rnd = C.rng32(C.mix32(seed | 0, 0xB07 + seat));
    bots.push({ seat: seat, rnd: rnd, next: 20 + Math.floor(rnd() * 100) });
  });
  function aim(b, t) {
    var w = sim.world, st = w.st, map = w.map, sx = w.seatX[b.seat], k = t + WINDUP, live = [], s, i, j, h;
    for (s = 0; s < 4; s++) { h = st.hoops[s]; if (h.appear + C.GHOST_TICKS <= k + 40) { C.hoopPos(map, s, h, k + 60, tmp); live.push({ s: s, d: Math.abs(tmp.x - sx) }); } }
    live.sort(function (p, q) { return p.d - q.d; });
    if (!live.length) return;
    var best = null, bestCost = 1e9;
    for (var li = 0; li < live.length && li < 2; li++) {
      var slot = live[li].s, hp = st.hoops[slot], half = TIERS[hp.tier].half, anc = (slot < 2 ? map.home[slot & 1] : map.sky[slot & 1])[hp.anc];
      for (i = 0; i < MAGS.length; i++) for (j = 0; j < ANGS.length; j++) {
        var px = Math.round(-C.dsin(ANGS[j]) * MAGS[i] * MAXP), py = Math.round(C.dcos(ANGS[j]) * MAGS[i] * MAXP);
        var P = C.previewPath(w.mapIdx, sx, LAUNCH_Y, px, py, 300).pts, cost = 1e9, q, yy, py0;
        for (q = 1; q * 2 + 1 < P.length; q++) {
          yy = P[q * 2 + 1]; py0 = P[q * 2 - 1];
          if (yy <= py0 || Math.abs(yy - anc.y) > 80) continue;             // only a falling ball near the hoop's height band
          C.hoopPos(map, slot, hp, k + q, tmp);
          if (py0 < tmp.y && yy >= tmp.y) { cost = Math.abs(P[q * 2] - tmp.x) / half; break; }
        }
        if (cost < bestCost) { bestCost = cost; best = { x: px, y: py }; }
      }
    }
    if (!best) return;
    var sigma = 3 + b.rnd() * 7;                                              // aim noise in quarter units: sometimes a basket, often not
    var x = Math.round(best.x + (b.rnd() * 2 - 1) * sigma), y = Math.round(best.y + (b.rnd() * 2 - 1) * sigma);
    if (y < 0) y = 0;
    while (x * x + y * y > MAXP * MAXP) { if (Math.abs(x) > y) x += x > 0 ? -1 : 1; else y--; }
    sim.fire(b.seat, x, y);
  }
  return {
    think: function (t) {
      for (var i = 0; i < bots.length; i++) {
        var b = bots[i];
        if (t >= b.next) { aim(b, t); b.next = t + 150 + Math.floor(b.rnd() * 162); }   // one shot per 1.2 - 2.5 s
      }
    }
  };
}

// ── match configuration / headless run / final verification ─────────────────────────────────────────────────────────
// S = the strings of this mount (STRINGS with opts.strings laid over it); the global STRINGS stays untouched
function resolveCfg(opts, S) {
  opts = opts || {}; S = S || STRINGS;
  if (opts.online) {   // the match cfg as stored in rooms/<code>/bball/cfg; players [{uid, idx, name}]; no bots, no map override
    var O = opts.online, on = { n: clampN(opts.n), t0: opts.t0, seed: opts.seed, mySeat: -1, bots: [], names: [], tags: [], players: [], clock: O.clock, online: true, S: S }, j;
    for (j = 0; j < on.n; j++) { on.names.push('—'); on.tags.push(''); }
    O.players.forEach(function (p) { on.players.push({ uid: p.uid, idx: p.idx }); if (p.idx >= 0 && p.idx < on.n) { on.names[p.idx] = p.uid === O.myUid ? S.you : String(p.name || '').slice(0, 40); on.tags[p.idx] = String(p.name || '').slice(0, 40) || on.names[p.idx]; } if (p.uid === O.myUid) on.mySeat = p.idx; });
    return on;
  }
  var n = clampN(opts.n || 4), t0 = opts.t0 !== undefined ? opts.t0 : DEFAULT_T0, seed = opts.seed !== undefined ? opts.seed : Math.floor(Math.random() * 1000000);
  if (opts.map !== undefined && opts.map !== null) seed = seedForMap(seed, t0, opts.map);
  var mySeat = opts.mySeat !== undefined ? opts.mySeat : 0, botSeats = opts.bots, names = [], i;
  if (!botSeats) { botSeats = []; for (i = 0; i < n; i++) if (i !== mySeat) botSeats.push(i); }
  for (i = 0; i < n; i++) names.push((opts.names && opts.names[i]) || (i === mySeat ? S.you : S.bots[(i - (i > mySeat ? 1 : 0)) % S.bots.length]));
  return { n: n, t0: t0, seed: seed, mySeat: mySeat, bots: botSeats.filter(function (s) { return s < n; }), names: names, S: S };
}
// BballCore.resolveMatch with the recorded inputs; also re-checks that the live world's hash is the resolver's hash
function finishMatch(sim, fh) {
  var res = C.resolveMatch({ seed: sim.seed, t0: sim.t0, n: sim.n, players: sim.players, in: sim.rec, l: sim.l, fh: fh || {} });
  var local = C.stateHash(sim.world);
  var info = { finalHash: local, resolveHash: res.finalHash, ok: local === res.finalHash };
  if (!info.ok) console.warn('[bball] FINAL HASH MISMATCH: live world ' + local + ' vs resolveMatch ' + res.finalHash);
  return { res: res, info: info };
}
function runFast(opts) {
  var cfg = resolveCfg(opts), sim = createSim(cfg), bots = createBots(sim, cfg.bots, cfg.seed), t = nowMs();
  sim.onTick = bots.think;
  sim.runToEnd();
  var f = finishMatch(sim), scores = [], i;
  for (i = 0; i < cfg.n; i++) scores.push(sim.world.st.pl[i].score);
  return { seed: cfg.seed, t0: cfg.t0, n: cfg.n, map: sim.world.mapIdx, mapName: sim.world.map.name, finalHash: f.info.finalHash, resolveHash: f.info.resolveHash, ok: f.info.ok,
    scores: scores, accepted: sim.accepted.length, rejected: sim.rejected.length, ms: Math.round(nowMs() - t), sim: sim, res: f.res };
}

// ── online link: a Sim <-> a BballNet net (games/bball-net.js). DOM-free (mount and the node e2e test both use it). ──
// My launch is predicted locally (sim.fire -> addInput) and sent; the server's copy comes back through the listener (same k/x/y, the
// real `at`), a refused one is taken back with a rollback. Everybody else's stored launches and leave records go into the sim as they arrive.
function attachNet(sim, net, myUid, mySeat) {
  var offs = [], pending = {}, L = { ready: false, fhSeen: {}, pending: pending, rejected: 0 };
  sim.onLaunch = function (s, k, x, y) { pending[s] = 1; return net.launch(s, k, x, y); };
  offs.push(net.on('launch', function (ev) {
    if (ev.uid === myUid) delete pending[ev.s];
    if (sim.uidSeat[ev.uid] !== undefined) sim.putRecord(ev.uid, ev.s, ev);
  }));
  offs.push(net.on('reject', function (ev) {   // refused by the rules (late for its k window, or out of step): take the prediction back
    if (ev.kind === 'launch' && pending[ev.id]) { delete pending[ev.id]; L.rejected++; sim.dropRecord(myUid, ev.id); }
  }));
  offs.push(net.on('leave', function (ev) { if (typeof ev.at === 'number') sim.setLeave(ev.uid, ev.at); }));
  offs.push(net.on('fh', function (ev) { if (typeof ev.h === 'string') L.fhSeen[ev.uid] = ev.h; }));
  L.whenReady = net.lastS().then(function (v) { if (mySeat >= 0 && v + 1 > sim.nextS[mySeat]) sim.nextS[mySeat] = v + 1; L.ready = true; });
  L.detach = function () { offs.forEach(function (f) { f(); }); offs = []; sim.onLaunch = null; };
  return L;
}

// ── Fx: particles, floating texts, hoop pops, camera punch, vignette (spawned from world.log events or renderer-side impact detection) ──
// ── the basket net: a small analytic mesh (5 strands x 3 rows) deformed by damped sines. Visual only: nothing here ever reads back into the sim. ──
var NET_C = 5, NET_R = 3, netPts = new Float32Array((NET_R + 1) * NET_C * 2);
// (x, y) = rim centre. sa/st: swish amplitude and age in seconds (ball through the net: it stretches down and swings back); ja/jt: rim-hit jiggle in px and age (sways sideways);
// it: seconds of the idle breeze (a slow sway that never stops; 0 / undefined = none), ph: its phase per hoop
function netBuild(x, y, half, sa, st, ja, jt, it, ph) {
  var ln = half * 1.15, es = sa > 0.01 ? sa * Math.exp(-st * 2.6) : 0, ej = ja !== 0 ? ja * Math.exp(-jt * 3.4) : 0, r, c, u, os, dx, dy, sc, k = 0, f, hw = half - 2;
  for (r = 0; r <= NET_R; r++) {
    u = r / NET_R; dx = 0; dy = 0; sc = 1;
    if (es > 0.004) { os = Math.sin(st * 13 - u * 1.2) * es; dy = ln * u * 0.95 * os; sc = 1 + 0.6 * u * os; dx = es * 5 * u * Math.sin(st * 8); }
    if (ej > 0.05 || ej < -0.05) dx += ej * u * Math.sin(jt * 22 - u * 1.3);
    if (it) { dx += 1.6 * u * u * Math.sin(it * 1.9 + (ph || 0) - u * 0.8); dy += 0.8 * u * Math.sin(it * 2.6 + (ph || 0)); }
    for (c = 0; c < NET_C; c++) { f = c / (NET_C - 1) * 2 - 1; netPts[k++] = x + f * hw * (1 - 0.45 * u) * sc + dx; netPts[k++] = y + 2 + ln * u + dy; }
  }
}
function netStroke(ctx) {                                                    // one path, one stroke: the strands from the rim down, then the rows
  var c, r;
  ctx.beginPath();
  for (c = 0; c < NET_C; c++) { ctx.moveTo(netPts[c * 2], netPts[c * 2 + 1]); for (r = 1; r <= NET_R; r++) ctx.lineTo(netPts[(r * NET_C + c) * 2], netPts[(r * NET_C + c) * 2 + 1]); }
  for (r = 1; r <= NET_R; r++) { ctx.moveTo(netPts[r * NET_C * 2], netPts[r * NET_C * 2 + 1]); for (c = 1; c < NET_C; c++) ctx.lineTo(netPts[(r * NET_C + c) * 2], netPts[(r * NET_C + c) * 2 + 1]); }
  ctx.stroke();
}

function createFx() {
  var P = [], T = [], HF = [], i, shakeAmp = 0, shakeL = 0, shakeM = 1, freezeL = 0;
  var cam = { z: 0, l: 0, m: 1, x: 200, y: 360 }, vig = { a: 0, l: 0, m: 1, col: '#fff' };
  for (i = 0; i < PARTICLES; i++) P.push({ on: 0, k: 0, x: 0, y: 0, vx: 0, vy: 0, l: 0, m: 1, r: 0, a: 0, col: '#fff' });
  for (i = 0; i < 12; i++) T.push({ on: 0, x: 0, y: 0, l: 0, m: 1, sc: 1, col: '#fff', t1: '', t2: '' });
  for (i = 0; i < 8; i++) HF.push({ on: 0, x: 0, y: 0, half: 0, col: '#fff', l: 0, m: 1 });
  function part(k, x, y, vx, vy, m, r, col) {
    for (var j = 0; j < PARTICLES; j++) if (!P[j].on) { var p = P[j]; p.on = 1; p.k = k; p.x = x; p.y = y; p.vx = vx; p.vy = vy; p.l = m; p.m = m; p.r = r; p.a = Math.random() * TAU; p.col = col; return p; }
    return null;
  }
  var fx = {
    dtEff: 0,
    floater: function (x, y, col, t1, t2, sc) {
      for (var j = 0; j < T.length; j++) if (!T[j].on) { var f = T[j]; f.on = 1; f.x = clamp(x, 40, W - 40); f.y = y; f.l = f.m = sc > 1.2 ? 1.25 : 0.95; f.sc = sc || 1; f.col = col; f.t1 = t1; f.t2 = t2; return; }
    },
    hoopFx: function (x, y, half, col, ms) {
      for (var j = 0; j < HF.length; j++) if (!HF[j].on) { var h = HF[j]; h.on = 1; h.x = x; h.y = y; h.half = half; h.col = col; h.l = h.m = ms; return; }
    },
    confetti: function (x, y, col, nn) {
      var pal = [col, '#FFD60A', '#FFFFFF', '#19B5FE'], j, a, sp;
      for (j = 0; j < nn; j++) { a = Math.random() * TAU; sp = 60 + Math.random() * 200; part(0, x, y, Math.cos(a) * sp, Math.sin(a) * sp - 130, 0.9 + Math.random() * 0.6, 2.5 + Math.random() * 2.5, pal[j & 3]); }
    },
    spark: function (x, y, ang, spread, nn, speed, col) {                      // short streaks thrown along `ang` (radians), +-spread/2
      var j, a, sp;
      for (j = 0; j < nn; j++) { a = ang + (Math.random() - 0.5) * spread; sp = speed * (0.45 + Math.random() * 0.75); part(1, x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.2 + Math.random() * 0.22, 1.6 + Math.random() * 1.4, col); }
    },
    sparkle: function (x, y, col) { part(4, x + (Math.random() - 0.5) * 8, y + (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30, 0.4 + Math.random() * 0.25, 2.2 + Math.random() * 1.6, col); },
    fragments: function (x, y, half, col) {                                    // the hoop bursts apart: rim pieces fly off both ends
      var j, a, sp;
      for (j = 0; j < 10; j++) { a = (j & 1 ? 0 : PI) + (Math.random() - 0.5) * 2.4 - 0.5; sp = 80 + Math.random() * 130; part(5, x + (j & 1 ? half : -half), y, Math.cos(a) * sp, Math.sin(a) * sp - 40, 0.55 + Math.random() * 0.3, 4 + Math.random() * 4, col); }
    },
    ring: function (x, y, col, grow, ms) { part(2, x, y, grow, 0, ms, 4, col); },
    flash: function (x, y, r, ms) { part(3, x, y, 0, 0, ms || 0.14, r || 6, '#FFFFFF'); },
    shake: function (amp) { if (amp >= shakeAmp * (shakeL / shakeM)) { shakeAmp = amp; shakeL = shakeM = 0.3; } },
    punch: function (z, x, y, ms) { cam.z = z; cam.x = x; cam.y = y; cam.l = cam.m = ms; },
    vignette: function (col, a, ms) { vig.col = col; vig.a = a; vig.l = vig.m = ms; },
    hitStop: function (ms) { if (ms > freezeL) freezeL = ms; },
    update: function (dt) {                                                     // seconds; a hit-stop freezes the effect timers (never the sim clock)
      var j, p, d;
      if (freezeL > 0) { freezeL -= dt * 1000; d = 0; } else d = dt;
      fx.dtEff = d;
      for (j = 0; j < PARTICLES; j++) {
        p = P[j]; if (!p.on) continue;
        p.l -= d; if (p.l <= 0) { p.on = 0; continue; }
        switch (p.k) {
          case 0: p.vy += 420 * d; p.x += p.vx * d; p.y += p.vy * d; p.a += d * 9; break;
          case 1: p.vy += 300 * d; p.x += p.vx * d; p.y += p.vy * d; break;
          case 2: p.r += p.vx * d; break;
          case 3: p.r += 90 * d; break;
          case 4: p.x += p.vx * d; p.y += p.vy * d; p.a += d * 5; break;
          default: p.vy += 520 * d; p.x += p.vx * d; p.y += p.vy * d; p.a += d * 11;
        }
      }
      for (j = 0; j < T.length; j++) if (T[j].on) { T[j].l -= d; if (T[j].l <= 0) T[j].on = 0; }
      for (j = 0; j < HF.length; j++) if (HF[j].on) { HF[j].l -= d; if (HF[j].l <= 0) HF[j].on = 0; }
      if (shakeL > 0) shakeL -= d;
      if (cam.l > 0) cam.l -= d;
      if (vig.l > 0) vig.l -= d;
    },
    shakeNow: function (out) {
      if (shakeL <= 0) { out.x = 0; out.y = 0; return; }
      var a = shakeAmp * (shakeL / shakeM);
      out.x = (Math.random() * 2 - 1) * a; out.y = (Math.random() * 2 - 1) * a;
    },
    camNow: function (out) {                                                    // zoom factor (1 = none) toward (x, y), easing out
      if (cam.l <= 0) { out.z = 1; return; }
      var q = cam.l / cam.m; out.z = 1 + cam.z * q * q; out.x = cam.x; out.y = cam.y;
    },
    drawScreen: function (ctx, w, h) {                                          // the scorer's colour washes the screen edges
      if (vig.l <= 0) return;
      var q = vig.l / vig.m, g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.75);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, vig.col);
      ctx.globalAlpha = vig.a * q; ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); ctx.globalAlpha = 1;
    },
    draw: function (ctx) {
      var j, p, q, f, h, sz;
      for (j = 0; j < HF.length; j++) {
        h = HF[j]; if (!h.on) continue;
        q = 1 - h.l / h.m; var ts = q * h.m, rq = ts / 0.55;                    // basket: the rim pops out (grows + fades) while the net swishes
        var a = clamp(1 - rq * 2.4, 0, 1), sc = 1 + rq * 0.8, half = h.half;
        if (a > 0) {
          ctx.globalAlpha = a; ctx.lineCap = 'round';
          ctx.strokeStyle = 'rgba(8,16,40,.9)'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(h.x - half * sc, h.y); ctx.lineTo(h.x + half * sc, h.y); ctx.stroke();
          ctx.strokeStyle = h.col; ctx.lineWidth = 3.5; ctx.stroke();
        }
        ctx.globalAlpha = clamp((1 - q) * 2.2, 0, 1); ctx.strokeStyle = h.col === GOLD_COL ? NET_GOLD : NET_WHITE; ctx.lineWidth = 2.2; ctx.lineCap = 'round';   // the scored net: a big swish that outlives the rim
        netBuild(h.x, h.y, half, 1.3, ts, 0, 0); netStroke(ctx);
      }
      ctx.globalAlpha = 1;
      for (j = 0; j < PARTICLES; j++) {
        p = P[j]; if (!p.on) continue;
        q = p.l / p.m; ctx.globalAlpha = q > 0.5 ? 1 : q * 2;
        switch (p.k) {
          case 0: ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.col; ctx.fillRect(-p.r, -p.r * 0.5, p.r * 2, p.r); ctx.restore(); break;
          case 1: ctx.strokeStyle = p.col; ctx.lineWidth = p.r; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045); ctx.stroke(); break;
          case 2: ctx.strokeStyle = p.col; ctx.lineWidth = 2.5 * (0.4 + q * 0.6); ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.stroke(); break;
          case 3: ctx.fillStyle = p.col; ctx.globalAlpha = q * 0.8; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); break;
          case 4: ctx.strokeStyle = p.col; ctx.lineWidth = 1.5; sz = p.r * (0.5 + q * 0.7); ctx.beginPath(); ctx.moveTo(p.x - sz, p.y); ctx.lineTo(p.x + sz, p.y); ctx.moveTo(p.x, p.y - sz); ctx.lineTo(p.x, p.y + sz); ctx.stroke(); break;
          default: ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.strokeStyle = 'rgba(8,14,32,.9)'; ctx.lineWidth = 4.2; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(-p.r, 0); ctx.lineTo(p.r, 0); ctx.stroke(); ctx.strokeStyle = p.col; ctx.lineWidth = 2.6; ctx.stroke(); ctx.restore();
        }
      }
      ctx.globalAlpha = 1; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.textAlign = 'left';
      for (j = 0; j < T.length; j++) {
        f = T[j]; if (!f.on) continue;
        q = 1 - f.l / f.m; var yy = f.y - q * (f.sc > 1.2 ? 52 : 42), pop = q < 0.12 ? 0.6 + q / 0.12 * 0.5 : q < 0.25 ? 1.1 - (q - 0.12) / 0.13 * 0.1 : 1;
        ctx.globalAlpha = f.l / f.m > 0.3 ? 1 : f.l / f.m / 0.3;
        var s1 = Math.round(22 * f.sc * pop), s2 = Math.round(15 * f.sc * pop), f1 = '900 ' + s1 + 'px system-ui,-apple-system,sans-serif', f2 = '900 ' + s2 + 'px system-ui,-apple-system,sans-serif';
        ctx.font = f1; ctx.lineWidth = 4 + f.sc; ctx.strokeStyle = 'rgba(6,12,28,.88)';
        var w1 = ctx.measureText(f.t1).width, w2 = 0;
        if (f.t2) { ctx.font = f2; w2 = ctx.measureText(f.t2).width + 5; }
        var x0 = f.x - (w1 + w2) / 2;
        ctx.font = f1; ctx.strokeText(f.t1, x0, yy); ctx.fillStyle = f.col; ctx.fillText(f.t1, x0, yy);
        if (f.t2) { ctx.font = f2; ctx.strokeText(f.t2, x0 + w1 + 5, yy + 2); ctx.fillStyle = '#FFE98A'; ctx.fillText(f.t2, x0 + w1 + 5, yy + 2); }
      }
      ctx.globalAlpha = 1; ctx.textAlign = 'center';
    }
  };
  return fx;
}

// ── artist art (Kenney, CC0; see CREDITS.md): hills, clouds, sun/moon, platform textures. Code drawing stays as the fallback ──
var BAF = {"hills2_0":[0,0,480,313],"hills2_1":[482,0,480,313],"hills2_2":[0,315,480,313],"hills4_0":[482,315,480,270],"hills4_1":[0,630,480,270],"hills4_2":[482,630,480,270],"hills3_0":[0,902,480,231],"hills3_1":[482,902,480,231],"hills3_2":[0,1135,480,231],"dirt":[482,1135,128,128],"stone":[612,1135,128,128],"dusk":[742,1135,128,128],"cloud2":[872,1135,140,111],"treePine_0":[0,1368,40,96],"treePine_1":[42,1368,40,96],"treePine_2":[84,1368,40,96],"cloud3":[126,1368,140,90],"cloud7":[268,1368,140,90],"tree_0":[410,1368,40,87],"tree_1":[452,1368,40,87],"tree_2":[494,1368,40,87],"cloud1":[536,1368,140,83],"cloud5":[678,1368,140,83],"sun":[820,1368,80,80],"moon":[902,1368,70,72],"bush1_0":[974,1368,34,17],"bush1_1":[0,1466,34,17],"bush1_2":[36,1466,34,17]};
var BIMG = null, BOK = false;
function bbArtLoad() { if (BIMG || typeof Image === 'undefined' || typeof document === 'undefined') return; BIMG = new Image(); BIMG.onload = function () { BOK = true; }; BIMG.src = '/art/bball.png?v=278'; }
function bbArt() { return BOK ? BIMG : null; }
function bspr(g, n, x, y, w, alpha) { var f = BAF[n]; if (!f) return; var h = w * f[3] / f[2]; if (alpha !== undefined) g.globalAlpha = alpha; g.drawImage(BIMG, f[0], f[1], f[2], f[3], x, y, w, h); g.globalAlpha = 1; }
var BTEX = ['dirt', 'dusk', 'stone'];

// ── Renderer ────────────────────────────────────────────────────────────────────────────────────────────────────────
function createRenderer(canvas) {
  var ceilCv = null, ctx = canvas.getContext('2d', { alpha: false }), R = { fc: 0, vw: 1, vh: 1, dpr: 1, scale: 1, ox: 0, oy: 0, ww: 400, wh: 720 }, stat = [], statKey = '';
  var tmp = { x: 0, y: 0 }, tmp2 = { x: 0, y: 0 }, sh = { x: 0, y: 0 }, TR = 18, tr = new Float32Array(4 * TR * 2), trN = [0, 0, 0, 0], cm = { z: 1, x: 0, y: 0 };

  R.layout = function (vw, vh, dpr) {
    R.vw = vw; R.vh = vh; R.dpr = dpr;
    var pad = Math.round(vh * BOTTOM_PAD), s = Math.min(vw / W, (vh - pad - CEIL_H * 0.6) / H);   // fit the width; pillarbox if too short
    R.scale = s; R.ww = W * s; R.wh = H * s; R.ox = (vw - R.ww) / 2; R.oy = vh - pad - R.wh;   // bottom-aligned above a free strip: launchers sit clear of the gesture bar
    R.pad = pad;
    canvas.width = Math.max(1, Math.round(vw * dpr)); canvas.height = Math.max(1, Math.round(vh * dpr));
    statKey = '';
  };

  // the static map art, once per map and size: sky, far clouds, banks, platforms, balloons, cloud zones, updraft streaks
  function buildStatic(mapIdx) {
    var map = C.MAPS[mapIdx], pal = PAL[mapIdx], pw = Math.max(1, Math.round(R.ww * R.dpr)), ph = Math.max(1, Math.round(R.wh * R.dpr));
    var cv = document.createElement('canvas'); cv.width = pw; cv.height = ph;
    var g = cv.getContext('2d'), k = pw / W, i, j;
    g.scale(k, ph / H);
    // the backdrop is decoration only, so it is free to be lopsided (the play field itself stays mirrored, for fairness):
    // flat sky bands with wobbly edges, a sun or moon off to one side, uneven hills, hand-placed lumpy clouds
    var rnd = C.rng32(4242 + mapIdx), ART = bbArt();
    g.fillStyle = pal.top; g.fillRect(0, 0, W, H);
    function band(y0, amp, col) {                                            // a flat band from a wobbly line down to the bottom
      g.fillStyle = col; g.beginPath(); g.moveTo(0, H); g.lineTo(0, y0 + amp * (rnd() - 0.5));
      for (var x = 0; x <= W + 40; x += 40) g.quadraticCurveTo(x + 20, y0 + amp * (rnd() - 0.5) * 2, x + 40, y0 + amp * (rnd() - 0.5));
      g.lineTo(W, H); g.closePath(); g.fill();
    }
    band(H * 0.34, 14, pal.mid); band(H * 0.62, 10, pal.bot);
    var sx = mapIdx === 1 ? W * 0.3 : W * 0.74 - rnd() * 30, sy = mapIdx === 1 ? H * 0.86 : H * 0.14 + rnd() * 30, sr = mapIdx === 1 ? 64 : 30;   // the sunset sun sits low, behind the hills
    if (ART) {                                                               // artist sky: Kenney sun / moon, stars at night
      if (mapIdx === 2) { g.fillStyle = 'rgba(255,255,255,.75)'; for (i = 0; i < 26; i++) { var st3 = 0.6 + rnd() * 1.6; g.fillRect(C.BANK_X + rnd() * (W - 2 * C.BANK_X), rnd() * H * 0.55, st3, st3); } bspr(g, 'moon', sx - 30, sy - 34, 62); }
      else { g.fillStyle = mapIdx === 1 ? 'rgba(255,230,180,.25)' : 'rgba(255,240,170,.35)'; g.beginPath(); g.arc(sx, sy, sr * 1.45, 0, TAU); g.fill(); bspr(g, 'sun', sx - sr * 1.2, sy - sr * 1.2, sr * 2.4, mapIdx === 1 ? 0.9 : 1); }
    } else if (mapIdx === 2) {                                                      // night: a crescent moon and a few stars, scattered unevenly
      g.fillStyle = 'rgba(255,255,255,.75)';
      for (i = 0; i < 26; i++) { var st2 = 0.6 + rnd() * 1.6; g.fillRect(C.BANK_X + rnd() * (W - 2 * C.BANK_X), rnd() * H * 0.55, st2, st2); }
      g.fillStyle = '#F4F1D8'; g.beginPath(); g.arc(sx, sy, sr, 0, TAU); g.fill();
      g.fillStyle = pal.top; g.beginPath(); g.arc(sx + sr * 0.42, sy - sr * 0.22, sr * 0.86, 0, TAU); g.fill();
    } else {
      g.fillStyle = mapIdx === 1 ? 'rgba(255,214,140,.9)' : '#FFE27A'; g.beginPath(); g.arc(sx, sy, sr, 0, TAU); g.fill();
      g.fillStyle = mapIdx === 1 ? 'rgba(255,230,180,.25)' : 'rgba(255,240,170,.35)'; g.beginPath(); g.arc(sx, sy, sr * 1.45, 0, TAU); g.fill();
    }
    function hills(base, amp, col, step) {                                   // a row of uneven humps along the bottom
      g.fillStyle = col; g.beginPath(); g.moveTo(0, H);
      var x = -10, y = base - rnd() * amp; g.lineTo(x, y);
      while (x < W + 10) { var w2 = step * (0.6 + rnd() * 0.9), y2 = base - rnd() * amp; g.quadraticCurveTo(x + w2 / 2, Math.min(y, y2) - amp * (0.3 + rnd() * 0.5), x + w2, y2); x += w2; y = y2; }
      g.lineTo(W + 10, H); g.closePath(); g.fill();
    }
    if (ART) {                                                               // artist hills (recoloured per map in the atlas) and clouds
      var hx = -rnd() * 80; bspr(g, 'hills3_' + mapIdx, hx, H * 0.80, 480); bspr(g, 'hills4_' + mapIdx, -rnd() * 80, H * 0.865, 480);
      var CL = ['cloud1', 'cloud2', 'cloud3', 'cloud5', 'cloud7'], ca = mapIdx === 0 ? 0.85 : mapIdx === 1 ? 0.45 : 0.18;
      for (i = 0; i < 6; i++) { var cw = 70 + rnd() * 60; bspr(g, CL[Math.floor(rnd() * CL.length)], -20 + rnd() * 380, 60 + rnd() * 500, cw, ca); }
    } else { hills(H * 0.9, 46, pal.far2, 110); hills(H * 0.95, 28, pal.near, 80); }
    for (i = 0; i < (ART ? 0 : 6); i++) {                                                // lumpy flat clouds, no two alike
      var cx = 20 + rnd() * 360, cy = 60 + rnd() * 520, sz = 14 + rnd() * 20, lobes = 3 + Math.floor(rnd() * 3), lx2 = cx;
      g.save(); g.beginPath(); g.rect(0, 0, W, cy + sz * 0.4); g.clip();   // a flat underside
      g.fillStyle = pal.far; g.beginPath();
      for (j = 0; j < lobes; j++) { var lr = sz * (0.7 + rnd() * 0.7); g.moveTo(lx2 + lr, cy - lr * 0.2); g.arc(lx2, cy - lr * 0.2, lr, 0, TAU); if (j < lobes - 1) lx2 += lr * (0.8 + rnd() * 0.4); }
      g.fill(); g.restore();
    }
    for (i = 0; i < map.updrafts.length; i++) {                              // updrafts: a soft column with rising streaks
      var u = map.updrafts[i], uw = u.x1 - u.x0, uh = u.y1 - u.y0;
      var ug = g.createLinearGradient(0, u.y0, 0, u.y1); ug.addColorStop(0, 'rgba(255,255,255,.04)'); ug.addColorStop(1, 'rgba(255,255,255,.2)');
      g.fillStyle = ug; g.fillRect(u.x0, u.y0, uw, uh);
      g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = 2; g.lineCap = 'round'; g.setLineDash([14, 16]);
      for (j = 0; j < 5; j++) { var lx = u.x0 + uw * (0.12 + j * 0.19); g.lineDashOffset = -j * 9; g.beginPath(); g.moveTo(lx, u.y1); g.lineTo(lx, u.y0); g.stroke(); }
      g.setLineDash([]); g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 2.4;
      for (j = 0; j < 2; j++) { var cy2 = u.y0 + 24 + j * 22, mx = u.x0 + uw / 2; g.beginPath(); g.moveTo(mx - 9, cy2 + 8); g.lineTo(mx, cy2); g.lineTo(mx + 9, cy2 + 8); g.stroke(); }
    }
    for (i = 0; i < map.clouds.length; i++) {                                // cloud zones (they slow a ball): a soft white mass
      var c = map.clouds[i];
      g.save(); g.translate(c.x, c.y); g.scale(c.rx, c.ry);
      var cg = g.createRadialGradient(0, 0, 0.1, 0, 0, 1); cg.addColorStop(0, 'rgba(255,255,255,.8)'); cg.addColorStop(0.7, 'rgba(255,255,255,.55)'); cg.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = cg; g.beginPath(); g.arc(0, 0, 1, 0, TAU); g.fill(); g.restore();
    }
    for (i = 0; i < map.polys.length; i++) {                                 // platforms: rock with a bright top edge
      var P = map.polys[i], pts = P.pts;
      g.fillStyle = pal.rock; g.strokeStyle = 'rgba(8,12,24,.7)'; g.lineWidth = 1.5; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (j = 1; j < pts.length; j++) g.lineTo(pts[j][0], pts[j][1]); g.closePath(); g.fill();
      if (ART) {                                                             // artist texture inside the same outline (hit shape unchanged)
        var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (j = 0; j < pts.length; j++) { x0 = Math.min(x0, pts[j][0]); y0 = Math.min(y0, pts[j][1]); x1 = Math.max(x1, pts[j][0]); y1 = Math.max(y1, pts[j][1]); }
        g.save(); g.clip(); var tf = BAF[BTEX[mapIdx]]; for (var ty = y0; ty < y1; ty += 40) for (var tx = x0; tx < x1; tx += 40) g.drawImage(BIMG, tf[0], tf[1], tf[2], tf[3], tx, ty, 40.5, 40.5); g.restore();
      }
      g.stroke();
      g.strokeStyle = pal.rockEdge; g.lineWidth = 3.4; g.lineCap = 'round';
      for (j = 0; j < pts.length; j++) if (P.ny[j] < -0.3) { var b = pts[(j + 1) % pts.length]; g.beginPath(); g.moveTo(pts[j][0], pts[j][1]); g.lineTo(b[0], b[1]); g.stroke(); }
    }
    for (i = 0; i < map.bumpers.length; i++) {                               // bumpers are balloons
      var q = map.bumpers[i], bc = BALLOON_COL[i % BALLOON_COL.length];
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(q.x, q.y + q.r + 4); g.quadraticCurveTo(q.x - 5, q.y + q.r + 12, q.x + 2, q.y + q.r + 20); g.stroke();
      g.fillStyle = bc; g.strokeStyle = 'rgba(8,12,24,.65)'; g.lineWidth = 1.6; g.beginPath(); g.arc(q.x, q.y, q.r, 0, TAU); g.fill(); g.stroke();
      g.beginPath(); g.moveTo(q.x - 3, q.y + q.r + 5); g.lineTo(q.x, q.y + q.r - 0.5); g.lineTo(q.x + 3, q.y + q.r + 5); g.closePath(); g.fill();
      g.fillStyle = 'rgba(255,255,255,.5)'; g.beginPath(); g.ellipse(q.x - q.r * 0.35, q.y - q.r * 0.4, q.r * 0.25, q.r * 0.16, -0.6, 0, TAU); g.fill();
    }
    g.fillStyle = pal.bank;                                                  // side banks
    g.fillRect(0, 0, C.BANK_X, H); g.fillRect(W - C.BANK_X, 0, C.BANK_X, H);
    g.strokeStyle = pal.bankEdge; g.lineWidth = 1.6; g.beginPath(); g.moveTo(C.BANK_X, 0); g.lineTo(C.BANK_X, H); g.moveTo(W - C.BANK_X, 0); g.lineTo(W - C.BANK_X, H); g.stroke();
    return cv;
  }

  // the cloud ceiling: a solid bank whose scalloped underside sits exactly on the core's face (y = CEIL_Y), drawn in the strip above the world
  function buildCeil(mapIdx) {
    var pal = PAL[mapIdx], k = R.scale * R.dpr, cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(W * k)); cv.height = Math.max(1, Math.round(CEIL_H * k));
    var g = cv.getContext('2d'), rnd = C.rng32(777 + mapIdx), x, r;
    g.scale(k, k); g.translate(0, CEIL_H);                                       // y = 0 of the drawing = the ceiling face
    g.fillStyle = pal.ceil; g.fillRect(0, -CEIL_H, W, CEIL_H - 14);
    for (x = -6; x < W + 20; x += 17) {
      r = 10 + rnd() * 7;
      g.fillStyle = pal.ceilShade; g.beginPath(); g.arc(x, -r + 1.6, r, 0, TAU); g.fill();   // a soft shaded rim under each lobe
      g.fillStyle = pal.ceil; g.beginPath(); g.arc(x, -r, r, 0, TAU); g.fill();
    }
    return cv;
  }
  function ballAt(b, a, out) { out.x = b.px + (b.x - b.px) * a; out.y = b.py + (b.y - b.py) * a; }
  function drawBall(x, y, seat, alpha) {
    ctx.globalAlpha = alpha; ctx.fillStyle = SEAT_COL[seat]; ctx.strokeStyle = 'rgba(8,14,32,.9)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, BALL_R, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.beginPath(); ctx.arc(x - 3.6, y - 3.8, 3, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
  }
  function drawBolt(x, y) {                                                  // the one pickup: a lightning bolt in a dark orb with a halo, at the core's real radius
    var sc = C.PICK_R / 18, pulse = 0.5 + 0.5 * Math.sin(R.fc * 0.07);
    ctx.save(); ctx.translate(x, y); ctx.scale(sc, sc);
    ctx.fillStyle = '#5CC8FF'; ctx.globalAlpha = 0.18 + 0.1 * pulse; ctx.beginPath(); ctx.arc(0, 0, 24 + 2 * pulse, 0, TAU); ctx.fill(); ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(8,16,40,.8)'; ctx.strokeStyle = '#5CC8FF'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(0, 0, 18, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#7FD6FF'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.3; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(3, -11); ctx.lineTo(-6, 2); ctx.lineTo(-1, 2); ctx.lineTo(-4, 11); ctx.lineTo(7, -3); ctx.lineTo(1, -3); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  var slotNet = new Float32Array(12), nets = [];
  for (var ni = 0; ni < 4; ni++) nets.push({ sa: 0, st: 0, ja: 0, jt: 0 });
  R.netSwish = function (slot, amp) { var n = nets[slot]; n.sa = amp; n.st = 0; };      // renderer-only impulses (fed from sim events / ball impacts); the sim never sees them
  R.netJig = function (slot, px) { var n = nets[slot]; n.ja = px; n.jt = 0; };
  R.netReset = function (slot) { var n = nets[slot]; n.sa = 0; n.ja = 0; };
  R.netStep = function (dt) { for (var q = 0; q < 4; q++) { var n = nets[q]; n.st += dt; n.jt += dt; if (n.st > 2.2) n.sa = 0; if (n.jt > 2) n.ja = 0; } };
  function drawHoop(slot, h, rt, tickF, G) {
    var T = TIERS[h.tier], half = T.half, a = 1, ghost = false, gs = G.sim.world.st.gold, isGold = gs.slot === slot && gs.c === h.c, col = isGold ? GOLD_COL : HOOP_COL[h.tier];
    C.hoopPos(C.MAPS[R.mapIdx], slot, h, rt, tmp);
    var x = tmp.x, y = tmp.y;
    if (rt < h.appear) { a = 0.3 * clamp(1 - (h.appear - rt) / C.HOOP_GAP, 0, 1); ghost = true; }          // fading in during the 0.6 s gap
    else if (rt < h.appear + C.GHOST_TICKS) { a = 0.5; ghost = true; }                                     // ghost period: no rims, no scoring
    var warn = G.warnSlot === slot && tickF < G.warnAt, pulse = 0.5 + 0.5 * Math.sin(R.fc * 0.16);
    if (a > 0.01) {
      ctx.globalAlpha = a; ctx.lineCap = 'round';
      if (isGold) {                                                          // golden hoop: pulsing halo + a countdown ring for its window
        ctx.fillStyle = 'rgba(255,214,10,' + (0.2 + 0.16 * pulse).toFixed(2) + ')'; ctx.beginPath(); ctx.arc(x, y + 6, half + 18 + 5 * pulse, 0, TAU); ctx.fill();
        var frac = clamp((gs.until - tickF) / C.GOLD_TICKS, 0, 1), rr = half + 11;
        ctx.strokeStyle = 'rgba(8,14,32,.75)'; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(x, y + 4, rr, 0, TAU); ctx.stroke();
        ctx.globalAlpha = a * (frac < 0.17 ? 0.45 + 0.55 * pulse : 1); ctx.strokeStyle = GOLD_COL; ctx.lineWidth = 3.4; ctx.beginPath(); ctx.arc(x, y + 4, rr, -PI / 2, -PI / 2 + TAU * frac); ctx.stroke(); ctx.globalAlpha = a;
      } else if (h.tier === 3 && !ghost) { ctx.fillStyle = 'rgba(224,64,251,.16)'; ctx.beginPath(); ctx.arc(x, y, half + 12, 0, TAU); ctx.fill(); }
      if (h.tier >= 2) {                                                     // drone propellers
        var bl = 6 + 3.5 * Math.sin(tickF * 0.5);
        ctx.strokeStyle = 'rgba(8,14,32,.9)'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(x - half, y); ctx.lineTo(x - half, y - 8); ctx.moveTo(x + half, y); ctx.lineTo(x + half, y - 8); ctx.stroke();
        ctx.fillStyle = col; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.ellipse(x - half, y - 9, bl, 1.8, 0, 0, TAU); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(x + half, y - 9, bl, 1.8, 0, 0, TAU); ctx.fill(); ctx.stroke();
      }
      if (ghost) ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(8,14,32,.9)'; ctx.lineWidth = isGold ? 8 : 6.5; ctx.beginPath(); ctx.moveTo(x - half, y); ctx.lineTo(x + half, y); ctx.stroke();
      ctx.strokeStyle = col; ctx.lineWidth = isGold ? 4.6 : 3.6; ctx.stroke(); ctx.setLineDash([]);
      if (isGold && !ghost) {                                                // shimmer: a bright glint sliding along the rim
        var gx = x - half + ((R.fc * 0.9) % 70) / 70 * half * 2;
        ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(gx - 6, y); ctx.lineTo(gx + 6, y); ctx.stroke();
      }
      if (!ghost) {
        ctx.fillStyle = col; ctx.strokeStyle = 'rgba(8,14,32,.9)'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(x - half, y, C.RIM_R + 1.5, 0, TAU); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x + half, y, C.RIM_R + 1.5, 0, TAU); ctx.fill(); ctx.stroke();
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      var ly = y - (h.tier >= 2 ? 25 : 15), lab = isGold ? '+' + T.pts * C.GOLD_MULT : TIER_LABEL[h.tier];
      ctx.font = (isGold ? '900 17px' : '900 13px') + ' system-ui,-apple-system,sans-serif';
      if (isGold) ly -= 4;
      ctx.lineWidth = 3.6; ctx.strokeStyle = 'rgba(8,14,32,.9)'; ctx.strokeText(lab, x, ly); ctx.fillStyle = col; ctx.fillText(lab, x, ly);
      if (isGold) { ctx.font = '900 11px system-ui,-apple-system,sans-serif'; ctx.lineWidth = 3; ctx.strokeText('x' + C.GOLD_MULT, x, ly - 15); ctx.fillStyle = '#fff'; ctx.fillText('x' + C.GOLD_MULT, x, ly - 15); }
      ctx.globalAlpha = 1;
    }
    if (warn) {                                                              // 2 s warning: the slot pulses
      ctx.strokeStyle = GOLD_COL; ctx.lineWidth = 3; ctx.setLineDash([6, 5]); ctx.globalAlpha = 0.35 + 0.6 * pulse;
      ctx.beginPath(); ctx.arc(x, y + 2, half + 16 + 6 * pulse, 0, TAU); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    if (!ghost && a > 0.01) { slotNet[slot * 3] = isGold ? 2 : 1; slotNet[slot * 3 + 1] = x; slotNet[slot * 3 + 2] = y; } else slotNet[slot * 3] = 0;
  }
  function drawNet(slot, h) {                                                // in front of the balls so a ball drops "into" it
    if (!slotNet[slot * 3]) return;
    var n = nets[slot];
    ctx.strokeStyle = slotNet[slot * 3] === 2 ? NET_GOLD : NET_WHITE; ctx.lineWidth = 1.8; ctx.lineCap = 'round';
    netBuild(slotNet[slot * 3 + 1], slotNet[slot * 3 + 2], TIERS[h.tier].half, n.sa, n.st, n.ja, n.jt, R.fc / 60, slot * 1.7); netStroke(ctx);
  }

  // G = {sim, fx, mySeat, aim, warnSlot, warnAt, recoil[], fade[], last[]}
  R.draw = function (G) {
    var sim = G.sim, w = sim.world, st = w.st, a = sim.alpha(), i, s, b, dpr = R.dpr, tickF = st.tick - 2 + a, rt = tickF < 0 ? 0 : tickF, mapIdx = w.mapIdx, fx = G.fx;
    R.mapIdx = mapIdx; R.fc++;
    var key = mapIdx + ':' + canvas.width + ':' + canvas.height + (bbArt() ? ':a' : '');
    if (key !== statKey) { stat = buildStatic(mapIdx); ceilCv = buildCeil(mapIdx); statKey = key; }
    fx.shakeNow(sh); fx.camNow(cm);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    var pl = PAL[mapIdx];
    // wide screens: the sky of the current map fills the sides too, dimmed, instead of a black frame
    var sg = ctx.createLinearGradient(0, 0, 0, canvas.height); sg.addColorStop(0, pl.top); sg.addColorStop(1, pl.bot);
    ctx.fillStyle = sg; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = 'rgba(5,8,15,.45)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    var bw = C.BANK_X * R.scale * dpr, ox = R.ox * dpr;
    ctx.fillStyle = pl.top; ctx.fillRect(ox, 0, R.ww * dpr, R.oy * dpr + 1);                                   // sky continues above and below the world
    ctx.fillStyle = pl.bot; ctx.fillRect(ox, (R.oy + R.wh) * dpr - 1, R.ww * dpr, canvas.height);
    ctx.fillStyle = pl.bank; ctx.fillRect(ox, 0, bw, canvas.height); ctx.fillRect(ox + R.ww * dpr - bw, 0, bw, canvas.height);
    var k = R.scale * dpr, z = cm.z, X = R.ox * dpr + sh.x * dpr, Y = R.oy * dpr + sh.y * dpr;
    if (z > 1) { X += k * cm.x * (1 - z); Y += k * cm.y * (1 - z); }                                            // the camera punch: a render transform toward the hoop
    k *= z;
    ctx.setTransform(k, 0, 0, k, X, Y);
    ctx.drawImage(stat, 0, 0, W, H);
    ctx.drawImage(ceilCv, 0, C.CEIL_Y - CEIL_H, W, CEIL_H);                                                     // face at world y = CEIL_Y
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();

    for (i = 0; i < st.spots.length; i++) if (st.spots[i].on) drawBolt(w.map.pickups[i].x, w.map.pickups[i].y);
    for (s = 0; s < 4; s++) drawHoop(s, st.hoops[s], rt, tickF, G);

    // launchers and the ready ball: cup recoil after a launch, the ball squashing along the pull while aiming / winding up
    ctx.lineJoin = 'round';
    var A = G.aim;
    for (i = 0; i < w.n; i++) {
      var sx = w.seatX[i], me = i === G.mySeat, bs = C.ballState(w, i), col = SEAT_COL[i], prog = me ? sim.progress(i) : 1, rc = G.recoil[i], ox2 = 0, oy2 = 0;
      if (rc.on) { var am = 7.5 * Math.exp(-rc.age * 8) * Math.cos(rc.age * 26); ox2 = rc.ux * am; oy2 = rc.uy * am; if (rc.age > 0.7) rc.on = 0; }
      ctx.translate(ox2, oy2);
      ctx.fillStyle = 'rgba(8,14,32,.78)'; ctx.strokeStyle = col; ctx.lineWidth = me ? 3.4 : 2; ctx.globalAlpha = me ? 1 : 0.7;   // mine: full cup; the others: small simple cups
      ctx.beginPath(); ctx.arc(sx, LAUNCH_Y + 3, me ? 17 : 12, 0, PI); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.globalAlpha = 1;
      var tg = G.tags && G.tags[i];                                          // every player's name under their cup; mine in gold
      if (tg) { ctx.font = '800 12px Assistant,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(8,14,32,.85)'; ctx.fillStyle = me ? GOLD_COL : '#fff';
        ctx.strokeText(tg, sx, LAUNCH_Y + 30); ctx.fillText(tg, sx, LAUNCH_Y + 30); }
      if (bs !== 'flying' && !(G.lag && G.lag[i].d > 0)) {
        var pk = 0, p = 0, ux = 0, uy = 1, rec = bs === 'windup' ? sim.pendingRec(i) : null;
        if (rec) { pk = rec.k; var pl2 = Math.sqrt(rec.x * rec.x + rec.y * rec.y) || 1; ux = rec.x / pl2; uy = rec.y / pl2; p = (pl2 / MAXP) * (0.75 + 0.25 * clamp(1 - (pk - (st.tick - 1 + a)) / WINDUP, 0, 1)); }
        else if (me && A.on && A.valid) { var al = Math.sqrt(A.x * A.x + A.y * A.y) || 1; ux = A.x / al; uy = A.y / al; p = al / MAXP; }
        var ba = me && prog < 1 ? 0.55 : 1;
        if (p > 0) { ctx.save(); ctx.translate(sx + ux * 4.5 * p, LAUNCH_Y + uy * 4.5 * p); ctx.rotate(Math.atan2(uy, ux)); ctx.scale(1 - 0.36 * p, 1 + 0.26 * p); drawBall(0, 0, i, ba); ctx.restore(); }
        else drawBall(sx, LAUNCH_Y, i, ba);
      }
      if (me && prog < 1) {                                                  // the 1 s gap: a ring fills around the ball
        ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.lineWidth = 2.6; ctx.beginPath(); ctx.arc(sx, LAUNCH_Y, 17.5, 0, TAU); ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(sx, LAUNCH_Y, 17.5, -PI / 2, -PI / 2 + TAU * prog); ctx.stroke();
      }
      ctx.translate(-ox2, -oy2);
    }
    // balls: a tapering speed trail (ring buffer of interpolated positions), a blue-white streak when lightning-boosted, a glowing scored ball
    for (i = 0; i < w.n; i++) {
      b = st.balls[i]; var tb = i * TR * 2, fd = G.fade[i];
      if (fd.l > 0) drawBall(fd.x, fd.y, i, clamp(fd.l / FADE_S, 0, 1) * 0.9);                    // fade out ONLY after the core ended the ball
      var lg = G.lag && i !== G.mySeat ? G.lag[i] : null, late = false;
      if (lg) {                                                              // someone else's ball that reached us late: drawn behind, catching up (see LAG_CATCH)
        if (b.on && b.born !== lg.born) { var age = st.tick - 1 + a - b.born; lg.born = b.born; lg.d = age > LAG_MIN ? Math.min(age, LAG_MAX) : 0; lg.pend = 0; trN[i] = 0; }
        if (lg.d > 0) {
          if (sim.ballAtTick(i, st.tick - 1 + a - lg.d, lg.born, tmp)) late = true;
          else { lg.d = 0; if (lg.pend) { lg.pend = 0; fd.l = FADE_S; fd.x = G.last[i].x; fd.y = G.last[i].y; } }
        }
      }
      if (late) { G.last[i].x = tmp.x; G.last[i].y = tmp.y; }
      else if (!b.on) { trN[i] = 0; continue; }
      else { ballAt(b, a, tmp); G.last[i].x = tmp.x; G.last[i].y = tmp.y; }
      var cur = b.on && (!lg || b.born === lg.born);                        // the decorations below read the live ball
      var lightOn = st.tick < b.lightUntil, sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy) / (C.VMAX_T * 0.6), spd = sp > 1 ? 1 : sp;
      tr.copyWithin(tb, tb + 2, tb + TR * 2); tr[tb + TR * 2 - 2] = tmp.x; tr[tb + TR * 2 - 1] = tmp.y; if (trN[i] < TR) trN[i]++;
      var nn = trN[i], q;
      if (nn > 1 && spd > 0.08) {
        ctx.lineCap = 'round';
        for (q = TR - nn; q < TR - 1; q++) {
          var f = (q - (TR - nn) + 1) / nn;                                  // 0 (tail) .. 1 (head)
          var wd = BALL_R * 1.7 * f * (0.3 + 0.7 * spd), al2 = f * (0.18 + 0.5 * spd);
          if (lightOn) {
            ctx.globalAlpha = al2 + 0.15; ctx.lineWidth = wd * 1.25; ctx.strokeStyle = '#39A8FF';
            ctx.beginPath(); ctx.moveTo(tr[tb + q * 2], tr[tb + q * 2 + 1]); ctx.lineTo(tr[tb + q * 2 + 2], tr[tb + q * 2 + 3]); ctx.stroke();
            ctx.globalAlpha = Math.min(1, al2 + 0.3); ctx.lineWidth = wd * 0.45; ctx.strokeStyle = '#EAF7FF'; ctx.stroke();
          } else {
            ctx.globalAlpha = al2; ctx.lineWidth = wd; ctx.strokeStyle = SEAT_COL[i];
            ctx.beginPath(); ctx.moveTo(tr[tb + q * 2], tr[tb + q * 2 + 1]); ctx.lineTo(tr[tb + q * 2 + 2], tr[tb + q * 2 + 3]); ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
      }
      // a ball that scored stays solid: it can still score through another hoop on the way down
      var sAge = b.scored ? st.tick - b.scoredAt : 0, sAl = 1;
      if (!cur) { drawBall(tmp.x, tmp.y, i, sAl); continue; }
      if (b.scored) {                                                        // a soft glow and a few sparkles right after the basket
        if (sAge < 45) { ctx.fillStyle = SEAT_COL[i]; ctx.globalAlpha = 0.25 * sAl; ctx.beginPath(); ctx.arc(tmp.x, tmp.y, BALL_R + 6, 0, TAU); ctx.fill(); ctx.globalAlpha = 1; }
        if (sAge < 30 && (R.fc & 3) === 0) fx.sparkle(tmp.x, tmp.y, (R.fc & 4) ? '#FFE98A' : SEAT_COL[i]);
      } else if (lightOn) { ctx.strokeStyle = '#8FD8FF'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(tmp.x, tmp.y, BALL_R + 3.5, 0, TAU); ctx.stroke(); }
      if (!b.scored) for (s = 0; s < 4; s++) if (b.up[s] === st.hoops[s].c && w.hOn[s] === 2) {   // went up through this live hoop: it cannot score there now (the core's taint)
        ctx.strokeStyle = NO_COL; ctx.lineWidth = 2.2; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.arc(tmp.x, tmp.y, BALL_R + 4, 0, TAU); ctx.stroke(); ctx.setLineDash([]); break;
      }
      drawBall(tmp.x, tmp.y, i, sAl);
    }
    for (s = 0; s < 4; s++) drawNet(s, st.hoops[s]);

    // aim: the dotted arc from MY launcher (never touches the world); dots get bigger and brighter with the pull
    if (A.on && A.valid && A.prev) {
      var pts = A.prev.pts, ready = sim.progress(G.mySeat) >= 1, pw = Math.sqrt(A.x * A.x + A.y * A.y) / MAXP;
      ctx.fillStyle = '#fff';
      for (i = 2; i * 2 + 1 < pts.length; i += 2) { ctx.globalAlpha = (ready ? 0.3 + 0.7 * pw : 0.25) * (1 - i / (pts.length / 2 + 4)); ctx.beginPath(); ctx.arc(pts[i * 2], pts[i * 2 + 1], 1.7 + 1.9 * pw, 0, TAU); ctx.fill(); }
      ctx.globalAlpha = 1;
      if (A.prev.hit) { var ex = pts[pts.length - 2], ey = pts[pts.length - 1]; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(ex - 4, ey - 4); ctx.lineTo(ex + 4, ey + 4); ctx.moveTo(ex + 4, ey - 4); ctx.lineTo(ex - 4, ey + 4); ctx.stroke(); }
    }
    fx.draw(ctx);
    ctx.restore();
    if (A.on && A.valid) {                                                   // outside the world clip: the finger can be in the bottom strip. A tension line from the (virtual) anchor
      var pw2 = Math.sqrt(A.x * A.x + A.y * A.y) / MAXP;
      ctx.strokeStyle = 'rgba(8,16,40,.6)'; ctx.lineWidth = 2 + 2.2 * pw2; ctx.lineCap = 'round'; ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.moveTo(A.awx, A.awy); ctx.lineTo(A.cwx, A.cwy); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = SEAT_COL[G.mySeat]; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(A.awx, A.awy, 7, 0, TAU); ctx.stroke();
      ctx.fillStyle = SEAT_COL[G.mySeat]; ctx.beginPath(); ctx.arc(A.cwx, A.cwy, 5, 0, TAU); ctx.fill();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    fx.drawScreen(ctx, canvas.width, canvas.height);
  };
  // the waiting room before a match: the court itself, one launcher per seat; a joined player's ball sits (and bobs) on it,
  // an open seat is a dashed empty circle. seats[i] = {name} or null; t in seconds.
  R.lobby = function (mapIdx, seats, t) {
    var dpr = R.dpr, key = mapIdx + ':' + canvas.width + ':' + canvas.height + (bbArt() ? ':a' : ''), pl = PAL[mapIdx], i;
    if (key !== statKey) { stat = buildStatic(mapIdx); ceilCv = buildCeil(mapIdx); statKey = key; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = pl.top; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = 'rgba(5,8,15,.45)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    var ox = R.ox * dpr, bw = C.BANK_X * R.scale * dpr, k = R.scale * dpr;
    ctx.fillStyle = pl.top; ctx.fillRect(ox, 0, R.ww * dpr, R.oy * dpr + 1);
    ctx.fillStyle = pl.bot; ctx.fillRect(ox, (R.oy + R.wh) * dpr - 1, R.ww * dpr, canvas.height);
    ctx.fillStyle = pl.bank; ctx.fillRect(ox, 0, bw, canvas.height); ctx.fillRect(ox + R.ww * dpr - bw, 0, bw, canvas.height);
    ctx.setTransform(k, 0, 0, k, ox, R.oy * dpr);
    ctx.drawImage(stat, 0, 0, W, H);
    ctx.drawImage(ceilCv, 0, C.CEIL_Y - CEIL_H, W, CEIL_H);
    ctx.lineJoin = 'round'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (i = 0; i < seats.length; i++) {
      var sx = W * (i + 0.5) / seats.length, q = seats[i], col = SEAT_COL[i % SEAT_COL.length];
      ctx.save(); ctx.translate(sx, LAUNCH_Y); ctx.scale(1.5, 1.5); ctx.translate(-sx, -LAUNCH_Y);   // bigger than in play: they are the point of this screen
      ctx.fillStyle = 'rgba(8,14,32,.78)'; ctx.strokeStyle = q ? col : 'rgba(255,255,255,.55)'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(sx, LAUNCH_Y + 3, 16, 0, PI); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (q) {
        var bob = Math.abs(Math.sin(t * 3 + i * 1.3)) * 7;
        drawBall(sx, LAUNCH_Y - bob, i, 1);
        ctx.font = '800 13px Assistant,system-ui,sans-serif'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(8,14,32,.85)'; ctx.fillStyle = '#fff';
        var nm = String(q.name || '').slice(0, 12); ctx.strokeText(nm, sx, LAUNCH_Y + 30); ctx.fillText(nm, sx, LAUNCH_Y + 30);
      } else {
        ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx, LAUNCH_Y, BALL_R, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = '800 14px Assistant,system-ui,sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.fillText('?', sx, LAUNCH_Y);
      }
      ctx.restore();
    }
  };
  return R;
}
// the waiting room on the real court: lobby(container, {map, seats}) -> {set(seats), destroy()}
function lobby(container, opts) {
  opts = opts || {};
  var cv = document.createElement('canvas'); cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
  container.appendChild(cv);
  var R = createRenderer(cv), seats = opts.seats || [], raf = 0, dead = false, t0 = nowMs();
  function size() { R.layout(container.clientWidth || 1, container.clientHeight || 1, Math.min(root.devicePixelRatio || 1, 2)); }
  function frame() { if (dead) return; R.lobby(opts.map || 0, seats, (nowMs() - t0) / 1000); raf = requestAnimationFrame(frame); }
  size(); root.addEventListener('resize', size); frame();
  return { set: function (sv) { seats = sv; }, destroy: function () { dead = true; cancelAnimationFrame(raf); root.removeEventListener('resize', size); cv.remove(); } };
}

// ── Input: pointer events (touch and mouse) ─────────────────────────────────────────────────────────────────────────
function createInput(el, hooks) {
  var I = { aim: { on: false, valid: false, x: 0, y: 0, prev: null, awx: 0, awy: 0, cwx: 0, cwy: 0 } }, id = -1, sx = 0, sy = 0, eff = 1, dirty = false, tw = { x: 0, y: 0 };
  function upd(e) {
    var dx = e.clientX - sx, dy = e.clientY - sy, q = quantizePull(dx, dy, eff);   // eff: full-power distance for THIS gesture (shorter when pressed low)
    hooks.toWorld(e.clientX, e.clientY, tw); I.aim.cwx = tw.x; I.aim.cwy = tw.y;
    if (!q) { I.aim.valid = false; return; }
    if (!I.aim.valid || q.x !== I.aim.x || q.y !== I.aim.y) { I.aim.x = q.x; I.aim.y = q.y; dirty = true; }
    I.aim.valid = true;
  }
  // the preview is recomputed at most once per frame, only when the pull changed
  I.refresh = function () {
    if (dirty && I.aim.on && I.aim.valid) { I.aim.prev = hooks.preview(I.aim.x, I.aim.y); }
    dirty = false;
  };
  function down(e) {
    if (id !== -1 || (e.pointerType === 'mouse' && e.button !== 0) || !hooks.canAim(e)) return;
    // virtual anchor: the finger must be able to travel a full pull downwards. Room = from the press to the usable bottom (visual viewport minus the safe area and
    // a gesture-bar margin). Less room -> a shorter full-power distance (never below MIN_EFF of normal); still less -> the anchor moves up.
    var full = hooks.maxPx(), room = hooks.bottom() - e.clientY;
    id = e.pointerId; sx = e.clientX; sy = e.clientY; eff = full;
    if (room < full) { eff = Math.max(room, full * MIN_EFF); if (room < eff) sy = e.clientY - (eff - room); }
    hooks.toWorld(sx, sy, tw); I.aim.awx = tw.x; I.aim.awy = tw.y; I.aim.cwx = tw.x; I.aim.cwy = tw.y;
    I.aim.on = true; I.aim.valid = false; I.aim.prev = null;
    try { el.setPointerCapture(id); } catch (x) {}
    e.preventDefault();
  }
  function move(e) { if (e.pointerId !== id) return; upd(e); }
  function up(e) {
    if (e.pointerId !== id) return;
    upd(e);
    var fire = I.aim.on && I.aim.valid, x = I.aim.x, y = I.aim.y;
    I.aim.on = false; I.aim.valid = false; id = -1;
    if (fire) hooks.onFire(x, y);                                            // not ready: the hook does nothing
  }
  function cancel(e) { if (e.pointerId !== id) return; I.aim.on = false; I.aim.valid = false; id = -1; }
  function ctxm(e) { e.preventDefault(); }
  el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', cancel); el.addEventListener('contextmenu', ctxm);
  function tm(e) { e.preventDefault(); }                                       // the browser must never take the drag (scroll, pull-to-refresh)
  el.addEventListener('touchstart', tm, { passive: false }); el.addEventListener('touchmove', tm, { passive: false });
  I.destroy = function () { el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel); el.removeEventListener('contextmenu', ctxm); el.removeEventListener('touchstart', tm); el.removeEventListener('touchmove', tm); };
  return I;
}

// ── HUD (DOM) ───────────────────────────────────────────────────────────────────────────────────────────────────────
var CSS = '.bb-root{position:absolute;inset:0;overflow:hidden;direction:ltr;touch-action:none;overscroll-behavior:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;background:#05080f;font-family:var(--font,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);color:#fff;-webkit-tap-highlight-color:transparent}' +
  '.bb-root canvas{position:absolute;left:0;top:0;width:100%;height:100%;display:block}' +
  '.bb-hud{position:absolute;top:0;padding:max(8px,env(safe-area-inset-top)) 8px 0;box-sizing:border-box;display:flex;justify-content:space-between;align-items:flex-start;pointer-events:none}' +
  '.bb-score{display:flex;flex-direction:column;gap:2px;min-width:112px;max-width:160px}' +
  '.bb-row{display:flex;align-items:center;gap:6px;padding:1px 7px 1px 5px;border-radius:8px;background:rgba(6,12,28,.74);font-size:12px;font-weight:700;line-height:17px}' +
  '.bb-row.me{background:rgba(30,66,130,.92);box-shadow:0 0 0 1.5px rgba(255,255,255,.55)}.bb-row i{width:10px;height:10px;border-radius:50%;flex:none;box-shadow:0 0 0 1.5px rgba(0,0,0,.5)}' +
  '.bb-row b{font-weight:700;unicode-bidi:isolate;max-width:84px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.bb-row .sc{margin-left:auto;padding-left:8px;font-weight:800;font-variant-numeric:tabular-nums}' +
  '.bb-fl{display:none;align-items:center;gap:1px;color:#FFB020;font-size:11px;font-weight:800}.bb-fl.on{display:inline-flex}.bb-fl svg{width:11px;height:13px}' +
  '.bb-clock{font-size:22px;font-weight:800;font-variant-numeric:tabular-nums;padding:1px 9px;border-radius:9px;background:rgba(6,12,28,.74);text-shadow:0 1px 2px rgba(0,0,0,.5)}.bb-clock.low{color:#FF5A5A}' +
  '.bb-banner{position:absolute;left:0;right:0;top:17%;text-align:center;font-size:26px;font-weight:900;letter-spacing:.5px;text-transform:uppercase;text-shadow:0 2px 8px rgba(0,0,0,.7);pointer-events:none;opacity:0}' +
  '.bb-banner.show{animation:bbBan 1.8s ease-out forwards}.bb-banner.red{color:#FF6A6A}.bb-banner.gold{color:#FFD60A;text-shadow:0 2px 0 #6B4B00,0 0 10px rgba(0,0,0,.7)}' +
  '@keyframes bbBan{0%{opacity:0;transform:scale(.7)}12%{opacity:1;transform:scale(1.06)}22%{transform:scale(1)}80%{opacity:1}100%{opacity:0}}' +
  '.bb-count{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:4px;pointer-events:none;text-shadow:0 3px 12px rgba(0,0,0,.65);text-align:center}.bb-count.show{display:flex}' +
  '.bb-cmap{font-size:22px;font-weight:900;letter-spacing:2px;text-transform:uppercase}.bb-cnum{font-size:96px;font-weight:900;line-height:1}.bb-chint{font-size:15px;font-weight:700;opacity:.9;padding:0 24px}' +
  '.bb-end{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:rgba(5,9,20,.88);padding:20px;box-sizing:border-box;text-align:center}.bb-end.show{display:flex}.bb-end.online{padding-bottom:190px}' +
  '.bb-end h2{margin:0 0 4px;font-size:26px;font-weight:900}.bb-res{display:flex;flex-direction:column;gap:6px;width:min(340px,100%)}' +
  '.bb-rr{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:12px;background:rgba(255,255,255,.09);font-size:17px;font-weight:700;direction:ltr}' +
  '.bb-rr.win{background:#FFD60A;color:#1B1500}.bb-rr .rk{width:20px;text-align:left;opacity:.8}.bb-rr i{width:12px;height:12px;border-radius:50%;flex:none;box-shadow:0 0 0 1.5px rgba(0,0,0,.45)}' +
  '.bb-rr b{flex:1;text-align:left;unicode-bidi:isolate;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bb-rr .sc{font-weight:900;font-variant-numeric:tabular-nums}' +
  '.bb-hash{font-size:12px;opacity:.75;font-variant-numeric:tabular-nums}.bb-hash.bad{color:#FF5A5A;opacity:1;font-weight:800}' +
  '.bb-off{font-size:13px;font-weight:700;opacity:.85}.bb-off.bad{color:#FFB020;opacity:1}' +
  '.bb-btns{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:6px}.bb-btn{padding:11px 20px;border:0;border-radius:10px;background:#19B5FE;color:#04223A;font:800 15px inherit;font-family:inherit;cursor:pointer}.bb-btn.alt{background:rgba(255,255,255,.16);color:#fff}';
var FLAME = '<svg viewBox="0 0 11 13"><path d="M5.5 0C6 3 9.5 4.5 9.5 8.5A4 4.5 0 0 1 5.5 13 4 4.5 0 0 1 1.5 8.5C1.5 6.5 2.6 5.6 3 4c.9.9 1.2 1.7 1.2 2.6C5.6 5 5.8 2.4 5.5 0z" fill="#FFB020"/></svg>';
function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

function createHud(rootEl, cfg) {
  var hud = el('div', 'bb-hud'), score = el('div', 'bb-score'), clock = el('div', 'bb-clock', '2:00'), rows = [], i;
  for (i = 0; i < cfg.n; i++) {
    var r = el('div', 'bb-row' + (i === cfg.mySeat ? ' me' : ''), '<i style="background:' + SEAT_COL[i] + '"></i><b dir="auto">' + escapeHtml(cfg.names[i]) + '</b><span class="sc">0</span><span class="bb-fl"></span>');
    score.appendChild(r); rows.push({ sc: r.children[2], fl: r.children[3], score: 0, streak: 0 });
  }
  hud.appendChild(score); hud.appendChild(clock);
  var banner = el('div', 'bb-banner'), count = el('div', 'bb-count', '<div class="bb-cmap"></div><div class="bb-cnum"></div><div class="bb-chint"></div>'), end = el('div', 'bb-end');
  rootEl.appendChild(hud); rootEl.appendChild(banner); rootEl.appendChild(count); rootEl.appendChild(end);
  var S = cfg.S || STRINGS;
  var cmap = count.children[0], cnum = count.children[1], chint = count.children[2], clockTxt = '2:00', low = false, cnumTxt = '', cmapTxt = '', bannerAt = -1, shown = { f10: false, buz: false };
  chint.textContent = S.hint;
  function showBanner(txt, cls) { banner.textContent = txt; banner.className = 'bb-banner' + (cls ? ' ' + cls : ''); void banner.offsetWidth; banner.className += ' show'; }
  var H = {
    banner: showBanner,
    layout: function (L) { hud.style.left = L.ox + 'px'; hud.style.width = L.ww + 'px'; },
    update: function (sim) {
      var st = sim.world.st, i, ms = sim.clockMs, rem = MATCH * STEP - (ms > 0 ? ms : 0), sec = rem <= 0 ? 0 : Math.ceil(rem / 1000), txt = Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2);
      for (i = 0; i < rows.length; i++) {
        var p = st.pl[i], r = rows[i];
        if (r.score !== p.score) { r.score = p.score; r.sc.textContent = p.score; }
        if (r.streak !== p.streak) { r.streak = p.streak; if (p.streak >= 3) { r.fl.innerHTML = FLAME + 'x' + p.streak; r.fl.className = 'bb-fl on'; } else r.fl.className = 'bb-fl'; }
      }
      if (txt !== clockTxt) clockTxt = clock.textContent = txt;
      var lw = ms >= 0 && sec <= 10; if (lw !== low) { low = lw; clock.className = 'bb-clock' + (low ? ' low' : ''); }
      if (ms >= (MATCH - 1250) * STEP && !shown.f10) { shown.f10 = true; showBanner(S.final10, 'red'); }
      if (ms >= MATCH * STEP && !shown.buz) { shown.buz = true; showBanner(S.buzzer, ''); }
      var nt = '', mt = '';
      if (ms < 0) { var left = -ms; mt = cfg.mapName; nt = left > 3000 ? '' : String(Math.ceil(left / 1000)); count.className = 'bb-count show'; }
      else if (ms < 700) { mt = cfg.mapName; nt = S.go; count.className = 'bb-count show'; }
      else count.className = 'bb-count';
      if (nt !== cnumTxt) cnumTxt = cnum.textContent = nt;
      if (mt !== cmapTxt) cmapTxt = cmap.textContent = mt;
    },
    showEnd: function (fin, onRestart) {
      var res = fin.official || fin.res, html = '', win = {}, i;   // the server's bballResult replaces the local replay once it arrives
      // RTDB drops empty arrays, so a no-basket bballResult arrives without winners (and could without ranking)
      res = { winners: res.winners || [], ranking: res.ranking || [] };
      res.winners.forEach(function (u) { win[u] = 1; });
      var title = !res.winners.length ? escapeHtml(S.noWinner) : res.winners.length > 1 ? escapeHtml(S.shared) : escapeHtml(S.winner) + ': ' + escapeHtml(cfg.names[res.ranking.filter(function (r) { return win[r.uid]; })[0].idx]);
      html += '<h2>' + title + '</h2><div class="bb-res">';
      res.ranking.forEach(function (r) { html += '<div class="bb-rr' + (win[r.uid] ? ' win' : '') + '"><span class="rk">' + r.rank + '</span><i style="background:' + SEAT_COL[r.idx] + '"></i><b dir="auto">' + escapeHtml(cfg.names[r.idx]) + '</b><span class="sc">' + r.score + '</span></div>'; });
      html += '</div>';
      if (fin.official || fin.unofficial) html += '<div class="bb-off' + (fin.unofficial ? ' bad' : '') + '">' + escapeHtml(fin.official ? S.official : fin.unofficial ? S.unofficial : S.checking) + '</div>';
      // online: the hash line only shows on a mismatch, and the room's own buttons (outside this module) replace Play again / the map buttons
      if (!(cfg.online && fin.info.ok)) html += '<div class="bb-hash' + (fin.info.ok ? '' : ' bad') + '">' + escapeHtml(fin.info.ok ? S.hashOk + ' ' + fin.info.finalHash : S.hashBad + ' ' + fin.info.finalHash + ' / ' + fin.info.resolveHash) + '</div>';
      if (!cfg.online) {
        html += '<div class="bb-btns"><button class="bb-btn" data-a="again">' + escapeHtml(S.playAgain) + '</button>';
        for (i = 0; i < C.MAPS.length; i++) html += '<button class="bb-btn alt" data-m="' + i + '">' + escapeHtml(S.maps[i]) + '</button>';
        html += '</div>';
      }
      end.innerHTML = html; end.className = 'bb-end show' + (cfg.online ? ' online' : '');
      end.onclick = function (e) {
        var t = e.target.closest ? e.target.closest('button') : null; if (!t) return;
        if (t.getAttribute('data-a')) onRestart({}); else onRestart({ map: +t.getAttribute('data-m') });
      };
    },
    destroy: function () { [hud, banner, count, end].forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); }); }
  };
  return H;
}

// ── mount: wires it all together ────────────────────────────────────────────────────────────────────────────────────
var cssDone = false;
function mount(container, opts) {
  opts = opts || {}; bbArtLoad();
  if (!cssDone) { var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); cssDone = true; }   // opts.offline: the only mode in phase 2
  var STR = {}, sk;   // this mount's strings: the English defaults with opts.strings laid over them (the global STRINGS is never changed)
  for (sk in STRINGS) STR[sk] = STRINGS[sk];
  if (opts.strings) for (sk in opts.strings) if (opts.strings[sk] !== undefined && opts.strings[sk] !== null && opts.strings[sk] !== '') STR[sk] = opts.strings[sk];
  var cfg = resolveCfg(opts, STR);
  cfg.mapName = STR.maps[C.mapOf(cfg.seed)];
  var rootEl = el('div', 'bb-root'), canvas = document.createElement('canvas');
  rootEl.appendChild(canvas); container.appendChild(rootEl);
  var probe = el('div'); probe.style.cssText = 'position:absolute;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none'; rootEl.appendChild(probe);   // reads the safe-area inset
  var sim = createSim(cfg), bots = createBots(sim, cfg.bots, cfg.seed), fx = createFx(), R = createRenderer(canvas), hud = createHud(rootEl, cfg);
  sim.onTick = bots.think;
  var dbg = { tick: 0, hash: '--------', hashTick: 0, mapName: sim.world.map.name, seed: cfg.seed, n: cfg.n, myAcc: 0, myRej: 0, allAcc: 0, allRej: 0, fps: 0, simMs: 0, simMax: 0, drawMs: 0, drawMax: 0,
    finalHash: null, resolveHash: null, parity: null, rollbacks: 0, dpr: 1, clock: 0 };
  var G = { sim: sim, fx: fx, mySeat: cfg.mySeat, aim: null, warnSlot: -1, warnAt: 0, recoil: [], fade: [], last: [], lag: [], tags: (cfg.tags || cfg.names || []).map(function (t) { return String(t || '').slice(0, 12); }) };
  for (var gi = 0; gi < cfg.n; gi++) { G.lag.push({ born: -1, d: 0, pend: 0 }); G.recoil.push({ on: 0, age: 0, ux: 0, uy: 1 }); G.fade.push({ l: 0, x: 0, y: 0 }); G.last.push({ x: 0, y: 0 }); }
  var dprCap = 2, raf = 0, lastTs = 0, dead = false, ended = false, finished = null, finReq = null;
  var logIdx = 0, appear = [-C.GHOST_TICKS, -C.GHOST_TICKS, -C.GHOST_TICKS, -C.GHOST_TICKS], cc = [0, 0, 0, 0], tmp = { x: 0, y: 0 };
  var nFrames = 0, fN = 0, fSim = 0, fSimMax = 0, fDraw = 0, fDrawMax = 0, fT = 0, ema = 16.7, lastHashT = -1e9;
  // online (opts.online = {net: BballNet net, clock, myUid, players}): launches go out through net, everybody's come back in through it
  var ON = opts.online || null, net = ON && ON.net, link = ON ? attachNet(sim, net, ON.myUid, cfg.mySeat) : null;

  function resize() {
    var w = container.clientWidth || 1, h = container.clientHeight || 1, dpr = Math.min(root.devicePixelRatio || 1, dprCap);
    R.layout(w, h, dpr); hud.layout(R); dbg.dpr = dpr;
  }
  var ro = root.ResizeObserver ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(container); else root.addEventListener('resize', resize);
  var input = createInput(rootEl, {
    maxPx: function () { return PULL_FRAC * R.ww; },                         // 25% of the fitted world width = the core's MAXP
    bottom: function () {                                                     // lowest y (client px) a finger can comfortably reach
      var vv = root.visualViewport, b = vv ? vv.offsetTop + vv.height : root.innerHeight, r = container.getBoundingClientRect();
      return Math.min(b, r.bottom) - probe.offsetHeight - EDGE_PX;
    },
    toWorld: function (cx, cy, out) { var r = container.getBoundingClientRect(); out.x = (cx - r.left - R.ox) / R.scale; out.y = (cy - r.top - R.oy) / R.scale; },
    canAim: function (e) { return !ended && (!link || link.ready) && cfg.mySeat >= 0 && sim.clockMs >= 0 && !(e.target.closest && e.target.closest('.bb-end')); },
    preview: function (x, y) { return C.previewPath(sim.world.mapIdx, sim.world.seatX[cfg.mySeat], LAUNCH_Y, x, y); },
    onFire: function (x, y) { sim.fire(cfg.mySeat, x, y); }
  });
  G.aim = input.aim;

  function vib(p) { try { if (root.navigator && navigator.vibrate) navigator.vibrate(p); } catch (e) {} }   // Android only (iOS ignores it)
  var SHAKE_T = [1.6, 2.4, 3.8, 5.5], CONF_T = [12, 20, 38, 58];
  function onEvent(ev) {
    var w = sim.world, b, col, x, y, T, i;
    switch (ev.e) {
      case 'score': {
        col = SEAT_COL[ev.seat]; T = TIERS[ev.tier];
        var h = C.inst(w.effSeed, w.mapIdx, ev.slot, cc[ev.slot]); h.appear = appear[ev.slot]; C.hoopPos(w.map, ev.slot, h, ev.t, tmp);
        x = tmp.x; y = tmp.y;
        var gold = ev.gold === 1, big = gold || ev.tier >= 2, hc = gold ? GOLD_COL : HOOP_COL[ev.tier], plain = !ev.light && !gold;
        fx.floater(x, y - 24, gold ? GOLD_COL : col, '+' + (plain ? T.pts : ev.pts), gold ? 'x' + C.GOLD_MULT : plain && ev.bonus > 0 ? '+' + ev.bonus : '', clamp(0.9 + ev.pts * 0.07, 0.9, 2.3));
        fx.hoopFx(x, y, T.half, hc, 0.85); fx.fragments(x, y, T.half, hc); fx.ring(x, y, col, 150, 0.4);
        fx.confetti(x, y, col, gold ? 100 : CONF_T[ev.tier]);
        fx.shake(gold ? 8 : SHAKE_T[ev.tier]); fx.vignette(gold ? GOLD_COL : col, gold ? 0.42 : 0.26, gold ? 0.5 : 0.32);
        if (big) { fx.punch(gold || ev.tier === 3 ? 0.075 : 0.05, x, y, 0.2); fx.hitStop(60); }
        if (ev.seat === cfg.mySeat) vib(gold ? [30, 40, 30, 40, 60] : 30 + ev.tier * 10);
        break;
      }
      case 'hoop': appear[ev.slot] = ev.appear; cc[ev.slot] = ev.c; R.netReset(ev.slot); break;
      case 'blocked':                                                         // fell back through a hoop it went UP through: the core gives no points, so it must not look like a basket
        R.netJig(ev.slot, 4); x = w.hx[ev.slot]; y = w.hy[ev.slot];
        fx.ring(x, y, NO_COL, 70, 0.3); fx.floater(x, y - 22, NO_COL, STR.fromBelow, '', 0.75);
        break;
      case 'nudge':
        var p = w.st.balls[ev.a], q = w.st.balls[ev.b]; fx.flash((p.x + q.x) / 2, (p.y + q.y) / 2, 8, 0.14); fx.ring((p.x + q.x) / 2, (p.y + q.y) / 2, '#fff', 60, 0.22); break;
      case 'near':                                                            // only my own near-miss is shown, nobody else's
        if (ev.seat === cfg.mySeat) { b = w.st.balls[ev.seat]; fx.floater(b.x, b.y - 22, '#FFFFFF', STR.close, '', 0.7); }
        break;
      case 'goldwarn': G.warnSlot = ev.slot; G.warnAt = ev.at; hud.banner(STR.gold, 'gold'); break;
      case 'gold': case 'goldend': G.warnSlot = -1; break;
      case 'pick': x = w.map.pickups[ev.spot].x; y = w.map.pickups[ev.spot].y; fx.ring(x, y, '#5CC8FF', 110, 0.35); fx.spark(x, y, 0, TAU, 8, 150, '#BFE8FF'); break;
      case 'launch': {                                                        // the ball actually leaves now: sparks, flash, the cup kicks back
        var sx = w.seatX[ev.seat], rec = null, L = w.inputs;
        for (i = 0; i < L.length; i++) if (L[i].k === ev.t && L[i].seat === ev.seat) { rec = L[i]; break; }
        if (rec) {
          var len = Math.sqrt(rec.x * rec.x + rec.y * rec.y) || 1, pw = len / MAXP, rcv = G.recoil[ev.seat];
          fx.spark(sx, LAUNCH_Y, Math.atan2(-rec.y, -rec.x), 1.0, 6 + Math.round(pw * 8), 200 + pw * 160, '#FFF3C4');
          rcv.on = 1; rcv.age = 0; rcv.ux = rec.x / len; rcv.uy = rec.y / len;
        }
        fx.flash(sx, LAUNCH_Y, 17, 0.1); fx.ring(sx, LAUNCH_Y, SEAT_COL[ev.seat], 70, 0.2);
        if (ev.seat === cfg.mySeat) vib(15);
        break;
      }
      case 'end': { if (ev.seat !== cfg.mySeat && G.lag[ev.seat].d > 0) { G.lag[ev.seat].pend = 1; break; }   // still drawn behind: it fades where the late copy ends
        var lp = G.last[ev.seat]; if (lp.y < H + 20) { var fd = G.fade[ev.seat]; fd.l = FADE_S; fd.x = lp.x; fd.y = lp.y; } break; }   // fade out only when the core really ended the ball
    }
  }
  // renderer-only impact detection: a sharp velocity change of a ball between two ticks is a hit (bank, platform, bumper, ceiling, rim). Never feeds the sim.
  var pon = [0, 0, 0, 0], pborn = [0, 0, 0, 0], plu = [0, 0, 0, 0], pvx = [0, 0, 0, 0], pvy = [0, 0, 0, 0];
  var upSeen = [], ghostSeen = []; for (var ui = 0; ui < 16; ui++) { upSeen.push(0); ghostSeen.push(-1); }
  sim.afterStep = function (w) {
    var st = w.st, i, b, dx, dy, dv;
    for (i = 0; i < w.n; i++) {
      b = st.balls[i];
      if (!b.on) { pon[i] = 0; continue; }
      // what the core decides about the hoops, shown (read-only; the same crossing test as its scoring phase):
      // a ball going UP through a live opening is marked (it cannot score there until it leaves the hoop's area), a ball falling through
      // a hoop that is not live yet (dashed) scores nothing
      for (var hs0 = 0; hs0 < 4; hs0++) {
        var hk = i * 4 + hs0, hc0 = st.hoops[hs0].c, up = b.up[hs0] === hc0 ? 1 : 0;
        if (up && !upSeen[hk] && w.hOn[hs0] === 2) fx.ring(w.hx[hs0], w.hy[hs0], NO_COL, 55, 0.25);
        upSeen[hk] = up;
        if (w.hOn[hs0] !== 1 || b.scored) continue;
        var gy0 = b.py - w.hly[hs0], gy1 = b.y - w.hy[hs0];
        if (!(gy0 < 0 && gy1 >= 0)) continue;
        var gf = -gy0 / (gy1 - gy0), grx = (b.px - w.hlx[hs0]) + gf * ((b.x - w.hx[hs0]) - (b.px - w.hlx[hs0]));
        if (Math.abs(grx) <= TIERS[st.hoops[hs0].tier].half && ghostSeen[hk] !== b.born * 4096 + hc0) { ghostSeen[hk] = b.born * 4096 + hc0; fx.floater(w.hx[hs0], w.hy[hs0] - 22, '#C8D2E6', STR.notReady, '', 0.7); }
      }
      if (pon[i] && pborn[i] === b.born && plu[i] === b.lightUntil) {
        dx = b.vx - pvx[i]; dy = b.vy - pvy[i]; dv = Math.sqrt(dx * dx + dy * dy);
        if (dv > IMPACT_MIN) {
          fx.spark(b.x, b.y, Math.atan2(dy, dx), 1.5, 2 + Math.min(6, Math.round(dv * 1.4)), 110 + dv * 28, '#FFF3C4');
          fx.ring(b.x, b.y, '#FFFFFF', 40 + dv * 10, 0.18); fx.flash(b.x, b.y, 4 + dv * 1.2, 0.1);
          if (dv > 4) fx.shake(1.5);
          for (var hs = 0; hs < 4; hs++) {                                           // a rim hit (read-only): the ball is at a rim end of a live hoop
            if (w.hOn[hs] !== 2) continue;
            var hh = TIERS[st.hoops[hs].tier].half, ry = b.y - w.hy[hs], rd = BALL_R + C.RIM_R + 5, rx1 = b.x - (w.hx[hs] - hh), rx2 = b.x - (w.hx[hs] + hh);
            if (ry * ry + rx1 * rx1 < rd * rd || ry * ry + rx2 * rx2 < rd * rd) R.netJig(hs, (dx > 0 ? -1 : 1) * Math.min(12, 4 + dv * 1.4));
          }
        }
      }
      pon[i] = 1; pborn[i] = b.born; plu[i] = b.lightUntil; pvx[i] = b.vx; pvy[i] = b.vy;
    }
  };
  function consumeLog() {
    var L = sim.world.log; if (logIdx > L.length) logIdx = L.length;         // a rollback may have cut the log
    for (; logIdx < L.length; logIdx++) onEvent(L[logIdx]);
  }

  function frame(ts) {
    if (dead) return;
    raf = requestAnimationFrame(frame);
    var dt = lastTs ? ts - lastTs : 16.7; lastTs = ts;
    ema += ((dt > 100 ? 100 : dt) - ema) * 0.04; nFrames++;
    if (nFrames > 90 && ema > 20 && dprCap > 1.5) { dprCap = 1.5; resize(); }               // slow frames: drop the pixel ratio once
    var t1 = nowMs();
    if (!ended) { sim.advance(dt); consumeLog(); }
    var t2 = nowMs();
    fx.update(dt > 100 ? 0.1 : dt / 1000);
    for (var ri = 0; ri < cfg.n; ri++) { if (G.lag[ri].d > 0) G.lag[ri].d = Math.max(0, G.lag[ri].d - LAG_CATCH * fx.dtEff * 1000 / STEP); G.recoil[ri].age += fx.dtEff; if (G.fade[ri].l > 0) G.fade[ri].l -= fx.dtEff; }
    R.netStep(fx.dtEff);
    input.refresh(); hud.update(sim); R.draw(G);
    var t3 = nowMs();
    if (!ended && sim.done()) finish();
    // debug numbers
    fN++; fSim += t2 - t1; fDraw += t3 - t2; if (t2 - t1 > fSimMax) fSimMax = t2 - t1; if (t3 - t2 > fDrawMax) fDrawMax = t3 - t2;
    if (ts - fT >= 1000) { dbg.fps = Math.round(fN * 1000 / (ts - fT)); dbg.simMs = fSim / fN; dbg.drawMs = fDraw / fN; dbg.simMax = fSimMax; dbg.drawMax = fDrawMax; fN = 0; fSim = fDraw = fSimMax = fDrawMax = 0; fT = ts; }
    var st = sim.world.st;
    dbg.tick = st.tick; dbg.clock = sim.clockMs; dbg.myAcc = sim.accN[cfg.mySeat]; dbg.myRej = sim.rejN[cfg.mySeat]; dbg.rollbacks = sim.rollbacks;
    var a = 0, r = 0, i; for (i = 0; i < cfg.n; i++) { a += sim.accN[i]; r += sim.rejN[i]; } dbg.allAcc = a; dbg.allRej = r;
    if (!ended && ts - lastHashT >= 1000 && sim.clockMs >= 0) { lastHashT = ts; dbg.hash = C.stateHash(sim.world); dbg.hashTick = st.tick; }
  }
  function finish() {
    ended = true; finished = finishMatch(sim, link ? link.fhSeen : null);
    if (ON && cfg.mySeat >= 0) net.finalHash(finished.info.finalHash);   // telemetry for the phase 4 audit (the rules accept it until t0 + 139 s)
    dbg.finalHash = finished.info.finalHash; dbg.resolveHash = finished.info.resolveHash; dbg.parity = finished.info.ok; dbg.hash = dbg.finalHash; dbg.hashTick = sim.world.st.tick;
    var restart = function (o) { if (opts.onRestart) opts.onRestart(o); };
    // online + opts.online.finish (a callable, e.g. firebase.functions().httpsCallable('finishBballGame')): ask the server for the official
    // result. Until it answers the local replay shows as "checking"; on a final failure it stays, marked unofficial (opts.onOfficialFail).
    var BN = root.BballNet;
    if (ON && ON.finish && BN && BN.requestFinish) {
      finished.pending = true;
      finReq = BN.requestFinish({ call: ON.finish, roomCode: ON.roomCode,
        onResult: function (r) { if (dead) return; finished.pending = false; finished.official = r; hud.showEnd(finished, restart); if (opts.onOfficial) opts.onOfficial(r); },
        onFail: function (why) { if (dead) return; finished.pending = false; finished.unofficial = why; console.warn('[bball] official result unavailable: ' + why); hud.showEnd(finished, restart); if (opts.onOfficialFail) opts.onOfficialFail(why); } });
    }
    hud.showEnd(finished, restart);
    if (opts.onEnd) opts.onEnd(finished.res, finished.info);
  }
  if (ON && cfg.mySeat < 0) {   // a viewer joining mid-match: replay to the server clock at once, without the effects of everything that already happened
    var aft = sim.afterStep; sim.afterStep = null;
    for (var ci = 0; ci < 300 && !sim.done() && (sim.world.st.tick + 1) * STEP <= ON.clock() - sim.base; ci++) sim.advance(0);
    sim.afterStep = aft;
    for (var LL = sim.world.log; logIdx < LL.length; logIdx++) {   // only the state the drawing keeps (hoop instances, the gold warning), no effects
      var e0 = LL[logIdx];
      if (e0.e === 'hoop') { appear[e0.slot] = e0.appear; cc[e0.slot] = e0.c; }
      else if (e0.e === 'goldwarn') { G.warnSlot = e0.slot; G.warnAt = e0.at; }
      else if (e0.e === 'gold' || e0.e === 'goldend') G.warnSlot = -1;
    }
  }
  resize();
  raf = requestAnimationFrame(frame);
  return {
    sim: sim, debug: dbg, aim: input.aim, seed: cfg.seed, map: sim.world.mapIdx, mapName: sim.world.map.name, cfg: cfg,
    fire: function (x, y) { return sim.fire(cfg.mySeat, x, y); },
    unmount: function () {
      if (ON && !ended && cfg.mySeat >= 0) net.leave();   // leaving before 0:00 is an explicit leave (ranked after the stayers)
      if (link) link.detach();
      if (finReq) finReq.cancel();
      dead = true; cancelAnimationFrame(raf); input.destroy();
      if (ro) ro.disconnect(); else root.removeEventListener('resize', resize);
      hud.destroy(); if (rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    }
  };
}

root.Bball = { mount: mount, lobby: lobby, runFast: runFast, seedForMap: seedForMap, createSim: createSim, createBots: createBots, attachNet: attachNet, finishMatch: finishMatch, quantizePull: quantizePull, STRINGS: STRINGS, version: 'proto-3' };
})(typeof window !== 'undefined' ? window : globalThis);
