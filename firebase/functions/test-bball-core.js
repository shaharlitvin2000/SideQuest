// Unit tests for BballCore (games/bball-core.js): determinism, rollback, input acceptance, the tick rules, maps, the resolver.
// Pure node, no emulator, no network, no writes anywhere. Run: node firebase/functions/test-bball-core.js
//   --quick   skip the slow reachability search
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', '..', 'games', 'bball-core.js');
const COPY = path.join(__dirname, 'bball-core.js');
const CORE = process.env.BBALL_CORE ? path.resolve(process.env.BBALL_CORE) : SRC;   // BBALL_CORE: run the suite against another file (mutation testing)
const B = require(CORE);
const QUICK = process.argv.includes('--quick');

let fails = 0, passes = 0;
function ok(cond, label, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' | ' + label + (extra !== undefined ? ' | ' + extra : '')); if (cond) passes++; else fails++; }

const T0 = 1763112000000, BASE = T0 + B.LEAD_MS;
const atOf = (k) => BASE + k * B.STEP_MS - 350;   // an honest write: ~350 ms before the launch tick
const P4 = [{ uid: 'a', idx: 0 }, { uid: 'b', idx: 1 }, { uid: 'c', idx: 2 }, { uid: 'd', idx: 3 }];

// scripted honest-looking inputs: per player a launch every 1.0-2.4 s with a random upward pull (plus some forged extras when `junk`)
function genIn(seed, n, opts) {
  opts = opts || {};
  const r = B.rng32(seed * 7919 + 13), IN = {};
  for (let i = 0; i < n; i++) {
    const uid = P4[i].uid, rec = {};
    let k = Math.floor(r() * 250), s = 0;
    while (k <= B.MATCH_TICKS && s < 999) {
      let x = Math.round((r() * 2 - 1) * 260), y = Math.round(220 + r() * 260);
      if (x * x + y * y > 480 * 480) y = Math.floor(Math.sqrt(480 * 480 - x * x));
      rec[s] = { k, x, y, at: atOf(k) };
      s++;
      if (opts.junk && r() < 0.15) { rec[s] = { k: k + Math.floor(r() * 120), x: 10, y: 300, at: atOf(k) }; s++; }   // breaks the gap
      if (opts.junk && r() < 0.05) { rec[s] = { k: k + 130, x: 500, y: 300, at: atOf(k + 130) }; s++; }              // pull too large
      k += opts.dense ? 125 : 125 + Math.floor(r() * 175);
    }
    IN[uid] = rec;
  }
  return IN;
}
function playersN(n) { return P4.slice(0, n); }
function worldFor(seed, n, IN, map) {
  const acc = B.acceptInputs({ t0: T0, n, players: playersN(n), in: IN, l: {} });
  return B.createWorld({ seed, t0: T0, n, players: acc.players, inputs: acc.accepted, map });
}
// a bare world for rule tests: map forced, no pickups, every hoop absent unless configured, balls placed by hand
function bare(map, n) {
  const w = B.createWorld({ seed: 1, t0: T0, n: n || 2, players: playersN(n || 2), map: map || 0 });
  w.st.spots.forEach(sp => { sp.next = 1e9; });
  for (let s = 0; s < 4; s++) w.st.hoops[s] = { c: 0, anc: 0, tier: 0, ph: 0, appear: 1e9 };
  return w;
}
function liveHoop(w, slot, anc, tier) { w.st.hoops[slot] = { c: 0, anc, tier, ph: 0, appear: w.st.tick - B.GHOST_TICKS - 10 }; return B.MAPS[w.mapIdx][slot < 2 ? 'home' : 'sky'][slot & 1][anc]; }
function place(w, seat, x, y, vx, vy) { Object.assign(w.st.balls[seat], B.newBall(), { on: 1, s: 0, x, y, vx, vy, px: x, py: y, born: w.st.tick }); return w.st.balls[seat]; }

// ── 1. operation whitelist lint ──
{
  const src = fs.readFileSync(CORE, 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');   // strip comments
  const bad = [/Math\.(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|hypot|pow|random|exp|expm1|log|log2|log10|log1p|cbrt|fround)\b/, /\*\*/, /\bDate\b/, /\bperformance\b/, /\bsetTimeout\b/, /\bparseFloat\b/, /\bparseInt\b/, /\.toFixed\b/, /\bNumber\(/, /localeCompare/, /Object\.keys|Object\.values|Object\.entries/];
  const hits = bad.filter(re => re.test(code)).map(String);
  ok(hits.length === 0, 'core uses only whitelisted operations (no engine trig/pow/exp/log/random/clocks/**, no number parsing, no key-order APIs)', hits.join(' '));
  const ts = (code.match(/toString\(/g) || []).length;
  ok(ts === 1 && /hashHex[^\n]*toString\(16\)/.test(code), 'the only number-to-text conversion is hashHex (outside the simulation)', ts + ' toString calls');
}

// ── 2. the functions copy (made in phase 4) ──
if (fs.existsSync(COPY)) ok(Buffer.compare(fs.readFileSync(SRC), fs.readFileSync(COPY)) === 0, 'firebase/functions/bball-core.js is a verbatim copy of games/bball-core.js');
else console.log('SKIP | firebase/functions/bball-core.js does not exist yet (phase 4 creates it with the sync script)');

// ── 3. maps: mirror symmetry, outward normals, hoop zones ──
{
  const key = (pts) => pts.map(p => p[0] + ',' + p[1]).sort().join(';');
  let bad = [];
  B.MAPS.forEach((m) => {
    const polyKeys = m.polys.map(P => key(P.pts)), mirKeys = m.polys.map(P => key(P.pts.map(p => [B.W - p[0], p[1]])));
    mirKeys.forEach((k, i) => { if (polyKeys.indexOf(k) < 0) bad.push(m.name + ' poly ' + i); });
    const circ = (a) => a.map(o => [o.x, o.y, o.r, o.rx, o.ry].join(',')).sort().join(';');
    if (circ(m.bumpers) !== circ(m.bumpers.map(o => Object.assign({}, o, { x: B.W - o.x })))) bad.push(m.name + ' bumpers');
    if (circ(m.clouds) !== circ(m.clouds.map(o => Object.assign({}, o, { x: B.W - o.x })))) bad.push(m.name + ' clouds');
    const ud = (a) => a.map(u => [u.x0, u.y0, u.x1, u.y1].join(',')).sort().join(';');
    if (ud(m.updrafts) !== ud(m.updrafts.map(u => ({ x0: B.W - u.x1, y0: u.y0, x1: B.W - u.x0, y1: u.y1 })))) bad.push(m.name + ' updrafts');
    ['home', 'sky'].forEach(p => m[p][0].forEach((a, i) => { const b = m[p][1][i]; if (b.x !== B.W - a.x || b.y !== a.y || b.hi !== a.hi) bad.push(m.name + ' ' + p + ' ' + i); }));
    for (let j = 0; j < m.pickups.length; j += 2) if (m.pickups[j + 1].x !== B.W - m.pickups[j].x || m.pickups[j + 1].y !== m.pickups[j].y) bad.push(m.name + ' pickup ' + j);
    m.polys.forEach((P, i) => {   // convex, outward normals: every vertex is on the inner side of every edge line
      for (let e = 0; e < P.n; e++) for (let v = 0; v < P.n; v++) if ((P.ax[v] - P.ax[e]) * P.nx[e] + (P.ay[v] - P.ay[e]) * P.ny[e] > 1e-9) bad.push(m.name + ' poly ' + i + ' not convex/outward');
    });
  });
  ok(bad.length === 0, 'every map is mirror-symmetric around x = 200 (polys, bumpers, clouds, updrafts, hoop pools, pickup pairs) and every platform is convex', bad.join(' '));
  ok(B.MAPS.length === 3 && B.MAPS.map(m => m.name).join() === 'islands,balloons,towers', '3 maps at launch: Sky Islands, Balloon Garden, Wind Towers');
  ok(B.MAPS.every(m => m.home[0].length === 6 && m.sky[0].length === 4 && m.pickups.length === 6 && m.sky[0].filter(a => a.hi).length >= 2), 'pools: 6 home anchors per side, 8 sky anchors (>= 2 T4-capable per side), 6 pickup spots');
  // a hoop's whole motion range (rim circles included) stays inside its own half, clear of the banks and of every collider
  bad = [];
  B.MAPS.forEach(m => [0, 1, 2, 3].forEach(slot => {
    const pool = slot < 2 ? m.home[slot & 1] : m.sky[slot & 1];
    pool.forEach((a, anc) => [0, 1, 2, 3].forEach(tier => {
      if (slot < 2 ? tier > 1 : tier < 1 || (tier === 3 && !a.hi)) return;
      const T = B.TIERS[tier], h = { c: 0, anc, tier, ph: 0, appear: 0 }, p = { x: 0, y: 0 };
      for (let t = 0; t < T.per; t += 3) {
        B.hoopPos(m, slot, h, t, p);
        const lo = p.x - T.half - B.RIM_R, hi = p.x + T.half + B.RIM_R;
        if ((slot & 1) === 0 ? (lo < B.BANK_X || hi > B.MID_X) : (lo < B.MID_X || hi > B.W - B.BANK_X)) { bad.push(m.name + ' s' + slot + ' a' + anc + ' T' + (tier + 1) + ' half'); break; }
        const clear = (x, y) => m.polys.every(P => { let best = -1e9; for (let e = 0; e < P.n; e++) best = Math.max(best, (x - P.ax[e]) * P.nx[e] + (y - P.ay[e]) * P.ny[e]); return best > B.RIM_R + 2 * B.BALL_R; }) &&
          m.bumpers.every(q => Math.hypot(x - q.x, y - q.y) > q.r + B.RIM_R + 2 * B.BALL_R);
        if (!clear(lo + B.RIM_R, p.y) || !clear(hi - B.RIM_R, p.y)) { bad.push(m.name + ' s' + slot + ' a' + anc + ' T' + (tier + 1) + ' collider'); break; }
      }
    }));
  }));
  ok(bad.length === 0, 'every hoop instance stays in its own half and leaves a ball-wide gap to every platform / bumper over its whole motion', bad.slice(0, 8).join(' '));
}

// ── 4. seeds, seats, maps ──
{
  const counts = [0, 0, 0];
  for (let i = 0; i < 3000; i++) counts[B.mapOf(B.effSeedOf(i, T0 + i * 17))]++;
  ok(counts.every(c => c > 900), 'effSeed % 3 spreads matches over the 3 maps', counts.join('/'));
  ok(B.effSeedOf(5, T0) !== B.effSeedOf(5, T0 + 1) && B.effSeedOf(5, T0) !== B.effSeedOf(6, T0) && B.effSeedOf(5, T0) === B.effSeedOf(5, T0), 'effSeed mixes both seed and t0 (also above 2^32), and is stable');
  let perm = true;
  for (let i = 0; i < 300; i++) for (const n of [2, 3, 4]) { const xs = B.seatXs(B.effSeedOf(i, T0), n); if (xs.slice().sort((a, b) => a - b).join() !== B.SEAT_X[n].slice().sort((a, b) => a - b).join()) perm = false; }
  ok(perm, 'seatXs is always a permutation of the launcher positions for n = 2, 3, 4');
}

// ── 5. hoop instances ──
{
  let repeat = 0, t4bad = 0, mirror = 0, mirrorPos = 0, total = 0;
  const tierCount = { home: [0, 0, 0, 0], sky: [0, 0, 0, 0] };
  for (let i = 0; i < 300; i++) {
    const e = B.effSeedOf(i, T0);
    for (let m = 0; m < 3; m++) {
      for (let slot = 0; slot < 4; slot++) {
        let prev = null;
        for (let c = 0; c < 40; c++) {
          const h = prev ? B.instNext(e, m, slot, c, prev.anc) : B.instNext(e, m, slot, 0, -1);
          if (prev && h.anc === prev.anc) repeat++;
          const a = (slot < 2 ? B.MAPS[m].home : B.MAPS[m].sky)[slot & 1][h.anc];
          if (h.tier === 3 && !a.hi) t4bad++;
          if (slot < 2 ? h.tier > 1 : h.tier < 1) t4bad++;
          tierCount[slot < 2 ? 'home' : 'sky'][h.tier]++;
          prev = h; total++;
        }
      }
      [[0, 1], [2, 3]].forEach(([s0, s1]) => {
        const a = B.inst(e, m, s0, 0), b = B.inst(e, m, s1, 0);
        if (a.anc !== b.anc || a.tier !== b.tier || a.ph !== b.ph) mirror++;
        const ha = Object.assign({ appear: -38 }, a), hb = Object.assign({ appear: -38 }, b), pa = { x: 0, y: 0 }, pb = { x: 0, y: 0 };
        for (let t = 0; t < 700; t += 7) { B.hoopPos(B.MAPS[m], s0, ha, t, pa); B.hoopPos(B.MAPS[m], s1, hb, t, pb); if (Math.abs(pa.x - (B.W - pb.x)) > 1e-9 || pa.y !== pb.y) { mirrorPos++; break; } }
      });
    }
  }
  ok(repeat === 0, 'inst() never repeats the previous instance\'s anchor', repeat + ' repeats in ' + total);
  ok(t4bad === 0, 'home slots draw T1/T2 only, sky slots T2-T4, and T4 only on `hi` anchors', t4bad);
  ok(mirror === 0 && mirrorPos === 0, 'at c = 0, H1 mirrors H0 and S1 mirrors S0 exactly (anchor, tier, phase; position at every tick to 1e-9: W - x is not bit-exact)', mirror + '/' + mirrorPos);
  const hs = tierCount.home[0] / (tierCount.home[0] + tierCount.home[1]), sk = tierCount.sky.map(v => v / (tierCount.sky[1] + tierCount.sky[2] + tierCount.sky[3]));
  ok(Math.abs(hs - 0.6) < 0.03 && Math.abs(sk[1] - 0.45) < 0.04 && Math.abs(sk[3] - 0.15) < 0.04, 'tier weights about 60/40 (home) and 45/40/15 (sky)', hs.toFixed(3) + ' / ' + sk.slice(1).map(v => v.toFixed(3)).join(','));
  const e = B.effSeedOf(9, T0); let chain = B.instNext(e, 1, 2, 0, -1); for (let c = 1; c <= 25; c++) chain = B.instNext(e, 1, 2, c, chain.anc);
  ok(JSON.stringify(chain) === JSON.stringify(B.inst(e, 1, 2, 25)), 'inst(effSeed, map, slot, c) equals the step-by-step chain');
}

// ── 6. input acceptance ──
{
  const pl = playersN(2);
  const A = (rec, l, extra) => B.acceptInputs(Object.assign({ t0: T0, n: 2, players: pl, in: { a: rec }, l: l || {} }, extra || {}));
  const r = (k, x, y, at) => ({ k, x, y, at: at === undefined ? atOf(k) : at });
  // gap rule (only accepted inputs count as the predecessor)
  let res = A({ 0: r(0, 0, 400), 1: r(100, 0, 400), 2: r(124, 0, 400), 3: r(125, 0, 400), 4: r(249, 0, 400), 5: r(250, 0, 400) });
  ok(res.accepted.map(q => q.k).join() === '0,125,250' && res.rejected.filter(q => q.reason === 'gap').length === 3, 'gap: k must be >= previous accepted k + 125', res.accepted.map(q => q.k).join());
  res = A({ 0: r(0, 600, 400), 1: r(50, 0, 400), 2: r(174, 0, 400), 3: r(175, 0, 400) });
  ok(res.accepted.map(q => q.k).join() === '50,175', 'a rejected input is not a predecessor for the gap rule', res.accepted.map(q => q.k).join());
  res = A({ 7: r(300, 0, 400), 3: r(300, 10, 400) });
  ok(res.accepted.length === 1 && res.accepted[0].s === 3 && res.rejected[0].reason === 'gap', 'two launches on the same tick: the lower s wins, the other breaks the gap');
  // forged / malformed
  const forged = {
    0: r(10, 481, 0), 1: r(20, 0, -1), 2: r(30, 339, 340), 3: r(40.5, 0, 300), 4: r(50, 0.5, 300), 5: r(60, 0, 300.25), 6: { k: '70', x: 0, y: 300, at: atOf(70) },
    7: r(B.MATCH_TICKS + 1, 0, 300), 8: r(-1, 0, 300), 9: r(400, 0, 300, atOf(400) - 5000), 10: r(500, 0, 300, atOf(500) + 5000), 11: null, 12: { k: 600, x: 0, y: 300 },
    '05': r(700, 0, 300), abc: r(800, 0, 300), 1000: r(900, 0, 300), 13: r(1000, 0, 300, NaN), 14: r(1100, Infinity, 300)
  };
  res = A(forged);
  const why = {}; res.rejected.forEach(q => { why[q.id] = q.reason; });
  const want = { 0: 'pull', 1: 'pull', 2: 'pull', 3: 'malformed', 4: 'malformed', 5: 'malformed', 6: 'malformed', 7: 'time', 8: 'time', 9: 'at-slack', 10: 'at-slack', 11: 'malformed', 12: 'malformed', '05': 'bad-id', abc: 'bad-id', 1000: 'bad-id', 13: 'malformed', 14: 'malformed' };
  ok(res.accepted.length === 0 && Object.keys(want).every(k => why[k] === want[k]), 'forged inputs are all dropped with the right reason (pull > 480 / y < 0 / non-integer / text k / k out of range / at slack / bad s / malformed)', JSON.stringify(why));
  ok(A({ 0: r(B.MATCH_TICKS, 0, 300), 1: r(0, 480, 0), 2: r(200, 0, 480), 3: r(400, -288, 384) }).accepted.length === 4, 'edge values are accepted: k = 15000, |pull| = 480 exactly, y = 0');
  res = B.acceptInputs({ t0: T0, n: 2, players: pl, in: { a: { 0: r(0, 0, 400) }, zz: { 0: r(0, 0, 400), 1: r(200, 0, 400) } }, l: {} });
  ok(res.accepted.length === 1 && res.rejected.filter(q => q.uid === 'zz' && q.reason === 'not-player').length === 2, 'records of a uid that is not in cfg.players are ignored');
  res = A({ 0: r(0, 0, 400), 1: r(200, 0, 400), 2: r(400, 0, 400) }, { a: { at: atOf(200) + 1 } });
  ok(res.accepted.map(q => q.k).join() === '0,200' && res.rejected[0].reason === 'after-leave', 'inputs written after the player\'s leave are dropped');
  res = B.acceptInputs({ t0: T0, n: 2, players: { a: { i: 0 }, b: { i: 1 } }, in: { a: [r(0, 0, 400), null, r(300, 0, 400)] }, l: {} });
  ok(res.accepted.length === 2 && res.rejected.length === 1 && res.rejected[0].reason === 'malformed', 'RTDB array form (numeric keys) and the cfg.players object form are both read');
  ok(B.normPlayers([{ uid: 'q', idx: 0 }, { uid: 'p', idx: 0 }, { uid: 'r', idx: 5 }, { uid: 's', idx: 1.5 }, { uid: 'p', idx: 1 }], 2).map(p => p.uid + p.idx).join() === 'p0', 'players: one uid per index, lowest uid wins a duplicated index, bad / out-of-range indexes dropped, one seat per uid');
  // acceptance independence: changing someone else's inputs never changes my accepted set
  let dep = 0;
  for (let trial = 0; trial < 200; trial++) {
    const IN = genIn(trial, 4, { junk: true }), rnd = B.rng32(trial * 31 + 5);
    const mine = (inp) => JSON.stringify(B.acceptInputs({ t0: T0, n: 4, players: P4, in: inp, l: {} }).accepted.filter(q => q.uid === 'a'));
    const before = mine(IN), IN2 = JSON.parse(JSON.stringify(IN));
    ['b', 'c', 'd'].forEach(u => {
      const keys = Object.keys(IN2[u]);
      keys.forEach(k => { const v = rnd(); if (v < 0.2) delete IN2[u][k]; else if (v < 0.4) IN2[u][k].k = Math.floor(rnd() * 15000); else if (v < 0.5) IN2[u][k].x = 999; });
      for (let j = 0; j < 20; j++) IN2[u][900 + j] = { k: Math.floor(rnd() * 15000), x: 0, y: 300, at: atOf(Math.floor(rnd() * 15000)) };
    });
    IN2.zz = { 0: { k: 0, x: 0, y: 300, at: atOf(0) } };
    if (mine(IN2) !== before) dep++;
  }
  ok(dep === 0, 'property: mutating other seats\' inputs (200 trials) never changes my accepted set', dep);
}

// ── 7. determinism: golden hashes over 200 seeds x 3 maps ──
const GOLD_ALL = "f2b0b9fb", GOLD_PIN = "325c697c,9fa5a3c0,7220d523,bfcd70d8,1241de66,7adae86b";   // re-pinned 2026-12-05 (multi-hoop scoring: one basket per hoop slot per flight); before that 2026-11-23 (lightning only, natural scored-ball ending, golden hoop, near event); any rule / constant change must re-pin these deliberately (and bump cfg.ver)
{
  let h = 0x811C9DC5 | 0, h2 = 0x811C9DC5 | 0, pins = [], scored = 0, blocked = 0, upFlags = 0;
  const t = Date.now();
  for (let seed = 1; seed <= 200; seed++) for (let m = 0; m < 3; m++) {
    const n = 2 + (seed + m) % 3, IN = genIn(seed * 3 + m, n, { junk: seed % 4 === 0 });
    const w0 = worldFor(seed, n, IN, m); w0.log = []; const w = B.runToEnd(w0), fh = B.stateHash(w);
    w.log.forEach(e => { if (e.e === 'blocked') blocked++; });
    w.st.pl.forEach(p => { scored += p.baskets; });
    for (let i = 0; i < 8; i++) h = Math.imul(h ^ fh.charCodeAt(i), 16777619);
    const w2 = B.runToEnd(worldFor(seed, n, IN, m)), fh2 = B.stateHash(w2);
    for (let i = 0; i < 8; i++) h2 = Math.imul(h2 ^ fh2.charCodeAt(i), 16777619);
    if (seed <= 2) pins.push(fh);
  }
  const all = ('00000000' + (h >>> 0).toString(16)).slice(-8), all2 = ('00000000' + (h2 >>> 0).toString(16)).slice(-8);
  ok(all === all2, 'golden: 600 full matches give identical final hashes on a re-run', all + ', ' + scored + ' baskets, ' + (Date.now() - t) + ' ms for 1200 replays');
  ok(scored > 600, 'the scripted matches actually score (the golden table exercises scoring, streaks and respawns)', scored);
  ok(blocked > 0 && blocked < scored, 'the up-pass taint fires in real play but rarely (blocked fall-backs vs baskets)', blocked + ' blocked vs ' + scored + ' baskets');
  if (GOLD_ALL) {
    ok(all === GOLD_ALL, 'golden: combined final hash over 200 seeds x 3 maps equals the pinned value', all + ' vs ' + GOLD_ALL);
    ok(pins.join(',') === GOLD_PIN, 'golden: pinned per-match hashes (seeds 1-2, every map)', pins.join(','));
  } else console.log('GOLDEN | GOLD_ALL = ' + JSON.stringify(all) + ', GOLD_PIN = ' + JSON.stringify(pins.join(',')));
}

// ── 8. order independence (RTDB key order, player order, object vs array form) ──
{
  let diff = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const n = 2 + seed % 3, IN = genIn(seed, n, { junk: true }), pl = playersN(n);
    const base = JSON.stringify(B.resolveMatch({ seed, t0: T0, n, players: pl, in: IN, l: {} }));
    const rnd = B.rng32(seed);
    const shuf = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const IN2 = {}; shuf(Object.keys(IN)).forEach(u => { IN2[u] = {}; shuf(Object.keys(IN[u])).forEach(k => { const v = IN[u][k]; IN2[u][k] = { at: v.at, y: v.y, x: v.x, k: v.k }; }); });
    const plObj = {}; shuf(pl).forEach(p => { plObj[p.uid] = { i: p.idx, name: 'x' }; });
    const r2 = JSON.stringify(B.resolveMatch({ seed, t0: T0, n, players: shuf(pl), in: IN2, l: {} }));
    const r3 = JSON.stringify(B.resolveMatch({ seed, t0: T0, n, players: plObj, in: IN2, l: {} }));
    if (r2 !== base || r3 !== base) diff++;
  }
  ok(diff === 0, 'shuffled RTDB key order / field order / player order / cfg.players object form give the identical result and hash', diff);
}

// ── 9. snapshot / restore and late delivery with rollback ──
{
  const IN = genIn(77, 4, {}), w = worldFor(77, 4, IN, 1);
  B.runTo(w, 5000);
  const snap = B.snapshot(w), hs = B.stateHash(w);
  B.runToEnd(w); const end1 = B.stateHash(w);
  B.restore(w, snap);
  ok(B.stateHash(w) === hs, 'restore() brings back the exact snapshot state');
  B.runToEnd(w);
  const fresh = worldFor(77, 4, IN, 1); B.restore(fresh, snap); B.runToEnd(fresh);
  ok(B.stateHash(w) === end1 && B.stateHash(fresh) === end1, 'snapshot -> restore -> re-simulate equals the straight run (same world and a fresh world)');
  B.runTo(w, 100); snap.balls[0].x = 1e9; snap.pl[0].score = 999;
  const w3 = worldFor(77, 4, IN, 1); B.runTo(w3, 5000);
  ok(B.stateHash(w3) === hs, 'a snapshot is a deep copy (mutating it does not reach any world)');

  // late delivery: each input reaches this client 0..2.5 s after its tick (some on time); the client keeps a snapshot every 25 ticks,
  // and on every late arrival restores the newest snapshot at or before k and re-simulates to the present
  let bad = 0, rollbacks = 0;
  for (let seed = 1; seed <= 15; seed++) {
    const n = 2 + seed % 3, ins = genIn(seed * 101, n, { junk: true }), pl = playersN(n), acc = B.acceptInputs({ t0: T0, n, players: pl, in: ins, l: {} });
    const ontime = B.createWorld({ seed, t0: T0, n, players: pl, inputs: acc.accepted }); B.runToEnd(ontime);
    const rnd = B.rng32(seed * 9 + 1), arrive = acc.accepted.map(q => ({ q, t: q.k - 40 + (rnd() < 0.5 ? 0 : Math.floor(rnd() * 350)) })).sort((a, b) => a.t - b.t);
    const w = B.createWorld({ seed, t0: T0, n, players: pl, inputs: [] }), snaps = [], known = [];
    let ai = 0;
    for (let tick = 0; tick <= B.END_TICK + 1; tick++) {
      let late = null;
      while (ai < arrive.length && arrive[ai].t <= tick) { const q = arrive[ai].q; known.push(q); if (q.k < w.st.tick) late = late === null ? q.k : Math.min(late, q.k); ai++; }
      if (known.length) B.setInputs(w, known);
      if (late !== null) {
        rollbacks++;
        let s = snaps.length - 1; while (s >= 0 && snaps[s].tick > late) s--;
        const now = w.st.tick; snaps.length = s + 1;
        B.restore(w, snaps[s]);
        while (w.st.tick < now) { if (w.st.tick % 25 === 0 && (!snaps.length || snaps[snaps.length - 1].tick < w.st.tick)) snaps.push(B.snapshot(w)); B.step(w); }
      }
      if (w.st.tick % 25 === 0 && (!snaps.length || snaps[snaps.length - 1].tick < w.st.tick)) snaps.push(B.snapshot(w));
      if (w.st.tick <= B.END_TICK) B.step(w);
    }
    if (B.stateHash(w) !== B.stateHash(ontime)) bad++;
  }
  ok(bad === 0 && rollbacks > 100, 'late delivery with snapshot rollback ends in the same hash as on-time delivery (15 matches)', bad + ' mismatches, ' + rollbacks + ' rollbacks');
}

// ── 10. launches, retire, life cycle ──
{
  const w = bare(0); w.log = [];
  B.setInputs(w, [{ k: 0, seat: 0, s: 0, x: 0, y: 480 }, { k: 125, seat: 0, s: 1, x: 40, y: 480 }]);
  w.st.pl[0].streak = 3;
  ok(B.ballState(w, 0) === 'windup', 'ballState: a pending launch within the windup shows as windup');
  B.runTo(w, 125);
  ok(w.st.balls[0].on && B.ballState(w, 0) === 'flying' && w.st.balls[0].s === 0, 'a full-power shot is still flying after 1 s');
  B.step(w);
  const ret = w.log.filter(e => e.e === 'end' && e.why === 'retire');
  ok(ret.length === 1 && ret[0].miss === 1 && w.st.pl[0].streak === 0 && w.st.pl[0].misses === 1 && w.st.balls[0].s === 1 && w.st.pl[0].shots === 2 && w.st.balls[0].born === 125,
    'retire-on-relaunch: the old ball is retired as a miss (streak 3 -> 0) and the new ball fires at k', JSON.stringify(ret));
  ok(w.st.balls.length === 2, 'one physical ball per seat, so a player\'s own balls can never touch each other');
  // a launch beyond MATCH_TICKS is never applied even if it reaches the sim
  const w2 = bare(0); B.setInputs(w2, [{ k: B.MATCH_TICKS + 1, seat: 0, s: 0, x: 0, y: 400 }]); B.runToEnd(w2);
  ok(w2.st.pl[0].shots === 0, 'the sim itself never fires a launch after MATCH_TICKS');
}

// ── 11. scoring rules ──
{
  // two balls cross the same hoop on the same tick: both score, the slot respawns once
  const w = bare(0); w.log = [];
  const a = liveHoop(w, 0, 0, 0);
  place(w, 0, a.x - 18, a.y - 1, 0, 2); place(w, 1, a.x + 18, a.y - 1, 0, 2);
  const t = w.st.tick; B.step(w);
  ok(w.st.pl[0].baskets === 1 && w.st.pl[1].baskets === 1 && w.st.pl[0].score === 2 && w.st.pl[1].score === 2, 'two balls crossing the same hoop on the same tick both score');
  ok(w.st.hoops[0].c === 1 && w.st.hoops[0].appear === t + B.HOOP_GAP && w.log.filter(e => e.e === 'hoop').length === 1, 'and the slot respawns exactly once (c 0 -> 1, appears HOOP_GAP later)');
  // phase order: a crossing on the ball's last tick of life still scores (scoring runs before endings), and is not a miss
  const wl = bare(0), al = liveHoop(wl, 0, 0, 0); const bl = place(wl, 0, al.x, al.y - 1, 0, 2); bl.born = wl.st.tick - B.LIFE_TICKS; B.step(wl);
  ok(wl.st.pl[0].baskets === 1 && wl.st.pl[0].misses === 0 && !wl.st.balls[0].on, 'phase order: a basket on the ball\'s final tick (6 s cap) counts; the ending comes after scoring');
  // phase order: an orb taken on the tick of the crossing already applies (pickups before scoring)
  const wp = bare(0), ap = liveHoop(wp, 0, 0, 0); wp.map = Object.assign({}, wp.map, { pickups: [{ x: ap.x, y: ap.y + 1 }].concat(wp.map.pickups.slice(1)) });
  wp.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 0, cnt: 1 }; place(wp, 0, ap.x, ap.y - 1, 0, 2); B.step(wp);
  ok(wp.st.pl[0].score === 3 && wp.st.balls[0].light === 1, 'phase order: a lightning orb taken on the scoring tick adds its +1 to that basket (pickups run before scoring)', wp.st.pl[0].score);
  // the hoop's frame: a rising drone that scoops a ball hovering just above its rim line scores (relative downward crossing)
  {
    const wf = bare(0); wf.st.hoops[2] = { c: 0, anc: 2, tier: 2, ph: 0, appear: -1000 };
    const p = { x: 0, y: 0 }, q = { x: 0, y: 0 };
    let guard = 0; do { B.step(wf); B.hoopPos(wf.map, 2, wf.st.hoops[2], wf.st.tick, p); B.hoopPos(wf.map, 2, wf.st.hoops[2], wf.st.tick - 1, q); } while (q.y - p.y < 0.4 && ++guard < 1000);
    const d = q.y - p.y; place(wf, 0, q.x, q.y - d / 2, p.x - q.x, -B.G_T); B.step(wf);
    ok(guard < 1000 && wf.st.pl[0].baskets === 1, 'scoring is judged in the hoop\'s frame: a rising drone scooping a near-still ball scores', 'hoop rise ' + d.toFixed(3) + '/tick');
  }
  // a ball scores at most once
  w.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: -1000 };
  const b = w.st.balls[0]; b.x = a.x; b.y = a.y - 1; b.vx = 0; b.vy = 2;
  B.step(w);
  ok(w.st.pl[0].baskets === 1, 'a ball that already scored cannot score again');
  // rim edge: |relX*| <= rimHalf - 0.5 * BALL_R
  const lim = B.TIERS[0].half - 0.5 * B.BALL_R, w2 = bare(0), a2 = liveHoop(w2, 0, 0, 0);
  const open = B.TIERS[0].half - B.RIM_R - B.BALL_R;
  place(w2, 0, a2.x + open - 0.5, a2.y - 1, 0, 2); place(w2, 1, a2.x - B.TIERS[0].half - B.RIM_R - B.BALL_R - 0.5, a2.y - 1, 0, 2); B.step(w2);
  ok(lim > open && w2.st.pl[0].baskets === 1 && w2.st.pl[1].baskets === 0, 'a crossing inside the rim opening (half - RIM_R - r) scores, one outside the rim does not (the rims, not the half - 0.5 r line, bound the opening)', 'opening ' + open + ', line ' + lim);
  // upward crossing does not score
  const w3 = bare(0), a3 = liveHoop(w3, 0, 0, 0); place(w3, 0, a3.x, a3.y + 1, 0, -3); B.step(w3);
  ok(w3.st.pl[0].baskets === 0, 'passing up through the hoop does not score');
  // up-pass taint: going UP through the opening taints the ball for that hoop instance; falling back through while still inside
  // ZONE = max(2 * half, 60) of the hoop centre is not a basket; once it has left the zone a later downward pass scores normally
  const upThrough = (w0, slot, a0, rise) => { const bb = place(w0, 0, a0.x, a0.y + 20, 0, -Math.sqrt(2 * B.G_T * (rise + 20))); return bb; };
  {
    // (a) rise up through the rim, fall back down through it: not a basket, no streak change; it ends later as a normal miss
    const v = bare(0); v.log = []; const a0 = liveHoop(v, 0, 0, 0); v.st.pl[0].streak = 2;
    const bb = upThrough(v, 0, a0, 60);
    let passedUp = false, cameDown = false;
    for (let i = 0; i < 400 && bb.on; i++) { B.step(v); if (bb.y < a0.y - 30) passedUp = true; if (passedUp && bb.y > a0.y + 30) { cameDown = true; break; } }
    ok(passedUp && cameDown && bb.up[0] === 0 && v.st.pl[0].baskets === 0 && v.st.pl[0].score === 0 && v.st.pl[0].streak === 2 && v.st.pl[0].misses === 0 && !v.log.some(e => e.e === 'score'),
      'up-pass (a): up through the rim and straight back down through it inside the zone is not a basket: 0 points, streak untouched at that moment', 'up=' + bb.up.join(','));
    while (bb.on) B.step(v);
    ok(v.st.pl[0].streak === 0 && v.st.pl[0].misses === 1 && v.log.some(e => e.e === 'end' && e.miss === 1 && e.why === 'bottom'), 'up-pass (a): the ball then ends as a normal miss (it never scored)');
    // (b) up through, leave the zone (a high shot rising past ZONE above the rim), come back down through the opening: scores
    const zT1 = Math.max(2 * B.TIERS[0].half, B.ZONE_MIN), hz = bare(0); hz.log = []; const az = liveHoop(hz, 0, 0, 0), bz = upThrough(hz, 0, az, zT1 + 25);
    let left = false; for (let i = 0; i < 500 && bz.on && !hz.st.pl[0].baskets; i++) { B.step(hz); if (Math.hypot(bz.x - az.x, bz.y - az.y) > zT1) left = true; }
    ok(left && hz.st.pl[0].baskets === 1 && hz.st.pl[0].score === 2 && !hz.log.some(e => e.e === 'blocked'), 'up-pass (b): up through, out of the zone, back down through the opening scores normally');
    // boundary: an apex just inside the zone stays tainted, just outside clears
    const apex = (rise) => { const v = bare(0); const a = liveHoop(v, 0, 0, 0); upThrough(v, 0, a, rise); for (let i = 0; i < 500 && v.st.balls[0].on && !v.st.pl[0].baskets; i++) B.step(v); return v.st.pl[0].baskets; };
    ok(apex(zT1 - 6) === 0 && apex(zT1 + 6) === 1, 'up-pass zone boundary: apex ' + (zT1 - 6) + ' above the rim is blocked, ' + (zT1 + 6) + ' scores (ZONE ' + zT1 + ' for T1)');
    // (b2) a ball that rises BESIDE the hoop (outside the rims) and comes down through it from above still scores
    let scoredBeside = 0, wentBeside = false;
    for (let vx = -0.05; vx >= -2 && !scoredBeside; vx -= 0.01) {
      const u = bare(0), au = liveHoop(u, 0, 0, 0), bu = place(u, 0, au.x + 60, au.y + 20, vx, -Math.sqrt(2 * B.G_T * 80));
      let beside = true;
      for (let i = 0; i < 300 && bu.on && !u.st.pl[0].baskets; i++) { const py = bu.y; B.step(u); if (py >= au.y && bu.y < au.y && Math.abs(bu.x - au.x) <= B.TIERS[0].half + B.RIM_R + B.BALL_R) beside = false; }
      if (u.st.pl[0].baskets && beside && bu.up[0] === -1) { scoredBeside = u.st.pl[0].score; wentBeside = true; }
    }
    ok(wentBeside && scoredBeside === 2, 'up-pass (c): a ball rising beside the hoop and dropping through it from above still scores normally');
    const d0 = bare(0), ad = liveHoop(d0, 0, 0, 0); place(d0, 0, ad.x, ad.y - 1, 0, 2); B.step(d0);
    ok(d0.st.pl[0].baskets === 1 && d0.st.balls[0].up[0] === -1, 'up-pass (c): a plain downward crossing still scores');
    // (d) the taint belongs to ONE hoop instance: after the slot respawns (c + 1), the same ball can score on the new instance
    const r = bare(0); const ar = liveHoop(r, 0, 0, 0); const br = upThrough(r, 0, ar, 60);
    while (!(br.y < ar.y - 40)) B.step(r);
    ok(br.up[0] === 0, 'up-pass (d): the ball is tainted for instance c = 0');
    place(r, 1, ar.x, ar.y - 1, 0, 2); B.step(r);                                     // another player scores: the slot respawns once
    ok(r.st.hoops[0].c === 1 && r.st.pl[1].baskets === 1, 'up-pass (d): another ball scores and the slot respawns to c = 1');
    Object.assign(r.st.hoops[0], { anc: 0, tier: 0, appear: r.st.tick - B.GHOST_TICKS - 1 });   // the new instance (c = 1) put on the same spot, already live
    for (let i = 0; i < 300 && br.on && !r.st.pl[0].baskets; i++) B.step(r);
    ok(r.st.pl[0].baskets === 1 && r.st.pl[0].score === 2, 'up-pass (d): the tainted ball scores on the respawned instance without leaving the zone (the taint does not carry over)');
    // a ghost counts for the mark too: rising through a hoop during its ghost period still forbids the later fall-through
    const g = bare(0); g.log = []; g.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: g.st.tick }; const ag = B.MAPS[0].home[0][0], bg = upThrough(g, 0, ag, 50);
    for (let i = 0; i < 400 && bg.on; i++) B.step(g);
    ok(g.st.pl[0].baskets === 0 && g.log.some(e => e.e === 'blocked'), 'up-pass: rising through a ghost hoop also taints the ball (no basket when it falls straight back once the hoop is live)');
    // (e) the taint is part of snapshot / restore and of the state hash
    const s = bare(0); const as = liveHoop(s, 0, 0, 0); const bs = upThrough(s, 0, as, 60);
    while (!(bs.y < as.y - 40)) B.step(s);
    const snap = B.snapshot(s), hBefore = B.stateHash(s);
    B.runTo(s, s.st.tick + 300); const hEnd = B.stateHash(s);
    const s2 = bare(0); liveHoop(s2, 0, 0, 0); B.restore(s2, snap); const hRestored = B.stateHash(s2); B.runTo(s2, s2.st.tick + 300);
    snap.balls[0].up[0] = 7;
    const s3 = bare(0); B.restore(s3, snap); const s4 = bare(0); B.restore(s4, snap); s4.st.balls[0].up[0] = -1;
    ok(hRestored === hBefore && B.stateHash(s2) === hEnd && s2.st.pl[0].baskets === 0 && s.st.balls[0].up[0] !== 7 && B.stateHash(s3) !== B.stateHash(s4),
      'up-pass (e): the taint survives snapshot -> restore (same end hash, still no basket), snapshots deep-copy it, and stateHash covers it');
  }
  // ghost period
  const w4 = bare(0); w4.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: w4.st.tick - 5 };
  const a4 = B.MAPS[0].home[0][0]; place(w4, 0, a4.x, a4.y - 1, 0, 2); B.step(w4);
  const w5 = bare(0); w5.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: w5.st.tick - B.GHOST_TICKS }; place(w5, 0, a4.x, a4.y - 1, 0, 2); B.step(w5);
  const w6 = bare(0); w6.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: w6.st.tick - 5 }; place(w6, 0, a4.x - B.TIERS[0].half, a4.y - 13, 0, 3); B.step(w6);
  ok(w4.st.pl[0].baskets === 0 && w5.st.pl[0].baskets === 1 && w6.st.balls[0].vy > 0, 'a ghost hoop (first 0.3 s) has no scoring and no rims; it scores from GHOST_TICKS on');
  const w7 = bare(0); w7.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: w7.st.tick + 1 }; place(w7, 0, a4.x, a4.y - 1, 0, 2); B.step(w7);
  ok(w7.st.pl[0].baskets === 0, 'a hoop in its respawn gap does not exist');
  // rims bounce: a ball dropped onto a rim end does not pass through it
  const w8 = bare(0), a8 = liveHoop(w8, 0, 0, 0); place(w8, 0, a8.x - B.TIERS[0].half, a8.y - 20, 0, 3); for (let i = 0; i < 6; i++) B.step(w8);
  ok(w8.st.balls[0].vy < 0 || w8.st.balls[0].y < a8.y - 13, 'a ball falling onto a rim end bounces off it');
  // scoring in the hoop's frame for a moving hoop: a ball held still on the rim line by the test while the hoop moves through it does not score
  const w9 = bare(0); w9.st.hoops[2] = { c: 0, anc: 2, tier: 2, ph: 0, appear: -1000 };
  let moved = 0; for (let i = 0; i < 300; i++) { const p = { x: 0, y: 0 }; B.hoopPos(w9.map, 2, w9.st.hoops[2], w9.st.tick, p); place(w9, 0, p.x, p.y - 30, 0, 0); B.step(w9); moved += w9.st.pl[0].baskets; }
  ok(moved === 0, 'a ball riding above a moving hoop never scores by the hoop moving under it sideways');
}

// ── 12. streak and points ──
{
  const pts = [];
  const w = bare(0);
  for (let i = 0; i < 6; i++) { const a = liveHoop(w, 0, 0, 0); place(w, 0, a.x, a.y - 1, 0, 2); const before = w.st.pl[0].score; B.step(w); pts.push(w.st.pl[0].score - before); w.st.balls[0].on = 0; }
  ok(pts.join() === '2,3,4,5,6,6' && w.st.pl[0].streak === 6 && w.st.pl[0].best === 6, 'streak bonus +min(s - 1, 4): T1 baskets in a row score 2,3,4,5,6,6', pts.join());
  const tierPts = [0, 1, 2, 3].map(tier => { const v = bare(0), slot = tier === 0 ? 0 : 2, anc = tier === 3 ? 0 : 2; v.st.hoops[slot] = { c: 0, anc, tier, ph: 0, appear: -1000 }; const p = { x: 0, y: 0 }, q = { x: 0, y: 0 }; B.hoopPos(v.map, slot, v.st.hoops[slot], v.st.tick, p); B.hoopPos(v.map, slot, v.st.hoops[slot], v.st.tick - 1, q); place(v, 0, q.x, q.y - 0.5, p.x - q.x, (p.y - q.y) + 1 - B.G_T); B.step(v); return v.st.pl[0].score; });
  ok(tierPts.join() === '2,3,5,8', 'tier points T1 2, T2 3, T3 5, T4 8', tierPts.join());
  // every miss kind resets the streak
  const kinds = {
    bottom: (v) => place(v, 0, 200, B.OUT_BOTTOM + 1, 0, 1),
    time: (v) => { const b = place(v, 0, 200, 200, 0, -1); b.born = v.st.tick - B.LIFE_TICKS; },
    rest: (v) => { const b = place(v, 0, 200, 100, 0, 0); b.rest = B.REST_TICKS - 1; },
    retire: (v) => { place(v, 0, 200, 300, 0, -3); B.setInputs(v, [{ k: v.st.tick, seat: 0, s: 1, x: 0, y: 300 }]); }
  };
  const res = {};
  Object.keys(kinds).forEach(k => { const v = bare(0); v.log = []; v.st.pl[0].streak = 4; kinds[k](v); B.step(v); res[k] = v.st.pl[0].streak === 0 && v.st.pl[0].misses === 1 && v.log.some(e => e.e === 'end' && e.miss === 1 && e.why === k); });
  ok(Object.keys(res).every(k => res[k]), 'a miss of every kind (bottom, 6 s, at rest, retired; there is no top exit any more) resets the streak to 0', JSON.stringify(res));
  // a scored ball keeps falling and bouncing naturally; it ends by a normal ending, its owner's relaunch (never a miss) or the SCORE_LINGER cap
  {
    // test-only shelf: a flat platform under a hoop so a scored ball cannot drop out of the bottom
    const shelf = (w, a) => { w.map = Object.assign({}, w.map, { polys: w.map.polys.concat([{ n: 4, ax: [a.x - 60, a.x + 60, a.x + 60, a.x - 60], ay: [a.y + 40, a.y + 40, a.y + 60, a.y + 60], ex: [120, 0, -120, 0], ey: [0, 20, 0, -20], l2: [14400, 400, 14400, 400], nx: [0, 1, 0, -1], ny: [-1, 0, 1, 0], x0: a.x - 60, y0: a.y + 40, x1: a.x + 60, y1: a.y + 60, pts: [] }]) }); };
    // held up by a platform under the hoop so it cannot leave through the bottom: still alive 100 ticks after the basket, ended by the cap
    const v = bare(0); v.log = []; const a = liveHoop(v, 0, 0, 0);
    shelf(v, a);
    const bv = place(v, 0, a.x, a.y - 1, 0, 2); B.step(v); const tScore = v.st.tick - 1;
    let bounced = false, alive100 = false;
    for (let i = 0; i < 400 && bv.on; i++) { const vy = bv.vy; B.step(v); if (vy > 0 && bv.vy < 0) bounced = true; if (v.st.tick - 1 - tScore === 100) alive100 = bv.on; }
    const end = v.log.find(e => e.e === 'end');
    ok(v.st.pl[0].baskets === 1 && bounced && alive100, 'a scored ball keeps falling and bouncing: still alive 100 ticks after the basket when it has not left the bottom');
    ok(end && end.why === 'done' && end.t - tScore === B.SCORE_LINGER && end.miss === 0 && v.st.pl[0].misses === 0 && v.st.pl[0].streak === 1, 'it ends by the hard cap exactly SCORE_LINGER (' + B.SCORE_LINGER + ') ticks after the basket, and that is not a miss', end && (end.why + ' at +' + (end.t - tScore)));
    // a normal ending (out of the bottom) before the cap also ends it, without a miss
    const u = bare(0); u.log = []; const au = liveHoop(u, 0, 0, 0); const bu = place(u, 0, au.x, au.y - 1, 0, 2); B.step(u); for (let i = 0; i < 300 && bu.on; i++) B.step(u);
    const eu = u.log.find(e => e.e === 'end');
    ok(eu && eu.why === 'bottom' && eu.miss === 0 && u.st.pl[0].misses === 0, 'a scored ball that drops out of the bottom first ends there, not a miss', eu && eu.why);
    // relaunch as soon as the 1 s gap allows retires the still-falling scored ball, without a miss; the new ball fires normally
    const r = bare(0); r.log = []; const ar = liveHoop(r, 0, 0, 0); shelf(r, ar);
    B.setInputs(r, [{ k: 0, seat: 0, s: 0, x: 0, y: 300 }, { k: B.MIN_GAP_TICKS, seat: 0, s: 1, x: 0, y: 300 }]); B.step(r);
    const br = r.st.balls[0]; br.x = ar.x; br.y = ar.y - 1; br.vx = 0; br.vy = 2; br.px = br.x; br.py = br.y; B.step(r);   // that first ball scores at tick 1
    B.runTo(r, B.MIN_GAP_TICKS); const stillOn = br.on && br.scored === 1; B.step(r);
    const er = r.log.find(e => e.e === 'end');
    ok(stillOn && er && er.why === 'retire' && er.miss === 0 && r.st.pl[0].misses === 0 && r.st.pl[0].streak === 1 && br.on && br.scored === 0 && br.s === 1 && br.born === B.MIN_GAP_TICKS,
      'the owner can relaunch as soon as the 1 s gap allows: it retires the scored ball (not a miss) and the new ball fires');
    const acc = B.acceptInputs({ t0: T0, n: 2, players: playersN(2), in: { a: { 0: { k: 0, x: 0, y: 300, at: atOf(0) }, 1: { k: B.MIN_GAP_TICKS, x: 0, y: 300, at: atOf(B.MIN_GAP_TICKS) } } }, l: {} });
    ok(acc.accepted.length === 2, 'acceptance does not look at the scored ball (a pure function of own inputs)');
    // while it falls, a scored ball can still score on ANOTHER hoop (one basket per hoop slot per flight), never takes an orb and never nudges
    const q = bare(0); q.log = []; const aq = liveHoop(q, 0, 0, 0), H1 = liveHoop(q, 1, 0, 0);
    const bq = place(q, 0, aq.x, aq.y - 1, 0, 2); B.step(q);
    bq.x = H1.x; bq.y = H1.y - 1; bq.vx = 0; bq.vy = 2; bq.px = bq.x; bq.py = bq.y; B.step(q);
    const twoHoops = q.st.pl[0].baskets === 2 && q.log.filter(e => e.e === 'score').length === 2;
    const A0 = liveHoop(q, 0, 0, 0); bq.x = A0.x; bq.y = A0.y - 1; bq.vx = 0; bq.vy = 2; bq.px = bq.x; bq.py = bq.y; B.step(q);   // slot 0 again: no
    const sp0 = B.MAPS[0].pickups[0]; q.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 1e9, cnt: 1 }; bq.x = sp0.x; bq.y = sp0.y; bq.vx = 0; bq.vy = 0; B.step(q);
    const q2 = bare(0); q2.log = []; const a2 = liveHoop(q2, 0, 0, 0); const b2 = place(q2, 0, a2.x, a2.y - 1, 0, 2); B.step(q2);
    b2.x = 200; b2.y = 300; b2.vx = 3; b2.vy = 0; place(q2, 1, 214, 300, -3, 0); B.step(q2);
    ok(twoHoops && q.st.pl[0].baskets === 2 && q.log.filter(e => e.e === 'score').length === 2, 'a scored ball scores again through a second hoop, but never twice on the same hoop slot', q.st.pl[0].baskets);
    ok(q.st.spots[0].on === 1 && bq.light === 0, 'a scored ball never takes an orb', q.st.spots[0].on);
    ok(!q2.log.some(e => e.e === 'nudge') && b2.vx === 3, 'a scored ball never nudges or is nudged');
  }
  // buzzer window
  const z = bare(0); z.st.pl[0].streak = 2; B.setInputs(z, [{ k: B.MATCH_TICKS, seat: 0, s: 0, x: 0, y: 480 }]); B.runTo(z, B.MATCH_TICKS);
  B.runTo(z, B.END_TICK - 200); const zb = z.st.balls[0]; zb.x = 200; zb.y = 300; zb.vx = 0; zb.vy = -B.G_T * 101; zb.born = z.st.tick;   // keep it in the air past the end
  B.runToEnd(z);
  ok(z.st.tick === B.END_TICK + 1 && z.st.balls[0].on && z.st.pl[0].streak === 2 && z.st.pl[0].misses === 0, 'a ball still flying when the buzzer window closes neither counts nor breaks the streak');
  const zz = bare(0); B.runTo(zz, B.MATCH_TICKS + 200); const ah = liveHoop(zz, 0, 0, 0); place(zz, 0, ah.x, ah.y - 1, 0, 2); B.step(zz);
  const zl = bare(0); B.runTo(zl, B.END_TICK + 1); const al = liveHoop(zl, 0, 0, 0); place(zl, 0, al.x, al.y - 1, 0, 2); B.step(zl);
  ok(zz.st.pl[0].baskets === 1 && zl.st.pl[0].baskets === 0 && zl.st.tick === B.END_TICK + 1, 'baskets in the 3 s buzzer window count; nothing is simulated after END_TICK');
}

// ── 12b. golden hoop ──
{
  const GT = B.goldTicks();
  ok(GT.join() === '2500,5625,8750,11875' && GT.every(x => x < B.MATCH_TICKS - B.GOLD_QUIET) && GT.every((x, i) => B.goldEventAt(x) === i) && B.goldEventAt(2501) === -1 && B.goldEventAt(GT[3] + B.GOLD_PERIOD) === -1,
    'gold schedule: 20 s, then every 25 s, none in the last 10 s (4 events per match)', GT.join());
  const cnt = [0, 0, 0, 0]; for (let i = 0; i < 4000; i++) cnt[B.goldSlot(B.effSeedOf(i, T0), i % 4)]++;
  ok(cnt.every(v => v > 850 && v < 1150) && B.goldSlot(B.effSeedOf(3, T0), 2) === B.goldSlot(B.effSeedOf(3, T0), 2), 'gold slot: seeded, deterministic, all 4 slots about equally likely', cnt.join('/'));
  // the event fires at its tick on the slot from the seed, with a 2 s warning first (log only)
  const w = B.createWorld({ seed: 11, t0: T0, n: 2, players: playersN(2) }); w.log = [];
  B.runTo(w, GT[0] - B.GOLD_WARN); const preHash = B.stateHash(w); B.step(w);
  const warn = w.log.find(e => e.e === 'goldwarn');
  const wNo = B.createWorld({ seed: 11, t0: T0, n: 2, players: playersN(2) }); B.runTo(wNo, GT[0] - B.GOLD_WARN + 1);
  ok(warn && warn.t === GT[0] - B.GOLD_WARN && warn.slot === B.goldSlot(w.effSeed, 0) && B.stateHash(wNo) === B.stateHash(w) && w.st.gold.slot === -1, 'goldwarn is a log event 2 s ahead with the slot; it changes no state');
  B.runTo(w, GT[0] + 1);
  const ev = w.log.find(e => e.e === 'gold'), sl = B.goldSlot(w.effSeed, 0);
  ok(ev && ev.t === GT[0] && w.st.gold.slot === sl && w.st.gold.c === w.st.hoops[sl].c && w.st.gold.until === GT[0] + B.GOLD_TICKS, 'gold event: at its tick the seeded slot\'s instance turns gold for GOLD_TICKS');
  // points: 2 x tier + streak + lightning (only the tier points double)
  const goldShot = (opts) => {
    const v = bare(0); v.log = []; const a = liveHoop(v, 0, 0, opts.tier || 0);
    v.st.pl[0].streak = opts.streak || 0;
    v.st.gold = { slot: 0, c: v.st.hoops[0].c, until: v.st.tick + (opts.left === undefined ? 100 : opts.left) };
    const b = place(v, 0, a.x - (opts.two ? 15 : 0), a.y - 1, 0, 2); if (opts.light) b.light = 1;
    if (opts.two) place(v, 1, a.x + 15, a.y - 1, 0, 2);
    B.step(v); return v;
  };
  const g1 = goldShot({}), g2 = goldShot({ streak: 3, light: 1 }), gT4 = (() => { const v = bare(0); v.log = []; v.st.hoops[2] = { c: 0, anc: 0, tier: 3, ph: 0, appear: -1000 }; v.st.gold = { slot: 2, c: 0, until: v.st.tick + 100 }; const p = { x: 0, y: 0 }, q = { x: 0, y: 0 }; B.hoopPos(v.map, 2, v.st.hoops[2], v.st.tick, p); B.hoopPos(v.map, 2, v.st.hoops[2], v.st.tick - 1, q); place(v, 0, q.x, q.y - 0.5, p.x - q.x, (p.y - q.y) + 1 - B.G_T); B.step(v); return v; })();
  ok(g1.st.pl[0].score === 2 * B.GOLD_MULT && g2.st.pl[0].score === (2 + 3 + 1) * B.GOLD_MULT && gT4.st.pl[0].score === 8 * B.GOLD_MULT && B.GOLD_MULT === 3, 'gold basket = 3 x (tier + streak bonus + lightning): T1 6, T1 with streak 4 and lightning 18, T4 24', [g1.st.pl[0].score, g2.st.pl[0].score, gT4.st.pl[0].score].join(','));
  const se = g1.log.find(e => e.e === 'score'), ge = g1.log.find(e => e.e === 'goldend');
  ok(se && se.gold === 1 && ge && ge.taken === 1 && ge.slot === 0 && g1.st.gold.slot === -1, 'the score event carries gold: 1; the first basket uses the gold up (goldend taken 1)');
  const plainEv = (() => { const v = bare(0); v.log = []; const a = liveHoop(v, 0, 0, 0); place(v, 0, a.x, a.y - 1, 0, 2); B.step(v); return v.log.find(e => e.e === 'score'); })();
  ok(plainEv.gold === 0 && plainEv.pts === 2, 'a normal basket carries gold: 0');
  // same tick: every ball that crosses on the first scoring tick gets gold, then it is consumed
  const g3 = goldShot({ two: 1 });
  ok(g3.st.pl[0].score === 6 && g3.st.pl[1].score === 6 && g3.log.filter(e => e.e === 'goldend').length === 1 && g3.st.gold.slot === -1, 'several balls crossing the gold hoop on the same tick all get gold points; it is consumed once');
  // consumed: the respawned instance is a normal hoop
  const g4 = goldShot({}); g4.st.balls[0].on = 0; liveHoop(g4, 0, 0, 0); const a4 = B.MAPS[0].home[0][0]; place(g4, 0, a4.x, a4.y - 1, 0, 2); B.step(g4);
  ok(g4.st.pl[0].score === 6 + 3, 'after it is taken the next basket on that slot is normal again (2 + streak bonus 1)');
  // expiry: after the window it is a normal hoop and goldend taken 0 is logged
  const ex = bare(0); ex.log = []; const ae = liveHoop(ex, 0, 0, 0); ex.st.gold = { slot: 0, c: ex.st.hoops[0].c, until: ex.st.tick + 5 };
  B.runTo(ex, ex.st.tick + 7); place(ex, 0, ae.x, ae.y - 1, 0, 2); B.step(ex);
  const ee = ex.log.find(e => e.e === 'goldend');
  ok(ee && ee.taken === 0 && ee.t === 6 && ex.st.gold.slot === -1 && ex.st.pl[0].score === 2, 'gold expires GOLD_TICKS after the event (goldend taken 0); a later basket is normal');
  const edge = goldShot({ left: 0 });
  ok(edge.st.pl[0].score === 6, 'the window includes its last tick');
  // respawn gap: the instance about to appear is the gold one; it counts only inside the window
  const gap = (lateBy) => {
    const v = B.createWorld({ seed: 11, t0: T0, n: 2, players: playersN(2), map: 0 }); v.log = []; v.st.spots.forEach(sp => { sp.next = 1e9; });
    const s = B.goldSlot(v.effSeed, 0); for (let k = 0; k < 4; k++) if (k !== s) v.st.hoops[k].appear = 1e9;
    B.runTo(v, GT[0] - 10);
    const hoop = v.st.hoops[s]; hoop.c = 5; hoop.appear = GT[0] + lateBy;   // pretend the slot was just scored: instance c = 5 appears later
    B.runTo(v, GT[0] + 1);
    const c5 = v.st.gold.c === 5 && v.st.gold.slot === s;
    B.runTo(v, Math.max(v.st.tick, GT[0] + lateBy + B.GHOST_TICKS + 1));
    const p = { x: 0, y: 0 }, q = { x: 0, y: 0 }; B.hoopPos(v.map, s, hoop, v.st.tick, p); B.hoopPos(v.map, s, hoop, v.st.tick - 1, q);
    place(v, 0, q.x, q.y - 0.5, p.x - q.x, (p.y - q.y) + 1 - B.G_T); B.step(v);
    const sc = v.log.find(e => e.e === 'score');
    return { c5, gold: sc ? sc.gold : -1 };
  };
  const inWin = gap(100), outWin = gap(B.GOLD_TICKS + 10);
  ok(inWin.c5 && inWin.gold === 1 && outWin.c5 && outWin.gold === 0, 'respawn gap: the slot\'s next instance becomes gold when it appears, only while the window is still open', JSON.stringify([inWin, outWin]));
  // rollback across a gold event, and gold is part of the state hash
  const r = worldFor(31, 4, genIn(31, 4), 1); B.runTo(r, GT[0] - 30); const snap = B.snapshot(r); B.runTo(r, GT[0] + 400); const hA = B.stateHash(r);
  B.restore(r, snap); B.runTo(r, GT[0] + 400);
  const r2 = worldFor(31, 4, genIn(31, 4), 1); B.runTo(r2, GT[0] + 1); const hG = B.stateHash(r2); r2.st.gold.until++;
  ok(B.stateHash(r) === hA && B.stateHash(r2) !== hG, 'rollback across a gold event re-simulates identically; the gold state is in stateHash and snapshots');
}

// ── 12c. near-miss log event ──
{
  const T = B.TIERS[0], lim = T.half - 0.5 * B.BALL_R, outer = T.half + B.RIM_R + B.BALL_R;
  const nearAt = (dx, prep) => { const v = bare(0); v.log = []; const a = liveHoop(v, 0, 0, 0); const b = place(v, 0, a.x + dx, a.y - 1, 0, 2); if (prep) prep(v, b); B.step(v); return v; };
  const just = nearAt(outer + 3), far = nearAt(outer + B.NEAR_X + 3), sc = nearAt(0);
  ok(just.log.filter(e => e.e === 'near').length === 1 && just.st.pl[0].baskets === 0, 'near: a downward pass just beside the rim (outside the opening) logs near {t, seat, slot}', JSON.stringify(just.log.find(e => e.e === 'near')));
  ok(!far.log.some(e => e.e === 'near') && !sc.log.some(e => e.e === 'near') && sc.st.pl[0].baskets === 1, 'near: not for far misses, not for baskets');
  const taint = nearAt(outer + 3, (v, b) => { b.up[0] = v.st.hoops[0].c; });
  const ghost = (() => { const v = bare(0); v.log = []; v.st.hoops[0] = { c: 0, anc: 0, tier: 0, ph: 0, appear: v.st.tick - 2 }; const a = B.MAPS[0].home[0][0]; place(v, 0, a.x + outer + 3, a.y - 1, 0, 2); B.step(v); return v; })();
  ok(!taint.log.some(e => e.e === 'near') && !ghost.log.some(e => e.e === 'near'), 'near: never for a tainted ball (up-pass) and never on a ghost hoop');
  // once per ball per hoop instance
  const tw = bare(0); tw.log = []; const at = liveHoop(tw, 0, 0, 0); const bt = place(tw, 0, at.x + outer + 3, at.y - 1, 0, 2); B.step(tw);
  bt.x = at.x + outer + 3; bt.y = at.y - 1; bt.vx = 0; bt.vy = 2; bt.px = bt.x; bt.py = bt.y; B.step(tw);
  const once = tw.log.filter(e => e.e === 'near').length;
  B.setInputs(tw, [{ k: tw.st.tick, seat: 0, s: 9, x: 0, y: 300 }]); B.step(tw);   // a new ball
  bt.x = at.x + outer + 3; bt.y = at.y - 1; bt.vx = 0; bt.vy = 2; bt.px = bt.x; bt.py = bt.y; B.step(tw);
  ok(once === 1 && tw.log.filter(e => e.e === 'near').length === 2, 'near: at most once per ball per hoop instance (a new ball can log it again)');
  // display only: logging on or off never changes the simulation
  const l1 = worldFor(41, 3, genIn(41, 3), 2); l1.log = []; B.runToEnd(l1); const l0 = worldFor(41, 3, genIn(41, 3), 2); B.runToEnd(l0);
  ok(B.stateHash(l1) === B.stateHash(l0) && l1.log.some(e => e.e === 'near'), 'near (and every log event) is display-only: the same match hashes identically with the log on or off', l1.log.filter(e => e.e === 'near').length + ' near events');
}

// ── 13. pickups: lightning only ──
{
  // basket = tier + streak bonus + lightning (no multiplier of any kind)
  function withLight(light, tier, streak) {
    const w = bare(0); w.log = [];
    const a = liveHoop(w, 0, 0, tier || 0), sp = B.MAPS[0].pickups[0];
    const b = place(w, 0, 300, 300, 0, 0);
    w.st.pl[0].streak = streak || 0;
    if (light) { w.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 1e9, cnt: 1 }; b.x = sp.x; b.y = sp.y; b.vx = 0; b.vy = 0; B.step(w); }
    b.x = a.x; b.y = a.y - 1; b.vx = 0; b.vy = 2; b.px = b.x; b.py = b.y;
    B.step(w);
    return { w, score: w.st.pl[0].score, ev: w.log.find(e => e.e === 'score') };
  }
  const plain = withLight(false), light = withLight(true), lightStreak = withLight(true, 0, 3), plainStreak = withLight(false, 0, 7);
  ok(plain.score === 2 && light.score === 3 && lightStreak.score === 2 + 3 + 1 && plainStreak.score === 2 + 4, 'basket = tier + min(streak - 1, 4) + lightning: 2, 3 (+1), 6 (streak 4 +3, +1), 6 (bonus capped at 4)', [plain.score, light.score, lightStreak.score, plainStreak.score].join(','));
  ok(light.ev && light.ev.light === 1 && plain.ev.light === 0 && !('star' in light.ev), 'the score event carries light (1/0) and no star field');
  const w = bare(0), sp = B.MAPS[0].pickups[0]; w.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 0, cnt: 1 };
  place(w, 0, sp.x, sp.y, 0, -4); B.step(w);
  const b = w.st.balls[0], sp1 = Math.hypot(b.vx, b.vy);
  ok(b.light && b.lightUntil === w.st.tick - 1 + B.LIGHT_TICKS && Math.abs(sp1 - (4 - B.G_T) * 1.5) < 1e-9 && !w.st.spots[0].on && w.st.spots[0].next === w.st.tick - 1 + B.PICK_RESPAWN, 'lightning: velocity x1.5, a 0.8 s low-gravity window; the orb is gone and respawns PICK_RESPAWN later');
  // low gravity during the window, normal after it
  const g = bare(0); const bg = place(g, 0, 200, 300, 0, 0); bg.light = 1; bg.lightUntil = g.st.tick + 2; B.step(g); const v1 = bg.vy; B.step(g); const v2 = bg.vy - v1; B.step(g); const v3 = bg.vy - v1 - v2;
  ok(Math.abs(v1 - B.G_T * B.LIGHT_GMUL) < 1e-12 && Math.abs(v2 - B.G_T * B.LIGHT_GMUL) < 1e-12 && Math.abs(v3 - B.G_T) < 1e-12, 'lightning: gravity x' + B.LIGHT_GMUL + ' for LIGHT_TICKS, then normal');
  const w2 = bare(0); w2.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 0, cnt: 1 }; place(w2, 0, sp.x, sp.y, 11, -2); B.step(w2);
  ok(Math.hypot(w2.st.balls[0].vx, w2.st.balls[0].vy) <= B.VMAX_T + 1e-12 && B.LAUNCH_V * B.LIGHT_VMUL <= B.VMAX, 'lightning boost is clamped to VMAX (and a full-pull boost is exactly at VMAX)');
  // two balls on one orb on the same tick: the lower seat takes it
  const t2 = bare(0); t2.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 0, cnt: 1 }; place(t2, 1, sp.x + 3, sp.y, 0, 0); place(t2, 0, sp.x - 3, sp.y + 20, 0, 0); B.step(t2);
  ok(t2.st.balls[0].light === 1 && t2.st.balls[1].light === 0, 'several balls touching an orb on one tick: the first seat takes it');
  // a ball that already scored never takes an orb
  const t3 = bare(0); t3.st.spots[0] = { on: 1, kind: B.LIGHTNING, next: 0, cnt: 1 }; const b3 = place(t3, 0, sp.x, sp.y, 0, 0); b3.scored = 1; b3.scoredAt = t3.st.tick; B.step(t3);
  ok(t3.st.spots[0].on === 1 && b3.light === 0, 'a ball that already scored never takes an orb');
  // schedule and kinds: first at 5 s, every orb is lightning on every map and seed, pairs mirrored, no random numbers drawn
  const w3 = B.createWorld({ seed: 4, t0: T0, n: 2, players: playersN(2) }); B.runTo(w3, B.PICK_FIRST);
  const early = w3.st.spots.every(s => !s.on); B.step(w3);
  ok(early && w3.st.spots.every(s => s.on && s.kind === B.LIGHTNING) && [0, 2, 4].every(j => w3.st.spots[j].kind === w3.st.spots[j + 1].kind), 'orbs first appear at 5 s, all lightning, mirrored within each pair');
  let other = 0, picks = 0;
  for (let seed = 1; seed <= 60; seed++) { const v = worldFor(seed, 2 + seed % 3, genIn(seed, 2 + seed % 3), seed % 3); v.log = []; B.runToEnd(v); v.log.forEach(e => { if (e.e === 'pick') { picks++; if (e.kind !== B.LIGHTNING) other++; } }); v.st.spots.forEach(s => { if (s.kind !== 0 && s.kind !== B.LIGHTNING) other++; }); }
  ok(picks > 100 && other === 0, 'in 60 full matches every pickup taken is lightning', picks + ' pickups');
  ok([0, 1, 2, 3].every(i => B.pickKind(B.effSeedOf(i * 7, T0), i % 3, i) === B.LIGHTNING), 'pickKind always returns LIGHTNING (no random draw)');
  // star and magnet are gone entirely: no constants, no state, no effect
  const gone = ['STAR', 'MAGNET', 'STAR_TICKS', 'MAG_TICKS', 'MAG_A', 'MAG_FULL', 'MAG_DAMP', 'PICK_W'].filter(k => k in B);
  const src = fs.readFileSync(CORE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const w4 = B.createWorld({ seed: 2, t0: T0, n: 2, players: playersN(2) }); B.setInputs(w4, [{ k: 0, seat: 0, s: 0, x: 0, y: 400 }]); B.step(w4);
  ok(gone.length === 0 && !/starUntil|magUntil|\bSTAR\b|MAGNET|MAG_/.test(src) && !('starUntil' in w4.st.pl[0]) && !('magUntil' in w4.st.balls[0]) && !('star' in w4.st.balls[0]), 'star and magnet are removed completely (no exports, no code paths, no state)', gone.join(','));
}

// ── 14. ball-ball nudges ──
{
  const V = B.VMAX_T;
  const w = bare(0); w.log = [];
  place(w, 0, 150, 300, V, 0); place(w, 1, 150 + 2 * B.BALL_R + V * 2 - 1, 300, -V, 0);
  const solo0 = bare(0), solo1 = bare(0); place(solo0, 0, 150, 300, V, 0); place(solo1, 1, 150 + 2 * B.BALL_R + V * 2 - 1, 300, -V, 0);
  let maxDv = 0, maxDp = 0, nudges = 0;
  for (let i = 0; i < 7; i++) {
    const nb = w.log.length;
    B.step(w); B.step(solo0); B.step(solo1);
    if (w.log.slice(nb).some(e => e.e === 'nudge')) {
      nudges++;
      [[0, solo0], [1, solo1]].forEach(([i2, so]) => { const b = w.st.balls[i2], o = so.st.balls[i2]; maxDv = Math.max(maxDv, Math.hypot(b.vx - o.vx, b.vy - o.vy)); maxDp = Math.max(maxDp, Math.hypot(b.x - o.x, b.y - o.y)); });
    }
  }
  ok(nudges === 1, 'head-on at VMAX: exactly one nudge (the pair then cools down for 15 ticks)', nudges);
  ok(maxDv <= B.NUDGE_CAP_T / 2 + 1e-12 && maxDv > B.NUDGE_CAP_T / 2 - 1e-9, 'the nudge impulse per ball is capped at NUDGE_CAP / 2 (110 u/s total)', (maxDv / B.DT).toFixed(2) + ' u/s');
  ok(maxDp <= B.NUDGE_SEP / 2 + 1e-9, 'positional separation per ball is at most 1 unit (2 per pair) per tick', maxDp.toFixed(3));
  // weak contact: J = 0.6 * vn
  const s = bare(0); place(s, 0, 200, 300, 0.5, 0); place(s, 1, 200 + 2 * B.BALL_R + 0.5, 300, -0.5, 0); B.step(s);
  ok(Math.abs(s.st.balls[0].vx - (0.5 - 0.6 * 1.0 / 2)) < 1e-9, 'a slow contact gives J = 0.6 x the approach speed (shared half / half)', s.st.balls[0].vx);
  // separating balls and scored balls do not interact
  const q = bare(0); place(q, 0, 200, 300, -1, 0); place(q, 1, 210, 300, 1, 0); B.step(q);
  const r = bare(0); place(r, 0, 200, 300, 2, 0); place(r, 1, 220, 300, -2, 0); r.st.balls[1].scored = 1; r.st.balls[1].scoredAt = 0; B.step(r);
  ok(q.st.balls[0].vx === -1 && r.st.balls[0].vx === 2, 'overlapping but separating balls, and balls that already scored, are not nudged');
  // Jacobi: the result does not depend on the seat order of a 3-ball pile-up
  const pile = (perm) => { const v = bare(0, 3); const pos = [[200, 300, 3, 0], [221, 300, -3, 0], [210, 318, 0, -3]]; perm.forEach((p, seat) => place(v, seat, ...pos[p])); B.step(v); return perm.map((p, seat) => [p, v.st.balls[seat].vx, v.st.balls[seat].vy]).sort((a, b) => a[0] - b[0]).map(x => x.slice(1)); };
  const p1 = pile([0, 1, 2]), p2 = pile([2, 0, 1]);
  const slow = (perm) => { const v = bare(0, 3); const pos = [[200, 300, 0.4, 0], [221, 300, -0.4, 0], [210, 318, 0, -0.4]]; perm.forEach((p, seat) => place(v, seat, ...pos[p])); B.step(v); return perm.map((p, seat) => [p, v.st.balls[seat].vx, v.st.balls[seat].vy]).sort((a, b) => a[0] - b[0]).map(x => x.slice(1)); };
  const s1 = slow([0, 1, 2]), s2 = slow([2, 0, 1]), s3 = slow([1, 2, 0]);
  ok([s2, s3].every(sv => s1.every((v, i) => Math.abs(v[0] - sv[i][0]) < 1e-12 && Math.abs(v[1] - sv[i][1]) < 1e-12)), 'Jacobi below the cap too: a slow 3-ball pile-up is seat-order independent');
  ok(p1.every((v, i) => Math.abs(v[0] - p2[i][0]) < 1e-12 && Math.abs(v[1] - p2[i][1]) < 1e-12), 'nudges are a Jacobi pass: a 3-ball pile-up gives the same velocities whatever the seat order (up to rounding)');
}

// ── 15. no tunnelling at VMAX ──
{
  let through = 0, tries = 0;
  B.MAPS.forEach((m, mi) => {
    m.polys.forEach((P) => {
      const cx = P.ax.reduce((a, b) => a + b, 0) / P.n, cy = P.ay.reduce((a, b) => a + b, 0) / P.n;
      for (let k = 0; k < 72; k++) {
        const ang = k * 5 * Math.PI / 180, ox = cx + Math.cos(ang) * 60, oy = cy + Math.sin(ang) * 60;   // test harness only: angles to aim from
        for (let off = -6; off <= 6; off += 3) {
          const w = bare(mi); const dx = cx - ox, dy = cy - oy, d = Math.hypot(dx, dy);
          place(w, 0, ox - dy / d * off, oy + dx / d * off, dx / d * B.VMAX_T, dy / d * B.VMAX_T);
          tries++;
          for (let i = 0; i < 12; i++) {
            const b = w.st.balls[0]; b.vx = dx / d * B.VMAX_T; b.vy = dy / d * B.VMAX_T - B.G_T;   // keep driving at VMAX into the platform
            B.step(w);
            let best = -1e9; for (let e = 0; e < P.n; e++) best = Math.max(best, (b.x - P.ax[e]) * P.nx[e] + (b.y - P.ay[e]) * P.ny[e]);
            if (best < 0) { through++; break; }
          }
        }
      }
    });
    m.bumpers.forEach(q => {
      for (let k = 0; k < 36; k++) {
        const ang = k * 10 * Math.PI / 180, w = bare(mi); place(w, 0, q.x + Math.cos(ang) * 50, q.y + Math.sin(ang) * 50, -Math.cos(ang) * B.VMAX_T, -Math.sin(ang) * B.VMAX_T);
        tries++;
        for (let i = 0; i < 10; i++) { B.step(w); const b = w.st.balls[0]; if (Math.hypot(b.x - q.x, b.y - q.y) < q.r) { through++; break; } }
      }
    });
  });
  ok(through === 0, 'no tunnelling: balls driven at VMAX into every platform face and every bumper never end up inside', through + ' of ' + tries);
  const w = bare(0); place(w, 0, 30, 300, -B.VMAX_T, 0); for (let i = 0; i < 5; i++) B.step(w);
  ok(w.st.balls[0].x >= B.BANK_X + B.BALL_R && w.st.balls[0].vx > 0, 'side banks hold a ball at VMAX');
  // cloud ceiling: nothing leaves through the top; the launch speed caps a full straight-up shot at ~63% of the arena
  {
    let minY = 1e9, maxApex = 0;
    for (const n of [2, 3, 4]) B.SEAT_X[n].forEach(x0 => B.MAPS.forEach((m, mi) => { const v = bare(mi); v.seatX[0] = x0; B.setInputs(v, [{ k: 0, seat: 0, s: 0, x: 0, y: B.MAXP }]); let lo = 1e9; for (let i = 0; i < 300 && (i === 0 || v.st.balls[0].on); i++) { B.step(v); lo = Math.min(lo, v.st.balls[0].y); } minY = Math.min(minY, lo); if (mi === 0) maxApex = Math.max(maxApex, B.LAUNCH_Y - lo); }));
    ok(maxApex > 0.55 * B.H && maxApex < 0.70 * B.H && minY > B.CEIL_Y + B.BALL_R, 'a full-power straight-up shot rises only ~63% of the arena (Sky Islands, no updraft) and stays below the ceiling on every map, updrafts included (LAUNCH_V ' + B.LAUNCH_V + ')', maxApex.toFixed(0) + ' units');
    let below = true, tun = 0;
    for (let k = 0; k < 40; k++) {
      const v = bare(k % 3); const b = place(v, 0, 30 + k * 8.5, 60, (k % 5 - 2) * 2, -B.VMAX_T); b.lightUntil = 1e9;
      for (let i = 0; i < 200 && b.on; i++) { b.vy = Math.min(b.vy, -B.VMAX_T * 0.9); B.step(v); if (b.y < B.CEIL_Y + B.BALL_R - 1e-9) below = false; if (b.y < 0) tun++; }
    }
    ok(below && tun === 0, 'ceiling: balls driven up into it at VMAX for 200 ticks never pass y = CEIL_Y + r (no tunnelling)');
    const c = bare(0); const bc = place(c, 0, 200, 20, 0, -B.VMAX_T); B.step(c);
    ok(bc.y === B.CEIL_Y + B.BALL_R && Math.abs(bc.vy - (B.VMAX_T - B.G_T) * B.E_CEIL) < 1e-9, 'ceiling: bounces with restitution E_CEIL, the ball comes back down');
    const pc = B.previewPath(0, 200, 60, 0, B.MAXP);
    ok(pc.hit && pc.pts[pc.pts.length - 1] < B.CEIL_Y + B.BALL_R, 'previewPath stops at the ceiling');
    let roomAbove = true;
    B.MAPS.forEach(m => [0, 1, 2, 3].forEach(slot => (slot < 2 ? m.home : m.sky)[slot & 1].forEach((a) => [0, 1, 2, 3].forEach(tier => { if (slot < 2 ? tier > 1 : tier < 1 || (tier === 3 && !a.hi)) return; if (a.y - B.TIERS[tier].ay - B.RIM_R < B.CEIL_Y + 4 * B.BALL_R) roomAbove = false; }))));
    ok(roomAbove, 'every hoop instance stays well below the ceiling over its whole motion (room for a ball above the rim)');
  }
  let maxSp = 0; const bw = bare(1); const q = B.MAPS[1].bumpers[0];
  for (let i = 0; i < 400; i++) { if (!bw.st.balls[0].on || i % 50 === 0) place(bw, 0, q.x, q.y - q.r - 40, 0, 3); B.step(bw); const b = bw.st.balls[0]; maxSp = Math.max(maxSp, Math.hypot(b.vx, b.vy)); }
  ok(maxSp <= B.VMAX_T * 1.0000001 + B.G_T, 'bumpers (e = ' + B.E_BUMP + ') never push a ball past VMAX', (maxSp / B.DT).toFixed(1));
  // balloons deflect but never add energy: a head-on hit at any speed leaves the ball slower than it came in
  let gain = 0, hits = 0;
  B.MAPS[1].bumpers.forEach(q => [2, 5, 9, 12].forEach(v => {
    for (let k = 0; k < 12; k++) {
      const ang = k * 30 * Math.PI / 180, w2 = bare(1), b = place(w2, 0, q.x + Math.cos(ang) * (q.r + B.BALL_R + v + 0.5), q.y + Math.sin(ang) * (q.r + B.BALL_R + v + 0.5), -Math.cos(ang) * v, -Math.sin(ang) * v);
      const before = Math.hypot(b.vx, b.vy); B.step(w2); B.step(w2);
      hits++; if (Math.hypot(b.vx, b.vy) > before + 2 * B.G_T + 1e-9) gain++;
    }
  }));
  ok(B.E_BUMP < 1 && gain === 0 && B.MAPS[1].bumpers.length === 4 && B.MAPS[1].bumpers.every(q => q.r <= 10), 'Balloon Garden: 4 small balloons with restitution < 1 that never add speed', hits + ' hits, ' + gain + ' gained');
}

// ── 16. aim preview ──
{
  const w = worldFor(3, 2, genIn(3, 2), 0); B.runTo(w, 3000); const h = B.stateHash(w);
  const p1 = B.previewPath(0, 120, B.LAUNCH_Y, 30, 400), p2 = B.previewPath(0, 120, B.LAUNCH_Y, 30, 400);
  ok(JSON.stringify(p1) === JSON.stringify(p2) && B.stateHash(w) === h && p1.pts.length <= 2 * (B.PREVIEW_TICKS + 1), 'previewPath is pure, deterministic and at most 0.5 s long');
  const hit = B.previewPath(0, 120, B.LAUNCH_Y, 480, 30);
  ok(hit.hit === true && hit.pts.length < 2 * (B.PREVIEW_TICKS + 1), 'previewPath stops at the first contact (bank)');
  const sim = bare(0); B.setInputs(sim, [{ k: 0, seat: 0, s: 0, x: 30, y: 400 }]); sim.seatX[0] = 120; B.runTo(sim, 11);
  ok(Math.abs(sim.st.balls[0].x - p1.pts[22]) < 1e-9 && Math.abs(sim.st.balls[0].y - p1.pts[23]) < 1e-9, 'previewPath follows the real launch exactly while nothing else acts on the ball');
}

// ── 17. resolver: standings, leaves, ties ──
{
  const S = (scores, lv, last) => { const P = {}, order = []; Object.keys(scores).forEach((u, i) => { P[u] = { idx: i, score: scores[u], lastWinAt: last && last[u] !== undefined ? last[u] : (scores[u] ? 1 : null) }; order.push(u); }); return B.standings(order, P, 1000, lv || {}, {}); };
  let r = S({ a: 5, b: 9, c: 9, d: 0 });
  ok(r.ranking.map(q => q.uid + q.rank).join() === 'b1,c1,a3,d4' && r.winners.join() === 'b,c', 'ranking by score (all players, highest first); a tie at the top is a shared win with a shared rank');
  r = S({ a: 0, b: 0 });
  ok(r.winners.length === 0, 'all scores 0: no winner');
  r = S({ a: 20, b: 3, c: 1 }, { a: { at: 500 } });
  ok(r.ranking.map(q => q.uid).join() === 'b,c,a' && r.winners.join() === 'b' && r.ranking[2].left && r.ranking[2].leftAt === 500, 'a player who left is ranked below everyone who stayed, and cannot win on score');
  r = S({ a: 20, b: 3 }, { a: { at: 1000 } });
  ok(!r.ranking.find(q => q.uid === 'a').left && r.winners.join() === 'a', 'a leave at or after the end of play does not count as leaving');
  r = S({ a: 0, b: 2, c: 5 }, { c: { at: 100 }, a: { at: 200 }, b: { at: 300 } });
  ok(r.ranking[0].uid === 'b' && r.ranking[0].wonAlone && r.winners.join() === 'b', 'wonAlone: the last one to leave, after everyone else left, wins alone');
  r = S({ a: 4, b: 4 }, {}, { a: 900, b: 300 });
  ok(r.ranking.map(q => q.uid).join() === 'b,a' && r.winners.length === 2, 'among equal scores the earlier last basket is listed first, both win');
  // through resolveMatch
  const IN = genIn(5, 3, {}), LV = { b: { at: T0 + B.LEAD_MS + 60000 } }, res = B.resolveMatch({ seed: 5, t0: T0, n: 3, players: playersN(3), in: IN, l: LV, fh: { a: 'deadbeef' } });
  const accL = B.acceptInputs({ t0: T0, n: 3, players: playersN(3), in: IN, l: LV }), w = B.createWorld({ seed: 5, t0: T0, n: 3, players: accL.players, inputs: accL.accepted }); B.runToEnd(w);
  ok(res.rows === res.ranking && res.ranking.length === 3 && res.ranking.every(q => ['uid', 'idx', 'score', 'left', 'leftAt', 'wonAlone', 'lastWinAt', 'rank', 'hashMismatch'].every(k => k in q)), 'resolveMatch returns the Dig row shape (uid, idx, score, left, leftAt, wonAlone, lastWinAt, rank, hashMismatch)');
  ok(res.ranking[2].uid === 'b' && res.ranking[2].left && res.map === w.mapIdx && res.finalHash === B.stateHash(w) && res.fhMismatch.join() === 'a', 'resolveMatch: leaver last, map from effSeed, finalHash = stateHash of the replay, fh mismatches reported');
  ok(res.ranking.every(q => q.score === w.st.pl[q.idx].score), 'resolveMatch scores equal the simulation\'s scores');
  const empty = B.resolveMatch({ seed: 5, t0: T0, n: 2, players: playersN(2), in: {}, l: {} });
  ok(empty.winners.length === 0 && empty.ranking.every(q => q.score === 0 && q.lastWinAt === null), 'nobody launches: everyone 0, no winner');
  const forced = B.resolveMatch({ seed: 5, t0: T0, n: 3, players: playersN(3), in: IN, l: {}, map: (res.map + 1) % 3 });
  ok(forced.map === res.map, 'resolveMatch ignores any map override: the map always comes from the seed');
  // an attacker's junk does not change anyone else's score
  const IN2 = JSON.parse(JSON.stringify(IN)); for (let j = 0; j < 400; j++) IN2.c[500 + j] = { k: j * 37, x: (j % 2 ? 470 : -470), y: 90, at: atOf(j * 37) };
  const IN3 = JSON.parse(JSON.stringify(IN)); IN3.c = {};
  const rj = B.resolveMatch({ seed: 5, t0: T0, n: 3, players: playersN(3), in: IN2, l: {} });
  ok(rj.rejected.filter(q => q.uid === 'c').length >= 300, 'a flood of extra launches from one player is dropped by the gap rule', rj.rejected.filter(q => q.uid === 'c').length);
}

// ── 18. performance ──
{
  const IN = genIn(4242, 4, { dense: true }); let launches = 0; Object.keys(IN).forEach(u => { launches += Object.keys(IN[u]).length; });
  B.resolveMatch({ seed: 4242, t0: T0, n: 4, players: P4, in: IN, l: {} });   // warm up
  let best = 1e9; for (let i = 0; i < 3; i++) { const t = Date.now(); B.resolveMatch({ seed: 4242 + i, t0: T0, n: 4, players: P4, in: IN, l: {} }); best = Math.min(best, Date.now() - t); }
  ok(launches >= 4 * 118 && best < 300, 'a full 4-player replay with ~120 launches each runs well under 300 ms', launches + ' launches, ' + best + ' ms');
}

// ── 18b. a non-host scores: points go to whoever scored, not to the room's host (reported from a real 2-phone match, 2026-12-02) ──
// The seed / t0 and the pulls of the non-host are the real match's (map 'islands', host in seat 0, the non-host in seat 1). The host
// shooting or idle, the non-host's baskets are credited to the non-host in both the live world and the server's resolveMatch.
{
  const seed = 480083403, t0 = 1796201506307, base = t0 + B.LEAD_MS, PL = [{ uid: 'host', idx: 0 }, { uid: 'guest', idx: 1 }];
  const pulls = [[19, 479], [29, 479], [29, 479], [-70, 474], [12, 479], [13, 479], [26, 479], [9, 479], [21, 479]];
  const mk = (hostEvery) => {
    const IN = { guest: {} }; let k = 200;
    for (let i = 0; i < 27; i++) { const p = pulls[i % 9]; IN.guest[i] = { k, x: p[0], y: p[1], at: base + k * B.STEP_MS - 250 }; k += 300; }
    if (hostEvery) { IN.host = {}; for (let s = 0, kk = 210; kk < 12000; s++, kk += hostEvery) IN.host[s] = { k: kk, x: ((s * 97) % 301) - 150, y: 380 + (s * 37) % 90, at: base + kk * B.STEP_MS - 250 }; }
    return IN;
  };
  [0, 625, 300].forEach((every) => {
    const IN = mk(every), res = B.resolveMatch({ seed, t0, n: 2, players: PL, in: IN, l: {} });
    const g = res.ranking.find((r) => r.uid === 'guest');
    const w = B.createWorld({ seed, t0, n: 2, players: PL }); B.setInputs(w, B.acceptInputs({ t0, n: 2, players: PL, in: IN, l: {} }).accepted); B.runToEnd(w);
    ok(g && g.score > 0 && g.score === w.st.pl[1].score && g.idx === 1, 'non-host (seat 1) scores' + (every ? ' while the host shoots every ' + every + ' ticks' : ' with the host idle') + ': resolver = live world',
      'guest ' + (g && g.score) + ', world ' + w.st.pl[1].score + ', host ' + w.st.pl[0].score);
  });
}

// ── 18c. what the renderer draws vs what the core judges: the drawn hoop is C.hoopPos(st.tick - 2 + a), the drawn ball lerp(px, x, a).
// Every pass the drawing shows CLEARLY through an opening (|rx| <= half - BALL_R/2) without a score must be one of the core's rules the
// renderer now shows ('blocked' = up through it first, a ghost hoop, a ball that already scored) -- never a geometry miss. Plus the
// up-then-down pass itself: 'blocked', no points ("the ball went in and nothing happened", real report 2026-12-03).
{
  let rr = 11; const rn = () => ((rr = Math.imul(rr ^ (rr >>> 15), 2246822519) + 12345 | 0) >>> 0) / 4294967296;
  const tally = { drawnIn: 0, blocked: 0, ghost: 0, afterScore: 0, geometryMiss: 0 }, tmp = { x: 0, y: 0 };
  let blockedNoPoints = 0, blockedSeen = 0;
  for (let mm = 0; mm < 12; mm++) {
    const n = 2 + (mm % 3), PL = P4.slice(0, n), t0 = T0 + mm * 999, IN = {};
    PL.forEach((p, i) => { IN[p.uid] = {}; let k = 90 + i * 41;
      for (let s = 0; k < 14800; s++) { let x = Math.round(rn() * 300 - 150), y = Math.round(200 + rn() * 280); if (rn() < 0.3) { x = Math.round(rn() * 40 - 20); y = 475; } while (x * x + y * y > 480 * 480) y--;
        IN[p.uid][s] = { k, x, y, at: t0 + B.LEAD_MS + k * B.STEP_MS - 350 }; k += 125 + Math.floor(rn() * 200); } });
    const w = B.createWorld({ seed: 7000 + mm * 104729, t0, n, players: PL }); w.log = [];
    B.setInputs(w, B.acceptInputs({ t0, n, players: PL, in: IN, l: {} }).accepted);
    while (w.st.tick <= B.END_TICK) {
      const L0 = w.log.length, before = w.st.pl.map(p => p.score); B.step(w); const T = w.st.tick, evs = w.log.slice(L0);
      evs.forEach(e => { if (e.e === 'blocked') { blockedSeen++; if (w.st.pl[e.seat].score === before[e.seat] || evs.some(x => x.e === 'score' && x.seat === e.seat)) blockedNoPoints++; } });
      for (let s = 0; s < 4; s++) {
        const h = w.st.hoops[s]; if (!w.hOn[s]) continue;
        const half = B.TIERS[h.tier].half;
        for (let i = 0; i < n; i++) {
          const b = w.st.balls[i]; if (!b.on) continue;
          let prev = null, crossed = null;
          for (let q = 0; q <= 4; q++) {
            const a = q / 4; B.hoopPos(w.map, s, h, T - 2 + a, tmp);
            const ry = b.py + (b.y - b.py) * a - tmp.y, rx = b.px + (b.x - b.px) * a - tmp.x;
            if (prev && prev.ry < 0 && ry >= 0) crossed = prev.rx + (-prev.ry / (ry - prev.ry)) * (rx - prev.rx);
            prev = { ry, rx };
          }
          if (crossed === null || Math.abs(crossed) > half - B.BALL_R * 0.5) continue;
          if (evs.some(e => e.e === 'score' && e.seat === i)) continue;
          tally.drawnIn++;
          if (evs.some(e => e.e === 'blocked' && e.seat === i)) tally.blocked++;
          else if (w.hOn[s] !== 2) tally.ghost++;
          else if (b.scored) tally.afterScore++;
          else tally.geometryMiss++;
        }
      }
    }
  }
  ok(tally.drawnIn > 20 && tally.geometryMiss === 0, 'renderer vs core: every drawn pass through an opening that does not score is blocked / ghost / already-scored, none is a geometry miss', JSON.stringify(tally));
  ok(blockedSeen > 0 && blockedNoPoints === blockedSeen, 'up through a hoop, then back down through it: the core emits blocked and gives no points', blockedSeen + ' blocked passes');
}

// ── 19. reachability: every seat x anchor x allowed tier on every map has a scoring shot ──
if (!QUICK) {
  const ALLX = [...new Set([].concat(B.SEAT_X[2], B.SEAT_X[3], B.SEAT_X[4]))].sort((a, b) => a - b);
  function shot(m, lx, slot, hoop, px, py) {
    const w = bare(m); w.seatX[0] = lx; w.st.hoops[slot] = Object.assign({}, hoop);
    B.setInputs(w, [{ k: 0, seat: 0, s: 0, x: px, y: py }]);
    for (let i = 0; i < B.LIFE_TICKS + 5; i++) { B.step(w); if (w.st.pl[0].baskets) return true; if (!w.st.balls[0].on) return false; }
    return false;
  }
  function aimed(m, lx, slot, hoop) {   // ballistic candidates: apex heights above the hoop, aimed at where it will be on arrival
    const out = [], g = B.G_T, K = B.K_T, p = { x: 0, y: 0 };
    for (const ha of [12, 25, 40, 60, 90, 130, 180, 240]) {
      let T = 0, vy = 0, tu = 0, td = 0;
      for (let it = 0; it < 3; it++) { B.hoopPos(B.MAPS[m], slot, hoop, T, p); vy = Math.sqrt(2 * g * (B.LAUNCH_Y - (p.y - ha))); tu = vy / g; td = Math.sqrt(2 * ha / g); T = Math.round(tu + td); }
      for (const mu of [1, 0.96, 1.04, 0.92, 1.08]) { const X = Math.round(-(p.x - lx) / (tu + td) * mu / K), Y = Math.round(vy / K); if (X * X + Y * Y <= 480 * 480) out.push([X, Y]); }
    }
    return out;
  }
  const t = Date.now(), unreachable = [], indirect = [];
  let total = 0;
  B.MAPS.forEach((map, m) => [0, 1, 2, 3].forEach(slot => (slot < 2 ? map.home : map.sky)[slot & 1].forEach((a, anc) => (slot < 2 ? [0, 1] : a.hi ? [1, 2, 3] : [1, 2]).forEach(tier => ALLX.forEach(lx => {
    total++;
    const T = B.TIERS[tier], P = (T.ax || T.ay) ? 8 : 1, hoops = [];
    for (let ph = 0; ph < P; ph++) hoops.push({ c: 0, anc, tier, ph: 0, appear: -B.GHOST_TICKS - Math.floor(T.per * ph / P) });
    if (hoops.some(h => aimed(m, lx, slot, h).some(([x, y]) => shot(m, lx, slot, h, x, y)))) return;
    let found = false;
    for (let hi = 0; hi < hoops.length && !found; hi++) for (const step of [24, 10]) {
      for (let y = 0; y <= 480 && !found; y += step) for (let x = -480; x <= 480 && !found; x += step) if (x * x + y * y <= 480 * 480 && shot(m, lx, slot, hoops[hi], x, y)) found = true;
      if (found) break;
    }
    (found ? indirect : unreachable).push(map.name + '/s' + slot + '/a' + anc + '/T' + (tier + 1) + '/x' + lx);
  })))));
  ok(unreachable.length === 0, 'reachability: every launcher x anchor x allowed tier on every map has at least one scoring pull', total + ' combos, ' + unreachable.length + ' unreachable ' + unreachable.slice(0, 10).join(' ') + ', ' + (Date.now() - t) + ' ms');
  console.log('INFO | ' + indirect.length + ' of ' + total + ' combos score only with a non-ballistic (bank / bounce) shot; by map: ' + B.MAPS.map(mm => mm.name + ' ' + indirect.filter(s => s.startsWith(mm.name + '/')).length).join(', '));
} else console.log('SKIP | reachability (--quick)');

console.log((fails ? 'FAILED ' + fails : 'ALL PASS') + ' (' + passes + ' passed)');
process.exit(fails ? 1 : 0);
