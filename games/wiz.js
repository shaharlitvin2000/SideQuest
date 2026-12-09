/* Side Mission - Wizard Duel (room game id 'wiz'). Top-down free-for-all for 2-8 players: walk the dungeon, shoot spells, most kills in 2 minutes wins.
 *
 * Everything that must look the same on every screen (the dungeon, spawn points, crystals, the storm) comes from cfg.seed and the match clock alone.
 * Each player's own wizard is simulated on their own device and sent as a pose (~10 Hz). Spells are sent as events and flown by every device.
 * Damage is decided by the device of the wizard who was hit (the victim): when it dies it writes a death record { by: killer }. Kills are counted from
 * those records, so every device (and the lobby) gets the same scoreboard. Crystals are claimed with a write-once node: the first write wins.
 *
 *   WizNet.create({ db, ts, roomCode, uid, t0, players })      the Firebase adapter (rooms/<code>/wiz, schema enforced by the database rules)
 *   WizNet.startUpdates(code, seed, list, TS)                   the host's one multi-path write that starts a match
 *   WizNet.resolve(cfg, d)                                      standings from the stored data (deaths / leaves), the same for everyone
 *   WizGame.start({ mount, net|null, me:{uid,idx,name}|null, players:[{uid,idx,name}], seed, t0, clock, strings, bots, watch, onEnd, onExit })
 *       -> { stop(), state() }        net null + bots N = local practice against N bots (used for testing)
 */
(function (root) {
'use strict';

// ── tuning ──
var T = 40, GW = 32, GH = 32, MW = T * GW, MH = T * GH;
var LEAD_MS = 4500, MATCH_SEC = 120, CLEAR_MS = LEAD_MS + MATCH_SEC * 1000 + 6000, VER = 1, MAX_PLAYERS = 8;
var R = 15, SPEED = 200, HPMAX = 100;
var BOLT = { speed: 600, life: 0.8, dmg: 20, cd: 0.32, r: 6 };
var BOMB = { cd: 6, fly: 0.7, rad: 80, dmg: 45, maxD: 320, minD: 60 };
var DASH = { cd: 3.5, dur: 0.2, mult: 3.4 };
var SHIELD = { cd: 11, dur: 2.5 };
var RESPAWN = 3, SAFE = 1.6;
var STORM = { start: 40, end: 100, minR: 170, dps: 10, dps2: 20 };
var PICK = { every: 20, waves: 6, slots: 12, heal: 35, rapid: 6 };
var COLORS = ['#8B6CFF', '#FF5C7A', '#2EE6A6', '#FFC23D', '#3DB8FF', '#FF8A3D', '#E86CFF', '#B8F04A'];
var STR = {
  ffa: 'FREE FOR ALL', go: 'Fight!', you: 'You', stormIn: 'Storm in {s}', stormClosing: 'Storm closing!', died: 'Defeated', back: 'Back in {s}',
  results: 'Results', winner: 'Winner', kills: 'Kills', boost: 'Dash', shield: 'Shield', bomb: 'Bomb', left: 'left', watching: 'Watching',
  hintKeys: 'WASD to move \u00b7 mouse to aim \u00b7 click to cast \u00b7 Shift dash \u00b7 Q shield \u00b7 E / right-click bomb', hintTouch: 'Left stick moves \u00b7 drag the fire button to aim, tap it to auto-aim',
  youWon: 'You won!', storm: 'storm'
};

// ── helpers ──
function rng32(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function hyp(x, y) { return Math.sqrt(x * x + y * y); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

// ── the dungeon: a 32x32 grid, walls mirrored on both axes (every corner plays the same), always fully connected ──
function genMap(seed) {
  var r = rng32(seed ^ 0x51ED), g = new Uint8Array(GW * GH), q = [], x, y, i, j;
  function set(x, y, v) { g[y * GW + x] = v; }
  for (x = 0; x < GW; x++) { set(x, 0, 1); set(x, GH - 1, 1); }
  for (y = 0; y < GH; y++) { set(0, y, 1); set(GW - 1, y, 1); }
  // obstacles in the top-left quadrant (tiles 2..13), then mirrored
  var shapes = [
    [[0, 0], [1, 0], [2, 0]], [[0, 0], [0, 1], [0, 2]], [[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 0], [2, 0], [2, 1]],
    [[0, 0], [0, 1], [0, 2], [1, 2]], [[0, 0], [1, 0], [0, 1], [1, 1]], [[0, 0], [1, 0], [2, 0], [3, 0]], [[0, 0], [0, 1], [0, 2], [0, 3]], [[0, 0]],
    [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]], [[0, 0], [1, 0], [0, 1], [0, 2], [0, 3]], [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2]], [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]]
  ];
  function near(tx, ty, d) { for (var k = 0; k < q.length; k++) if (Math.abs(q[k][0] - tx) <= d && Math.abs(q[k][1] - ty) <= d) return true; return false; }
  for (var tries = 0; tries < 900 && q.length < 40; tries++) {
    var s = shapes[Math.floor(r() * shapes.length)], ox = 2 + Math.floor(r() * 12), oy = 2 + Math.floor(r() * 12), ok = true;
    for (i = 0; i < s.length && ok; i++) {
      x = ox + s[i][0]; y = oy + s[i][1];
      if (x > 13 || y > 13) ok = false;
      else if (x <= 4 && y <= 4) ok = false;                                            // the corner spawn
      else if ((x >= 6 && x <= 9 && y <= 3) || (y >= 6 && y <= 9 && x <= 3)) ok = false; // the edge spawns
      else if (near(x, y, 1)) ok = false;                                               // at least 1 clear tile... widened below
    }
    if (!ok) continue;
    // keep 2 clear tiles from other shapes (not from itself)
    var mine = s.map(function (p) { return [ox + p[0], oy + p[1]]; });
    for (i = 0; i < mine.length && ok; i++) for (j = 0; j < q.length; j++) if (Math.abs(q[j][0] - mine[i][0]) <= 2 && Math.abs(q[j][1] - mine[i][1]) <= 2) { ok = false; break; }
    if (!ok) continue;
    mine.forEach(function (p) { q.push(p); });
  }
  q.push([13, 13]);   // the four centre pillars (mirrored from this one)
  q.forEach(function (p) { set(p[0], p[1], 1); set(GW - 1 - p[0], p[1], 1); set(p[0], GH - 1 - p[1], 1); set(GW - 1 - p[0], GH - 1 - p[1], 1); });
  // connectivity: anything the flood from a corner cannot reach becomes wall
  var seen = new Uint8Array(GW * GH), st = [2 * GW + 2]; seen[2 * GW + 2] = 1;
  while (st.length) { var c = st.pop(), cx = c % GW, cy = (c - cx) / GW; [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) { var nx = cx + d[0], ny = cy + d[1], n = ny * GW + nx; if (nx >= 0 && ny >= 0 && nx < GW && ny < GH && !g[n] && !seen[n]) { seen[n] = 1; st.push(n); } }); }
  for (i = 0; i < g.length; i++) if (!g[i] && !seen[i]) g[i] = 1;
  function floor(tx, ty) { return tx > 0 && ty > 0 && tx < GW - 1 && ty < GH - 1 && !g[ty * GW + tx]; }
  // spawn points (tile centres)
  var sp = [[2, 2], [29, 2], [2, 29], [29, 29], [8, 2], [23, 29], [2, 23], [29, 8], [2, 8], [29, 23], [8, 29], [23, 2]].filter(function (p) { return floor(p[0], p[1]); })
    .map(function (p) { return { x: p[0] * T + T / 2, y: p[1] * T + T / 2 }; });
  // crystal slots: 3 per quadrant, mirrored
  var slots = [], cand = [];
  for (y = 3; y <= 14; y++) for (x = 3; x <= 14; x++) if (floor(x, y) && !(x <= 5 && y <= 5) && floor(x + 1, y) + floor(x - 1, y) + floor(x, y + 1) + floor(x, y - 1) >= 3) cand.push([x, y]);
  var picked = [];
  for (i = 0; i < 60 && picked.length < 3 && cand.length; i++) {
    var c2 = cand[Math.floor(r() * cand.length)];
    if (picked.some(function (p) { return Math.abs(p[0] - c2[0]) + Math.abs(p[1] - c2[1]) < 6; })) continue;
    picked.push(c2);
  }
  picked.forEach(function (p) { [[p[0], p[1]], [GW - 1 - p[0], p[1]], [p[0], GH - 1 - p[1]], [GW - 1 - p[0], GH - 1 - p[1]]].forEach(function (m) { slots.push({ x: m[0] * T + T / 2, y: m[1] * T + T / 2 }); }); });
  // torches on walls that face the floor below them
  var torches = [];
  for (y = 0; y < GH - 1; y++) for (x = 1; x < GW - 1; x++) if (g[y * GW + x] && !g[(y + 1) * GW + x] && ((x * 7 + y * 13 + seed) % 9 === 0)) torches.push({ x: x * T + T / 2, y: y * T + T * 0.55 });
  // the storm's final centre: a floor tile near the middle
  var sc = { x: MW / 2, y: MH / 2 }, off = Math.floor(r() * 4);
  var cands = [[12, 12], [19, 12], [12, 19], [19, 19]], cc = cands[off];
  if (floor(cc[0], cc[1])) sc = { x: cc[0] * T + T / 2, y: cc[1] * T + T / 2 };
  return { g: g, spawns: sp, slots: slots.slice(0, PICK.slots), torches: torches, stormC: sc, wall: function (tx, ty) { return tx < 0 || ty < 0 || tx >= GW || ty >= GH || g[ty * GW + tx] === 1; } };
}
function stormR(t) {
  var R0 = hyp(MW, MH) * 0.62;
  if (t <= STORM.start) return R0;
  var k = clamp((t - STORM.start) / (STORM.end - STORM.start), 0, 1); k = k * k * (3 - 2 * k);
  return R0 + (STORM.minR - R0) * k;
}
function stormCenter(map, t) {
  var k = clamp((t - STORM.start) / (STORM.end - STORM.start), 0, 1);
  return { x: MW / 2 + (map.stormC.x - MW / 2) * k, y: MH / 2 + (map.stormC.y - MH / 2) * k };
}
function pickKind(s) { return s % 4 === 1 ? 'rapid' : 'heal'; }

// standings from death and leave records: kills desc, then deaths asc, then seat. Winners: everyone tied for first with at least one kill.
function resolve(cfg, d, extraLeft) {
  var P = (cfg && cfg.players) || {}, k = {}, de = {}, l = Object.assign({}, (d && d.l) || {}, extraLeft || {});
  Object.keys(P).forEach(function (u) { k[u] = 0; de[u] = 0; });
  var D = (d && d.d) || {};
  Object.keys(D).forEach(function (victim) {
    if (!(victim in P)) return;
    var recs = D[victim] || {};
    Object.keys(recs).forEach(function (n) { var v = recs[n]; if (!v) return; de[victim]++; if (v.by && v.by !== victim && (v.by in P)) k[v.by]++; });
  });
  var rows = Object.keys(P).map(function (u) { return { uid: u, i: P[u].i, name: P[u].name || '', score: k[u], deaths: de[u], left: !!l[u] }; });
  rows.sort(function (a, b) { return (b.score - a.score) || (a.deaths - b.deaths) || (a.i - b.i); });
  var rank = 0, prev = null;
  rows.forEach(function (x, n) { if (!prev || x.score !== prev.score || x.deaths !== prev.deaths) rank = n + 1; x.rank = rank; prev = x; });
  var top = rows.length ? rows[0] : null, winners = [];
  if (top && top.score > 0) rows.forEach(function (x) { if (x.score === top.score && x.deaths === top.deaths) winners.push(x.uid); });
  return { ranking: rows.map(function (x) { return { uid: x.uid, name: x.name, score: x.score, deaths: x.deaths, left: x.left, rank: x.rank }; }), winners: winners };
}

// ── network adapter (Firebase compat) ──
// rooms/<code>/wiz:  cfg {seed,t0,n,ver,players{uid:{i,name}}}   p/<uid> pose {x,y,a,hp,f,at}   s/<uid>/<k> spell {k,x,y,a,t,d,at}
//                    d/<uid>/<k> death {k,by,at}   c/<id> crystal claim {u,at}   l/<uid> leave {at}
var WizNet = {
  VER: VER, MAX_PLAYERS: MAX_PLAYERS, CLEAR_MS: CLEAR_MS, LEAD_MS: LEAD_MS, MATCH_SEC: MATCH_SEC, resolve: resolve,
  startUpdates: function (code, seed, list, TS) {
    var u = {}, players = {};
    list.forEach(function (p, i) { players[p.uid] = { i: i, name: String(p.name || '').slice(0, 40) }; });
    u['rooms/' + code + '/wiz/cfg'] = { seed: seed, t0: TS, n: list.length, ver: VER, players: players };
    u['rooms/' + code + '/games/current/status'] = 'active';
    return u;
  },
  create: function (o) {
    var db = o.db, TS = o.ts, base = 'rooms/' + o.roomCode + '/wiz/', uid = o.uid, offset = 0, gotOff = false, offs = [], subs = {}, closed = false, left = false;
    function ref(p) { return db.ref(base + p); }
    function emit(n, v) { (subs[n] || []).slice().forEach(function (cb) { try { cb(v); } catch (e) { console.warn('[Wiz] ' + n, e); } }); }
    function listen(r, ev, cb) { r.on(ev, cb, function (e) { console.warn('[Wiz] listener', e && e.message); }); offs.push(function () { try { r.off(ev, cb); } catch (e) {} }); }
    var oRef = db.ref('.info/serverTimeOffset'); listen(oRef, 'value', function (s) { var v = s.val(); if (typeof v === 'number') { offset = v; gotOff = true; } });
    var uids = (o.players || []).map(function (p) { return p.uid; });
    listen(ref('p'), 'child_added', function (s) { if (s.key !== uid) emit('pose', { uid: s.key, v: s.val() }); });
    listen(ref('p'), 'child_changed', function (s) { if (s.key !== uid) emit('pose', { uid: s.key, v: s.val() }); });
    uids.forEach(function (u) {
      if (u !== uid) listen(ref('s/' + u), 'child_added', function (s) { var v = s.val(); if (v) emit('shot', { uid: u, v: v }); });
      listen(ref('d/' + u), 'child_added', function (s) { var v = s.val(); if (v) emit('death', { uid: u, k: s.key, v: v }); });
    });
    listen(ref('c'), 'child_added', function (s) { var v = s.val(); if (v) emit('claim', { id: +s.key, u: v.u }); });
    listen(ref('l'), 'child_added', function (s) { emit('leave', { uid: s.key }); });
    var poseBusy = 0;
    return {
      clock: function () { return Date.now() + offset; },
      ready: function (ms) { return new Promise(function (res) { var t0 = Date.now(); (function w() { if (gotOff || Date.now() - t0 > (ms || 2500)) res(gotOff); else setTimeout(w, 40); })(); }); },
      on: function (n, cb) { (subs[n] || (subs[n] = [])).push(cb); },
      pose: function (p) {
        if (closed || left || poseBusy > 6) return;
        poseBusy++;
        ref('p/' + uid).set({ x: Math.round(p.x), y: Math.round(p.y), a: Math.round(p.a * 100) / 100, hp: Math.max(0, Math.round(p.hp)), f: p.f | 0, at: TS }).then(function () { poseBusy--; }, function () { poseBusy--; });
      },
      shot: function (s) { if (closed || left) return; var b = { k: s.k, x: Math.round(s.x), y: Math.round(s.y), a: Math.round(s.a * 1000) / 1000, t: s.t, at: TS }; if (s.t === 1) b.d = Math.round(s.d); ref('s/' + uid + '/' + s.k).set(b).catch(function () {}); },
      death: function (k, by) { if (closed || left) return; ref('d/' + uid + '/' + k).set({ k: k, by: by || '', at: TS }).catch(function (e) { console.warn('[Wiz] death', e && e.code); }); },
      claim: function (id) { if (closed || left) return Promise.resolve(false); return ref('c/' + id).set({ u: uid, at: TS }).then(function () { return true; }, function () { return false; }); },
      leave: function () { if (closed || left) return; left = true; ref('l/' + uid).set({ at: TS }).catch(function () {}); },
      close: function () { if (closed) return; closed = true; offs.forEach(function (f) { f(); }); offs = []; subs = {}; }
    };
  }
};

// ── styles ──
var CSS = '.wz-root{position:absolute;inset:0;overflow:hidden;background:#120f1c;direction:ltr;touch-action:none;user-select:none;-webkit-user-select:none;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#F2EEFF;cursor:crosshair}' +
  '.wz-root canvas.wz-cv{position:absolute;inset:0;width:100%;height:100%;display:block}' +
  '.wz-top{position:absolute;left:0;right:0;top:0;padding:calc(8px + env(safe-area-inset-top,0px)) 10px 26px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;pointer-events:none;background:linear-gradient(180deg,rgba(10,7,20,.82),rgba(10,7,20,0))}' +
  '.wz-board{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px;min-width:0;flex:1 1 0;max-width:210px}' +
  '.wz-board li{display:flex;align-items:center;gap:6px;height:20px;padding:0 7px 0 0;border-radius:6px;background:rgba(20,14,38,.72);font-size:12px;font-weight:700;overflow:hidden}' +
  '.wz-board li i{width:18px;align-self:stretch;display:flex;align-items:center;justify-content:center;font-style:normal;font-size:10px;font-weight:900;color:#120f1c}' +
  '.wz-board li span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wz-board li b{font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:3px}.wz-board li b svg{width:11px;height:11px;opacity:.8}' +
  '.wz-board li.me{box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.75)}.wz-board li.left{opacity:.35}.wz-board li.dead span{opacity:.5}' +
  '.wz-mid{flex:0 0 auto;text-align:center;display:flex;flex-direction:column;align-items:center;gap:4px}' +
  '.wz-timer{padding:3px 16px 5px;border-radius:0 0 14px 14px;background:rgba(20,14,38,.85);border:1px solid rgba(160,130,255,.35);border-top:0}' +
  '.wz-timer small{display:block;font-size:9px;letter-spacing:.14em;font-weight:800;opacity:.65}.wz-timer b{display:block;font-size:24px;font-weight:900;line-height:1.05;font-variant-numeric:tabular-nums}' +
  '.wz-storm{font-size:11px;font-weight:900;letter-spacing:.08em;padding:3px 10px;border-radius:6px;background:rgba(150,40,200,.55);color:#fff;text-transform:uppercase;display:none}.wz-storm.show{display:block}.wz-storm.warn{background:rgba(220,40,90,.75);animation:wzp 1s infinite}' +
  '@keyframes wzp{50%{opacity:.6}}' +
  '.wz-mini{flex:0 0 auto;width:84px;height:84px;border-radius:50%;border:2px solid rgba(160,130,255,.55);background:#0d0a18;box-shadow:0 2px 10px rgba(0,0,0,.5)}' +
  '.wz-ann{position:absolute;left:0;right:0;top:34%;text-align:center;font-size:clamp(44px,13vw,86px);font-weight:900;letter-spacing:.02em;pointer-events:none;opacity:0;transform:scale(.85);transition:opacity .18s,transform .18s;text-shadow:0 4px 18px rgba(0,0,0,.7)}' +
  '.wz-ann.show{opacity:1;transform:none}.wz-ann.sub{font-size:clamp(24px,7vw,40px)}' +
  '.wz-feed{position:absolute;left:10px;bottom:calc(200px + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;gap:3px;pointer-events:none;font-size:12px;font-weight:800}' +
  '.wz-feed div{padding:3px 8px;border-radius:6px;background:rgba(14,10,28,.7);animation:wzf 4s forwards}.wz-feed em{font-style:normal;opacity:.75;margin:0 5px}' +
  '@keyframes wzf{0%{opacity:0;transform:translateX(-8px)}8%{opacity:1;transform:none}80%{opacity:1}100%{opacity:0}}' +
  '.wz-hp{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));width:min(260px,44vw);height:16px;border-radius:9px;background:rgba(14,10,28,.8);border:1.5px solid rgba(255,255,255,.25);overflow:hidden;pointer-events:none}' +
  '.wz-hp i{position:absolute;left:0;top:0;bottom:0;background:linear-gradient(90deg,#2EE6A6,#7CF0C8);transition:width .15s}.wz-hp i.low{background:linear-gradient(90deg,#FF4D6D,#FF8A8A)}.wz-hp span{position:absolute;inset:0;text-align:center;font-size:11px;font-weight:900;line-height:13px;text-shadow:0 1px 2px #000}' +
  '.wz-stick{position:absolute;left:calc(22px + env(safe-area-inset-left,0px));bottom:calc(40px + env(safe-area-inset-bottom,0px));width:132px;height:132px;border-radius:50%;background:radial-gradient(circle,rgba(160,130,255,.12),rgba(160,130,255,.05));border:2px solid rgba(190,170,255,.35);pointer-events:none;display:none}' +
  '.wz-stick i{position:absolute;left:50%;top:50%;width:58px;height:58px;margin:-29px 0 0 -29px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#d9d0ff,#8B6CFF);box-shadow:0 3px 12px rgba(0,0,0,.5)}' +
  '.wz-btns{position:absolute;right:calc(16px + env(safe-area-inset-right,0px));bottom:calc(36px + env(safe-area-inset-bottom,0px));width:210px;height:190px;pointer-events:none}' +
  '.wz-b{position:absolute;border-radius:50%;border:2px solid rgba(255,255,255,.4);background:rgba(24,16,46,.78);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;font-family:inherit;font-size:9px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;pointer-events:auto;padding:0;box-shadow:0 3px 12px rgba(0,0,0,.45);touch-action:none;cursor:pointer;overflow:hidden}' +
  '.wz-b svg{width:22px;height:22px;position:relative}.wz-b span{position:relative}.wz-b kbd{position:relative;font:inherit;font-size:9px;opacity:.6}' +
  '.wz-b .cd{position:absolute;inset:0;background:conic-gradient(rgba(10,6,20,.78) var(--p,0%),transparent 0)}.wz-b.off{opacity:.75}' +
  '.wz-fire{right:0;bottom:0;width:96px;height:96px;background:radial-gradient(circle at 40% 35%,rgba(255,170,90,.55),rgba(140,60,255,.55));border-color:rgba(255,220,180,.7)}.wz-fire svg{width:38px;height:38px}' +
  '.wz-boost{right:104px;bottom:2px;width:62px;height:62px}.wz-shield{right:88px;bottom:86px;width:62px;height:62px}.wz-bomb{right:6px;bottom:112px;width:62px;height:62px}' +
  '.wz-root.desk .wz-stick{display:none}.wz-root.desk .wz-btns{bottom:calc(14px + env(safe-area-inset-bottom,0px));right:14px;width:auto;height:auto;display:flex;gap:10px}.wz-root.desk .wz-b{position:static;width:58px;height:58px}.wz-root.desk .wz-fire{display:none}' +
  '.wz-root.touch .wz-hp{bottom:calc(196px + env(safe-area-inset-bottom,0px));width:150px;height:14px}.wz-root.touch .wz-hp span{line-height:11px;font-size:10px}.wz-root.touch .wz-feed{bottom:calc(222px + env(safe-area-inset-bottom,0px))}' +
  '.wz-root.desk .wz-feed{bottom:46px}.wz-root.touch .wz-stick{display:block}.wz-root.touch .wz-b kbd{display:none}.wz-root.watch .wz-btns,.wz-root.watch .wz-stick,.wz-root.watch .wz-hp{display:none}' +
  '.wz-hint{position:absolute;left:16px;right:16px;top:58%;text-align:center;font-size:13px;font-weight:700;opacity:0;transition:opacity .4s;pointer-events:none;text-shadow:0 1px 4px #000}.wz-hint.show{opacity:.9}' +
  '.wz-dead{position:absolute;left:0;right:0;top:42%;text-align:center;pointer-events:none;display:none}.wz-dead.show{display:block}.wz-dead b{display:block;font-size:34px;font-weight:900;color:#FF6B8B;text-shadow:0 3px 14px rgba(0,0,0,.7)}.wz-dead span{font-size:16px;font-weight:800;opacity:.85}' +
  '.wz-end{position:absolute;inset:0;z-index:4;display:none;flex-direction:column;align-items:center;justify-content:flex-start;padding:calc(70px + env(safe-area-inset-top,0px)) 20px 0;background:rgba(10,7,20,.82);gap:12px}.wz-end.show{display:flex}' +
  '.wz-end h2{margin:0;font-size:26px;font-weight:900}.wz-end ol{list-style:none;margin:0;padding:0;width:min(340px,100%)}' +
  '.wz-end li{display:flex;align-items:center;gap:10px;padding:9px 6px;border-bottom:1px solid rgba(255,255,255,.08);font-weight:700}.wz-end li.me{font-weight:900}.wz-end li.left{opacity:.45}' +
  '.wz-end li em{width:18px;font-style:normal;opacity:.55}.wz-end li i{width:12px;height:12px;border-radius:50%}.wz-end li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wz-end li u{text-decoration:none;font-size:11px;padding:2px 7px;border-radius:6px;background:#FFC23D;color:#241a00;font-weight:900}.wz-end li b{font-variant-numeric:tabular-nums}.wz-end li small{opacity:.5;font-size:12px;width:34px;text-align:right}';
var ICON = {
  skull: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a9 9 0 0 0-9 9c0 3 1.5 5.2 3.5 6.5V21h3v-2h1v2h3v-2h1v2h3v-3.5c2-1.3 3.5-3.5 3.5-6.5a9 9 0 0 0-9-9zm-3.5 8a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>',
  fire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.2 5.8L20 10l-5.8 2.2L12 18l-2.2-5.8L4 10l5.8-2.2z" fill="currentColor" fill-opacity=".35"/><path d="M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z"/></svg>',
  boost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="currentColor" fill-opacity=".3"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5z" fill="currentColor" fill-opacity=".3"/></svg>',
  bomb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="14" r="7" fill="currentColor" fill-opacity=".3"/><path d="M15 9l3-3M18 3v2M21 6h-2M20.5 3.5l-1.2 1.2"/></svg>'
};
function injectCss() { if (document.getElementById('wz-css')) return; var s = document.createElement('style'); s.id = 'wz-css'; s.textContent = CSS; document.head.appendChild(s); }

// ── the map picture (drawn once per scale) ──
function paintMap(map, k, seed) {
  var cv = document.createElement('canvas'); cv.width = Math.ceil(MW * k); cv.height = Math.ceil(MH * k);
  var c = cv.getContext('2d'), r = rng32(seed ^ 0xF100), x, y;
  c.scale(k, k);
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) {
    if (map.g[y * GW + x]) continue;
    var v = r(), px = x * T, py = y * T;
    c.fillStyle = v < 0.5 ? '#3b3552' : v < 0.85 ? '#37314d' : '#403958'; c.fillRect(px, py, T, T);
    c.fillStyle = 'rgba(0,0,0,.16)'; c.fillRect(px, py + T - 2, T, 2); c.fillRect(px + T - 2, py, 2, T);
    c.fillStyle = 'rgba(255,255,255,.035)'; c.fillRect(px, py, T, 2); c.fillRect(px, py, 2, T);
    if (r() < 0.22) { c.strokeStyle = 'rgba(0,0,0,.22)'; c.lineWidth = 1.5; c.beginPath(); var sx = px + 6 + r() * 20, sy = py + 6 + r() * 20; c.moveTo(sx, sy); c.lineTo(sx + 5 + r() * 8, sy + r() * 8 - 4); c.lineTo(sx + 9 + r() * 6, sy + 6 + r() * 6); c.stroke(); }
    if (r() < 0.05) { c.fillStyle = 'rgba(230,220,200,.35)'; c.beginPath(); c.ellipse(px + 20, py + 22, 9, 2.4, r() * 3, 0, 7); c.fill(); }   // an old bone
    if (r() < 0.08) { c.fillStyle = 'rgba(120,255,200,.08)'; c.beginPath(); c.arc(px + 20, py + 20, 10 + r() * 6, 0, 7); c.fill(); }    // moss
  }
  // the rune circle in the middle
  c.strokeStyle = 'rgba(170,140,255,.22)'; c.lineWidth = 3; c.beginPath(); c.arc(MW / 2, MH / 2, 92, 0, 7); c.stroke();
  c.lineWidth = 1.5; c.beginPath(); c.arc(MW / 2, MH / 2, 78, 0, 7); c.stroke();
  for (var i = 0; i < 5; i++) { var a = -Math.PI / 2 + i * Math.PI * 4 / 5, b = a + Math.PI * 4 / 5; if (!i) c.beginPath(); c.moveTo(MW / 2 + Math.cos(a) * 78, MH / 2 + Math.sin(a) * 78); c.lineTo(MW / 2 + Math.cos(b) * 78, MH / 2 + Math.sin(b) * 78); }
  c.stroke();
  // wall shadows on the floor
  c.fillStyle = 'rgba(0,0,0,.28)';
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) if (map.g[y * GW + x]) { if (y + 1 < GH && !map.g[(y + 1) * GW + x]) c.fillRect(x * T, (y + 1) * T, T, 10); if (x + 1 < GW && !map.g[y * GW + x + 1]) c.fillRect((x + 1) * T, y * T + 6, 7, T); }
  // walls: a lit top face and a dark front face where the floor is below
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) {
    if (!map.g[y * GW + x]) continue;
    var px2 = x * T, py2 = y * T, below = y + 1 < GH && !map.g[(y + 1) * GW + x], border = x === 0 || y === 0 || x === GW - 1 || y === GH - 1;
    var top = border ? '#2a2440' : '#5e5580';
    c.fillStyle = top; c.fillRect(px2, py2, T, below ? T - 11 : T);
    if (below) { c.fillStyle = border ? '#1b1729' : '#2c2541'; c.fillRect(px2, py2 + T - 11, T, 11); c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect(px2 + T / 2 - 1, py2 + T - 11, 2, 11); }
    if (!border) {
      c.fillStyle = 'rgba(255,255,255,.07)';
      if (y === 0 || !map.g[(y - 1) * GW + x]) c.fillRect(px2, py2, T, 3);
      if (x === 0 || !map.g[y * GW + x - 1]) c.fillRect(px2, py2, 3, below ? T - 11 : T);
      c.strokeStyle = 'rgba(0,0,0,.18)'; c.lineWidth = 1; c.beginPath(); c.moveTo(px2, py2 + 14); c.lineTo(px2 + T, py2 + 14); c.moveTo(px2 + (x % 2 ? 12 : 26), py2); c.lineTo(px2 + (x % 2 ? 12 : 26), py2 + 14); c.stroke();
    } else { c.fillStyle = 'rgba(255,255,255,.03)'; if (r() < 0.3) c.fillRect(px2 + 6, py2 + 6, 12, 8); }
  }
  // torch brackets
  map.torches.forEach(function (t) { c.fillStyle = '#3a2a1a'; c.fillRect(t.x - 3, t.y - 2, 6, 10); });
  return cv;
}

// ── drawing a wizard (3/4 view) ──
function drawWizard(c, w, now, isMe) {
  var x = w.rx, y = w.ry, col = COLORS[w.idx % COLORS.length], a = w.ra, bob = Math.sin(now * 9 + w.idx) * (w.moving ? 1.6 : 0.6);
  var face = Math.cos(a) >= 0 ? 1 : -1;
  c.save();
  if (w.prot) c.globalAlpha = 0.55 + 0.35 * Math.sin(now * 20);
  c.fillStyle = 'rgba(0,0,0,.35)'; c.beginPath(); c.ellipse(x, y + 13, 15, 5, 0, 0, 7); c.fill();
  if (isMe) { c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 2; c.beginPath(); c.ellipse(x, y + 13, 19, 7, 0, 0, 7); c.stroke(); }
  var behind = Math.sin(a) < -0.2;
  function staff() {
    var hx = x + Math.cos(a) * 11, hy = y + 2 + bob + Math.sin(a) * 5, tx = hx + Math.cos(a) * 19, ty = hy + Math.sin(a) * 12 - 9;
    c.strokeStyle = '#7a4f2a'; c.lineWidth = 3.2; c.lineCap = 'round'; c.beginPath(); c.moveTo(hx - Math.cos(a) * 6, hy + 8); c.lineTo(tx, ty); c.stroke();
    var gl = c.createRadialGradient(tx, ty, 0, tx, ty, 11); gl.addColorStop(0, '#fff'); gl.addColorStop(0.35, col); gl.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = gl; c.beginPath(); c.arc(tx, ty, 11, 0, 7); c.fill();
  }
  if (behind) staff();
  // robe
  c.fillStyle = col; c.beginPath(); c.moveTo(x - 13, y + 13 + bob * 0.3); c.quadraticCurveTo(x - 11, y - 4 + bob, x, y - 6 + bob); c.quadraticCurveTo(x + 11, y - 4 + bob, x + 13, y + 13 + bob * 0.3); c.closePath(); c.fill();
  c.fillStyle = 'rgba(0,0,0,.22)'; c.beginPath(); c.moveTo(x + 2, y - 5 + bob); c.quadraticCurveTo(x + 11, y - 3 + bob, x + 13, y + 13); c.lineTo(x + 4, y + 13); c.closePath(); c.fill();
  c.fillStyle = 'rgba(255,255,255,.55)'; c.fillRect(x - 12, y + 10 + bob * 0.3, 24, 2.5);
  // head + beard
  var hy2 = y - 10 + bob;
  c.fillStyle = '#F6D2B8'; c.beginPath(); c.arc(x, hy2, 8.5, 0, 7); c.fill();
  c.fillStyle = '#EDEBF5'; c.beginPath(); c.moveTo(x - 7, hy2 + 1); c.quadraticCurveTo(x, hy2 + 17, x + 7, hy2 + 1); c.quadraticCurveTo(x, hy2 + 5, x - 7, hy2 + 1); c.fill();
  if (!behind) { c.fillStyle = '#1b1430'; var ex = face * 2.2; c.beginPath(); c.arc(x - 3 + ex, hy2 - 1, 1.5, 0, 7); c.arc(x + 3 + ex, hy2 - 1, 1.5, 0, 7); c.fill(); }
  // hat
  c.fillStyle = shade(col, -0.35); c.beginPath(); c.ellipse(x, hy2 - 6, 14, 4.5, 0, 0, 7); c.fill();
  c.fillStyle = shade(col, -0.2); c.beginPath(); c.moveTo(x - 10, hy2 - 6); c.quadraticCurveTo(x - 2, hy2 - 16, x + 3 - face * 2 + Math.sin(now * 4 + w.idx) * 1.5, hy2 - 31); c.quadraticCurveTo(x + 4, hy2 - 16, x + 10, hy2 - 6); c.closePath(); c.fill();
  c.fillStyle = '#FFE58A'; c.beginPath(); star(c, x + 1, hy2 - 15, 3); c.fill();
  if (!behind) staff();
  c.restore();
  if (w.shield) {
    c.save(); c.strokeStyle = 'rgba(120,220,255,.9)'; c.lineWidth = 2.5; c.fillStyle = 'rgba(120,220,255,.16)';
    c.beginPath(); c.arc(x, y - 6, 27 + Math.sin(now * 10) * 1.2, 0, 7); c.fill(); c.stroke(); c.restore();
  }
  // name + hp
  c.save(); c.font = '800 10px system-ui,sans-serif'; c.textAlign = 'center';
  var nm = isMe ? (w.youLabel || 'You') : w.name; if (nm.length > 12) nm = nm.slice(0, 11) + '\u2026';
  c.fillStyle = 'rgba(0,0,0,.55)'; c.fillText(nm, x + 0.8, y - 49.2); c.fillStyle = isMe ? '#fff' : shade(col, 0.45); c.fillText(nm, x, y - 50);
  c.fillStyle = 'rgba(10,6,20,.75)'; c.fillRect(x - 17, y - 46, 34, 5);
  var hpk = clamp(w.hp / HPMAX, 0, 1); c.fillStyle = hpk > 0.35 ? (isMe ? '#2EE6A6' : col) : '#FF4D6D'; c.fillRect(x - 16, y - 45, 32 * hpk, 3);
  c.restore();
}
function star(c, x, y, r) { for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; if (!i) c.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); else c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } c.closePath(); }
function shade(hex, k) { var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; function f(v) { return Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k); } return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')'; }

// ── the game ──
function start(o) {
  injectCss();
  var S = Object.assign({}, STR, o.strings || {});
  var mount = o.mount, net = o.net || null, watch = !!o.watch, clock = o.clock || function () { return Date.now(); }, t0 = o.t0, seed = o.seed >>> 0;
  var map = genMap(seed), touch = matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
  var rootEl = document.createElement('div'); rootEl.className = 'wz-root ' + (touch ? 'touch' : 'desk') + (watch ? ' watch' : '');
  rootEl.innerHTML = '<canvas class="wz-cv"></canvas>' +
    '<div class="wz-top"><ol class="wz-board"></ol><div class="wz-mid"><div class="wz-timer"><small>' + esc(S.ffa) + '</small><b>2:00</b></div><div class="wz-storm"></div></div><canvas class="wz-mini" width="168" height="168"></canvas></div>' +
    '<div class="wz-feed"></div><div class="wz-dead" dir="auto"><b></b><span></span></div><div class="wz-ann"></div><div class="wz-hint" dir="auto"></div>' +
    '<div class="wz-hp"><i></i><span></span></div><div class="wz-stick"><i></i></div>' +
    '<div class="wz-btns">' +
    '<button type="button" class="wz-b wz-boost" data-k="boost"><div class="cd"></div>' + ICON.boost + '<span>' + esc(S.boost) + '</span><kbd>Shift</kbd></button>' +
    '<button type="button" class="wz-b wz-shield" data-k="shield"><div class="cd"></div>' + ICON.shield + '<span>' + esc(S.shield) + '</span><kbd>Q</kbd></button>' +
    '<button type="button" class="wz-b wz-bomb" data-k="bomb"><div class="cd"></div>' + ICON.bomb + '<span>' + esc(S.bomb) + '</span><kbd>E</kbd></button>' +
    '<button type="button" class="wz-b wz-fire" data-k="fire"><div class="cd"></div>' + ICON.fire + '</button>' +
    '</div><div class="wz-end"><h2 dir="auto"></h2><ol></ol></div>';
  mount.appendChild(rootEl);
  var cv = rootEl.querySelector('.wz-cv'), ctx = cv.getContext('2d'), mini = rootEl.querySelector('.wz-mini'), mctx = mini.getContext('2d');
  var $ = function (s) { return rootEl.querySelector(s); };
  var elBoard = $('.wz-board'), elTimer = $('.wz-timer b'), elStorm = $('.wz-storm'), elFeed = $('.wz-feed'), elAnn = $('.wz-ann'), elHint = $('.wz-hint'), elHp = $('.wz-hp i'), elHpT = $('.wz-hp span');
  var elDead = $('.wz-dead'), elStick = $('.wz-stick'), elKnob = $('.wz-stick i'), elEnd = $('.wz-end');

  // wizards
  var W = {}, list = [], meUid = o.me ? o.me.uid : null, me = null;
  (o.players || []).forEach(function (p) { addWiz(p.uid, p.idx, p.name, p.uid === meUid && !watch, false); });
  for (var b = 0; b < (o.bots || 0); b++) addWiz('bot' + b, list.length, ['Merlin', 'Morgana', 'Zed', 'Nyx', 'Orrin', 'Vex', 'Ash'][b % 7], false, true);
  function addWiz(uid, idx, name, mine, bot) {
    var sp = map.spawns[idx % map.spawns.length];
    var w = { uid: uid, idx: idx, name: name || '', local: mine || bot || (!net && !watch && false), bot: bot, x: sp.x, y: sp.y, a: Math.atan2(MH / 2 - sp.y, MW / 2 - sp.x), hp: HPMAX, alive: true, deadAt: 0,
      prot: 0, protUntil: -99, shieldUntil: -99, dashUntil: -99, dx: 0, dy: 0, cdBolt: 0, cdBomb: 0, cdDash: 0, cdShield: 0, rapidUntil: -99, kills: 0, deaths: 0, dseq: 0, sseq: 0,
      lastBy: '', lastAt: -99, left: false, buf: [], rx: sp.x, ry: sp.y, ra: 0, moving: false, shield: false, ai: null, youLabel: S.you };
    if (bot) w.local = true;
    w.ra = w.a; W[uid] = w; list.push(w); if (mine) me = w;
  }
  var shots = [], fx = [], feed = [], claimed = {}, claimPending = {}, ended = false, stopped = false, endRes = null;

  // ── timing ──
  var startWall = Date.now();
  function mt() { return (clock() - t0 - LEAD_MS) / 1000; }

  // ── camera / sizing ──
  var dpr = 1, cw = 0, ch = 0, scale = 1, mapImg = null, mapK = 0, camX = MW / 2, camY = MH / 2;
  function resize() {
    var r = rootEl.getBoundingClientRect(); cw = Math.max(200, r.width); ch = Math.max(200, r.height); dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    scale = watch ? Math.min(cw / (MW + 40), (ch - 90) / (MH + 40)) : clamp(Math.sqrt(cw * ch / (570 * 570)), 0.6, 2.8);
    var k = Math.min(2.5, scale * dpr); if (Math.abs(k - mapK) > 0.05) { mapK = k; mapImg = paintMap(map, k, seed); }
  }
  resize(); window.addEventListener('resize', resize);

  // ── input ──
  var keys = {}, mouse = { x: 0, y: 0, down: false, has: false }, stick = { id: null, ox: 0, oy: 0, dx: 0, dy: 0 }, aimT = { id: null, ox: 0, oy: 0, dx: 0, dy: 0, at: 0, moved: false };
  function kd(e) {
    var k = e.key.toLowerCase(); if (k === ' ' || k.indexOf('arrow') === 0) e.preventDefault();
    keys[k] = true;
    if (k === 'shift' || k === ' ') act('boost'); else if (k === 'q') act('shield'); else if (k === 'e') act('bomb');
  }
  function ku(e) { keys[e.key.toLowerCase()] = false; }
  window.addEventListener('keydown', kd); window.addEventListener('keyup', ku);
  function toWorld(px, py) { return { x: camX + (px - cw / 2) / scale, y: camY + (py - ch / 2) / scale }; }
  function pd(e) {
    var r = rootEl.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, btn = e.target.closest && e.target.closest('.wz-b');
    if (e.pointerType === 'mouse') {
      if (btn) { act(btn.getAttribute('data-k')); e.preventDefault(); return; }
      mouse.x = px; mouse.y = py; mouse.has = true;
      if (e.button === 2) act('bomb'); else if (e.button === 0) mouse.down = true;
      return;
    }
    e.preventDefault();
    if (btn) {
      var k = btn.getAttribute('data-k');
      if (k === 'fire') { aimT.id = e.pointerId; aimT.ox = px; aimT.oy = py; aimT.dx = 0; aimT.dy = 0; aimT.at = Date.now(); aimT.moved = false; }
      else act(k);
      return;
    }
    if (px < cw * 0.55 && stick.id === null) { stick.id = e.pointerId; stick.ox = px; stick.oy = py; stick.dx = 0; stick.dy = 0; elStick.style.left = (px - 66) + 'px'; elStick.style.top = (py - 66) + 'px'; elStick.style.bottom = 'auto'; }
  }
  function pm(e) {
    var r = rootEl.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (e.pointerType === 'mouse') { mouse.x = px; mouse.y = py; mouse.has = true; return; }
    if (e.pointerId === stick.id) { var dx = px - stick.ox, dy = py - stick.oy, d = hyp(dx, dy), m = 50; if (d > m) { dx *= m / d; dy *= m / d; } stick.dx = dx / m; stick.dy = dy / m; elKnob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; }
    if (e.pointerId === aimT.id) { aimT.dx = px - aimT.ox; aimT.dy = py - aimT.oy; if (hyp(aimT.dx, aimT.dy) > 14) aimT.moved = true; }
  }
  function pu(e) {
    if (e.pointerType === 'mouse') { if (e.button === 0) mouse.down = false; return; }
    if (e.pointerId === stick.id) { stick.id = null; stick.dx = stick.dy = 0; elKnob.style.transform = ''; elStick.style.left = ''; elStick.style.top = ''; elStick.style.bottom = ''; }
    if (e.pointerId === aimT.id) { if (!aimT.moved && Date.now() - aimT.at < 350) autoFire(); aimT.id = null; }
  }
  rootEl.addEventListener('pointerdown', pd); window.addEventListener('pointermove', pm); window.addEventListener('pointerup', pu); window.addEventListener('pointercancel', pu);
  rootEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  function nearestEnemy(w, maxD, needLos) {
    var best = null, bd = maxD;
    list.forEach(function (o2) { if (o2 === w || !o2.alive || o2.left) return; var d = hyp(o2.rx - w.x, o2.ry - w.y); if (d < bd && (!needLos || los(w.x, w.y, o2.rx, o2.ry))) { bd = d; best = o2; } });
    return best;
  }
  function autoFire() { if (!me || !me.alive) return; var e = nearestEnemy(me, 520, true); if (e) me.a = Math.atan2(e.ry - me.y, e.rx - me.x); fire(me, me.a); }
  function act(k) {
    if (!me || !me.alive || ended || mt() < 0) return;
    var t = mt();
    if (k === 'boost' && t >= me.cdDash) { var mx = me.mvx || Math.cos(me.a), my = me.mvy || Math.sin(me.a), d = hyp(mx, my) || 1; me.dx = mx / d; me.dy = my / d; me.dashUntil = t + DASH.dur; me.cdDash = t + DASH.cd; burst(me.x, me.y, '#cfc2ff', 10); sendPose(true); }
    else if (k === 'shield' && t >= me.cdShield) { me.shieldUntil = t + SHIELD.dur; me.cdShield = t + SHIELD.cd; sendPose(true); }
    else if (k === 'bomb' && t >= me.cdBomb) {
      var tx, ty;
      if (!touch && mouse.has) { var wp = toWorld(mouse.x, mouse.y); tx = wp.x; ty = wp.y; }
      else { var e = nearestEnemy(me, BOMB.maxD + 40, false); if (e) { tx = e.rx; ty = e.ry; } else { tx = me.x + Math.cos(me.a) * 220; ty = me.y + Math.sin(me.a) * 220; } }
      var a = Math.atan2(ty - me.y, tx - me.x), dd = clamp(hyp(tx - me.x, ty - me.y), BOMB.minD, BOMB.maxD);
      throwBomb(me, a, dd);
    }
    else if (k === 'fire' && !touch) fire(me, me.a);
  }

  // ── world helpers ──
  function wallAtP(x, y) { return map.wall(Math.floor(x / T), Math.floor(y / T)); }
  function los(x1, y1, x2, y2) { var d = hyp(x2 - x1, y2 - y1), n = Math.ceil(d / 12); for (var i = 1; i < n; i++) if (wallAtP(x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n)) return false; return true; }
  function collide(w) {
    for (var it = 0; it < 3; it++) {
      var tx0 = Math.floor((w.x - R) / T), tx1 = Math.floor((w.x + R) / T), ty0 = Math.floor((w.y - R) / T), ty1 = Math.floor((w.y + R) / T), hit = false;
      for (var ty = ty0; ty <= ty1; ty++) for (var tx = tx0; tx <= tx1; tx++) {
        if (!map.wall(tx, ty)) continue;
        var nx = clamp(w.x, tx * T, tx * T + T), ny = clamp(w.y, ty * T, ty * T + T), dx = w.x - nx, dy = w.y - ny, d2 = dx * dx + dy * dy;
        if (d2 >= R * R) continue;
        hit = true;
        if (d2 > 1e-6) { var d = Math.sqrt(d2), p = R - d; w.x += dx / d * p; w.y += dy / d * p; }
        else { var cx = tx * T + T / 2, cy = ty * T + T / 2; if (Math.abs(w.x - cx) > Math.abs(w.y - cy)) w.x = w.x < cx ? tx * T - R : tx * T + T + R; else w.y = w.y < cy ? ty * T - R : ty * T + T + R; }
      }
      if (!hit) break;
    }
    w.x = clamp(w.x, T + R, MW - T - R); w.y = clamp(w.y, T + R, MH - T - R);
  }

  // ── spells ──
  function fire(w, a) {
    var t = mt(); if (!w.alive || t < 0 || ended || t < w.cdBolt) return;
    w.cdBolt = t + BOLT.cd * (t < w.rapidUntil ? 0.5 : 1); w.a = a;
    var x = w.x + Math.cos(a) * 20, y = w.y - 6 + Math.sin(a) * 20;
    spawnShot(w, 0, x, y, a, 0, 0);
    if (w === me && net) net.shot({ k: w.sseq++, x: x, y: y, a: a, t: 0 });
  }
  function throwBomb(w, a, d) {
    var t = mt(); if (!w.alive || t < 0 || ended || t < w.cdBomb) return;
    w.cdBomb = t + BOMB.cd;
    spawnShot(w, 1, w.x, w.y - 6, a, d, 0);
    if (w === me && net) net.shot({ k: w.sseq++, x: w.x, y: w.y - 6, a: a, t: 1, d: d });
  }
  function spawnShot(w, kind, x, y, a, d, age) {
    var s = { kind: kind, owner: w.uid, col: COLORS[w.idx % COLORS.length], x: x, y: y, sx: x, sy: y, a: a, d: d, age: 0, done: false, trail: [] };
    if (kind === 0) { s.vx = Math.cos(a) * BOLT.speed; s.vy = Math.sin(a) * BOLT.speed; }
    shots.push(s);
    if (age > 0) stepShot(s, Math.min(age, 0.3));
  }
  function stepShot(s, dt) {
    if (s.done) return;
    if (s.kind === 1) {
      s.age += dt; var k = Math.min(1, s.age / BOMB.fly);
      s.x = s.sx + Math.cos(s.a) * s.d * k; s.y = s.sy + Math.sin(s.a) * s.d * k; s.h = Math.sin(k * Math.PI) * (40 + s.d * 0.18);
      if (k >= 1) { s.done = true; explode(s); }
      return;
    }
    var n = Math.max(1, Math.ceil(BOLT.speed * dt / 10));
    for (var i = 0; i < n && !s.done; i++) {
      s.x += s.vx * dt / n; s.y += s.vy * dt / n; s.age += dt / n;
      if (s.age > BOLT.life) { s.done = true; poof(s.x, s.y, s.col, 5); break; }
      if (wallAtP(s.x, s.y + 6)) { s.done = true; poof(s.x - s.vx * 0.01, s.y - s.vy * 0.01, s.col, 9); break; }
      for (var j = 0; j < list.length; j++) {
        var w = list[j]; if (w.uid === s.owner || !w.alive || w.left) continue;
        var wx = w.local ? w.x : w.rx, wy = w.local ? w.y : w.ry;
        if (hyp(s.x - wx, s.y - (wy - 6)) < R + BOLT.r) {
          s.done = true; poof(s.x, s.y, s.col, 12);
          if (w.local) hurt(w, BOLT.dmg, s.owner);
          break;
        }
      }
    }
    s.trail.push(s.x, s.y); if (s.trail.length > 12) s.trail.splice(0, 2);
  }
  function explode(s) {
    poof(s.x, s.y, '#FF9A3D', 26); fx.push({ ring: true, x: s.x, y: s.y, t: 0, life: 0.45, r: BOMB.rad, col: '#FFB35C' }); shake = Math.max(shake, me && hyp(me.x - s.x, me.y - s.y) < 400 ? 6 : 0);
    list.forEach(function (w) { if (!w.local || !w.alive || w.uid === s.owner) return; var d = hyp(w.x - s.x, w.y - s.y); if (d < BOMB.rad + R) hurt(w, BOMB.dmg * (1 - 0.45 * clamp(d / BOMB.rad, 0, 1)), s.owner); });
  }
  function hurt(w, dmg, by) {
    var t = mt(); if (!w.alive || ended) return;
    if (t < w.shieldUntil || t < w.protUntil) { burst(w.x, w.y - 6, '#9EE8FF', 6); return; }
    w.hp -= dmg; if (by !== 'storm') { w.lastBy = by; w.lastAt = t; }
    w.flash = 0.12;
    if (w === me) { shake = Math.max(shake, 5); try { if (navigator.vibrate && touch) navigator.vibrate(18); } catch (e) {} }
    if (w.hp <= 0) die(w, by === 'storm' ? (t - w.lastAt < 6 ? w.lastBy : '') : by);
    else if (w === me) sendPose(true);
  }
  function die(w, by) {
    w.hp = 0; w.alive = false; w.deadAt = mt(); burst(w.x, w.y - 6, COLORS[w.idx % COLORS.length], 30); poof(w.x, w.y - 6, '#fff', 12);
    var k = w.dseq++;
    if (w === me && net) { sendPose(true); net.death(k, by); }
    else onDeath(w.uid, by);
  }
  function onDeath(victim, by) {
    var v = W[victim]; if (!v) return;
    v.deaths++; if (by && by !== victim && W[by]) W[by].kills++;
    if (!v.local) { v.alive = false; burst(v.rx, v.ry - 6, COLORS[v.idx % COLORS.length], 24); }
    addFeed(by && W[by] ? W[by] : null, v);
    renderBoard();
  }
  function addFeed(k, v) {
    var d = document.createElement('div');
    function nm(w) { return '<b style="color:' + shade(COLORS[w.idx % COLORS.length], 0.35) + '">' + esc(w === me ? S.you : w.name) + '</b>'; }
    d.innerHTML = k ? nm(k) + '<em>\u2726</em>' + nm(v) : nm(v) + '<em>\u2601</em>' + esc(S.storm);
    elFeed.appendChild(d); while (elFeed.children.length > 4) elFeed.removeChild(elFeed.firstChild);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 4100);
  }
  function respawn(w) {
    var t = mt(), sc = stormCenter(map, t), sr = stormR(t), best = null, bs = -1e9;
    map.spawns.forEach(function (p) {
      var md = 1e9; list.forEach(function (o2) { if (o2 !== w && o2.alive && !o2.left) md = Math.min(md, hyp((o2.local ? o2.x : o2.rx) - p.x, (o2.local ? o2.y : o2.ry) - p.y)); });
      var score = Math.min(md, 900) - (hyp(p.x - sc.x, p.y - sc.y) > sr - 40 ? 2000 + hyp(p.x - sc.x, p.y - sc.y) : 0);
      if (score > bs) { bs = score; best = p; }
    });
    if (t > STORM.start + 20) {   // late in the match the spawns may all be in the storm: drop in at the edge of the safe zone instead
      var d = hyp(best.x - sc.x, best.y - sc.y);
      if (d > sr - 30) { var ang = Math.random() * Math.PI * 2; for (var i = 0; i < 24; i++) { var rr = Math.max(0, sr - 50) * Math.random(), px = sc.x + Math.cos(ang + i) * rr, py = sc.y + Math.sin(ang + i) * rr; if (!wallAtP(px, py) && !wallAtP(px + R, py) && !wallAtP(px - R, py) && !wallAtP(px, py + R) && !wallAtP(px, py - R)) { best = { x: px, y: py }; break; } } }
    }
    w.x = best.x; w.y = best.y; w.hp = HPMAX; w.alive = true; w.protUntil = t + SAFE; w.lastBy = ''; w.lastAt = -99;
    w.rx = w.x; w.ry = w.y; burst(w.x, w.y, '#d8ccff', 18);
    if (w === me) sendPose(true);
  }

  // ── crystals ──
  function activePicks(t) {
    var out = [], w = Math.floor(t / PICK.every);
    if (t < 0) return out;
    for (var wv = 0; wv <= Math.min(w, PICK.waves - 1); wv++) for (var s = 0; s < map.slots.length; s++) {
      var id = wv * PICK.slots + s; if (claimed[id]) continue;
      // a slot holds at most one crystal: a newer wave replaces an unclaimed older one
      if (wv < Math.min(w, PICK.waves - 1)) continue;
      out.push({ id: id, s: s, x: map.slots[s].x, y: map.slots[s].y, kind: pickKind(s) });
    }
    return out;
  }
  function tryPick(w, p) {
    if (claimed[p.id] || claimPending[p.id]) return;
    if (!net || w.bot) { claimed[p.id] = w.uid; applyPick(w, p); return; }
    if (w !== me) return;
    claimPending[p.id] = 1;
    net.claim(p.id).then(function (ok) { delete claimPending[p.id]; claimed[p.id] = claimed[p.id] || (ok ? me.uid : 'x'); if (ok && me.alive) applyPick(me, p); });
  }
  function applyPick(w, p) {
    var t = mt();
    if (p.kind === 'heal') w.hp = Math.min(HPMAX, w.hp + PICK.heal); else w.rapidUntil = t + PICK.rapid;
    burst(p.x, p.y, p.kind === 'heal' ? '#6FE3FF' : '#FFD45C', 16);
    if (w === me) sendPose(true);
  }

  // ── network in ──
  if (net) {
    net.on('pose', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local || !v) return;
      w.buf.push({ t: typeof v.at === 'number' ? v.at : clock(), x: v.x, y: v.y, a: v.a, hp: v.hp, f: v.f | 0 }); if (w.buf.length > 12) w.buf.shift();
      w.hp = v.hp; var wasAlive = w.alive; w.alive = !!(v.f & 1); w.shield = !!(v.f & 2); w.prot = !!(v.f & 4); w.seen = true;
      if (w.alive && !wasAlive) { w.rx = v.x; w.ry = v.y; w.buf = [w.buf[w.buf.length - 1]]; }
    });
    net.on('shot', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local) return;
      var age = Math.max(0, (clock() - (typeof v.at === 'number' ? v.at : clock())) / 1000);
      if (age > 1.2) return;   // an old one (a late reload): already gone
      spawnShot(w, v.t === 1 ? 1 : 0, v.x, v.y, v.a, v.d || 0, age);
    });
    net.on('death', function (e) { onDeath(e.uid, e.v.by || ''); });
    net.on('claim', function (e) { claimed[e.id] = e.u || 'x'; });
    net.on('leave', function (e) { var w = W[e.uid]; if (w) { w.left = true; w.alive = false; renderBoard(); } });
  }
  var lastPose = 0;
  function sendPose(force) {
    if (!net || !me || ended) return; var n = Date.now(); if (!force && n - lastPose < 100) return; lastPose = n;
    var t = mt(); net.pose({ x: me.x, y: me.y, a: me.a, hp: me.hp, f: (me.alive ? 1 : 0) | (t < me.shieldUntil ? 2 : 0) | (t < me.protUntil ? 4 : 0) });
  }

  // ── bots (practice only) ──
  function botThink(w, t, dt) {
    var ai = w.ai || (w.ai = { next: 0, path: null, pi: 0, tgt: null, strafe: 1, fireAt: 0 });
    var sc = stormCenter(map, t), sr = stormR(t), outside = hyp(w.x - sc.x, w.y - sc.y) > sr - 30;
    if (t > ai.next) {
      ai.next = t + 0.5 + Math.random() * 0.3; ai.tgt = nearestEnemy(w, 2000, false); ai.strafe = Math.random() < 0.5 ? 1 : -1;
      var goal = outside ? sc : ai.tgt ? { x: ai.tgt.rx, y: ai.tgt.ry } : sc;
      ai.path = path(w.x, w.y, goal.x, goal.y); ai.pi = 0;
    }
    var e = ai.tgt, mvx = 0, mvy = 0, seeE = e && e.alive && hyp(e.rx - w.x, e.ry - w.y) < 460 && los(w.x, w.y - 6, e.rx, e.ry - 6);
    if (seeE && !outside) {
      var a = Math.atan2(e.ry - w.y, e.rx - w.x); w.a = a + (Math.random() - 0.5) * 0.25;
      var d = hyp(e.rx - w.x, e.ry - w.y); mvx = Math.cos(a + Math.PI / 2) * ai.strafe + (d > 260 ? Math.cos(a) : d < 140 ? -Math.cos(a) : 0); mvy = Math.sin(a + Math.PI / 2) * ai.strafe + (d > 260 ? Math.sin(a) : d < 140 ? -Math.sin(a) : 0);
      if (t > ai.fireAt) { fire(w, w.a); ai.fireAt = t + 0.35 + Math.random() * 0.4; }
      if (d < 280 && t >= w.cdBomb && Math.random() < 0.01) throwBomb(w, a, d);
      if (w.hp < 40 && t >= w.cdShield && Math.random() < 0.03) { w.shieldUntil = t + SHIELD.dur; w.cdShield = t + SHIELD.cd; }
    } else if (ai.path && ai.pi < ai.path.length) {
      var p = ai.path[ai.pi], px = p[0] * T + T / 2, py = p[1] * T + T / 2;
      if (hyp(px - w.x, py - w.y) < 12) ai.pi++;
      mvx = px - w.x; mvy = py - w.y; w.a = Math.atan2(mvy, mvx);
    }
    activePicks(t).forEach(function (pk) { if (hyp(pk.x - w.x, pk.y - w.y) < 150 && (pk.kind === 'heal' ? w.hp < 80 : true) && !seeE) { mvx = pk.x - w.x; mvy = pk.y - w.y; } });
    var m = hyp(mvx, mvy); if (m > 0) { mvx /= m; mvy /= m; }
    return [mvx, mvy];
  }
  function path(x1, y1, x2, y2) {
    var s = Math.floor(y1 / T) * GW + Math.floor(x1 / T), g = clamp(Math.floor(y2 / T), 1, GH - 2) * GW + clamp(Math.floor(x2 / T), 1, GW - 2), prev = new Int16Array(GW * GH).fill(-1), q = [s], i = 0;
    prev[s] = s;
    while (i < q.length) { var c = q[i++]; if (c === g) break; var cx = c % GW, cy = (c - cx) / GW; for (var k = 0; k < 4; k++) { var nx = cx + [1, -1, 0, 0][k], ny = cy + [0, 0, 1, -1][k], n = ny * GW + nx; if (!map.wall(nx, ny) && prev[n] < 0) { prev[n] = c; q.push(n); } } }
    if (prev[g] < 0) return null;
    var out = [], c2 = g; while (c2 !== s) { out.push([c2 % GW, Math.floor(c2 / GW)]); c2 = prev[c2]; } return out.reverse();
  }

  // ── fx ──
  var shake = 0;
  function burst(x, y, col, n) { for (var i = 0; i < n; i++) { var a = Math.random() * 7, v = 60 + Math.random() * 180; fx.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, life: 0.3 + Math.random() * 0.35, col: col, s: 2 + Math.random() * 2.5 }); } }
  function poof(x, y, col, n) { burst(x, y, col, n); fx.push({ ring: true, x: x, y: y, t: 0, life: 0.22, r: 16, col: col }); }

  // ── HUD ──
  var boardKey = '';
  function renderBoard() {
    var rows = list.slice().sort(function (a, b) { return (b.kills - a.kills) || (a.deaths - b.deaths) || (a.idx - b.idx); });
    var h = rows.map(function (w, i) {
      var col = COLORS[w.idx % COLORS.length];
      return '<li class="' + (w === me ? 'me ' : '') + (w.left ? 'left ' : '') + (!w.alive ? 'dead' : '') + '"><i style="background:' + col + '">' + (i + 1) + '</i><span dir="auto">' + esc(w === me ? S.you : w.name) + '</span><b>' + w.kills + ICON.skull + '</b></li>';
    }).join('');
    if (h !== boardKey) { boardKey = h; elBoard.innerHTML = h; }
  }
  renderBoard();
  var annKey = '', annT = 0;
  function ann(txt, sub, ms) { if (annKey === txt) return; annKey = txt; elAnn.textContent = txt; elAnn.className = 'wz-ann show' + (sub ? ' sub' : ''); clearTimeout(annT); annT = setTimeout(function () { elAnn.className = 'wz-ann'; annKey = ''; }, ms || 900); }
  var hintShown = false;
  function hud(t) {
    var left = clamp(MATCH_SEC - t, 0, MATCH_SEC), s = Math.ceil(left), tt = Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2);
    if (elTimer.textContent !== tt) elTimer.textContent = tt;
    var st = '', warn = false;
    if (t > STORM.start - 15 && t < STORM.start) st = S.stormIn.replace('{s}', Math.ceil(STORM.start - t));
    else if (t >= STORM.start && t < STORM.end + 4) { st = S.stormClosing; warn = !!(me && me.alive && hyp(me.x - stormCenter(map, t).x, me.y - stormCenter(map, t).y) > stormR(t)); }
    elStorm.textContent = st; elStorm.className = 'wz-storm' + (st ? ' show' : '') + (warn ? ' warn' : '');
    if (t < 0) { var n = Math.ceil(-t); if (n <= 3) ann(String(n), false, 700); }
    else if (t < 0.9) ann(S.go, false, 900);
    if (!hintShown && t > -4 && !watch && me) { hintShown = true; elHint.textContent = touch ? S.hintTouch : S.hintKeys; elHint.classList.add('show'); setTimeout(function () { elHint.classList.remove('show'); }, 6500); }
    if (me) {
      var k = clamp(me.hp / HPMAX, 0, 1); elHp.style.width = (k * 100) + '%'; elHp.className = k < 0.35 ? 'low' : ''; elHpT.textContent = Math.ceil(Math.max(0, me.hp)) + ' / ' + HPMAX;
      if (!me.alive && !ended) { elDead.className = 'wz-dead show'; elDead.querySelector('b').textContent = S.died; elDead.querySelector('span').textContent = S.back.replace('{s}', Math.max(1, Math.ceil(RESPAWN - (t - me.deadAt)))); }
      else elDead.className = 'wz-dead';
      [['boost', me.cdDash, DASH.cd], ['shield', me.cdShield, SHIELD.cd], ['bomb', me.cdBomb, BOMB.cd]].forEach(function (b) {
        var el = rootEl.querySelector('.wz-' + b[0]), p = t < b[1] ? clamp((b[1] - t) / b[2], 0, 1) : 0; el.firstChild.style.setProperty('--p', (p * 100).toFixed(1) + '%'); el.classList.toggle('off', p > 0);
      });
    }
  }
  function drawMini(t) {
    var s = 168 / MW; mctx.clearRect(0, 0, 168, 168);
    mctx.save(); mctx.beginPath(); mctx.arc(84, 84, 84, 0, 7); mctx.clip();
    mctx.fillStyle = '#2b2540'; mctx.fillRect(0, 0, 168, 168);
    mctx.fillStyle = '#6a5f92'; for (var i = 0; i < map.g.length; i++) if (map.g[i]) mctx.fillRect((i % GW) * T * s, Math.floor(i / GW) * T * s, T * s + 0.5, T * s + 0.5);
    var sc = stormCenter(map, Math.max(0, t)), sr = stormR(Math.max(0, t));
    if (sr < hyp(MW, MH) / 2 + 20) mctx.fillStyle = 'rgba(170,60,230,.45)', mctx.beginPath(), mctx.rect(0, 0, 168, 168), mctx.arc(sc.x * s, sc.y * s, sr * s, 0, 7, true), mctx.fill();
    activePicks(t).forEach(function (p) { mctx.fillStyle = p.kind === 'heal' ? '#6FE3FF' : '#FFD45C'; mctx.fillRect(p.x * s - 1.5, p.y * s - 1.5, 3, 3); });
    list.forEach(function (w) { if (!w.alive || w.left) return; mctx.fillStyle = COLORS[w.idx % COLORS.length]; mctx.beginPath(); mctx.arc((w.local ? w.x : w.rx) * s, (w.local ? w.y : w.ry) * s, w === me ? 5 : 3.5, 0, 7); mctx.fill(); if (w === me) { mctx.strokeStyle = '#fff'; mctx.lineWidth = 1.5; mctx.stroke(); } });
    mctx.restore();
  }

  // ── the loop ──
  var last = performance.now(), raf = 0, lastHud = 0;
  function frame(nowP) {
    if (stopped) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(0.05, (nowP - last) / 1000); last = nowP;
    var t = mt();
    if (!ended && t >= MATCH_SEC) finish();
    var live = t >= 0 && !ended;
    // local wizards
    list.forEach(function (w) {
      if (!w.local) return;
      if (!w.alive) { if (live && !w.left && t - w.deadAt >= RESPAWN) respawn(w); return; }
      var mv = [0, 0];
      if (w === me) {
        var kx = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0), ky = (keys.s || keys.arrowdown ? 1 : 0) - (keys.w || keys.arrowup ? 1 : 0);
        mv = [kx + stick.dx, ky + stick.dy]; var m = hyp(mv[0], mv[1]); if (m > 1) { mv[0] /= m; mv[1] /= m; }
        w.mvx = mv[0]; w.mvy = mv[1];
        if (!touch && mouse.has) { var wp = toWorld(mouse.x, mouse.y); w.a = Math.atan2(wp.y - (w.y - 6), wp.x - w.x); }
        else if (aimT.id !== null && aimT.moved) w.a = Math.atan2(aimT.dy, aimT.dx);
        else if (m > 0.2 && aimT.id === null) w.a = Math.atan2(mv[1], mv[0]);
        if (live && (mouse.down || keys.f || (aimT.id !== null && aimT.moved))) fire(w, w.a);
      } else if (w.bot && live) mv = botThink(w, t, dt);
      if (!live) mv = [0, 0];
      var sp = SPEED * dt;
      if (t < w.dashUntil) { w.x += w.dx * SPEED * DASH.mult * dt; w.y += w.dy * SPEED * DASH.mult * dt; if (Math.random() < 0.6) fx.push({ x: w.x, y: w.y - 4, vx: 0, vy: 0, t: 0, life: 0.25, col: COLORS[w.idx % COLORS.length], s: 9, ghost: true }); }
      else { w.x += mv[0] * sp; w.y += mv[1] * sp; }
      collide(w);
      w.moving = hyp(mv[0], mv[1]) > 0.1; w.rx = w.x; w.ry = w.y; w.ra = w.a; w.shield = t < w.shieldUntil; w.prot = t < w.protUntil;
      if (live) {
        var sc = stormCenter(map, t); if (hyp(w.x - sc.x, w.y - sc.y) > stormR(t)) { w.stormAcc = (w.stormAcc || 0) + (t > STORM.end ? STORM.dps2 : STORM.dps) * dt; if (w.stormAcc >= 2) { var d = w.stormAcc; w.stormAcc = 0; hurt(w, d, 'storm'); } }
        activePicks(t).forEach(function (p) { if (w.alive && hyp(p.x - w.x, p.y - w.y) < 28 && (p.kind !== 'heal' || w.hp < HPMAX)) tryPick(w, p); });
      }
    });
    if (me && live) sendPose(false);
    // remote wizards: interpolate 110 ms in the past
    var rt = clock() - 110;
    list.forEach(function (w) {
      if (w.local || !w.buf.length) return;
      var b = w.buf, i = b.length - 1; while (i > 0 && b[i - 1].t > rt) i--;
      var p1 = b[i], p0 = i > 0 ? b[i - 1] : p1, k = p1.t > p0.t ? clamp((rt - p0.t) / (p1.t - p0.t), 0, 1) : 1;
      if (rt >= p1.t) { p0 = p1; k = 1; }
      var nx = p0.x + (p1.x - p0.x) * k, ny = p0.y + (p1.y - p0.y) * k;
      w.moving = hyp(nx - w.rx, ny - w.ry) > 0.3; w.rx = nx; w.ry = ny;
      var da = p1.a - p0.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; w.ra = p0.a + da * k;
    });
    shots.forEach(function (s) { stepShot(s, dt); }); shots = shots.filter(function (s) { return !s.done; });
    fx.forEach(function (f) { f.t += dt; if (!f.ring) { f.x += f.vx * dt; f.y += f.vy * dt; f.vx *= 0.9; f.vy *= 0.9; } }); fx = fx.filter(function (f) { return f.t < f.life; });
    list.forEach(function (w) { if (w.flash > 0) w.flash -= dt; });
    // camera
    if (watch || !me) { camX = MW / 2; camY = MH / 2 + 10 / scale; }
    else { var lx = me.x + (touch ? 0 : clamp((mouse.x - cw / 2) / scale * 0.18, -80, 80)), ly = me.y + (touch ? 0 : clamp((mouse.y - ch / 2) / scale * 0.18, -80, 80)); camX += (lx - camX) * Math.min(1, dt * 10); camY += (ly - camY) * Math.min(1, dt * 10); }
    if (!watch && me) { var hw = cw / 2 / scale, hh = ch / 2 / scale; camX = hw * 2 >= MW ? MW / 2 : clamp(camX, hw - 20, MW - hw + 20); camY = hh * 2 >= MH ? MH / 2 : clamp(camY, hh - 60, MH - hh + 90); }
    draw(t, nowP / 1000);
    if (nowP - lastHud > 90) { lastHud = nowP; hud(t); drawMini(t); renderBoard(); }
  }
  function draw(t, now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#1b1729'; ctx.fillRect(0, 0, cv.width, cv.height);
    var sx = 0, sy = 0; if (shake > 0) { sx = (Math.random() - 0.5) * shake; sy = (Math.random() - 0.5) * shake; shake *= 0.86; if (shake < 0.3) shake = 0; }
    var k = scale * dpr; ctx.setTransform(k, 0, 0, k, (cw / 2 - camX * scale + sx) * dpr, (ch / 2 - camY * scale + sy) * dpr);
    if (mapImg) ctx.drawImage(mapImg, 0, 0, MW, MH);
    // torches
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    map.torches.forEach(function (tc, i) {
      var f = 0.8 + 0.2 * Math.sin(now * 11 + i * 3.1) * Math.sin(now * 7.3 + i), g = ctx.createRadialGradient(tc.x, tc.y, 0, tc.x, tc.y, 70 * f);
      g.addColorStop(0, 'rgba(255,160,60,.42)'); g.addColorStop(1, 'rgba(255,120,40,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(tc.x, tc.y, 70 * f, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,210,120,.95)'; ctx.beginPath(); ctx.ellipse(tc.x, tc.y - 4, 3.2 * f, 6 * f, 0, 0, 7); ctx.fill();
    });
    ctx.restore();
    // crystals
    activePicks(t).forEach(function (p) {
      var bob = Math.sin(now * 3 + p.s) * 3, heal = p.kind === 'heal', c1 = heal ? '#6FE3FF' : '#FFD45C';
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 26); g.addColorStop(0, heal ? 'rgba(80,200,255,.5)' : 'rgba(255,200,60,.5)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, 26, 0, 7); ctx.fill(); ctx.restore();
      ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(p.x, p.y + 10, 7, 2.5, 0, 0, 7); ctx.fill();
      if (heal) { ctx.fillStyle = c1; ctx.beginPath(); ctx.moveTo(p.x, p.y - 14 + bob); ctx.lineTo(p.x + 7, p.y - 3 + bob); ctx.lineTo(p.x, p.y + 7 + bob); ctx.lineTo(p.x - 7, p.y - 3 + bob); ctx.closePath(); ctx.fill(); ctx.fillStyle = 'rgba(255,255,255,.65)'; ctx.beginPath(); ctx.moveTo(p.x, p.y - 14 + bob); ctx.lineTo(p.x + 3, p.y - 3 + bob); ctx.lineTo(p.x, p.y + 7 + bob); ctx.closePath(); ctx.fill(); }
      else { ctx.fillStyle = c1; ctx.beginPath(); star(ctx, p.x, p.y - 3 + bob, 9); ctx.fill(); ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.beginPath(); ctx.arc(p.x - 2, p.y - 5 + bob, 2, 0, 7); ctx.fill(); }
    });
    // graves of the fallen (while they wait to respawn)
    list.forEach(function (w) { if (w.alive || w.left || !w.seen && !w.local) return; var x = w.local ? w.x : w.rx, y = w.local ? w.y : w.ry; ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(x, y + 10, 12, 4, 0, 0, 7); ctx.fill(); ctx.fillStyle = '#6d6788'; ctx.beginPath(); ctx.moveTo(x - 9, y + 10); ctx.lineTo(x - 9, y - 6); ctx.arc(x, y - 6, 9, Math.PI, 0); ctx.lineTo(x + 9, y + 10); ctx.closePath(); ctx.fill(); ctx.fillStyle = COLORS[w.idx % COLORS.length]; ctx.fillRect(x - 1.5, y - 10, 3, 12); ctx.fillRect(x - 5, y - 6, 10, 3); });
    // bomb shadows + targets
    shots.forEach(function (s) { if (s.kind !== 1) return; var tx = s.sx + Math.cos(s.a) * s.d, ty = s.sy + Math.sin(s.a) * s.d; ctx.strokeStyle = 'rgba(255,140,60,.55)'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.arc(tx, ty + 6, BOMB.rad * 0.9, 0, 7); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(s.x, s.y + 8, 8, 3, 0, 0, 7); ctx.fill(); });
    // wizards, sorted by y
    list.filter(function (w) { return w.alive && !w.left && (w.local || w.seen); }).sort(function (a, b) { return a.ry - b.ry; }).forEach(function (w) { drawWizard(ctx, w, now, w === me); if (w.flash > 0) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = 'rgba(255,80,80,.5)'; ctx.beginPath(); ctx.arc(w.rx, w.ry - 6, 18, 0, 7); ctx.fill(); ctx.restore(); } });
    // spells
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    shots.forEach(function (s) {
      if (s.kind === 1) {
        var y = s.y - (s.h || 0), g = ctx.createRadialGradient(s.x, y, 0, s.x, y, 18); g.addColorStop(0, '#fff6d0'); g.addColorStop(0.35, '#FF9A3D'); g.addColorStop(1, 'rgba(255,80,20,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(s.x, y, 18, 0, 7); ctx.fill(); return;
      }
      var tr = s.trail; ctx.strokeStyle = s.col; ctx.lineCap = 'round';
      for (var i = 2; i < tr.length; i += 2) { ctx.globalAlpha = i / tr.length * 0.7; ctx.lineWidth = 2 + 6 * i / tr.length; ctx.beginPath(); ctx.moveTo(tr[i - 2], tr[i - 1]); ctx.lineTo(tr[i], tr[i + 1]); ctx.stroke(); }
      ctx.globalAlpha = 1; var g2 = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, 14); g2.addColorStop(0, '#ffffff'); g2.addColorStop(0.3, s.col); g2.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(s.x, s.y, 14, 0, 7); ctx.fill();
    });
    fx.forEach(function (f) {
      var k2 = 1 - f.t / f.life;
      if (f.ring) { ctx.globalAlpha = k2; ctx.strokeStyle = f.col; ctx.lineWidth = 3 * k2 + 1; ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1 - k2 * 0.7), 0, 7); ctx.stroke(); }
      else if (f.ghost) { ctx.globalAlpha = k2 * 0.35; ctx.fillStyle = f.col; ctx.beginPath(); ctx.arc(f.x, f.y, f.s + 4, 0, 7); ctx.fill(); }
      else { ctx.globalAlpha = k2; ctx.fillStyle = f.col; ctx.beginPath(); ctx.arc(f.x, f.y, f.s * k2 + 0.5, 0, 7); ctx.fill(); }
    });
    ctx.restore(); ctx.globalAlpha = 1;
    // aim line for me
    if (me && me.alive && !ended && (!touch || (aimT.id !== null && aimT.moved))) {
      ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 2; ctx.setLineDash([4, 7]); ctx.beginPath(); ctx.moveTo(me.x + Math.cos(me.a) * 24, me.y - 6 + Math.sin(me.a) * 24); ctx.lineTo(me.x + Math.cos(me.a) * 120, me.y - 6 + Math.sin(me.a) * 120); ctx.stroke(); ctx.restore();
    }
    // the storm
    var sc = stormCenter(map, Math.max(0, t)), sr = stormR(Math.max(0, t));
    if (sr < hyp(MW, MH) / 2 + 20) {
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, MW, MH); ctx.clip(); ctx.fillStyle = 'rgba(120,30,190,.32)'; ctx.beginPath(); ctx.rect(0, 0, MW, MH); ctx.arc(sc.x, sc.y, sr, 0, 7, true); ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(220,120,255,.85)'; ctx.lineWidth = 4; ctx.setLineDash([18, 10]); ctx.lineDashOffset = -now * 40; ctx.beginPath(); ctx.arc(sc.x, sc.y, sr, 0, 7); ctx.stroke();
      ctx.restore();
    }
    // the edge of the world
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (me && me.alive && t >= STORM.start && hyp(me.x - sc.x, me.y - sc.y) > sr) { var vg = ctx.createRadialGradient(cv.width / 2, cv.height / 2, Math.min(cv.width, cv.height) * 0.3, cv.width / 2, cv.height / 2, Math.max(cv.width, cv.height) * 0.7); vg.addColorStop(0, 'rgba(150,30,200,0)'); vg.addColorStop(1, 'rgba(150,30,200,.45)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, cv.width, cv.height); }
  }
  function finish() {
    ended = true; shots = [];
    // kills come from the death records already counted (the same records WizNet.resolve reads)
    var res = { ranking: list.slice().sort(function (a, b) { return (b.kills - a.kills) || (a.deaths - b.deaths) || (a.idx - b.idx); }).map(function (w) { return { uid: w.uid, name: w.name, score: w.kills, deaths: w.deaths, left: w.left }; }), winners: [] };
    var rank = 0, prev = null; res.ranking.forEach(function (x, n) { if (!prev || x.score !== prev.score || x.deaths !== prev.deaths) rank = n + 1; x.rank = rank; prev = x; });
    if (res.ranking.length && res.ranking[0].score > 0) res.ranking.forEach(function (x) { if (x.rank === 1) res.winners.push(x.uid); });
    endRes = res; showEnd(res);
    if (o.onEnd) try { o.onEnd(res); } catch (e) { console.error(e); }
  }
  function showEnd(res) {
    elEnd.querySelector('h2').textContent = me && res.winners.indexOf(me.uid) >= 0 ? S.youWon : S.results;
    elEnd.querySelector('ol').innerHTML = res.ranking.map(function (x) {
      var w = W[x.uid], col = w ? COLORS[w.idx % COLORS.length] : '#888';
      return '<li class="' + (w === me ? 'me ' : '') + (x.left ? 'left' : '') + '"><em>' + x.rank + '</em><i style="background:' + col + '"></i><span>' + esc(w === me ? S.you : x.name) + '</span>' + (res.winners.indexOf(x.uid) >= 0 ? '<u>' + esc(S.winner) + '</u>' : '') + '<b>' + x.score + ' ' + esc(S.kills) + '</b><small>\u2620 ' + x.deaths + '</small></li>';
    }).join('');
    elEnd.classList.add('show'); elDead.className = 'wz-dead'; elHint.classList.remove('show');
  }
  raf = requestAnimationFrame(frame);

  return {
    stop: function () {
      if (stopped) return; stopped = true; cancelAnimationFrame(raf);
      if (net && me && !ended) net.leave();
      window.removeEventListener('resize', resize); window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku);
      window.removeEventListener('pointermove', pm); window.removeEventListener('pointerup', pu); window.removeEventListener('pointercancel', pu);
      if (rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    },
    state: function () { return { t: mt(), ended: ended, result: endRes, wizards: list.map(function (w) { return { uid: w.uid, kills: w.kills, deaths: w.deaths, hp: w.hp, alive: w.alive, x: w.x, y: w.y }; }) }; },
    ended: function () { return ended; }
  };
}

var WizGame = { start: start, genMap: genMap, COLORS: COLORS, LEAD_MS: LEAD_MS, MATCH_SEC: MATCH_SEC };
root.WizGame = WizGame; root.WizNet = WizNet;
if (typeof module !== 'undefined' && module.exports) module.exports = { WizGame: WizGame, WizNet: WizNet };
})(typeof window !== 'undefined' ? window : globalThis);
