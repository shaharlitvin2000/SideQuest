/* Side Mission - Wizard Duel (room game id 'wiz'). A small top-down arena that fits on one screen, 2-8 players, endless rounds.
 *
 * Every round: each player picks 1 power out of 3 (common / rare / epic; powers stack and change the wizard's look), a 3-2-1, then a fight.
 * A wizard who dies is out until the next round. The last one standing wins the round; round wins are kept on the scoreboard. Rounds go on
 * until only one player is left in the match.
 *
 * Sync (rooms/<code>/wiz): cfg {seed,t0,n,ver,players}; p/<uid> pose (~10 Hz); s/<uid> my latest spell {k,...} (overwritten, k rises);
 * d/<uid>/<round> {by,at} a death, written by the victim's own device (the victim decides damage); k/<uid>/<round> the power picked;
 * e/<round> {w,at} the round's end, written by whichever device sees it first (write-once); l/<uid> {at} left.
 * Round 0 starts at cfg.t0 + LEAD_MS; round n+1 starts ROUND_GAP_MS after e/<n>.at. The map changes every round (from seed and round).
 *
 *   WizNet.create({ db, ts, roomCode, uid, t0, players })   WizNet.startUpdates(code, seed, list, TS)   WizNet.resolve(cfg, data)
 *   WizGame.start({ mount, net|null, me, players, seed, t0, clock, strings, bots, watch, onEnd }) -> { stop(), state(), ended() }
 */
(function (root) {
'use strict';

// -- tuning --
var T = 40, GW = 16, GH = 16, MW = T * GW, MH = T * GH;
var LEAD_MS = 2500, PICK_MS = 9000, COUNT_MS = 3000, ROUND_GAP_MS = 3500, STALE_MS = 6000, VER = 2, MAX_PLAYERS = 8;
var R = 14, SPEED = 175, HPMAX = 100;
var BOLT = { speed: 520, life: 0.85, dmg: 20, cd: 0.34, r: 5 };
var BOMB = { cd: 6, fly: 0.65, rad: 62, dmg: 40, maxD: 260, minD: 50 };
var DASH = { cd: 3.5, dur: 0.18, mult: 3.4 };
var SHIELD = { cd: 10, dur: 2 };
var STORM = { start: 18, end: 45, minR: 40, dps: 12, dps2: 35 };
var COLORS = ['#8B6CFF', '#FF5C7A', '#2EE6A6', '#FFC23D', '#3DB8FF', '#FF8A3D', '#E86CFF', '#B8F04A'];
// powers: r = rarity (0 common, 1 rare, 2 epic)
var POWERS = [
  { id: 'fire', r: 0 }, { id: 'bounce', r: 0 }, { id: 'frost', r: 0 }, { id: 'poison', r: 0 },
  { id: 'leap', r: 1 }, { id: 'split', r: 1 }, { id: 'quake', r: 1 }, { id: 'chain', r: 1 },
  { id: 'meteor', r: 2 }, { id: 'barrage', r: 2 }, { id: 'homing', r: 2 }, { id: 'hole', r: 2 }
];
var RARITY_W = [6, 3, 1], RARITY_COL = ['#B8C2D9', '#4FB4FF', '#FFB52E'];
var STR = {
  you: 'You', go: 'Fight!', round: 'Round {n}', pick: 'Pick a power', picked: 'Waiting for the others\u2026', roundWin: '{name} wins the round!', youRound: 'You win the round!',
  draw: 'Nobody survived!', out: 'Out until the next round', alone: 'Everyone else left', results: 'Results', winner: 'Winner', wins: 'wins', kills: 'kills',
  boost: 'Dash', shield: 'Shield', bomb: 'Bomb', storm: 'storm', stormClosing: 'Storm closing!', youWon: 'You won!',
  rarity0: 'Common', rarity1: 'Rare', rarity2: 'Epic',
  hintKeys: 'WASD to move \u00b7 mouse to aim \u00b7 click to cast \u00b7 Shift dash \u00b7 Q shield \u00b7 E or right-click bomb', hintTouch: 'Left thumb moves \u00b7 drag the fire button to aim, tap it to auto-aim',
  p_fire: 'Fire Trail', d_fire: 'Spells leave burning fire on the floor', p_bounce: 'Bouncing Orbs', d_bounce: 'Spells bounce off walls', p_frost: 'Frost', d_frost: 'Hits slow the enemy down', p_poison: 'Poison', d_poison: 'Hits poison the enemy',
  p_leap: 'Sky Dash', d_leap: 'Dash jumps through the air, over walls and spells', p_split: 'Split Shot', d_split: 'Spells burst into shards', p_quake: 'Earthquake', d_quake: 'Bombs crack the ground and slow enemies', p_chain: 'Chain Lightning', d_chain: 'Hits jump to nearby enemies',
  p_meteor: 'Meteor', d_meteor: 'Giant bombs that leave a sea of fire', p_barrage: 'Arcane Barrage', d_barrage: '5 spells per cast', p_homing: 'Seeker Magic', d_homing: 'Spells hunt enemies down, +25% damage', p_hole: 'Black Hole', d_hole: 'Bombs pull everyone in, then blow up'
};

function rng32(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function hashStr(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function hyp(x, y) { return Math.sqrt(x * x + y * y); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

// -- the arena: 16x16 tiles, mirrored on both axes, fully connected; a new one every round --
var SPAWNS = [[2, 2], [13, 13], [13, 2], [2, 13], [7, 1], [8, 14], [1, 8], [14, 7]];
function genMap(seed) {
  var r = rng32(seed ^ 0x51ED), g = new Uint8Array(GW * GH), q = [], x, y, i, j;
  function set(x, y, v) { g[y * GW + x] = v; }
  for (x = 0; x < GW; x++) { set(x, 0, 1); set(x, GH - 1, 1); }
  for (y = 0; y < GH; y++) { set(0, y, 1); set(GW - 1, y, 1); }
  var shapes = [[[0, 0], [1, 0]], [[0, 0], [0, 1]], [[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 0], [2, 0]], [[0, 0], [0, 1], [0, 2]], [[0, 0], [1, 0], [0, 1], [1, 1]], [[0, 0]], [[0, 0], [1, 0], [2, 0], [2, 1]], [[0, 0], [0, 1], [1, 1]]];
  for (var tries = 0; tries < 300 && q.length < 9; tries++) {
    var s = shapes[Math.floor(r() * shapes.length)], ox = 2 + Math.floor(r() * 5), oy = 2 + Math.floor(r() * 5), ok = true, mine = [];
    for (i = 0; i < s.length && ok; i++) {
      x = ox + s[i][0]; y = oy + s[i][1]; mine.push([x, y]);
      if (x > 6 || y > 6 || (x <= 3 && y <= 3) || (x >= 6 && y >= 6)) ok = false;
    }
    for (i = 0; i < mine.length && ok; i++) for (j = 0; j < q.length; j++) if (Math.abs(q[j][0] - mine[i][0]) <= 1 && Math.abs(q[j][1] - mine[i][1]) <= 1) { ok = false; break; }
    if (ok) mine.forEach(function (p) { q.push(p); });
  }
  q.push([6, 6]);
  q.forEach(function (p) { set(p[0], p[1], 1); set(GW - 1 - p[0], p[1], 1); set(p[0], GH - 1 - p[1], 1); set(GW - 1 - p[0], GH - 1 - p[1], 1); });
  SPAWNS.forEach(function (p) { set(p[0], p[1], 0); });
  var seen = new Uint8Array(GW * GH), st = [2 * GW + 2]; seen[2 * GW + 2] = 1;
  while (st.length) { var c = st.pop(), cx = c % GW, cy = (c - cx) / GW; [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) { var nx = cx + d[0], ny = cy + d[1], n = ny * GW + nx; if (nx >= 0 && ny >= 0 && nx < GW && ny < GH && !g[n] && !seen[n]) { seen[n] = 1; st.push(n); } }); }
  for (i = 0; i < g.length; i++) if (!g[i] && !seen[i]) g[i] = 1;
  var torches = [];
  for (x = 2; x < GW - 2; x += 4) torches.push({ x: x * T + T / 2, y: T * 0.55 });
  return { g: g, spawns: SPAWNS.map(function (p) { return { x: p[0] * T + T / 2, y: p[1] * T + T / 2 }; }), torches: torches, wall: function (tx, ty) { return tx < 0 || ty < 0 || tx >= GW || ty >= GH || g[ty * GW + tx] === 1; } };
}
function stormR(f) {   // f = seconds since the fight began
  var R0 = hyp(MW, MH) * 0.55;
  if (f <= STORM.start) return R0;
  var k = clamp((f - STORM.start) / (STORM.end - STORM.start), 0, 1); k = k * k * (3 - 2 * k);
  return R0 + (STORM.minR - R0) * k;
}
// the 3 powers offered to one player in one round (the same on every device)
function offers(seed, uid, n) {
  var r = rng32((seed ^ hashStr(uid) ^ Math.imul(n + 1, 0x9E3779B1)) >>> 0), out = [];
  for (var guard = 0; out.length < 3 && guard < 50; guard++) {
    var x = r() * 10, rar = x < RARITY_W[0] ? 0 : x < RARITY_W[0] + RARITY_W[1] ? 1 : 2;
    var pool = []; POWERS.forEach(function (p, i) { if (p.r === rar && out.indexOf(i) < 0) pool.push(i); });
    if (pool.length) out.push(pool[Math.floor(r() * pool.length)]);
  }
  return out;
}

// standings: round wins, then kills, then fewer deaths
function resolve(cfg, d) {
  var P = (cfg && cfg.players) || {}, rows = {}, E = (d && d.e) || {}, D = (d && d.d) || {}, L = (d && d.l) || {};
  Object.keys(P).forEach(function (u) { rows[u] = { uid: u, i: P[u].i, name: P[u].name || '', wins: 0, kills: 0, deaths: 0, left: !!L[u] }; });
  Object.keys(E).forEach(function (n) { var w = E[n] && E[n].w; if (w && rows[w]) rows[w].wins++; });
  Object.keys(D).forEach(function (v) { if (!rows[v]) return; Object.keys(D[v] || {}).forEach(function (n) { var x = D[v][n]; if (!x) return; rows[v].deaths++; if (x.by && x.by !== v && rows[x.by]) rows[x.by].kills++; }); });
  var list = Object.keys(rows).map(function (u) { return rows[u]; });
  list.sort(function (a, b) { return (b.wins - a.wins) || (b.kills - a.kills) || (a.deaths - b.deaths) || (a.i - b.i); });
  var rank = 0, prev = null;
  list.forEach(function (x, k) { if (!prev || x.wins !== prev.wins || x.kills !== prev.kills) rank = k + 1; x.rank = rank; prev = x; });
  var winners = []; if (list.length && list[0].wins > 0) list.forEach(function (x) { if (x.rank === 1) winners.push(x.uid); });
  return { ranking: list.map(function (x) { return { uid: x.uid, name: x.name, score: x.wins, kills: x.kills, deaths: x.deaths, left: x.left, rank: x.rank }; }), winners: winners, rounds: Object.keys(E).length };
}

// -- network adapter (Firebase compat) --
var WizNet = {
  VER: VER, MAX_PLAYERS: MAX_PLAYERS, LEAD_MS: LEAD_MS, PICK_MS: PICK_MS, COUNT_MS: COUNT_MS, ROUND_GAP_MS: ROUND_GAP_MS, resolve: resolve,
  startUpdates: function (code, seed, list, TS) {
    var u = {}, players = {};
    list.forEach(function (p, i) { players[p.uid] = { i: i, name: String(p.name || '').slice(0, 40) }; });
    u['rooms/' + code + '/wiz/cfg'] = { seed: seed, t0: TS, n: list.length, ver: VER, players: players };
    u['rooms/' + code + '/games/current/status'] = 'active';
    return u;
  },
  create: function (o) {
    var lastK = 0, db = o.db, TS = o.ts, base = 'rooms/' + o.roomCode + '/wiz/', uid = o.uid, offset = 0, gotOff = false, offs = [], subs = {}, closed = false, left = false;
    function ref(p) { return db.ref(base + p); }
    function emit(n, v) { (subs[n] || []).slice().forEach(function (cb) { try { cb(v); } catch (e) { console.warn('[Wiz] ' + n, e); } }); }
    function listen(r, ev, cb) { r.on(ev, cb, function (e) { console.warn('[Wiz] listener', e && e.message); }); offs.push(function () { try { r.off(ev, cb); } catch (e) {} }); }
    listen(db.ref('.info/serverTimeOffset'), 'value', function (s) { var v = s.val(); if (typeof v === 'number') { offset = v; gotOff = true; } });
    function pose(s) { if (s.key !== uid) emit('pose', { uid: s.key, v: s.val() }); }
    listen(ref('p'), 'child_added', pose); listen(ref('p'), 'child_changed', pose);
    function shot(s) { var v = s.val(); if (!v) return; if (s.key === uid) { if (typeof v.k === 'number' && v.k > lastK) lastK = v.k; return; } emit('shot', { uid: s.key, v: v }); }
    listen(ref('s'), 'child_added', shot); listen(ref('s'), 'child_changed', shot);
    (o.players || []).forEach(function (p) {
      listen(ref('d/' + p.uid), 'child_added', function (s) { var v = s.val(); if (v) emit('death', { uid: p.uid, n: +s.key, by: v.by || '' }); });
      listen(ref('k/' + p.uid), 'child_added', function (s) { var v = s.val(); if (typeof v === 'number') emit('pick', { uid: p.uid, n: +s.key, p: v }); });
    });
    listen(ref('e'), 'child_added', function (s) { var v = s.val(); if (v) emit('end', { n: +s.key, w: v.w || '', at: v.at }); });
    listen(ref('l'), 'child_added', function (s) { emit('leave', { uid: s.key }); });
    var poseBusy = 0, ended = {};
    return {
      clock: function () { return Date.now() + offset; },
      ready: function (ms) { return new Promise(function (res) { var a = Date.now(); (function w() { if (gotOff || Date.now() - a > (ms || 2500)) res(gotOff); else setTimeout(w, 40); })(); }); },
      on: function (n, cb) { (subs[n] || (subs[n] = [])).push(cb); },
      pose: function (p) {
        if (closed || left || poseBusy > 6) return; poseBusy++;
        ref('p/' + uid).set({ x: Math.round(p.x), y: Math.round(p.y), a: Math.round(p.a * 100) / 100, hp: Math.max(0, Math.round(p.hp)), f: p.f | 0, at: TS }).then(function () { poseBusy--; }, function () { poseBusy--; });
      },
      shot: function (s) { if (closed || left) return; var b = { k: ++lastK, x: Math.round(s.x), y: Math.round(s.y), a: Math.round(s.a * 1000) / 1000, t: s.t, at: TS }; if (s.t === 1) b.d = Math.round(s.d); ref('s/' + uid).set(b).catch(function () {}); },
      death: function (n, by) { if (closed || left) return; ref('d/' + uid + '/' + n).set({ by: by || '', at: TS }).catch(function (e) { console.warn('[Wiz] death', e && e.code); }); },
      pick: function (n, p) { if (closed || left) return; ref('k/' + uid + '/' + n).set(p).catch(function () {}); },
      end: function (n, w) { if (closed || left || ended[n]) return; ended[n] = 1; ref('e/' + n).set({ w: w || '', at: TS }).catch(function () {}); },   // refused when another device was first: fine
      leave: function () { if (closed || left) return; left = true; ref('l/' + uid).set({ at: TS }).catch(function () {}); },
      close: function () { if (closed) return; closed = true; offs.forEach(function (f) { f(); }); offs = []; subs = {}; }
    };
  }
};

// -- styles --
var CSS = '.wz-root{position:absolute;inset:0;overflow:hidden;background:#15111f;direction:ltr;touch-action:none;user-select:none;-webkit-user-select:none;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#F2EEFF;cursor:crosshair}' +
  '.wz-root canvas.wz-cv{position:absolute;inset:0;width:100%;height:100%;display:block}' +
  '.wz-top{position:absolute;left:0;right:0;top:0;padding:calc(8px + env(safe-area-inset-top,0px)) 54px 10px 10px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;pointer-events:none}' +
  '.wz-board{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px;min-width:0;flex:0 1 230px}' +
  '.wz-board li{display:flex;align-items:center;gap:6px;height:20px;padding:0 7px 0 0;border-radius:6px;background:rgba(20,14,38,.78);font-size:12px;font-weight:700;overflow:hidden}' +
  '.wz-board li i{width:18px;align-self:stretch;display:flex;align-items:center;justify-content:center;font-style:normal;font-size:10px;font-weight:900;color:#120f1c}' +
  '.wz-board li span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wz-board li b{font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:2px;color:#FFD45C}.wz-board li b svg{width:12px;height:12px}.wz-board li small{font-size:10px;opacity:.6;font-variant-numeric:tabular-nums}' +
  '.wz-board li.me{box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.75)}.wz-board li.left{opacity:.3}.wz-board li.dead span{opacity:.45;text-decoration:line-through}' +
  '.wz-round{flex:0 0 auto;padding:4px 14px 5px;border-radius:12px;background:rgba(20,14,38,.85);border:1px solid rgba(160,130,255,.35);text-align:center}.wz-round small{display:block;font-size:10px;letter-spacing:.12em;font-weight:800;opacity:.7}.wz-round b{display:block;font-size:20px;font-weight:900;line-height:1.1;min-height:22px}' +
  '.wz-storm{margin-top:4px;font-size:10px;font-weight:900;letter-spacing:.08em;padding:2px 8px;border-radius:6px;background:rgba(150,40,200,.6);display:none;text-transform:uppercase}.wz-storm.show{display:block}' +
  '.wz-ann{position:absolute;left:0;right:0;top:38%;text-align:center;font-size:clamp(40px,12vw,80px);font-weight:900;pointer-events:none;opacity:0;transform:scale(.85);transition:opacity .18s,transform .18s;text-shadow:0 4px 18px rgba(0,0,0,.7);padding:0 12px}' +
  '.wz-ann.show{opacity:1;transform:none}.wz-ann.sub{font-size:clamp(24px,7vw,42px)}' +
  '.wz-feed{position:absolute;left:10px;bottom:calc(14px + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;gap:3px;pointer-events:none;font-size:12px;font-weight:800}' +
  '.wz-feed div{padding:3px 8px;border-radius:6px;background:rgba(14,10,28,.75);animation:wzf 4s forwards}.wz-feed em{font-style:normal;opacity:.75;margin:0 5px}' +
  '@keyframes wzf{0%{opacity:0;transform:translateX(-8px)}8%{opacity:1;transform:none}80%{opacity:1}100%{opacity:0}}' +
  '.wz-hp{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));width:min(240px,40vw);height:16px;border-radius:9px;background:rgba(14,10,28,.8);border:1.5px solid rgba(255,255,255,.25);overflow:hidden;pointer-events:none}' +
  '.wz-hp i{position:absolute;left:0;top:0;bottom:0;background:linear-gradient(90deg,#2EE6A6,#7CF0C8);transition:width .15s}.wz-hp i.low{background:linear-gradient(90deg,#FF4D6D,#FF8A8A)}.wz-hp span{position:absolute;inset:0;text-align:center;font-size:11px;font-weight:900;line-height:13px;text-shadow:0 1px 2px #000}' +
  '.wz-mine{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(36px + env(safe-area-inset-bottom,0px));display:flex;gap:4px;pointer-events:none;flex-wrap:wrap;justify-content:center;max-width:70vw}' +
  '.wz-mine span{font-size:10px;font-weight:800;padding:2px 6px;border-radius:6px;background:rgba(14,10,28,.8);border:1px solid currentColor}' +
  '.wz-stick{position:absolute;left:calc(20px + env(safe-area-inset-left,0px));bottom:calc(36px + env(safe-area-inset-bottom,0px));width:124px;height:124px;border-radius:50%;background:radial-gradient(circle,rgba(160,130,255,.12),rgba(160,130,255,.05));border:2px solid rgba(190,170,255,.35);pointer-events:none;display:none}' +
  '.wz-stick i{position:absolute;left:50%;top:50%;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#d9d0ff,#8B6CFF);box-shadow:0 3px 12px rgba(0,0,0,.5)}' +
  '.wz-btns{position:absolute;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(30px + env(safe-area-inset-bottom,0px));width:200px;height:180px;pointer-events:none}' +
  '.wz-b{position:absolute;border-radius:50%;border:2px solid rgba(255,255,255,.4);background:rgba(24,16,46,.8);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;font-family:inherit;font-size:9px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;pointer-events:auto;padding:0;box-shadow:0 3px 12px rgba(0,0,0,.45);touch-action:none;cursor:pointer;overflow:hidden}' +
  '.wz-b svg{width:22px;height:22px;position:relative}.wz-b span{position:relative}.wz-b kbd{position:relative;font:inherit;font-size:9px;opacity:.6}' +
  '.wz-b .cd{position:absolute;inset:0;background:conic-gradient(rgba(10,6,20,.78) var(--p,0%),transparent 0)}.wz-b.off{opacity:.75}' +
  '.wz-fire{right:0;bottom:0;width:92px;height:92px;background:radial-gradient(circle at 40% 35%,rgba(255,170,90,.55),rgba(140,60,255,.55));border-color:rgba(255,220,180,.7)}.wz-fire svg{width:36px;height:36px}' +
  '.wz-boost{right:98px;bottom:0;width:58px;height:58px}.wz-shield{right:84px;bottom:80px;width:58px;height:58px}.wz-bomb{right:4px;bottom:104px;width:58px;height:58px}' +
  '.wz-root.desk .wz-stick{display:none}.wz-root.desk .wz-btns{bottom:calc(10px + env(safe-area-inset-bottom,0px));right:12px;width:auto;height:auto;display:flex;gap:8px}.wz-root.desk .wz-b{position:static;width:54px;height:54px}.wz-root.desk .wz-fire{display:none}' +
  '.wz-root.touch .wz-stick{display:block}.wz-root.touch .wz-b kbd{display:none}.wz-root.touch .wz-hp{bottom:calc(180px + env(safe-area-inset-bottom,0px));width:150px;height:14px}.wz-root.touch .wz-hp span{line-height:11px;font-size:10px}.wz-root.touch .wz-mine{bottom:calc(198px + env(safe-area-inset-bottom,0px))}.wz-root.touch .wz-feed{bottom:auto;top:calc(var(--maptop,140px) + 6px)}' +
  '.wz-root.watch .wz-btns,.wz-root.watch .wz-stick,.wz-root.watch .wz-hp,.wz-root.watch .wz-mine{display:none}' +
  '.wz-hint{position:absolute;left:16px;right:16px;top:60%;text-align:center;font-size:13px;font-weight:700;opacity:0;transition:opacity .4s;pointer-events:none;text-shadow:0 1px 4px #000}.wz-hint.show{opacity:.9}' +
  '.wz-out{position:absolute;left:0;right:0;top:46%;text-align:center;pointer-events:none;display:none;font-size:16px;font-weight:900;color:#FF8FA6;text-shadow:0 2px 10px rgba(0,0,0,.8)}.wz-out.show{display:block}' +
  '.wz-pick{position:absolute;inset:0;z-index:3;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(12,8,24,.72);padding:80px 14px 20px}.wz-pick.show{display:flex}' +
  '.wz-pick h3{margin:0;font-size:22px;font-weight:900;text-align:center}.wz-pick .tm{font-size:13px;font-weight:800;opacity:.7;font-variant-numeric:tabular-nums}' +
  '.wz-cards{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;max-width:640px}' +
  '.wz-card{width:min(180px,29vw);min-height:190px;border-radius:16px;border:2px solid var(--rc);background:linear-gradient(180deg,rgba(40,28,74,.95),rgba(22,16,42,.95));color:#fff;font-family:inherit;padding:12px 8px;display:flex;flex-direction:column;align-items:center;gap:6px;cursor:pointer;box-shadow:0 0 18px -4px var(--rc);transition:transform .12s}' +
  '.wz-card:hover{transform:translateY(-3px)}.wz-card.sel{background:linear-gradient(180deg,rgba(80,56,140,.98),rgba(40,28,80,.98));transform:scale(1.04)}.wz-card.dim{opacity:.35}' +
  '.wz-card em{font-style:normal;font-size:10px;font-weight:900;letter-spacing:.1em;text-transform:uppercase;color:var(--rc)}.wz-card canvas{width:96px;height:96px}.wz-card b{font-size:15px;font-weight:900;line-height:1.15}.wz-card span{font-size:12px;font-weight:600;opacity:.8;line-height:1.3}' +
  '.wz-end{position:absolute;inset:0;z-index:4;display:none;flex-direction:column;align-items:center;justify-content:flex-start;padding:calc(70px + env(safe-area-inset-top,0px)) 20px 0;background:rgba(10,7,20,.86);gap:12px}.wz-end.show{display:flex}' +
  '.wz-end h2{margin:0;font-size:26px;font-weight:900}.wz-end p{margin:0;opacity:.7;font-weight:700}.wz-end ol{list-style:none;margin:0;padding:0;width:min(360px,100%)}' +
  '.wz-end li{display:flex;align-items:center;gap:10px;padding:9px 6px;border-bottom:1px solid rgba(255,255,255,.08);font-weight:700}.wz-end li.me{font-weight:900}.wz-end li.left{opacity:.5}' +
  '.wz-end li em{width:18px;font-style:normal;opacity:.55}.wz-end li i{width:12px;height:12px;border-radius:50%}.wz-end li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wz-end li u{text-decoration:none;font-size:11px;padding:2px 7px;border-radius:6px;background:#FFC23D;color:#241a00;font-weight:900}.wz-end li b{font-variant-numeric:tabular-nums}.wz-end li small{opacity:.55;font-size:12px}';
var ICON = {
  trophy: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V18h3v3H8v-3h3v-3.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm-1 4v1a2 2 0 0 0 2 2V7zm12 0v3a2 2 0 0 0 2-2V7z"/></svg>',
  fire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.2 5.8L20 10l-5.8 2.2L12 18l-2.2-5.8L4 10l5.8-2.2z" fill="currentColor" fill-opacity=".35"/><path d="M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z"/></svg>',
  boost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="currentColor" fill-opacity=".3"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5z" fill="currentColor" fill-opacity=".3"/></svg>',
  bomb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="14" r="7" fill="currentColor" fill-opacity=".3"/><path d="M15 9l3-3M18 3v2M21 6h-2M20.5 3.5l-1.2 1.2"/></svg>'
};
function injectCss() { var old = document.getElementById('wz-css'); if (old && old.getAttribute('data-v') === String(VER)) return; if (old) old.remove(); var s = document.createElement('style'); s.id = 'wz-css'; s.setAttribute('data-v', String(VER)); s.textContent = CSS; document.head.appendChild(s); }

// -- the arena picture (drawn once per round and scale) --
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
    if (r() < 0.2) { c.strokeStyle = 'rgba(0,0,0,.22)'; c.lineWidth = 1.5; c.beginPath(); var sx = px + 6 + r() * 20, sy = py + 6 + r() * 20; c.moveTo(sx, sy); c.lineTo(sx + 5 + r() * 8, sy + r() * 8 - 4); c.lineTo(sx + 9 + r() * 6, sy + 6 + r() * 6); c.stroke(); }
    if (r() < 0.05) { c.fillStyle = 'rgba(230,220,200,.35)'; c.beginPath(); c.ellipse(px + 20, py + 22, 9, 2.4, r() * 3, 0, 7); c.fill(); }
    if (r() < 0.08) { c.fillStyle = 'rgba(120,255,200,.08)'; c.beginPath(); c.arc(px + 20, py + 20, 10 + r() * 6, 0, 7); c.fill(); }
  }
  c.strokeStyle = 'rgba(170,140,255,.22)'; c.lineWidth = 3; c.beginPath(); c.arc(MW / 2, MH / 2, 66, 0, 7); c.stroke();
  c.lineWidth = 1.5; c.beginPath(); c.arc(MW / 2, MH / 2, 54, 0, 7); c.stroke();
  c.beginPath(); for (var i = 0; i < 5; i++) { var a = -Math.PI / 2 + i * Math.PI * 4 / 5, b = a + Math.PI * 4 / 5; c.moveTo(MW / 2 + Math.cos(a) * 54, MH / 2 + Math.sin(a) * 54); c.lineTo(MW / 2 + Math.cos(b) * 54, MH / 2 + Math.sin(b) * 54); } c.stroke();
  c.fillStyle = 'rgba(0,0,0,.28)';
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) if (map.g[y * GW + x]) { if (y + 1 < GH && !map.g[(y + 1) * GW + x]) c.fillRect(x * T, (y + 1) * T, T, 10); if (x + 1 < GW && !map.g[y * GW + x + 1]) c.fillRect((x + 1) * T, y * T + 6, 7, T); }
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) {
    if (!map.g[y * GW + x]) continue;
    var px2 = x * T, py2 = y * T, below = y + 1 < GH && !map.g[(y + 1) * GW + x], border = x === 0 || y === 0 || x === GW - 1 || y === GH - 1;
    c.fillStyle = border ? '#2a2440' : '#5e5580'; c.fillRect(px2, py2, T, below ? T - 11 : T);
    if (below) { c.fillStyle = border ? '#1b1729' : '#2c2541'; c.fillRect(px2, py2 + T - 11, T, 11); c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect(px2 + T / 2 - 1, py2 + T - 11, 2, 11); }
    if (!border) {
      c.fillStyle = 'rgba(255,255,255,.07)';
      if (!map.g[(y - 1) * GW + x]) c.fillRect(px2, py2, T, 3);
      if (!map.g[y * GW + x - 1]) c.fillRect(px2, py2, 3, below ? T - 11 : T);
      c.strokeStyle = 'rgba(0,0,0,.18)'; c.lineWidth = 1; c.beginPath(); c.moveTo(px2, py2 + 14); c.lineTo(px2 + T, py2 + 14); c.moveTo(px2 + (x % 2 ? 12 : 26), py2); c.lineTo(px2 + (x % 2 ? 12 : 26), py2 + 14); c.stroke();
    } else { c.fillStyle = 'rgba(255,255,255,.03)'; if (r() < 0.3) c.fillRect(px2 + 6, py2 + 6, 12, 8); }
  }
  map.torches.forEach(function (t) { c.fillStyle = '#3a2a1a'; c.fillRect(t.x - 3, t.y - 2, 6, 10); });
  return cv;
}

// -- a wizard (3/4 view); every power adds something to the look --
// every power turns the whole wizard into its element: the strongest power (rarest, then most stacked) sets colours, robe pattern, hat and aura
var THEMES = {
  fire: { r: ['#FFB347', '#E8451E', '#7A1406'], h: ['#FF7A2B', '#8A1A08'], trim: '#FFD45C', eye: '#FF7A00' },
  bounce: { r: ['#D4FF8A', '#5BD12E', '#1F6E10'], h: ['#8CEB4A', '#2A7A12'], trim: '#FFF27A', eye: '#1b1430' },
  frost: { r: ['#FFFFFF', '#9ADCF8', '#2D6E9E'], h: ['#E6F7FF', '#4A8FC4'], trim: '#FFFFFF', eye: '#3FB8FF' },
  poison: { r: ['#A88BE0', '#4B2A7A', '#1E0E36'], h: ['#6A3FA8', '#1E0E36'], trim: '#7CFF5A', eye: '#7CFF5A' },
  leap: { r: ['#FFFFFF', '#C4E8FF', '#5C9CD6'], h: ['#F2FAFF', '#7FB8E6'], trim: '#FFE58A', eye: '#2A6FD6' },
  split: { r: ['#FFE0FA', '#D08CFF', '#5E2A9E'], h: ['#F6C6FF', '#6A2FB0'], trim: '#FFFFFF', eye: '#C24DFF' },
  quake: { r: ['#C9A27A', '#8A6440', '#3E2A18'], h: ['#A07A50', '#4A3220'], trim: '#7FB04A', eye: '#5A3A14' },
  chain: { r: ['#5A6AB8', '#1E2A6E', '#0A0F2A'], h: ['#34449A', '#0A0F2A'], trim: '#FFE45C', eye: '#FFE45C' },
  meteor: { r: ['#5A4040', '#2A1A1A', '#0A0505'], h: ['#3E2828', '#0A0505'], trim: '#FF7A2B', eye: '#FF5A1F' },
  barrage: { r: ['#C4A2FF', '#6A2FD0', '#2A0E66'], h: ['#8A4FF0', '#2A0E66'], trim: '#FFD45C', eye: '#FFD45C' },
  homing: { r: ['#8AF5E6', '#1E9E8E', '#0A4A44'], h: ['#36CDB8', '#0A4A44'], trim: '#FFE58A', eye: '#E0245E' },
  hole: { r: ['#4A3A8A', '#140A30', '#000000'], h: ['#2E1E66', '#000000'], trim: '#B78CFF', eye: '#C49BFF' }
};
function domPower(P) { var best = null, bs = -1; POWERS.forEach(function (p) { if (P[p.id]) { var sc = p.r * 10 + P[p.id]; if (sc >= bs) { bs = sc; best = p.id; } } }); return best; }
function hash01(i) { var v = Math.sin(i * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }
// behind the wizard
function themeAura(c, d, x, y, now, w) {
  var i, p, k;
  if (d === 'fire' || d === 'meteor') {
    var g = c.createRadialGradient(x, y - 4, 0, x, y - 4, 34); g.addColorStop(0, d === 'fire' ? 'rgba(255,140,40,.45)' : 'rgba(255,70,20,.45)'); g.addColorStop(1, 'rgba(255,60,0,0)'); c.fillStyle = g; c.beginPath(); c.arc(x, y - 4, 34, 0, 7); c.fill();
    if (d === 'meteor') for (i = 0; i < 5; i++) { p = (now * 0.5 + i / 5) % 1; c.fillStyle = 'rgba(60,40,40,' + (0.5 * (1 - p)) + ')'; c.beginPath(); c.arc(x + Math.sin(i * 3 + now) * 10 + p * 6, y - 40 - p * 26, 4 + p * 7, 0, 7); c.fill(); }
  } else if (d === 'frost') {
    var g2 = c.createRadialGradient(x, y, 0, x, y, 32); g2.addColorStop(0, 'rgba(180,235,255,.35)'); g2.addColorStop(1, 'rgba(180,235,255,0)'); c.fillStyle = g2; c.beginPath(); c.arc(x, y, 32, 0, 7); c.fill();
    c.strokeStyle = 'rgba(230,250,255,.9)'; c.lineWidth = 1.5; c.beginPath(); c.ellipse(x, y + 13, 19, 6.5, 0, 0, 7); c.stroke();
    for (i = 0; i < 5; i++) { c.beginPath(); var ia = i * 1.26 + 0.3; c.moveTo(x + Math.cos(ia) * 15, y + 13 + Math.sin(ia) * 5); c.lineTo(x + Math.cos(ia) * 22, y + 13 + Math.sin(ia) * 7.5 - 3); c.stroke(); }
  } else if (d === 'poison') {
    for (i = 0; i < 6; i++) { k = Math.sin(now * 2 + i * 1.7); c.fillStyle = 'rgba(110,230,70,' + (0.22 + 0.08 * k) + ')'; c.beginPath(); c.arc(x - 16 + i * 6.5, y + 11 + Math.sin(i * 2.1) * 3, 6 + 2 * k, 0, 7); c.fill(); }
  } else if (d === 'leap') {
    c.fillStyle = 'rgba(255,255,255,.92)'; [[-11, 13, 5], [-4, 15, 6], [4, 15, 6], [11, 13, 5], [0, 11, 5]].forEach(function (q) { c.beginPath(); c.arc(x + q[0], y + q[1] + Math.sin(now * 3 + q[0]) * 0.8, q[2], 0, 7); c.fill(); });
    c.strokeStyle = 'rgba(220,240,255,.75)'; c.lineWidth = 1.6; for (i = 0; i < 3; i++) { p = (now * 1.4 + i / 3) % 1; var wy = y - 20 + i * 12, wx = x - 26 + p * 52; c.globalAlpha *= 1; c.beginPath(); c.moveTo(wx - 8, wy); c.quadraticCurveTo(wx, wy - 4, wx + 8, wy); c.arc(wx + 8, wy - 3, 3, Math.PI / 2, -Math.PI / 2, true); c.stroke(); }
  } else if (d === 'split') {
    for (i = 0; i < 8; i++) { var sa = now * 1.6 + i * Math.PI / 4; c.fillStyle = 'hsla(' + ((i * 45 + now * 120) % 360) + ',90%,70%,.75)'; c.beginPath(); c.arc(x + Math.cos(sa) * 24, y - 4 + Math.sin(sa) * 9, 1.8, 0, 7); c.fill(); }
  } else if (d === 'quake') {
    c.strokeStyle = 'rgba(40,24,10,.7)'; c.lineWidth = 1.6; c.beginPath(); for (i = 0; i < 5; i++) { var qa = i * 1.25 + 0.4; c.moveTo(x + Math.cos(qa) * 8, y + 13 + Math.sin(qa) * 3); c.lineTo(x + Math.cos(qa + 0.2) * 14, y + 13 + Math.sin(qa + 0.2) * 5); c.lineTo(x + Math.cos(qa) * 21, y + 13 + Math.sin(qa) * 7); } c.stroke();
    for (i = 0; i < 4; i++) { p = (now * 0.9 + i / 4) % 1; c.fillStyle = 'rgba(160,130,90,' + (0.5 * (1 - p)) + ')'; c.beginPath(); c.arc(x + (hash01(i) - 0.5) * 30, y + 12 - p * 10, 2.5 + p * 4, 0, 7); c.fill(); }
  } else if (d === 'chain') {
    var g3 = c.createRadialGradient(x, y - 6, 0, x, y - 6, 30); g3.addColorStop(0, 'rgba(255,240,120,.25)'); g3.addColorStop(1, 'rgba(255,240,120,0)'); c.fillStyle = g3; c.beginPath(); c.arc(x, y - 6, 30, 0, 7); c.fill();
  } else if (d === 'barrage') {
    c.save(); c.translate(x, y + 13); c.scale(1, 0.36); c.rotate(now * 0.8); c.strokeStyle = 'rgba(255,212,92,.8)'; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, 23, 0, 7); c.stroke(); c.beginPath(); c.arc(0, 0, 17, 0, 7); c.stroke();
    for (i = 0; i < 12; i++) { var ra = i * Math.PI / 6; c.beginPath(); c.moveTo(Math.cos(ra) * 17, Math.sin(ra) * 17); c.lineTo(Math.cos(ra) * 23, Math.sin(ra) * 23); c.stroke(); }
    c.beginPath(); star(c, 0, 0, 15); c.stroke(); c.restore();
  } else if (d === 'hole') {
    var hy = y - 14, g4 = c.createRadialGradient(x, hy, 4, x, hy, 30); g4.addColorStop(0, 'rgba(0,0,0,.95)'); g4.addColorStop(0.55, 'rgba(40,10,90,.6)'); g4.addColorStop(1, 'rgba(120,60,220,0)'); c.fillStyle = g4; c.beginPath(); c.arc(x, hy, 30, 0, 7); c.fill();
    c.strokeStyle = 'rgba(190,140,255,.75)'; c.lineWidth = 1.4; for (i = 0; i < 3; i++) { c.beginPath(); for (var u = 0; u <= 1.001; u += 0.08) { var aa = now * 2.5 + i * 2.1 + u * 4, rr = 28 - u * 20; if (u === 0) c.moveTo(x + Math.cos(aa) * rr, hy + Math.sin(aa) * rr); else c.lineTo(x + Math.cos(aa) * rr, hy + Math.sin(aa) * rr); } c.stroke(); }
  } else if (d === 'homing') {
    c.strokeStyle = 'rgba(80,255,220,.5)'; c.lineWidth = 1.2; c.setLineDash([3, 4]); c.beginPath(); c.arc(x, y - 6, 26, 0, 7); c.stroke(); c.setLineDash([]);
  } else if (d === 'bounce') {
    c.fillStyle = 'rgba(120,230,60,.35)'; c.beginPath(); c.ellipse(x, y + 13, 17, 6, 0, 0, 7); c.fill(); c.fillStyle = 'rgba(255,255,255,.35)'; c.beginPath(); c.ellipse(x - 6, y + 11.5, 4, 1.4, 0, 0, 7); c.fill();
  }
}
// on top of the robe (clipped to it)
function themePattern(c, d, x, y, top, hem, now, bob) {
  var i, p;
  if (d === 'fire') { for (i = 0; i < 6; i++) { var fx = x - 14 + i * 5.6, fh = 9 + Math.sin(now * 10 + i * 1.9) * 3; c.fillStyle = i % 2 ? 'rgba(255,214,90,.9)' : 'rgba(255,150,40,.9)'; c.beginPath(); c.moveTo(fx - 3.5, hem + 3); c.quadraticCurveTo(fx + Math.sin(now * 8 + i) * 2, hem - fh * 1.6, fx + 3.5, hem + 3); c.closePath(); c.fill(); } }
  else if (d === 'frost') { c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1; c.beginPath(); c.moveTo(x - 8, top + 4); c.lineTo(x - 2, y + 6); c.lineTo(x - 9, hem); c.moveTo(x + 6, top + 6); c.lineTo(x + 2, y + 4); c.lineTo(x + 10, hem - 1); c.moveTo(x - 2, y + 6); c.lineTo(x + 2, y + 4); c.stroke();
    c.fillStyle = '#fff'; for (i = 0; i < 8; i++) { c.beginPath(); c.arc(x - 14 + i * 4, hem + 0.5 - Math.abs(i - 3.5) * 0.25, 2.6, 0, 7); c.fill(); } }
  else if (d === 'poison') { c.fillStyle = 'rgba(124,255,90,.85)'; for (i = 0; i < 4; i++) { p = (now * 0.6 + i / 4) % 1; var dx = x - 9 + i * 6, len = 4 + p * 10; c.beginPath(); c.moveTo(dx - 1.6, y + 1 + bob); c.lineTo(dx - 1.6, y + 1 + bob + len); c.arc(dx, y + 1 + bob + len, 1.6, Math.PI, 0, true); c.lineTo(dx + 1.6, y + 1 + bob); c.fill(); }
    c.fillStyle = 'rgba(124,255,90,.35)'; c.beginPath(); c.arc(x - 6, top + 4, 1.6, 0, 7); c.arc(x + 7, y + 8, 2, 0, 7); c.fill(); }
  else if (d === 'leap') { c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 1.3; for (i = 0; i < 3; i++) { var cx = x - 8 + i * 8, cy = y + 4 + (i % 2) * 4; c.beginPath(); c.arc(cx, cy, 3, Math.PI * 0.2, Math.PI * 1.7); c.stroke(); } c.fillStyle = '#fff'; for (i = 0; i < 7; i++) { c.beginPath(); c.arc(x - 13 + i * 4.4, hem + 1, 3, 0, 7); c.fill(); } }
  else if (d === 'split') { c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 0.9; c.beginPath(); for (i = -4; i <= 4; i++) { c.moveTo(x + i * 6 - 12, top); c.lineTo(x + i * 6 + 12, hem + 4); c.moveTo(x + i * 6 + 12, top); c.lineTo(x + i * 6 - 12, hem + 4); } c.stroke();
    c.fillStyle = 'hsla(' + ((now * 90) % 360) + ',90%,80%,.35)'; c.beginPath(); c.moveTo(x - 4, top + 3); c.lineTo(x + 6, y + 6); c.lineTo(x - 2, hem); c.closePath(); c.fill(); }
  else if (d === 'quake') { c.fillStyle = 'rgba(70,46,24,.55)'; c.strokeStyle = 'rgba(30,18,8,.8)'; c.lineWidth = 1; [[x - 9, y + 2, 5], [x + 3, y + 7, 6], [x - 3, top + 4, 4], [x + 9, y - 1, 4]].forEach(function (r) { c.beginPath(); c.moveTo(r[0] - r[2], r[1]); c.lineTo(r[0] - r[2] * 0.4, r[1] - r[2] * 0.8); c.lineTo(r[0] + r[2] * 0.7, r[1] - r[2] * 0.6); c.lineTo(r[0] + r[2], r[1] + r[2] * 0.3); c.lineTo(r[0], r[1] + r[2] * 0.8); c.closePath(); c.fill(); c.stroke(); });
    c.fillStyle = '#7FB04A'; c.beginPath(); c.arc(x - 6, hem - 1, 2.4, 0, 7); c.arc(x + 8, hem - 2, 2, 0, 7); c.fill(); }
  else if (d === 'chain') { c.strokeStyle = '#FFE45C'; c.lineWidth = 1.6; [[x - 7, top + 2], [x + 5, top + 6]].forEach(function (s, j) { c.beginPath(); c.moveTo(s[0], s[1]); c.lineTo(s[0] + 4, s[1] + 6); c.lineTo(s[0] - 1, s[1] + 8); c.lineTo(s[0] + 4, s[1] + 16); c.stroke(); });
    if (Math.sin(now * 23) > 0.6) { c.fillStyle = 'rgba(255,240,140,.35)'; c.fillRect(x - 15, top, 30, hem - top + 4); } }
  else if (d === 'meteor') { var pulse = 0.6 + 0.4 * Math.sin(now * 5); c.strokeStyle = 'rgba(255,' + Math.round(120 + 60 * pulse) + ',40,' + pulse + ')'; c.lineWidth = 1.6; c.shadowColor = '#FF6A00'; c.shadowBlur = 6; c.beginPath(); c.moveTo(x - 6, top + 1); c.lineTo(x - 2, y + 2); c.lineTo(x - 8, y + 8); c.lineTo(x - 5, hem + 2); c.moveTo(x - 2, y + 2); c.lineTo(x + 5, y + 5); c.lineTo(x + 4, hem + 2); c.moveTo(x + 5, y + 5); c.lineTo(x + 11, y + 2); c.stroke(); c.shadowBlur = 0; }
  else if (d === 'barrage') { c.strokeStyle = '#FFD45C'; c.lineWidth = 1; c.beginPath(); c.moveTo(x - 15, y + 7); c.lineTo(x + 15, y + 7); c.moveTo(x - 15, y + 10.5); c.lineTo(x + 15, y + 10.5); c.stroke(); c.fillStyle = '#FFD45C'; for (i = -3; i <= 3; i++) { c.beginPath(); c.moveTo(x + i * 4.2, y + 7.4); c.lineTo(x + i * 4.2 + 1.4, y + 8.8); c.lineTo(x + i * 4.2, y + 10.1); c.lineTo(x + i * 4.2 - 1.4, y + 8.8); c.closePath(); c.fill(); } c.beginPath(); star(c, x, top + 6, 3); c.fill(); }
  else if (d === 'homing') { [[x - 6, y + 6], [x + 6, y + 6]].forEach(function (e) { c.fillStyle = '#fff'; c.beginPath(); c.ellipse(e[0], e[1], 3.4, 2, 0, 0, 7); c.fill(); c.fillStyle = '#E0245E'; c.beginPath(); c.arc(e[0] + Math.sin(now * 2) * 1.2, e[1], 1.3, 0, 7); c.fill(); }); }
  else if (d === 'hole') { for (i = 0; i < 14; i++) { var sx = x - 14 + hash01(i) * 28, sy = top + hash01(i + 40) * (hem - top + 3); c.fillStyle = 'rgba(255,255,255,' + (0.4 + 0.6 * Math.abs(Math.sin(now * 3 + i))) + ')'; c.fillRect(sx, sy, i % 4 ? 1.1 : 1.8, i % 4 ? 1.1 : 1.8); }
    var g = c.createRadialGradient(x + 3, y + 5, 0, x + 3, y + 5, 9); g.addColorStop(0, 'rgba(200,120,255,.45)'); g.addColorStop(1, 'rgba(200,120,255,0)'); c.fillStyle = g; c.beginPath(); c.arc(x + 3, y + 5, 9, 0, 7); c.fill(); }
  else if (d === 'bounce') { c.fillStyle = 'rgba(255,255,255,.45)'; [[x - 7, y + 1], [x + 6, y + 5], [x - 2, hem - 2], [x + 9, hem - 3], [x - 10, hem - 4]].forEach(function (s, j) { c.beginPath(); c.arc(s[0], s[1], 1.6 + (j % 2), 0, 7); c.fill(); }); }
}
// hat top + emblem (replaces the plain star)
function themeHat(c, d, x, hy3, tipX, tipY, now, face, OL) {
  var i;
  if (d === 'fire') { for (i = 0; i < 3; i++) { var fh = 7 + Math.sin(now * 12 + i * 2) * 2; c.fillStyle = ['#E0301E', '#FF9A2B', '#FFF2A8'][i]; c.beginPath(); c.moveTo(tipX - 5 + i * 1.6, tipY + 4); c.quadraticCurveTo(tipX - 3 + i, tipY - fh, tipX + Math.sin(now * 9) * 2, tipY - fh * 1.6 + i * 3); c.quadraticCurveTo(tipX + 3 - i, tipY - fh, tipX + 5 - i * 1.6, tipY + 4); c.closePath(); c.fill(); } return 'flame'; }
  if (d === 'frost') { c.fillStyle = '#fff'; c.beginPath(); c.arc(tipX, tipY, 3.6, 0, 7); c.fill(); c.strokeStyle = '#BFEFFF'; c.lineWidth = 1.2; c.beginPath(); for (i = 0; i < 3; i++) { var a = i * Math.PI / 3; c.moveTo(x + 1 + Math.cos(a) * 4.5, hy3 - 16 + Math.sin(a) * 4.5); c.lineTo(x + 1 - Math.cos(a) * 4.5, hy3 - 16 - Math.sin(a) * 4.5); } c.stroke(); return 'flake'; }
  if (d === 'leap') { c.fillStyle = '#fff'; c.strokeStyle = OL; c.lineWidth = 0.8; c.beginPath(); c.moveTo(x - face * 8, hy3 - 9); c.quadraticCurveTo(x - face * 22, hy3 - 22 + Math.sin(now * 4) * 2, x - face * 16, hy3 - 30); c.quadraticCurveTo(x - face * 14, hy3 - 18, x - face * 6, hy3 - 10); c.closePath(); c.fill(); c.stroke(); return 'star'; }
  if (d === 'split') { c.fillStyle = 'hsl(' + ((now * 120) % 360) + ',90%,75%)'; c.strokeStyle = OL; c.lineWidth = 0.8; c.beginPath(); c.moveTo(tipX, tipY - 6); c.lineTo(tipX + 3.5, tipY); c.lineTo(tipX, tipY + 4); c.lineTo(tipX - 3.5, tipY); c.closePath(); c.fill(); c.stroke(); return 'gem'; }
  if (d === 'quake') { c.fillStyle = '#7A6046'; c.strokeStyle = OL; c.lineWidth = 0.8; [[x - 9, hy3 - 9, 3], [x + 8, hy3 - 8, 2.5], [tipX, tipY, 3.2]].forEach(function (r) { c.beginPath(); c.moveTo(r[0] - r[2], r[1] + 1); c.lineTo(r[0] - 1, r[1] - r[2]); c.lineTo(r[0] + r[2], r[1]); c.lineTo(r[0], r[1] + r[2]); c.closePath(); c.fill(); c.stroke(); }); return 'rock'; }
  if (d === 'chain') { if (Math.sin(now * 17) > 0) { c.strokeStyle = '#FFF4A0'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(tipX, tipY); c.lineTo(tipX + 4, tipY - 5); c.lineTo(tipX + 1, tipY - 7); c.lineTo(tipX + 6, tipY - 13); c.stroke(); } return 'bolt'; }
  if (d === 'meteor') return 'flame';
  if (d === 'barrage') { c.fillStyle = '#FFD45C'; c.strokeStyle = OL; c.lineWidth = 0.8; c.beginPath(); c.moveTo(x - 9, hy3 - 8); c.lineTo(x - 7, hy3 - 14); c.lineTo(x - 3.5, hy3 - 10); c.lineTo(x, hy3 - 15); c.lineTo(x + 3.5, hy3 - 10); c.lineTo(x + 7, hy3 - 14); c.lineTo(x + 9, hy3 - 8); c.closePath(); c.fill(); c.stroke(); return 'none'; }
  if (d === 'homing') return 'eye';
  if (d === 'hole') { var g = c.createRadialGradient(tipX, tipY, 0, tipX, tipY, 6); g.addColorStop(0, '#000'); g.addColorStop(0.6, '#3A1A7A'); g.addColorStop(1, 'rgba(160,100,255,0)'); c.fillStyle = g; c.beginPath(); c.arc(tipX, tipY, 6, 0, 7); c.fill(); return 'moon'; }
  if (d === 'poison') return 'skull';
  if (d === 'bounce') { var by = tipY - Math.abs(Math.sin(now * 6)) * 5; c.fillStyle = '#FFF27A'; c.strokeStyle = OL; c.lineWidth = 0.8; c.beginPath(); c.arc(tipX, by, 3.4, 0, 7); c.fill(); c.stroke(); return 'star'; }
  return 'star';
}
function themeEmblem(c, kind, x, y, now, col) {
  c.lineWidth = 0.8; c.strokeStyle = 'rgba(40,20,0,.6)';
  if (kind === 'star') { c.fillStyle = '#FFE58A'; c.beginPath(); star(c, x, y, 3.3); c.fill(); c.stroke(); }
  else if (kind === 'flame') { c.fillStyle = '#FFD45C'; c.beginPath(); c.moveTo(x - 2.6, y + 3); c.quadraticCurveTo(x - 3, y - 2, x, y - 4.5); c.quadraticCurveTo(x + 3, y - 1, x + 2.6, y + 3); c.closePath(); c.fill(); c.fillStyle = '#FF5A1F'; c.beginPath(); c.arc(x, y + 1.4, 1.4, 0, 7); c.fill(); }
  else if (kind === 'bolt') { c.fillStyle = '#FFE45C'; c.beginPath(); c.moveTo(x + 1, y - 5); c.lineTo(x - 2.6, y + 0.6); c.lineTo(x, y + 0.6); c.lineTo(x - 1, y + 5); c.lineTo(x + 2.8, y - 1); c.lineTo(x + 0.4, y - 1); c.closePath(); c.fill(); c.stroke(); }
  else if (kind === 'eye') { c.fillStyle = '#fff'; c.beginPath(); c.ellipse(x, y, 4.2, 2.6, 0, 0, 7); c.fill(); c.stroke(); c.fillStyle = '#E0245E'; c.beginPath(); c.arc(x + Math.sin(now * 1.5) * 1.5, y, 1.6, 0, 7); c.fill(); c.fillStyle = '#000'; c.beginPath(); c.arc(x + Math.sin(now * 1.5) * 1.5, y, 0.7, 0, 7); c.fill(); }
  else if (kind === 'skull') { c.fillStyle = '#E8FFE0'; c.beginPath(); c.arc(x, y - 0.6, 3, 0, 7); c.fill(); c.fillRect(x - 1.8, y + 1.6, 3.6, 1.8); c.fillStyle = '#1E0E36'; c.beginPath(); c.arc(x - 1.1, y - 0.6, 0.8, 0, 7); c.arc(x + 1.1, y - 0.6, 0.8, 0, 7); c.fill(); }
  else if (kind === 'gem') { c.fillStyle = '#fff'; c.beginPath(); c.moveTo(x, y - 3.5); c.lineTo(x + 3, y); c.lineTo(x, y + 3.5); c.lineTo(x - 3, y); c.closePath(); c.fill(); c.stroke(); }
  else if (kind === 'flake') { }
  else if (kind === 'rock') { c.fillStyle = '#7FB04A'; c.beginPath(); c.ellipse(x - 1.5, y, 2.4, 1.4, -0.6, 0, 7); c.ellipse(x + 1.5, y, 2.4, 1.4, 0.6, 0, 7); c.fill(); }
  else if (kind === 'moon') { c.fillStyle = '#E8DEFF'; c.beginPath(); c.arc(x, y, 3.4, 0, 7); c.fill(); c.fillStyle = '#140A30'; c.beginPath(); c.arc(x + 1.6, y - 0.8, 3, 0, 7); c.fill(); }
}
function drawWizard(c, w, now, isMe, P) {
  var x = w.rx, y = w.ry, col = COLORS[w.idx % COLORS.length], a = w.ra, mv = w.moving, bob = Math.sin(now * 9 + w.idx) * (mv ? 1.6 : 0.7), step = mv ? Math.sin(now * 14 + w.idx) : 0;
  var face = Math.cos(a) >= 0 ? 1 : -1, sz = 1 + 0.06 * Math.min(P.quake, 3), OL = 'rgba(20,12,40,.85)';
  var dom = domPower(P), TH = dom ? THEMES[dom] : null;
  var dark = TH ? TH.r[2] : shade(col, -0.45), mid = TH ? shade(TH.r[1], -0.15) : shade(col, -0.2), light = TH ? TH.r[0] : shade(col, 0.35), robe = TH ? TH.r[1] : col;
  c.save();
  c.translate(x, y + 13); c.scale(sz, sz); if (dom === 'bounce') { var sq = Math.sin(now * 11 + w.idx) * 0.07; c.scale(1 - sq, 1 + sq); } c.translate(-x, -y - 13);
  c.lineJoin = 'round'; c.lineCap = 'round';
  if (w.prot) c.globalAlpha = 0.55 + 0.35 * Math.sin(now * 20);
  // ground: glow, rune rings (bounce), shadow
  var gl0 = c.createRadialGradient(x, y + 13, 0, x, y + 13, 22); gl0.addColorStop(0, shade(col, 0.2).replace('rgb', 'rgba').replace(')', ',.35)')); gl0.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = gl0; c.beginPath(); c.ellipse(x, y + 13, 22, 9, 0, 0, 7); c.fill();
  if (P.bounce) { c.lineWidth = 1.8; for (var b = 0; b < Math.min(P.bounce, 3); b++) { var rr0 = 18 + b * 5; c.strokeStyle = 'rgba(46,230,166,' + (0.75 - b * 0.18) + ')'; c.setLineDash([5, 4]); c.lineDashOffset = (b % 2 ? 1 : -1) * now * 20; c.beginPath(); c.ellipse(x, y + 13, rr0, rr0 * 0.36, 0, 0, 7); c.stroke(); } c.setLineDash([]); }
  c.fillStyle = 'rgba(0,0,0,.38)'; c.beginPath(); c.ellipse(x, y + 13, 13, 4.5, 0, 0, 7); c.fill();
  if (isMe) { c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = 2; c.beginPath(); c.ellipse(x, y + 13, 18, 7, 0, 0, 7); c.stroke(); }
  if (dom) themeAura(c, dom, x, y, now, w);
  // speed lines (swift)
  if (P.leap) { [-1, 1].forEach(function (sd) { var flap = Math.sin(now * (w.air ? 30 : 5) + sd) * (w.air ? 0.5 : 0.15), wx = x + sd * 6, wy = y - 6 + bob; c.save(); c.translate(wx, wy); c.rotate(sd * (0.5 + flap)); c.fillStyle = '#F4F1FF'; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(sd * 18, -14, sd * 22, -4); c.quadraticCurveTo(sd * 16, -3, sd * 17, 2); c.quadraticCurveTo(sd * 10, 0, sd * 10, 5); c.closePath(); c.fill(); c.stroke(); c.strokeStyle = 'rgba(150,140,200,.6)'; c.beginPath(); c.moveTo(sd * 4, -2); c.lineTo(sd * 16, -8); c.stroke(); c.restore(); }); }   // feather wings (sky dash)
  // orbiting orbs behind the body (twin / triple)
  var orbs = Math.min(3 * P.barrage, 6), orbList = [];
  for (var o = 0; o < orbs; o++) { var oa = now * 2.4 + o * Math.PI * 2 / orbs; orbList.push({ x: x + Math.cos(oa) * 23, y: y - 6 + Math.sin(oa) * 8, back: Math.sin(oa) < 0 }); }
  function orb(p) { var oc = '#FFD45C', g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, 7); g.addColorStop(0, '#fff'); g.addColorStop(0.4, oc); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y, 7, 0, 7); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(p.x, p.y, 2, 0, 7); c.fill(); }
  orbList.forEach(function (p) { if (p.back) orb(p); });
  var behind = Math.sin(a) < -0.2, orbR = 4 + 2 * Math.min(P.meteor, 2);
  function staff() {
    var hx = x + Math.cos(a) * 11, hy = y + 1 + bob + Math.sin(a) * 5, tx = hx + Math.cos(a) * 17, ty = hy + Math.sin(a) * 11 - 12, bx = hx - Math.cos(a) * 7, by = hy + 9;
    c.strokeStyle = OL; c.lineWidth = 5.4 + Math.min(P.fire, 3) * 0.6; c.beginPath(); c.moveTo(bx, by); c.lineTo(tx, ty); c.stroke();
    c.strokeStyle = P.fire ? '#C0392B' : '#9A6A3A'; c.lineWidth = 3.2 + Math.min(P.fire, 3) * 0.6; c.beginPath(); c.moveTo(bx, by); c.lineTo(tx, ty); c.stroke();
    c.strokeStyle = P.fire ? '#FF8A6B' : '#C99A60'; c.lineWidth = 1; c.beginPath(); c.moveTo(bx - 0.8, by - 0.8); c.lineTo(tx - 0.8, ty - 0.8); c.stroke();
    if (P.fire) { c.strokeStyle = '#FFD45C'; c.lineWidth = 1.4; for (var k = 0.3; k < 0.9; k += 0.25) { var px = bx + (tx - bx) * k, py = by + (ty - by) * k; c.beginPath(); c.arc(px, py, 2.4, 0, 7); c.stroke(); } }
    // claw that holds the gem
    c.strokeStyle = '#E7C46A'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(tx - 4, ty + 3); c.quadraticCurveTo(tx - 5, ty - 3, tx - 1, ty - orbR - 1); c.moveTo(tx + 4, ty + 3); c.quadraticCurveTo(tx + 5, ty - 3, tx + 1, ty - orbR - 1); c.stroke();
    var gcol = P.fire ? '#FF5C3D' : P.frost ? '#8FE3FF' : P.poison ? '#7CFF5A' : P.chain ? '#FFE45C' : col, gr = orbR + 8 + Math.sin(now * 6 + w.idx) * 1.2, gl = c.createRadialGradient(tx, ty, 0, tx, ty, gr);
    gl.addColorStop(0, 'rgba(255,255,255,.95)'); gl.addColorStop(0.3, gcol); gl.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = gl; c.beginPath(); c.arc(tx, ty, gr, 0, 7); c.fill();
    c.fillStyle = light; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); c.moveTo(tx, ty - orbR); c.lineTo(tx + orbR * 0.8, ty); c.lineTo(tx, ty + orbR); c.lineTo(tx - orbR * 0.8, ty); c.closePath(); c.fill(); c.stroke();   // crystal
    c.fillStyle = 'rgba(255,255,255,.85)'; c.beginPath(); c.moveTo(tx - orbR * 0.15, ty - orbR * 0.75); c.lineTo(tx - orbR * 0.55, ty - orbR * 0.05); c.lineTo(tx - orbR * 0.15, ty); c.closePath(); c.fill();
    if (P.homing) { c.fillStyle = '#fff'; c.beginPath(); c.ellipse(tx, ty, orbR * 0.75, orbR * 0.5, 0, 0, 7); c.fill(); c.fillStyle = '#E0245E'; c.beginPath(); c.arc(tx + Math.cos(a) * 1.3, ty + Math.sin(a) * 0.8, orbR * 0.35 + 0.6, 0, 7); c.fill(); c.fillStyle = '#000'; c.beginPath(); c.arc(tx + Math.cos(a) * 1.3, ty + Math.sin(a) * 0.8, 0.9, 0, 7); c.fill(); }
    if (P.chain) { c.strokeStyle = '#FFF4A0'; c.lineWidth = 1.4; for (var z = 0; z < 2 + P.chain; z++) { var za = now * 7 + z * 2.3, zr = orbR + 6; c.beginPath(); c.moveTo(tx + Math.cos(za) * 3, ty + Math.sin(za) * 3); c.lineTo(tx + Math.cos(za + 0.3) * zr * 0.6 + 2, ty + Math.sin(za + 0.3) * zr * 0.6); c.lineTo(tx + Math.cos(za) * zr, ty + Math.sin(za) * zr); c.stroke(); } }
    if (P.fire) { for (var q = 0; q < 3; q++) { var fl2 = (now * 2.2 + q / 3) % 1; c.fillStyle = 'rgba(255,' + Math.round(200 - fl2 * 150) + ',40,' + (1 - fl2) + ')'; c.beginPath(); c.arc(tx + Math.sin(now * 5 + q * 2) * 3, ty - orbR - fl2 * 12, 2.6 * (1 - fl2) + 0.6, 0, 7); c.fill(); } }
    // hand
    c.fillStyle = '#F6D2B8'; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); c.arc(hx, hy, 3, 0, 7); c.fill(); c.stroke();
  }
  if (behind) staff();
  // cape (dash): flowing, two-tone
  if (P.hole) {
    var fl = Math.sin(now * 8 + w.idx) * 3, cx2 = x - face * (19 + (mv ? 6 : 0));
    var cg = c.createLinearGradient(x, y - 6, cx2, y + 18); cg.addColorStop(0, '#2B1460'); cg.addColorStop(1, '#06020F');
    c.fillStyle = cg; c.strokeStyle = OL; c.lineWidth = 1.2; c.beginPath(); c.moveTo(x - 8, y - 5 + bob); c.quadraticCurveTo(cx2, y + 2, cx2 + fl * -face, y + 19); c.lineTo(x - face * 2, y + 16); c.lineTo(x + 8, y - 5 + bob); c.closePath(); c.fill(); c.stroke();
    c.strokeStyle = '#B78CFF'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(cx2 + fl * -face, y + 19); c.lineTo(x - face * 2, y + 16); c.stroke();
    c.fillStyle = '#fff'; for (var st = 0; st < 4; st++) { var sx3 = x - face * (6 + st * 3.5), sy3 = y + 2 + (st * 37 % 13); c.globalAlpha = 0.5 + 0.5 * Math.sin(now * 5 + st * 2); c.fillRect(sx3, sy3, 1.4, 1.4); } c.globalAlpha = w.prot ? 0.7 : 1;
  }
  // robe: bell shape with gradient, fold, trim with dots, belt
  var top = y - 6 + bob, hem = y + 12 + bob * 0.3;
  var rg = c.createLinearGradient(x - 13, 0, x + 13, 0); rg.addColorStop(0, light); rg.addColorStop(0.45, robe); rg.addColorStop(1, dark);
  c.fillStyle = rg; c.strokeStyle = OL; c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(x - 6, top); c.quadraticCurveTo(x - 11, y + 2, x - 14, hem); c.quadraticCurveTo(x, hem + 3.5, x + 14, hem); c.quadraticCurveTo(x + 11, y + 2, x + 6, top); c.closePath(); c.fill(); c.stroke();
  if (dom) { c.save(); c.beginPath(); c.moveTo(x - 6, top); c.quadraticCurveTo(x - 11, y + 2, x - 14, hem); c.quadraticCurveTo(x, hem + 3.5, x + 14, hem); c.quadraticCurveTo(x + 11, y + 2, x + 6, top); c.closePath(); c.clip(); themePattern(c, dom, x, y, top, hem, now, bob); c.restore(); }
  c.strokeStyle = 'rgba(0,0,0,.22)'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(x + 2, top + 6); c.quadraticCurveTo(x + 4, y + 7, x + 3, hem + 1.5); c.stroke();
  var trim = TH ? TH.trim : '#E7C46A';
  c.strokeStyle = trim; c.lineWidth = 2; c.beginPath(); c.moveTo(x - 13.4, hem - 1.2); c.quadraticCurveTo(x, hem + 2.3, x + 13.4, hem - 1.2); c.stroke();
  c.fillStyle = trim; for (var t = -2; t <= 2; t++) { c.beginPath(); c.arc(x + t * 4.5, y + 2.5 + bob * 0.6 + (t * t) * 0.15, 0.9, 0, 7); c.fill(); }
  c.fillStyle = '#4A2E1C'; c.fillRect(x - 8.5, y - 1 + bob * 0.8, 17, 3); c.fillStyle = '#E7C46A'; c.fillRect(x - 2, y - 1.5 + bob * 0.8, 4, 4);   // belt + buckle
  // boots (swift = winged blue boots)
  var bootC = P.leap ? '#4FB4FF' : '#3A2A22';
  [-1, 1].forEach(function (sd) { var bx2 = x + sd * 5, by2 = y + 13 + (sd > 0 ? step : -step) * 1.4; c.fillStyle = bootC; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); c.ellipse(bx2 + face * 1.5, by2, 4.4, 2.6, 0, 0, 7); c.fill(); c.stroke();
    if (P.leap) { c.fillStyle = '#fff'; c.beginPath(); c.moveTo(bx2 - face * 2, by2 - 1); c.quadraticCurveTo(bx2 - face * 8, by2 - 6, bx2 - face * 7, by2 - 1); c.closePath(); c.fill(); } });
  // sleeves + off hand
  c.fillStyle = mid; c.strokeStyle = OL; c.lineWidth = 1.2; var ox = x - face * 9;
  c.beginPath(); c.moveTo(ox + face * 3, top + 2); c.quadraticCurveTo(ox - face * 4, y + 2 + bob, ox - face * 2, y + 6 + bob); c.lineTo(ox + face * 2, y + 6 + bob); c.closePath(); c.fill(); c.stroke();
  c.fillStyle = '#F6D2B8'; c.beginPath(); c.arc(ox, y + 7 + bob, 2.4, 0, 7); c.fill(); c.stroke();
  // earthquake: rough stone shoulder plates
  if (P.quake) { [-1, 1].forEach(function (sd) { var px = x + sd * 8, py = top + 3, g = c.createLinearGradient(px, py - 4, px, py + 4); g.addColorStop(0, '#C9A47A'); g.addColorStop(1, '#5E4630'); c.fillStyle = g; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); c.ellipse(px, py, 6, 4, sd * 0.35, Math.PI, 0); c.lineTo(px + sd * 0 + 6, py + 1); c.closePath(); c.fill(); c.stroke(); c.fillStyle = '#3A2A1A'; c.beginPath(); c.arc(px, py - 1.5, 0.9, 0, 7); c.fill(); }); }
  // poison: a bubbling potion on the belt
  if (P.poison) { var fx3 = x + face * 7, fy3 = y + 1 + bob * 0.8; c.fillStyle = '#7CFF5A'; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); c.arc(fx3, fy3 + 3, 3.6, 0, 7); c.fill(); c.stroke(); c.fillStyle = '#ddd'; c.fillRect(fx3 - 1.3, fy3 - 2.5, 2.6, 3); c.fillStyle = '#7a5230'; c.fillRect(fx3 - 1.5, fy3 - 3.8, 3, 1.6); for (var bb = 0; bb < 2 + P.poison; bb++) { var bp = (now * 0.9 + bb / (2 + P.poison)) % 1; c.fillStyle = 'rgba(124,255,90,' + (1 - bp) + ')'; c.beginPath(); c.arc(fx3 + Math.sin(bp * 9 + bb) * 3, fy3 - 4 - bp * 14, 1.4 + bp, 0, 7); c.fill(); } }   // bubbling potion
  // head: face, cheeks, eyes, brows, beard
  var hy2 = y - 12 + bob;
  c.fillStyle = '#F6D2B8'; c.strokeStyle = OL; c.lineWidth = 1.4; c.beginPath(); c.arc(x, hy2, 8.5, 0, 7); c.fill(); c.stroke();
  c.fillStyle = 'rgba(255,120,120,.35)'; c.beginPath(); c.arc(x - 5 + face, hy2 + 2, 1.8, 0, 7); c.arc(x + 5 + face, hy2 + 2, 1.8, 0, 7); c.fill();
  if (!behind) {
    var ex = face * 1.8, blink = (Math.sin(now * 1.7 + w.idx * 3) > 0.985);
    [-3, 3].forEach(function (d) { var X = x + d + ex, Y = hy2 - 0.5;
      if (blink) { c.strokeStyle = '#1b1430'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(X - 1.6, Y); c.lineTo(X + 1.6, Y); c.stroke(); return; }
      c.fillStyle = '#fff'; c.beginPath(); c.ellipse(X, Y, 1.9, 2.3, 0, 0, 7); c.fill(); c.fillStyle = TH ? TH.eye : '#1b1430'; c.beginPath(); c.arc(X + face * 0.5, Y + 0.3, 1.3, 0, 7); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(X + face * 0.5 - 0.4, Y - 0.4, 0.5, 0, 7); c.fill(); });
    c.strokeStyle = '#D9D4E6'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(x - 5 + ex, hy2 - 3.6); c.lineTo(x - 1.6 + ex, hy2 - 3.2); c.moveTo(x + 1.6 + ex, hy2 - 3.2); c.lineTo(x + 5 + ex, hy2 - 3.6); c.stroke();
  }
  var bw = Math.sin(now * 3 + w.idx) * 0.8;
  c.fillStyle = '#F2F0FA'; c.strokeStyle = OL; c.lineWidth = 1.1; c.beginPath(); c.moveTo(x - 7.5, hy2 + 1.5); c.quadraticCurveTo(x - 6, hy2 + 11, x + bw, hy2 + 15.5); c.quadraticCurveTo(x + 6, hy2 + 11, x + 7.5, hy2 + 1.5); c.quadraticCurveTo(x, hy2 + 5.5, x - 7.5, hy2 + 1.5); c.closePath(); c.fill(); c.stroke();
  c.strokeStyle = 'rgba(150,140,180,.5)'; c.lineWidth = 0.8; c.beginPath(); c.moveTo(x - 2.5, hy2 + 6); c.quadraticCurveTo(x - 2, hy2 + 10, x + bw * 0.6, hy2 + 13); c.moveTo(x + 2.5, hy2 + 6); c.quadraticCurveTo(x + 2.5, hy2 + 10, x + bw * 0.6 + 1, hy2 + 12); c.stroke();
  if (!behind) { c.fillStyle = '#E8B79A'; c.beginPath(); c.ellipse(x + face * 1.5, hy2 + 1.6, 1.6, 1.3, 0, 0, 7); c.fill(); }   // nose
  var hy3 = hy2 - 3;
  // hat: brim, bent cone with gradient, band, star + moon decor
  var tip = 33, sway = Math.sin(now * 4 + w.idx) * 1.6, tipX = x - face * 7 + sway, tipY = hy3 - tip;
  var hg = c.createLinearGradient(x - 10, 0, x + 10, 0); hg.addColorStop(0, TH ? TH.h[0] : shade(col, 0.1)); hg.addColorStop(1, TH ? TH.h[1] : shade(col, -0.4));
  c.fillStyle = hg; c.strokeStyle = OL; c.lineWidth = 1.4;
  c.beginPath(); c.moveTo(x - 10, hy3 - 5); c.quadraticCurveTo(x - 6, hy3 - 18, x - face * 1 + sway * 0.5, hy3 - 24); c.quadraticCurveTo(tipX + face * 2, tipY + 6, tipX, tipY); c.quadraticCurveTo(x + face * 5, hy3 - 22, x + 10, hy3 - 5); c.closePath(); c.fill(); c.stroke();
  c.fillStyle = TH ? shade(TH.h[1], -0.25) : shade(col, -0.5); c.beginPath(); c.ellipse(x, hy3 - 5, 15, 4.6, 0, 0, 7); c.fill(); c.stroke();
  c.fillStyle = 'rgba(255,255,255,.18)'; c.beginPath(); c.ellipse(x - 3, hy3 - 6.2, 9, 1.6, 0, 0, 7); c.fill();
  c.fillStyle = TH ? col : '#E7C46A'; c.beginPath(); c.moveTo(x - 9.4, hy3 - 8); c.quadraticCurveTo(x, hy3 - 6, x + 9.4, hy3 - 8); c.lineTo(x + 8.6, hy3 - 11); c.quadraticCurveTo(x, hy3 - 9.4, x - 8.6, hy3 - 11); c.closePath(); c.fill();
  if (P.frost) { c.fillStyle = '#CFF4FF'; c.strokeStyle = 'rgba(60,140,200,.8)'; c.lineWidth = 0.8; for (var ic = -2; ic <= 2; ic++) { var ix = x + ic * 5.5, il = 4 + (ic * ic % 3) * 1.5; c.beginPath(); c.moveTo(ix - 1.6, hy3 - 2); c.lineTo(ix, hy3 - 2 + il); c.lineTo(ix + 1.6, hy3 - 2); c.closePath(); c.fill(); c.stroke(); } }   // icicles on the brim
  var emb = dom ? themeHat(c, dom, x, hy3, tipX, tipY, now, face, OL) : 'star';
  themeEmblem(c, emb, x + 1, hy3 - 16, now, col);
  if (!dom) { c.fillStyle = '#FFE58A'; c.beginPath(); c.arc(x - 4 * face, hy3 - 21, 1.8, 0, 7); c.fill(); c.fillStyle = hg; c.beginPath(); c.arc(x - 4 * face + 0.9, hy3 - 21.5, 1.6, 0, 7); c.fill(); }   // moon
  if (!dom || dom === 'leap' || dom === 'barrage' || dom === 'poison' || dom === 'homing') { c.fillStyle = '#FFE58A'; c.beginPath(); c.arc(tipX, tipY, 1.8, 0, 7); c.fill(); }   // tassel
  if (dom === 'chain' && Math.random() < 0.5) { c.strokeStyle = '#FFF4A0'; c.lineWidth = 1.2; c.beginPath(); var la = Math.random() * 7, lr = 16 + Math.random() * 6; c.moveTo(x + Math.cos(la) * 9, y - 6 + Math.sin(la) * 9); c.lineTo(x + Math.cos(la + 0.3) * 14 + 2, y - 6 + Math.sin(la + 0.3) * 14); c.lineTo(x + Math.cos(la) * lr, y - 6 + Math.sin(la) * lr); c.stroke(); }
  if (dom === 'fire' || dom === 'meteor') { for (var em = 0; em < 6; em++) { var ep = (now * 0.7 + em / 6) % 1; c.fillStyle = 'rgba(255,' + Math.round(220 - ep * 160) + ',60,' + (1 - ep) + ')'; c.beginPath(); c.arc(x + (hash01(em) - 0.5) * 26 + Math.sin(now * 3 + em) * 3, y + 8 - ep * 50, 1.6 * (1 - ep) + 0.5, 0, 7); c.fill(); } }
  if (dom === 'frost') { c.fillStyle = '#fff'; for (var sf = 0; sf < 6; sf++) { var spp = (now * 0.35 + sf / 6) % 1, sfx = x + (hash01(sf + 9) - 0.5) * 40 + Math.sin(now * 2 + sf) * 3, sfy = y - 40 + spp * 56; c.globalAlpha = (w.prot ? 0.6 : 1) * Math.sin(spp * Math.PI); c.fillRect(sfx - 1.6, sfy - 0.4, 3.2, 0.8); c.fillRect(sfx - 0.4, sfy - 1.6, 0.8, 3.2); } c.globalAlpha = w.prot ? 0.7 : 1; }
  if (dom === 'homing') { for (var ey = 0; ey < 3; ey++) { var ea = now * 1.3 + ey * 2.09, exx = x + Math.cos(ea) * 22, eyy = y - 14 + Math.sin(ea) * 7; c.fillStyle = '#fff'; c.beginPath(); c.ellipse(exx, eyy, 3.6, 2.4, 0, 0, 7); c.fill(); c.fillStyle = '#E0245E'; c.beginPath(); c.arc(exx + Math.cos(ea + 3.14) * 1, eyy, 1.4, 0, 7); c.fill(); } }
  // meteor: fire crown on the brim
  if (P.meteor) { for (var f = 0; f < 5; f++) { var fx2 = x - 10 + f * 5, fh = 5 + Math.sin(now * 14 + f * 2) * 2 + (f === 2 ? 3 : 0), fgr = c.createLinearGradient(0, hy3 - 8 - fh * 2, 0, hy3 - 7); fgr.addColorStop(0, '#FFF2A8'); fgr.addColorStop(0.5, '#FF9A2B'); fgr.addColorStop(1, '#E0301E'); c.fillStyle = fgr; c.beginPath(); c.moveTo(fx2 - 2.8, hy3 - 7); c.quadraticCurveTo(fx2 - 1, hy3 - 8 - fh, fx2, hy3 - 8 - fh * 2); c.quadraticCurveTo(fx2 + 1, hy3 - 8 - fh, fx2 + 2.8, hy3 - 7); c.closePath(); c.fill(); } }
  if (P.fire) { for (var hf = 0; hf < 4; hf++) { var hx3 = x - 10 + hf * 6.6, hh = 3 + Math.sin(now * 13 + hf * 1.7) * 1.5; c.fillStyle = hf % 2 ? '#FFB02E' : '#FF5A1F'; c.beginPath(); c.moveTo(hx3 - 2.4, hem); c.quadraticCurveTo(hx3, hem - hh * 2.2, hx3 + 2.4, hem); c.closePath(); c.fill(); } }   // flames on the hem
  if (P.split) { for (var sh = 0; sh < 2 + P.split; sh++) { var sa = -now * 3 + sh * Math.PI * 2 / (2 + P.split), sx4 = x + Math.cos(sa) * 14, sy4 = hy3 - 12 + Math.sin(sa) * 4; c.fillStyle = '#D98CFF'; c.strokeStyle = OL; c.lineWidth = 0.8; c.beginPath(); c.moveTo(sx4, sy4 - 3.5); c.lineTo(sx4 + 2.2, sy4); c.lineTo(sx4, sy4 + 3.5); c.lineTo(sx4 - 2.2, sy4); c.closePath(); c.fill(); c.stroke(); } }   // floating shards
  if (!behind) staff();
  orbList.forEach(function (p) { if (!p.back) orb(p); });
  c.restore();
  if (w.shield) { c.save(); var sp2 = 26 + Math.sin(now * 10) * 1.2, sg = c.createRadialGradient(x, y - 6, sp2 * 0.6, x, y - 6, sp2); sg.addColorStop(0, 'rgba(120,220,255,.05)'); sg.addColorStop(1, 'rgba(120,220,255,.32)'); c.fillStyle = sg; c.strokeStyle = 'rgba(160,235,255,.95)'; c.lineWidth = 2.2; c.beginPath(); c.arc(x, y - 6, sp2, 0, 7); c.fill(); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 2; c.beginPath(); c.arc(x, y - 6, sp2 - 4, -2.4, -1.6); c.stroke(); c.restore(); }
  if (!w.name && !isMe) return;
  c.save(); c.font = '800 10px system-ui,sans-serif'; c.textAlign = 'center';
  var nm = isMe ? (w.youLabel || 'You') : w.name; if (nm.length > 12) nm = nm.slice(0, 11) + '\u2026';
  var ny = y - 56 * sz;
  c.fillStyle = 'rgba(0,0,0,.55)'; c.fillText(nm, x + 0.8, ny + 0.8); c.fillStyle = isMe ? '#fff' : shade(col, 0.45); c.fillText(nm, x, ny);
  c.fillStyle = 'rgba(10,6,20,.75)'; c.fillRect(x - 17, ny + 4, 34, 5);
  var hpk = clamp(w.hp / w.maxHp, 0, 1); c.fillStyle = hpk > 0.35 ? (isMe ? '#2EE6A6' : col) : '#FF4D6D'; c.fillRect(x - 16, ny + 5, 32 * hpk, 3);
  c.restore();
}
function star(c, x, y, r) { for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; if (!i) c.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); else c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } c.closePath(); }
function shade(hex, k) { var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; function f(v) { return Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k); } return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')'; }
function emptyP() { var o = {}; POWERS.forEach(function (p) { o[p.id] = 0; }); return o; }

// -- the game --
function start(o) {
  injectCss();
  var S = Object.assign({}, STR, o.strings || {});
  var mount = o.mount, net = o.net || null, watch = !!o.watch, clock = o.clock || function () { return Date.now(); }, t0 = o.t0, seed = o.seed >>> 0;
  var touch = matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
  var rootEl = document.createElement('div'); rootEl.className = 'wz-root ' + (touch ? 'touch' : 'desk') + (watch ? ' watch' : '');
  rootEl.innerHTML = '<canvas class="wz-cv"></canvas>' +
    '<div class="wz-top"><ol class="wz-board"></ol><div class="wz-round"><small dir="auto"></small><b></b><div class="wz-storm"></div></div></div>' +
    '<div class="wz-feed"></div><div class="wz-out" dir="auto"></div><div class="wz-ann" dir="auto"></div><div class="wz-hint" dir="auto"></div>' +
    '<div class="wz-mine"></div><div class="wz-hp"><i></i><span></span></div><div class="wz-stick"><i></i></div>' +
    '<div class="wz-btns">' +
    '<button type="button" class="wz-b wz-boost" data-k="boost"><div class="cd"></div>' + ICON.boost + '<span>' + esc(S.boost) + '</span><kbd>Shift</kbd></button>' +
    '<button type="button" class="wz-b wz-shield" data-k="shield"><div class="cd"></div>' + ICON.shield + '<span>' + esc(S.shield) + '</span><kbd>Q</kbd></button>' +
    '<button type="button" class="wz-b wz-bomb" data-k="bomb"><div class="cd"></div>' + ICON.bomb + '<span>' + esc(S.bomb) + '</span><kbd>E</kbd></button>' +
    '<button type="button" class="wz-b wz-fire" data-k="fire"><div class="cd"></div>' + ICON.fire + '</button>' +
    '</div><div class="wz-pick"><h3 dir="auto"></h3><div class="wz-cards"></div><div class="tm" dir="auto"></div></div><div class="wz-end"><h2 dir="auto"></h2><p dir="auto"></p><ol></ol></div>';
  mount.appendChild(rootEl);
  var cv = rootEl.querySelector('.wz-cv'), ctx = cv.getContext('2d'), $ = function (s) { return rootEl.querySelector(s); };
  var elBoard = $('.wz-board'), elRoundS = $('.wz-round small'), elRoundB = $('.wz-round b'), elStorm = $('.wz-storm'), elFeed = $('.wz-feed'), elAnn = $('.wz-ann'), elHint = $('.wz-hint');
  var elHp = $('.wz-hp i'), elHpT = $('.wz-hp span'), elOut = $('.wz-out'), elStick = $('.wz-stick'), elKnob = $('.wz-stick i'), elEnd = $('.wz-end'), elPick = $('.wz-pick'), elMine = $('.wz-mine');

  var W = {}, list = [], meUid = o.me ? o.me.uid : null, me = null;
  (o.players || []).forEach(function (p) { addWiz(p.uid, p.idx, p.name, p.uid === meUid && !watch, false); });
  for (var b = 0; b < (o.bots || 0); b++) addWiz('bot' + b, list.length, ['Merlin', 'Morgana', 'Zed', 'Nyx', 'Orrin', 'Vex', 'Ash'][b % 7], false, true);
  function addWiz(uid, idx, name, mine, bot) {
    var w = { uid: uid, idx: idx, name: name || '', local: !!(mine || bot), bot: bot, x: 0, y: 0, a: 0, hp: HPMAX, maxHp: HPMAX, alive: true, prot: false, protUntil: -99, shieldUntil: -99, dashUntil: -99, dx: 0, dy: 0,
      cdBolt: 0, cdBomb: 0, cdDash: 0, cdShield: 0, wins: 0, kills: 0, deaths: 0, sseq: 0, lastBy: '', lastAt: -99, left: false, buf: [], rx: 0, ry: 0, ra: 0, moving: false, shield: false, ai: null, youLabel: S.you, poseAt: Date.now(), picks: {}, P: emptyP() };
    W[uid] = w; list.push(w); if (mine) me = w;
  }
  var rounds = {}, deaths = {}, curN = -1, map = null, mapImg = null, mapK = 0, shots = [], zones = [], fx = [], sessionOver = false, stopped = false, endRes = null, startedAt = Date.now();
  function roundStart(n) { if (n === 0) return t0 + LEAD_MS; var e = rounds[n - 1]; return e ? e.at + ROUND_GAP_MS : null; }
  function roundOf(nw) { var n = 0; while (true) { var s = roundStart(n + 1); if (s === null || s > nw) return n; n++; } }
  function phase(n, nw) { var A = roundStart(n); if (nw < A + PICK_MS) return 'pick'; if (nw < A + PICK_MS + COUNT_MS) return 'count'; return rounds[n] ? 'over' : 'fight'; }
  function fightT(n, nw) { return (nw - (roundStart(n) + PICK_MS + COUNT_MS)) / 1000; }
  function powersOf(w, n) { var P = emptyP(); Object.keys(w.picks).forEach(function (k) { if (+k <= n) { var id = POWERS[w.picks[k]] && POWERS[w.picks[k]].id; if (id) P[id]++; } }); return P; }
  function enterRound(n) {
    curN = n; map = genMap((seed ^ Math.imul(n + 1, 0x85EBCA6B)) >>> 0); mapK = 0; shots = []; zones = [];
    list.forEach(function (w) {
      if (w.bot && w.picks[n] === undefined) { var bo = offers(seed, w.uid, n); w.picks[n] = bo[Math.floor(Math.random() * bo.length)]; }
      w.P = powersOf(w, n);
      var sp = map.spawns[(w.idx + n) % map.spawns.length];
      w.x = w.rx = sp.x; w.y = w.ry = sp.y; w.a = w.ra = Math.atan2(MH / 2 - sp.y, MW / 2 - sp.x); w.buf = [];
      w.maxHp = HPMAX; w.hp = w.maxHp; w.alive = !w.left && !(deaths[n] && (w.uid in deaths[n])); w.lastBy = ''; w.lastAt = -99;
      w.cdBolt = w.cdBomb = w.cdDash = w.cdShield = 0; w.shieldUntil = w.dashUntil = w.protUntil = -99; w.stormAcc = 0; w.air = false; w.slowUntil = w.poisonUntil = -99; w.slowK = 0; w.dotAcc = 0;
    });
    resize(); renderBoard(); showPick(n);
  }

  // -- sizing: the whole arena on screen --
  var dpr = 1, cw = 0, ch = 0, scale = 1, offX = 0, offY = 0;
  function resize() {
    var r = rootEl.getBoundingClientRect(); cw = Math.max(200, r.width); ch = Math.max(200, r.height); dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    var top, bot, side = touch ? 6 : 12;
    if (touch && !watch) { top = 40 + 23 * Math.min(list.length, 8); bot = 214; }
    else { top = cw > ch * 1.25 ? 16 : 40 + 23 * Math.min(list.length, 8); bot = 74; }
    if (!touch && cw > ch * 1.25) side = 250;   // wide screens: the board sits beside the arena
    scale = Math.min((cw - side * 2) / MW, (ch - top - bot) / MH);
    if (touch && !watch && scale < 0.5) { top = 100; bot = 190; scale = Math.min((cw - side * 2) / MW, (ch - top - bot) / MH); }
    offX = (cw - MW * scale) / 2; offY = top + Math.max(0, (ch - top - bot - MH * scale) / 2);
    rootEl.style.setProperty('--maptop', Math.round(offY) + 'px');
    var k = Math.min(3, scale * dpr); if (map && Math.abs(k - mapK) > 0.05) { mapK = k; mapImg = paintMap(map, k, seed + curN); }
  }
  window.addEventListener('resize', resize);

  // -- input --
  var keys = {}, mouse = { x: 0, y: 0, down: false, has: false }, stick = { id: null, ox: 0, oy: 0, dx: 0, dy: 0 }, aimT = { id: null, ox: 0, oy: 0, dx: 0, dy: 0, at: 0, moved: false };
  function kd(e) { var k = (e.key || '').toLowerCase(); if (k === ' ' || k.indexOf('arrow') === 0) e.preventDefault(); keys[k] = true; if (k === 'shift' || k === ' ') act('boost'); else if (k === 'q') act('shield'); else if (k === 'e') act('bomb'); else if (k === '1' || k === '2' || k === '3') pickCard(+k - 1); }
  function ku(e) { keys[(e.key || '').toLowerCase()] = false; }
  window.addEventListener('keydown', kd); window.addEventListener('keyup', ku);
  function toWorld(px, py) { return { x: (px - offX) / scale, y: (py - offY) / scale }; }
  function pd(e) {
    var r = rootEl.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, btn = e.target.closest && e.target.closest('.wz-b');
    if (e.target.closest && e.target.closest('.wz-card')) return;
    if (e.pointerType === 'mouse') { if (btn) { act(btn.getAttribute('data-k')); e.preventDefault(); return; } mouse.x = px; mouse.y = py; mouse.has = true; if (e.button === 2) act('bomb'); else if (e.button === 0) mouse.down = true; return; }
    e.preventDefault();
    if (btn) { var k = btn.getAttribute('data-k'); if (k === 'fire') { aimT.id = e.pointerId; aimT.ox = px; aimT.oy = py; aimT.dx = aimT.dy = 0; aimT.at = Date.now(); aimT.moved = false; } else act(k); return; }
    if (px < cw * 0.55 && stick.id === null) { stick.id = e.pointerId; stick.ox = px; stick.oy = py; stick.dx = stick.dy = 0; elStick.style.left = (px - 62) + 'px'; elStick.style.top = (py - 62) + 'px'; elStick.style.bottom = 'auto'; }
  }
  function pm(e) {
    var r = rootEl.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (e.pointerType === 'mouse') { mouse.x = px; mouse.y = py; mouse.has = true; return; }
    if (e.pointerId === stick.id) { var dx = px - stick.ox, dy = py - stick.oy, d = hyp(dx, dy), m = 46; if (d > m) { dx *= m / d; dy *= m / d; } stick.dx = dx / m; stick.dy = dy / m; elKnob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; }
    if (e.pointerId === aimT.id) { aimT.dx = px - aimT.ox; aimT.dy = py - aimT.oy; if (hyp(aimT.dx, aimT.dy) > 14) aimT.moved = true; }
  }
  function pu(e) {
    if (e.pointerType === 'mouse') { if (e.button === 0) mouse.down = false; return; }
    if (e.pointerId === stick.id) { stick.id = null; stick.dx = stick.dy = 0; elKnob.style.transform = ''; elStick.style.left = elStick.style.top = elStick.style.bottom = ''; }
    if (e.pointerId === aimT.id) { if (!aimT.moved && Date.now() - aimT.at < 350) autoFire(); aimT.id = null; }
  }
  rootEl.addEventListener('pointerdown', pd); window.addEventListener('pointermove', pm); window.addEventListener('pointerup', pu); window.addEventListener('pointercancel', pu);
  rootEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  function now() { return clock(); }
  function fighting() { return curN >= 0 && phase(curN, now()) === 'fight' && !sessionOver; }
  function ft() { return fightT(curN, now()); }
  function nearestEnemy(w, maxD, needLos) {
    var best = null, bd = maxD;
    list.forEach(function (o2) { if (o2 === w || !o2.alive || o2.left) return; var d = hyp(o2.rx - w.x, o2.ry - w.y); if (d < bd && (!needLos || los(w.x, w.y - 6, o2.rx, o2.ry - 6))) { bd = d; best = o2; } });
    return best;
  }
  function autoFire() { if (!me || !me.alive) return; var e = nearestEnemy(me, 700, true) || nearestEnemy(me, 700, false); if (e) me.a = Math.atan2(e.ry - me.y, e.rx - me.x); fire(me, me.a); }
  function act(k) {
    if (!me || !me.alive || !fighting()) return;
    var t = ft(), P = me.P;
    if (k === 'boost' && t >= me.cdDash) { var mx = me.mvx || Math.cos(me.a), my = me.mvy || Math.sin(me.a), d = hyp(mx, my) || 1; me.dx = mx / d; me.dy = my / d; me.dashUntil = t + (P.leap ? 0.42 + 0.08 * P.leap : DASH.dur); me.leap = !!P.leap; me.cdDash = t + dashCd(P); burst(me.x, me.y, P.leap ? '#fff' : '#cfc2ff', 10); sendPose(true); }
    else if (k === 'shield' && t >= me.cdShield) { me.shieldUntil = t + SHIELD.dur; me.cdShield = t + SHIELD.cd; sendPose(true); }
    else if (k === 'bomb' && t >= me.cdBomb) {
      var tx, ty;
      if (!touch && mouse.has) { var wp = toWorld(mouse.x, mouse.y); tx = wp.x; ty = wp.y; }
      else { var e = nearestEnemy(me, BOMB.maxD + 60, false); if (e) { tx = e.rx; ty = e.ry; } else { tx = me.x + Math.cos(me.a) * 180; ty = me.y + Math.sin(me.a) * 180; } }
      throwBomb(me, Math.atan2(ty - me.y, tx - me.x), clamp(hyp(tx - me.x, ty - me.y), BOMB.minD, BOMB.maxD));
    }
  }

  function wallAtP(x, y) { return map.wall(Math.floor(x / T), Math.floor(y / T)); }
  function los(x1, y1, x2, y2) { var d = hyp(x2 - x1, y2 - y1), n = Math.ceil(d / 10); for (var i = 1; i < n; i++) if (wallAtP(x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n + 6)) return false; return true; }
  function collide(w) {
    for (var it = 0; it < 3; it++) {
      var hit = false;
      for (var ty = Math.floor((w.y - R) / T); ty <= Math.floor((w.y + R) / T); ty++) for (var tx = Math.floor((w.x - R) / T); tx <= Math.floor((w.x + R) / T); tx++) {
        if (!map.wall(tx, ty)) continue;
        var nx = clamp(w.x, tx * T, tx * T + T), ny = clamp(w.y, ty * T, ty * T + T), dx = w.x - nx, dy = w.y - ny, d2 = dx * dx + dy * dy;
        if (d2 >= R * R) continue; hit = true;
        if (d2 > 1e-6) { var d = Math.sqrt(d2), p = R - d; w.x += dx / d * p; w.y += dy / d * p; }
        else { var cx = tx * T + T / 2, cy = ty * T + T / 2; if (Math.abs(w.x - cx) > Math.abs(w.y - cy)) w.x = w.x < cx ? tx * T - R : tx * T + T + R; else w.y = w.y < cy ? ty * T - R : ty * T + T + R; }
      }
      if (!hit) break;
    }
    w.x = clamp(w.x, T + R, MW - T - R); w.y = clamp(w.y, T + R, MH - T - R);
  }

  // -- spells (a shot's look and flight come from the shooter's powers, which every device knows) --
  function fire(w, a) {
    if (!w.alive || !fighting() || w.air) return; var t = ft(); if (t < w.cdBolt) return;
    w.cdBolt = t + BOLT.cd; w.a = a;
    var x = w.x + Math.cos(a) * 18, y = w.y - 6 + Math.sin(a) * 18;
    spawnShot(w, 0, x, y, a, 0, 0);
    if (w === me && net) net.shot({ k: ++w.sseq, x: x, y: y, a: a, t: 0 });
  }
  function throwBomb(w, a, d) {
    if (!w.alive || !fighting() || w.air) return; var t = ft(); if (t < w.cdBomb) return;
    w.cdBomb = t + bombCd(w.P);
    spawnShot(w, 1, w.x, w.y - 6, a, d, 0);
    if (w === me && net) net.shot({ k: ++w.sseq, x: w.x, y: w.y - 6, a: a, t: 1, d: d });
  }
  function bombCd(P) { return BOMB.cd * (P.meteor ? 0.5 : 1) * (P.quake ? 0.75 : 1) * (P.hole ? 0.6 : 1); }
  function dashCd(P) { return P.leap ? 2.6 : DASH.cd; }
  function boltCol(P, col) { return P.fire ? '#FF7A2B' : P.frost ? '#8FE3FF' : P.poison ? '#7CFF5A' : P.chain ? '#FFE45C' : col; }
  function spawnShot(w, kind, x, y, a, d, age) {
    var P = w.P, col = COLORS[w.idx % COLORS.length];
    if (kind === 1) {
      var s1 = { kind: 1, owner: w.uid, P: P, col: col, x: x, y: y, sx: x, sy: y, a: a, d: d, age: 0, fly: BOMB.fly * (P.meteor ? 0.8 : 1), rad: BOMB.rad * (1 + 0.7 * P.meteor + 0.15 * P.quake), dmg: BOMB.dmg * (1 + 0.8 * P.meteor + 0.25 * P.quake + 0.5 * P.hole), done: false };
      shots.push(s1); if (age > 0) stepShot(s1, Math.min(age, 0.3)); return;
    }
    var n = 1 + 4 * P.barrage, spread = 0.13;
    for (var i = 0; i < n; i++) {
      var aa = a + (i - (n - 1) / 2) * spread;
      var s = { kind: 0, owner: w.uid, P: P, col: boltCol(P, col), x: x, y: y, vx: Math.cos(aa) * BOLT.speed, vy: Math.sin(aa) * BOLT.speed, age: 0, done: false, trail: [], r: BOLT.r, dmg: BOLT.dmg * (P.homing ? 1.25 : 1), bounce: 2 * P.bounce, homing: P.homing, life: BOLT.life * (P.bounce ? 1.6 : 1) };
      shots.push(s); if (age > 0) stepShot(s, Math.min(age, 0.3));
    }
  }
  // a bolt is over: fire puddle, split shards
  function boltEnd(s, hitWall) {
    var P = s.P;
    if (P.fire && !s.child) zones.push({ kind: 'fire', x: s.x, y: s.y, r: 16 + 5 * P.fire, t0: ft(), life: 1.4 + 0.5 * P.fire, dps: 8 + 4 * P.fire, owner: s.owner });
    if (P.split && !s.child) {
      var base = Math.atan2(s.vy, s.vx) + (hitWall ? Math.PI : 0), m = 1 + 2 * P.split + (P.split ? 1 : 0);
      for (var i = 0; i < m; i++) { var aa = base + (i - (m - 1) / 2) * 0.5, px = s.x - s.vx * 0.012, py = s.y - s.vy * 0.012;
        shots.push({ kind: 0, child: true, owner: s.owner, P: P, col: '#D98CFF', x: px, y: py, vx: Math.cos(aa) * BOLT.speed * 0.8, vy: Math.sin(aa) * BOLT.speed * 0.8, age: 0, done: false, trail: [], r: 3.2, dmg: 11, bounce: 0, homing: 0, life: 0.34 }); }
    }
  }
  function onHit(s, w) {   // every device: a bolt hit wizard w (damage only where w is local)
    var P = s.P;
    if (w.local) hurt(w, s.dmg, s.owner, s);
    if (P.chain && !s.child) {
      var from = w, done = [w.uid, s.owner];
      for (var j = 0; j < P.chain + 1; j++) {
        var nx = null, bd = 175; list.forEach(function (o2) { if (done.indexOf(o2.uid) >= 0 || !o2.alive || o2.left) return; var d = hyp(o2.rx - from.rx, o2.ry - from.ry); if (d < bd) { bd = d; nx = o2; } });
        if (!nx) break; done.push(nx.uid);
        fx.push({ bolt: true, x: from.rx, y: from.ry - 8, x2: nx.rx, y2: nx.ry - 8, t: 0, life: 0.25, col: '#FFE45C' });
        if (nx.local) hurt(nx, 14, s.owner, null);
        from = nx;
      }
    }
  }
  function stepShot(s, dt) {
    if (s.done) return;
    if (s.kind === 1) { s.age += dt; var k = Math.min(1, s.age / s.fly); s.x = s.sx + Math.cos(s.a) * s.d * k; s.y = s.sy + Math.sin(s.a) * s.d * k; s.h = Math.sin(k * Math.PI) * (36 + s.d * 0.16) * (s.P.meteor ? 2.2 : 1); if (k >= 1) { s.done = true; land(s); } return; }
    var n = Math.max(1, Math.ceil(BOLT.speed * dt / 8));
    for (var i = 0; i < n && !s.done; i++) {
      var h = dt / n;
      if (s.homing) { var e = null, bd = 400; list.forEach(function (o2) { if (o2.uid === s.owner || !o2.alive || o2.left || o2.air) return; var d = hyp(o2.rx - s.x, o2.ry - 6 - s.y); if (d < bd) { bd = d; e = o2; } });
        if (e) { var want = Math.atan2(e.ry - 6 - s.y, e.rx - s.x), sp = hyp(s.vx, s.vy), cur = Math.atan2(s.vy, s.vx), da = want - cur; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; cur += clamp(da, -5 * s.homing * h, 5 * s.homing * h); s.vx = Math.cos(cur) * sp; s.vy = Math.sin(cur) * sp; } }
      var nx = s.x + s.vx * h, ny = s.y + s.vy * h; s.age += h;
      if (s.age > s.life) { s.done = true; poof(s.x, s.y, s.col, 5); boltEnd(s, false); break; }
      if (wallAtP(nx, ny + 6)) {
        if (s.bounce > 0) { s.bounce--; var bx = wallAtP(nx, s.y + 6), by = wallAtP(s.x, ny + 6); if (bx) s.vx = -s.vx; if (by) s.vy = -s.vy; if (!bx && !by) { s.vx = -s.vx; s.vy = -s.vy; } poof(s.x, s.y, '#2EE6A6', 4); continue; }
        s.done = true; poof(s.x, s.y, s.col, 9); boltEnd(s, true); break;
      }
      s.x = nx; s.y = ny;
      for (var j = 0; j < list.length; j++) {
        var w = list[j]; if (w.uid === s.owner || !w.alive || w.left || w.air) continue;
        if (hyp(s.x - w.rx, s.y - (w.ry - 6)) < R + s.r) { s.done = true; poof(s.x, s.y, s.col, 12); onHit(s, w); boltEnd(s, false); break; }
      }
    }
    if (s.trail) { s.trail.push(s.x, s.y); if (s.trail.length > 12) s.trail.splice(0, 2); }
  }
  // a bomb landed: black hole first pulls, then everything goes off
  function land(s) {
    if (s.P.hole) { zones.push({ kind: 'hole', x: s.x, y: s.y, r: s.rad * (2.2 + 0.3 * s.P.hole), t0: ft(), life: 1.4 + 0.3 * s.P.hole, pull: 230 + 50 * s.P.hole, owner: s.owner, boom: s }); return; }
    explode(s);
  }
  function explode(s) {
    var P = s.P;
    poof(s.x, s.y, P.meteor ? '#FF5A1F' : '#FF9A3D', P.meteor ? 40 : 26); fx.push({ ring: true, x: s.x, y: s.y, t: 0, life: 0.45, r: s.rad, col: '#FFB35C' }); shake = Math.max(shake, P.meteor ? 9 : 5);
    list.forEach(function (w) { if (!w.local || !w.alive || w.air || w.uid === s.owner) return; var d = hyp(w.x - s.x, w.y - s.y); if (d < s.rad + R) hurt(w, s.dmg * (1 - 0.45 * clamp(d / s.rad, 0, 1)), s.owner, null); });
    if (P.meteor) zones.push({ kind: 'fire', x: s.x, y: s.y, r: s.rad * 0.9, t0: ft(), life: 3.2 + 0.8 * P.meteor, dps: 18 + 5 * P.meteor, owner: s.owner, big: true });
    if (P.quake) zones.push({ kind: 'quake', x: s.x, y: s.y, r: s.rad * 1.15, t0: ft(), life: 2.8 + 0.6 * P.quake, dps: 8, slow: Math.min(0.75, 0.5 + 0.1 * P.quake), owner: s.owner, seed: Math.random() * 1000 });
  }
  function hurt(w, dmg, by, s) {
    if (!w.alive || !fighting() || w.air) return; var t = ft();
    if (t < w.shieldUntil || t < w.protUntil) { burst(w.x, w.y - 6, '#9EE8FF', 6); return; }
    w.hp -= dmg; if (by !== 'storm') { w.lastBy = by; w.lastAt = t; }
    if (s && s.P.frost) { w.slowUntil = t + 1 + 0.4 * s.P.frost; w.slowK = Math.max(w.slowK || 0, Math.min(0.6, 0.3 + 0.1 * s.P.frost)); }
    if (s && s.P.poison) { w.poisonUntil = t + 2.5 + 0.5 * s.P.poison; w.poisonDps = 3 + 2 * s.P.poison; w.poisonBy = by; }
    w.flash = 0.12;
    if (w === me) { shake = Math.max(shake, 4); try { if (navigator.vibrate && touch && navigator.userActivation && navigator.userActivation.hasBeenActive) navigator.vibrate(18); } catch (e) {} }
    if (w.hp <= 0) die(w, by === 'storm' ? (t - w.lastAt < 6 ? w.lastBy : '') : by);
    else if (w === me) sendPose(true);
  }
  // ground effects (fire, quake, black hole) hurt and push only local wizards
  function stepZones(dt) {
    if (!fighting()) return; var t = ft();
    zones = zones.filter(function (z) {
      var age = t - z.t0;
      if (age > z.life) { if (z.boom) explode(z.boom); return false; }
      list.forEach(function (w) {
        if (!w.local || !w.alive || w.air || w.uid === z.owner) return;
        var d = hyp(w.x - z.x, w.y - z.y); if (d > z.r + R * 0.5) return;
        if (z.kind === 'hole') { var k = z.pull * dt * (0.4 + 0.6 * (1 - d / z.r)); if (d > 4) { w.x -= (w.x - z.x) / d * k; w.y -= (w.y - z.y) / d * k; } return; }
        if (z.slow) { w.slowUntil = Math.max(w.slowUntil || 0, t + 0.15); w.slowK = Math.max(w.slowK || 0, z.slow); }
        w.dotAcc = (w.dotAcc || 0) + z.dps * dt; w.dotBy = z.owner;
      });
      return true;
    });
    list.forEach(function (w) {
      if (!w.local || !w.alive) return;
      if (t < (w.poisonUntil || 0)) { w.dotAcc = (w.dotAcc || 0) + w.poisonDps * dt; w.dotBy = w.poisonBy; if (Math.random() < 0.15) fx.push({ x: w.x + (Math.random() - 0.5) * 16, y: w.y - 10, vx: 0, vy: -30, t: 0, life: 0.5, col: '#7CFF5A', s: 2 }); }
      if ((w.dotAcc || 0) >= 3) { var d = w.dotAcc; w.dotAcc = 0; hurt(w, d, w.dotBy, null); }
    });
  }
  function die(w, by) {
    w.hp = 0; w.alive = false; burst(w.x, w.y - 6, COLORS[w.idx % COLORS.length], 30); poof(w.x, w.y - 6, '#fff', 12);
    if (w === me && net) { sendPose(true); net.death(curN, by); }
    else onDeath(w.uid, curN, by);
  }
  function onDeath(victim, n, by) {
    var v = W[victim]; if (!v) return;
    deaths[n] = deaths[n] || {}; if (victim in deaths[n]) return; deaths[n][victim] = by;
    v.deaths++; if (by && by !== victim && W[by]) W[by].kills++;
    if (n === curN) { v.alive = false; if (!v.local) burst(v.rx, v.ry - 6, COLORS[v.idx % COLORS.length], 24); addFeed(by && W[by] ? W[by] : null, v); }
    renderBoard();
  }
  function addFeed(k, v) {
    var d = document.createElement('div');
    function nm(w) { return '<b style="color:' + shade(COLORS[w.idx % COLORS.length], 0.35) + '">' + esc(w === me ? S.you : w.name) + '</b>'; }
    d.innerHTML = k ? nm(k) + '<em>\u2726</em>' + nm(v) : nm(v) + '<em>\u2601</em>' + esc(S.storm);
    elFeed.appendChild(d); while (elFeed.children.length > 4) elFeed.removeChild(elFeed.firstChild);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 4100);
  }
  function onEnd(n, w, at) {
    if (rounds[n]) return; rounds[n] = { w: w, at: at };
    if (W[w]) W[w].wins++;
    if (n === curN) {
      var who = W[w];
      ann(!who ? S.draw : who === me ? S.youRound : S.roundWin.replace('{name}', who.name), true, ROUND_GAP_MS - 400);
      if (who) burst(who.rx, who.ry - 10, '#FFD45C', 40);
    }
    renderBoard();
  }

  // -- picking a power --
  var pickShown = -1, cardEls = [];
  function showPick(n) {
    if (!me || watch) return;
    pickShown = n; var off = offers(seed, me.uid, n);
    elPick.querySelector('h3').textContent = S.round.replace('{n}', n + 1) + ' \u00b7 ' + S.pick;
    var wrap = elPick.querySelector('.wz-cards'); wrap.innerHTML = ''; cardEls = [];
    off.forEach(function (pi, i) {
      var p = POWERS[pi], el = document.createElement('button'); el.type = 'button'; el.className = 'wz-card'; el.style.setProperty('--rc', RARITY_COL[p.r]);
      el.innerHTML = '<em>' + esc(S['rarity' + p.r]) + '</em><canvas width="200" height="200"></canvas><b dir="auto">' + esc(S['p_' + p.id]) + '</b><span dir="auto">' + esc(S['d_' + p.id]) + '</span>';
      el.addEventListener('click', function () { pickCard(i); });
      var cc = el.querySelector('canvas').getContext('2d'); cc.scale(2.5, 2.5); var Pp = emptyP(); Pp[p.id] = 1; var demo = { rx: 40, ry: 58, ra: 0.3, idx: me.idx, moving: true, hp: 1, maxHp: 1, name: '', shield: false, prot: false };
      el._draw = function (tt) { cc.clearRect(0, 0, 80, 80); drawWizard(cc, demo, tt, false, Pp); };
      wrap.appendChild(el); cardEls.push({ el: el, pi: pi });
    });
    if (me.picks[n] !== undefined) markPicked(me.picks[n]);
  }
  function pickCard(i) {
    if (!me || pickShown !== curN || me.picks[curN] !== undefined || !cardEls[i]) return;
    if (curN < 0 || phase(curN, now()) !== 'pick') return;
    var pi = cardEls[i].pi; me.picks[curN] = pi; markPicked(pi); me.P = powersOf(me, curN); applyHp(me);
    if (net) net.pick(curN, pi);
  }
  function markPicked(pi) { cardEls.forEach(function (c) { c.el.classList.toggle('sel', c.pi === pi); c.el.classList.toggle('dim', c.pi !== pi); }); }
  function applyHp(w) { }
  function onPick(uid, n, pi) { var w = W[uid]; if (!w || w.picks[n] !== undefined) return; w.picks[n] = pi; if (n === curN) { w.P = powersOf(w, n); applyHp(w); if (w === me && pickShown === n) markPicked(pi); } }
  function renderMine() {
    if (!me) return; var h = '';
    POWERS.forEach(function (p) { if (me.P[p.id]) h += '<span style="color:' + RARITY_COL[p.r] + '">' + esc(S['p_' + p.id]) + (me.P[p.id] > 1 ? ' x' + me.P[p.id] : '') + '</span>'; });
    if (elMine._h !== h) { elMine._h = h; elMine.innerHTML = h; }
  }

  // -- network in --
  if (net) {
    net.on('pose', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local || !v) return;
      w.buf.push({ t: typeof v.at === 'number' ? v.at : now(), x: v.x, y: v.y, a: v.a }); if (w.buf.length > 12) w.buf.shift();
      w.poseAt = Date.now(); w.hp = v.hp; w.shield = !!(v.f & 2); w.prot = !!(v.f & 4); w.air = !!(v.f & 8);
    });
    net.on('shot', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local || !fighting() || !w.alive) return;
      var age = Math.max(0, (now() - (typeof v.at === 'number' ? v.at : now())) / 1000); if (age > 1) return;
      spawnShot(w, v.t === 1 ? 1 : 0, v.x, v.y, v.a, v.d || 0, age);
    });
    net.on('death', function (e) { onDeath(e.uid, e.n, e.by); });
    net.on('pick', function (e) { onPick(e.uid, e.n, e.p); });
    net.on('end', function (e) { onEnd(e.n, e.w, typeof e.at === 'number' ? e.at : now()); });
    net.on('leave', function (e) { var w = W[e.uid]; if (w) { w.left = true; w.alive = false; renderBoard(); } });
  }
  var lastPose = 0;
  function sendPose(force) {
    if (!net || !me) return; var n = Date.now(), gap = fighting() ? 100 : 1000; if (!force && n - lastPose < gap) return; lastPose = n;
    var t = fighting() ? ft() : -99; net.pose({ x: me.x, y: me.y, a: me.a, hp: Math.min(me.hp, 400), f: (me.alive ? 1 : 0) | (t < me.shieldUntil ? 2 : 0) | (t < me.protUntil ? 4 : 0) | (me.air ? 8 : 0) });
  }
  // the round is over when at most one wizard is still standing (a player whose device went silent does not count)
  function checkEnd() {
    if (!fighting() || rounds[curN] || ft() < 0.6) return;
    var standing = list.filter(function (w) { return w.alive && !w.left && (w.local || Date.now() - w.poseAt < STALE_MS); });
    if (standing.length > 1) return;
    var w = standing.length ? standing[0].uid : '';
    if (net) net.end(curN, w); else onEnd(curN, w, now());
  }
  function checkSession() {
    if (sessionOver || Date.now() - startedAt < 1500) return;
    if (list.filter(function (w) { return !w.left; }).length <= 1) finishSession();
  }

  // -- bots (practice only) --
  function botThink(w, dt) {
    var ai = w.ai || (w.ai = { next: 0, path: null, pi: 0, tgt: null, strafe: 1, fireAt: 0 }), t = ft();
    var c = { x: MW / 2, y: MH / 2 }, outside = hyp(w.x - c.x, w.y - c.y) > stormR(t) - 30;
    if (t > ai.next || ai.next - t > 5) { ai.next = t + 0.4 + Math.random() * 0.3; ai.tgt = nearestEnemy(w, 2000, false); ai.strafe = Math.random() < 0.5 ? 1 : -1; var goal = outside || !ai.tgt ? c : { x: ai.tgt.rx, y: ai.tgt.ry }; ai.path = path(w.x, w.y, goal.x, goal.y); ai.pi = 0; }
    if (ai.fireAt - t > 5) ai.fireAt = 0;
    var e = ai.tgt, mvx = 0, mvy = 0, seeE = e && e.alive && los(w.x, w.y - 6, e.rx, e.ry - 6);
    if (seeE && !outside) {
      var a = Math.atan2(e.ry - w.y, e.rx - w.x), d = hyp(e.rx - w.x, e.ry - w.y); w.a = a + (Math.random() - 0.5) * 0.3;
      mvx = Math.cos(a + Math.PI / 2) * ai.strafe + (d > 220 ? Math.cos(a) : d < 110 ? -Math.cos(a) : 0); mvy = Math.sin(a + Math.PI / 2) * ai.strafe + (d > 220 ? Math.sin(a) : d < 110 ? -Math.sin(a) : 0);
      if (t > ai.fireAt) { fire(w, w.a); ai.fireAt = t + 0.4 + Math.random() * 0.45; }
      if (d < 240 && t >= w.cdBomb && Math.random() < 0.04) throwBomb(w, a, d);
      if (w.P.leap && t >= w.cdDash && d < 120 && Math.random() < 0.02) { w.dx = Math.cos(a + 1.6); w.dy = Math.sin(a + 1.6); w.leap = true; w.dashUntil = t + 0.45; w.cdDash = t + dashCd(w.P); }
      if (w.hp < 40 && t >= w.cdShield && Math.random() < 0.03) { w.shieldUntil = t + SHIELD.dur; w.cdShield = t + SHIELD.cd; }
    } else if (ai.path && ai.pi < ai.path.length) { var p = ai.path[ai.pi], px = p[0] * T + T / 2, py = p[1] * T + T / 2; if (hyp(px - w.x, py - w.y) < 10) ai.pi++; mvx = px - w.x; mvy = py - w.y; w.a = Math.atan2(mvy, mvx); }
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

  // -- fx + HUD --
  var shake = 0;
  function burst(x, y, col, n) { for (var i = 0; i < n; i++) { var a = Math.random() * 7, v = 60 + Math.random() * 160; fx.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, life: 0.3 + Math.random() * 0.35, col: col, s: 2 + Math.random() * 2.2 }); } }
  function poof(x, y, col, n) { burst(x, y, col, n); fx.push({ ring: true, x: x, y: y, t: 0, life: 0.22, r: 14, col: col }); }
  var boardKey = '';
  function renderBoard() {
    var rows = list.slice().sort(function (a, b) { return (b.wins - a.wins) || (b.kills - a.kills) || (a.idx - b.idx); });
    var h = rows.map(function (w, i) {
      return '<li class="' + (w === me ? 'me ' : '') + (w.left ? 'left ' : '') + (!w.alive ? 'dead' : '') + '"><i style="background:' + COLORS[w.idx % COLORS.length] + '">' + (i + 1) + '</i><span dir="auto">' + esc(w === me ? S.you : w.name) + '</span><small>\u2726' + w.kills + '</small><b>' + ICON.trophy + w.wins + '</b></li>';
    }).join('');
    if (h !== boardKey) { boardKey = h; elBoard.innerHTML = h; }
  }
  var annKey = '', annT = 0;
  function ann(txt, sub, ms) { if (annKey === txt) return; annKey = txt; elAnn.textContent = txt; elAnn.className = 'wz-ann show' + (sub ? ' sub' : ''); clearTimeout(annT); annT = setTimeout(function () { elAnn.className = 'wz-ann'; annKey = ''; }, ms || 900); }
  var hintShown = false;
  function hud() {
    var nw = now(), ph = phase(curN, nw), A = roundStart(curN);
    elRoundS.textContent = S.round.replace('{n}', curN + 1);
    var tt = '';
    if (ph === 'pick') tt = String(Math.max(0, Math.ceil((A + PICK_MS - nw) / 1000)));
    else if (ph === 'fight') { var tl = Math.floor(ft()); tt = Math.floor(tl / 60) + ':' + ('0' + tl % 60).slice(-2); }
    if (elRoundB.textContent !== tt) elRoundB.textContent = tt;
    var stormOn = ph === 'fight' && ft() > STORM.start - 3; elStorm.textContent = S.stormClosing; elStorm.className = 'wz-storm' + (stormOn ? ' show' : '');
    if (ph === 'count') ann(String(Math.ceil((A + PICK_MS + COUNT_MS - nw) / 1000)), false, 700);
    else if (ph === 'fight' && ft() < 0.8) ann(S.go, false, 800);
    var showP = ph === 'pick' && me && !watch && !sessionOver;
    elPick.classList.toggle('show', !!showP);
    if (showP) { elPick.querySelector('.tm').textContent = me.picks[curN] !== undefined ? S.picked : String(Math.max(0, Math.ceil((A + PICK_MS - nw) / 1000))); var tnow = nw / 1000; cardEls.forEach(function (c) { c.el._draw(tnow); }); }
    if (me && !watch && ph === 'pick' && me.picks[curN] === undefined && A + PICK_MS - nw < 300 && cardEls.length) pickCard(Math.floor(Math.random() * cardEls.length));   // time is up: a random one
    if (!hintShown && ph === 'count' && me && !watch) { hintShown = true; elHint.textContent = touch ? S.hintTouch : S.hintKeys; elHint.classList.add('show'); setTimeout(function () { elHint.classList.remove('show'); }, 6000); }
    if (me) {
      var k = clamp(me.hp / me.maxHp, 0, 1); elHp.style.width = (k * 100) + '%'; elHp.className = k < 0.35 ? 'low' : ''; elHpT.textContent = Math.ceil(Math.max(0, me.hp)) + ' / ' + me.maxHp;
      elOut.textContent = S.out; elOut.className = 'wz-out' + (!me.alive && ph === 'fight' && !sessionOver ? ' show' : '');
      var t = ph === 'fight' ? ft() : 0, P = me.P;
      [['boost', me.cdDash, dashCd(P)], ['shield', me.cdShield, SHIELD.cd], ['bomb', me.cdBomb, bombCd(P)]].forEach(function (b) {
        var el = rootEl.querySelector('.wz-' + b[0]), p = t < b[1] ? clamp((b[1] - t) / b[2], 0, 1) : 0; el.firstChild.style.setProperty('--p', (p * 100).toFixed(1) + '%'); el.classList.toggle('off', p > 0);
      });
      renderMine();
    }
  }

  // -- the loop --
  var last = performance.now(), raf = 0, lastHud = 0;
  function frame(nowP) {
    if (stopped) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(0.05, (nowP - last) / 1000); last = nowP;
    var nw = now(), n = Math.max(0, roundOf(nw));
    if (n !== curN) enterRound(n);
    var ph = phase(curN, nw), live = ph === 'fight' && !sessionOver;
    list.forEach(function (w) {
      if (!w.local || !w.alive || w.left) return;
      var mv = [0, 0];
      if (w === me) {
        var kx = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0), ky = (keys.s || keys.arrowdown ? 1 : 0) - (keys.w || keys.arrowup ? 1 : 0);
        mv = [kx + stick.dx, ky + stick.dy]; var m = hyp(mv[0], mv[1]); if (m > 1) { mv[0] /= m; mv[1] /= m; }
        w.mvx = mv[0]; w.mvy = mv[1];
        if (!touch && mouse.has) { var wp = toWorld(mouse.x, mouse.y); w.a = Math.atan2(wp.y - (w.y - 6), wp.x - w.x); }
        else if (aimT.id !== null && aimT.moved) w.a = Math.atan2(aimT.dy, aimT.dx);
        else if (m > 0.2 && aimT.id === null) w.a = Math.atan2(mv[1], mv[0]);
        if (live && (mouse.down || keys.f || (aimT.id !== null && aimT.moved))) fire(w, w.a);
      } else if (w.bot && live) mv = botThink(w, dt);
      if (!live) mv = [0, 0];
      var t = live ? ft() : -99, sp = SPEED * (t < (w.slowUntil || -99) ? 1 - w.slowK : 1); if (t >= (w.slowUntil || -99)) w.slowK = 0;
      var wasAir = w.air; w.air = t < w.dashUntil && w.leap;
      if (t < w.dashUntil) { var dm = w.leap ? 2.5 : DASH.mult; w.x += w.dx * SPEED * dm * dt; w.y += w.dy * SPEED * dm * dt; if (Math.random() < 0.6) fx.push({ x: w.x, y: w.y - 4, vx: 0, vy: 0, t: 0, life: 0.25, col: COLORS[w.idx % COLORS.length], s: 9, ghost: true }); }
      else { w.x += mv[0] * sp * dt; w.y += mv[1] * sp * dt; }
      if (w.air) { w.x = clamp(w.x, T + R, MW - T - R); w.y = clamp(w.y, T + R, MH - T - R); } else collide(w);
      if (wasAir && !w.air) { poof(w.x, w.y + 8, '#E8E0FF', 10); shake = Math.max(shake, w === me ? 3 : 0); }
      w.moving = hyp(mv[0], mv[1]) > 0.1; w.rx = w.x; w.ry = w.y; w.ra = w.a; w.shield = t < w.shieldUntil; w.prot = t < w.protUntil;
      if (live && hyp(w.x - MW / 2, w.y - MH / 2) > stormR(t)) { w.stormAcc = (w.stormAcc || 0) + (t > STORM.end ? STORM.dps2 : STORM.dps) * dt; if (w.stormAcc >= 2) { var d = w.stormAcc; w.stormAcc = 0; hurt(w, d, 'storm'); } }
    });
    if (me) sendPose(false);
    var rt = nw - 110;
    list.forEach(function (w) {
      if (w.local) return;
      if (ph !== 'fight' || !w.buf.length) { var sp2 = map.spawns[(w.idx + curN) % map.spawns.length]; if (ph !== 'fight' && ph !== 'over') { w.rx = sp2.x; w.ry = sp2.y; w.ra = Math.atan2(MH / 2 - sp2.y, MW / 2 - sp2.x); } return; }
      var b2 = w.buf, i = b2.length - 1; while (i > 0 && b2[i - 1].t > rt) i--;
      var p1 = b2[i], p0 = i > 0 ? b2[i - 1] : p1, k = p1.t > p0.t ? clamp((rt - p0.t) / (p1.t - p0.t), 0, 1) : 1;
      if (rt >= p1.t) { p0 = p1; k = 1; }
      var nx = p0.x + (p1.x - p0.x) * k, ny = p0.y + (p1.y - p0.y) * k;
      w.moving = hyp(nx - w.rx, ny - w.ry) > 0.3; w.rx = nx; w.ry = ny;
      var da = p1.a - p0.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; w.ra = p0.a + da * k;
    });
    shots.forEach(function (s) { stepShot(s, dt); }); shots = shots.filter(function (s) { return !s.done; });
    fx.forEach(function (f) { f.t += dt; if (!f.ring && !f.bolt) { f.x += f.vx * dt; f.y += f.vy * dt; f.vx *= 0.9; f.vy *= 0.9; } }); fx = fx.filter(function (f) { return f.t < f.life; });
    list.forEach(function (w) { if (w.flash > 0) w.flash -= dt; });
    stepZones(dt);
    checkEnd(); checkSession();
    draw(ph, nowP / 1000);
    if (nowP - lastHud > 90) { lastHud = nowP; hud(); renderBoard(); }
  }
  function draw(ph, tnow) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#15111f'; ctx.fillRect(0, 0, cv.width, cv.height);
    var sx = 0, sy = 0; if (shake > 0) { sx = (Math.random() - 0.5) * shake; sy = (Math.random() - 0.5) * shake; shake *= 0.86; if (shake < 0.3) shake = 0; }
    var k = scale * dpr; ctx.setTransform(k, 0, 0, k, (offX + sx) * dpr, (offY + sy) * dpr);
    if (mapImg) ctx.drawImage(mapImg, 0, 0, MW, MH);
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    map.torches.forEach(function (tc, i) {
      var f = 0.8 + 0.2 * Math.sin(tnow * 11 + i * 3.1) * Math.sin(tnow * 7.3 + i), g = ctx.createRadialGradient(tc.x, tc.y, 0, tc.x, tc.y, 60 * f);
      g.addColorStop(0, 'rgba(255,160,60,.4)'); g.addColorStop(1, 'rgba(255,120,40,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(tc.x, tc.y, 60 * f, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,210,120,.95)'; ctx.beginPath(); ctx.ellipse(tc.x, tc.y - 4, 3.2 * f, 6 * f, 0, 0, 7); ctx.fill();
    });
    ctx.restore();
    list.forEach(function (w) { if (w.alive || w.left || ph !== 'fight' && ph !== 'over') return; var x = w.rx, y = w.ry; ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(x, y + 10, 12, 4, 0, 0, 7); ctx.fill(); ctx.fillStyle = '#6d6788'; ctx.beginPath(); ctx.moveTo(x - 9, y + 10); ctx.lineTo(x - 9, y - 6); ctx.arc(x, y - 6, 9, Math.PI, 0); ctx.lineTo(x + 9, y + 10); ctx.closePath(); ctx.fill(); ctx.fillStyle = COLORS[w.idx % COLORS.length]; ctx.fillRect(x - 1.5, y - 10, 3, 12); ctx.fillRect(x - 5, y - 6, 10, 3); });
    zones.forEach(function (z) {
      var t = fighting() ? ft() : z.t0, age = t - z.t0, k = clamp(1 - age / z.life, 0, 1), fadeIn = clamp(age / 0.15, 0, 1);
      ctx.save(); ctx.globalAlpha = Math.min(1, k * 3) * fadeIn;
      if (z.kind === 'fire') {
        var g = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, z.r); g.addColorStop(0, 'rgba(255,200,80,.55)'); g.addColorStop(0.6, 'rgba(255,90,20,.35)'); g.addColorStop(1, 'rgba(160,20,0,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, 7); ctx.fill();
        var nf = z.big ? 9 : 4; for (var i = 0; i < nf; i++) { var ang = i * 2.4 + z.t0 * 7, rr = (i / nf) * z.r * 0.75, fx0 = z.x + Math.cos(ang) * rr, fy0 = z.y + Math.sin(ang) * rr * 0.6, fh = (6 + 4 * Math.sin(tnow * 12 + i * 1.3)) * (z.big ? 1.4 : 1); ctx.fillStyle = i % 2 ? '#FFB02E' : '#FF5A1F'; ctx.beginPath(); ctx.moveTo(fx0 - 3.5, fy0); ctx.quadraticCurveTo(fx0 + Math.sin(tnow * 9 + i) * 2, fy0 - fh * 2, fx0 + 3.5, fy0); ctx.closePath(); ctx.fill(); }
      } else if (z.kind === 'quake') {
        ctx.fillStyle = 'rgba(90,60,30,.45)'; ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(40,24,10,.85)'; ctx.lineWidth = 2.2; ctx.beginPath(); for (var c2 = 0; c2 < 7; c2++) { var ca = z.seed + c2 * 0.9, cr = z.r * 0.95; ctx.moveTo(z.x, z.y); ctx.lineTo(z.x + Math.cos(ca + 0.2) * cr * 0.5, z.y + Math.sin(ca + 0.2) * cr * 0.5); ctx.lineTo(z.x + Math.cos(ca) * cr, z.y + Math.sin(ca) * cr); } ctx.stroke();
        for (var rk = 0; rk < 6; rk++) { var ra = z.seed * 3 + rk * 1.1, rd = z.r * (0.3 + (rk % 3) * 0.22), rx2 = z.x + Math.cos(ra) * rd, ry2 = z.y + Math.sin(ra) * rd, up = Math.min(1, age * 6) * (5 + rk % 3 * 2); ctx.fillStyle = '#8A6A48'; ctx.strokeStyle = '#3A2614'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(rx2 - 5, ry2 + 2); ctx.lineTo(rx2 - 2, ry2 - up); ctx.lineTo(rx2 + 3, ry2 - up * 0.7); ctx.lineTo(rx2 + 5, ry2 + 2); ctx.closePath(); ctx.fill(); ctx.stroke(); }
      } else if (z.kind === 'hole') {
        var hr = z.r * (0.35 + 0.65 * Math.min(1, age * 3)), g2 = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, hr); g2.addColorStop(0, 'rgba(0,0,0,1)'); g2.addColorStop(0.25, 'rgba(20,0,40,.95)'); g2.addColorStop(0.6, 'rgba(120,50,220,.35)'); g2.addColorStop(1, 'rgba(120,50,220,0)'); ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(z.x, z.y, hr, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(200,150,255,.7)'; ctx.lineWidth = 2; for (var sp = 0; sp < 4; sp++) { ctx.beginPath(); for (var u = 0; u < 1; u += 0.05) { var aa2 = -tnow * 6 + sp * Math.PI / 2 + u * 5, r3 = hr * (1 - u) * 0.9; if (u === 0) ctx.moveTo(z.x + Math.cos(aa2) * r3, z.y + Math.sin(aa2) * r3); else ctx.lineTo(z.x + Math.cos(aa2) * r3, z.y + Math.sin(aa2) * r3); } ctx.stroke(); }
      }
      ctx.restore();
    });
    shots.forEach(function (s) { if (s.kind !== 1) return; var tx = s.sx + Math.cos(s.a) * s.d, ty = s.sy + Math.sin(s.a) * s.d; ctx.strokeStyle = 'rgba(255,140,60,.55)'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.arc(tx, ty + 6, s.rad * 0.9, 0, 7); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(s.x, s.y + 8, 8, 3, 0, 0, 7); ctx.fill(); });
    list.filter(function (w) { return w.alive && !w.left; }).sort(function (a, b) { return a.ry - b.ry; }).forEach(function (w) {
      if (w.air) { ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(w.rx, w.ry + 13, 10, 3.5, 0, 0, 7); ctx.fill(); var oy = w.ry; w.ry -= 18; drawWizard(ctx, w, tnow, w === me, w.P); w.ry = oy; }
      else drawWizard(ctx, w, tnow, w === me, w.P);
      if (w.flash > 0) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = 'rgba(255,80,80,.5)'; ctx.beginPath(); ctx.arc(w.rx, w.ry - 6, 18, 0, 7); ctx.fill(); ctx.restore(); }
      if (ph === 'over' && rounds[curN] && rounds[curN].w === w.uid) { ctx.fillStyle = '#FFD45C'; ctx.beginPath(); star(ctx, w.rx, w.ry - 70, 9); ctx.fill(); }
    });
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    shots.forEach(function (s) {
      if (s.kind === 1) { var y = s.y - (s.h || 0), rr = 14 * (s.rad / BOMB.rad), g = ctx.createRadialGradient(s.x, y, 0, s.x, y, rr); g.addColorStop(0, '#fff6d0'); g.addColorStop(0.35, '#FF9A3D'); g.addColorStop(1, 'rgba(255,80,20,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(s.x, y, rr, 0, 7); ctx.fill(); return; }
      var tr = s.trail; ctx.strokeStyle = s.col; ctx.lineCap = 'round';
      for (var i = 2; i < tr.length; i += 2) { ctx.globalAlpha = i / tr.length * 0.7; ctx.lineWidth = (2 + 5 * i / tr.length) * s.r / BOLT.r; ctx.beginPath(); ctx.moveTo(tr[i - 2], tr[i - 1]); ctx.lineTo(tr[i], tr[i + 1]); ctx.stroke(); }
      ctx.globalAlpha = 1; var rr2 = s.r * 2.4, g2 = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rr2); g2.addColorStop(0, '#ffffff'); g2.addColorStop(0.3, s.col); g2.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(s.x, s.y, rr2, 0, 7); ctx.fill();
    });
    fx.forEach(function (f) {
      var k2 = 1 - f.t / f.life;
      if (f.bolt) { ctx.globalAlpha = k2; ctx.strokeStyle = f.col; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(f.x, f.y); for (var q = 1; q < 6; q++) { var u2 = q / 6; ctx.lineTo(f.x + (f.x2 - f.x) * u2 + (Math.random() - 0.5) * 14, f.y + (f.y2 - f.y) * u2 + (Math.random() - 0.5) * 14); } ctx.lineTo(f.x2, f.y2); ctx.stroke(); }
      else if (f.ring) { ctx.globalAlpha = k2; ctx.strokeStyle = f.col; ctx.lineWidth = 3 * k2 + 1; ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1 - k2 * 0.7), 0, 7); ctx.stroke(); }
      else if (f.ghost) { ctx.globalAlpha = k2 * 0.35; ctx.fillStyle = f.col; ctx.beginPath(); ctx.arc(f.x, f.y, f.s + 4, 0, 7); ctx.fill(); }
      else { ctx.globalAlpha = k2; ctx.fillStyle = f.col; ctx.beginPath(); ctx.arc(f.x, f.y, f.s * k2 + 0.5, 0, 7); ctx.fill(); }
    });
    ctx.restore(); ctx.globalAlpha = 1;
    if (me && me.alive && ph === 'fight' && (!touch || (aimT.id !== null && aimT.moved))) { ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 2; ctx.setLineDash([4, 7]); ctx.beginPath(); ctx.moveTo(me.x + Math.cos(me.a) * 22, me.y - 6 + Math.sin(me.a) * 22); ctx.lineTo(me.x + Math.cos(me.a) * 100, me.y - 6 + Math.sin(me.a) * 100); ctx.stroke(); ctx.restore(); }
    if (ph === 'fight' || ph === 'over') {
      var sr = stormR(ph === 'fight' ? ft() : fightT(curN, rounds[curN] ? rounds[curN].at : now()));
      if (sr < hyp(MW, MH) / 2 + 10) { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, MW, MH); ctx.clip(); ctx.fillStyle = 'rgba(120,30,190,.34)'; ctx.beginPath(); ctx.rect(0, 0, MW, MH); ctx.arc(MW / 2, MH / 2, Math.max(1, sr), 0, 7, true); ctx.fill('evenodd'); ctx.strokeStyle = 'rgba(220,120,255,.85)'; ctx.lineWidth = 3; ctx.setLineDash([14, 8]); ctx.lineDashOffset = -tnow * 40; ctx.beginPath(); ctx.arc(MW / 2, MH / 2, Math.max(1, sr), 0, 7); ctx.stroke(); ctx.restore(); }
    }
    ctx.strokeStyle = 'rgba(160,130,255,.25)'; ctx.lineWidth = 2; ctx.strokeRect(-1, -1, MW + 2, MH + 2);
  }
  function finishSession() {
    if (sessionOver) return; sessionOver = true; shots = [];
    var res = resolveLocal(); endRes = res;
    elEnd.querySelector('h2').textContent = me && res.winners.indexOf(me.uid) >= 0 ? S.youWon : S.results;
    elEnd.querySelector('p').textContent = S.alone;
    elEnd.querySelector('ol').innerHTML = res.ranking.map(function (x) {
      var w = W[x.uid], col = w ? COLORS[w.idx % COLORS.length] : '#888';
      return '<li class="' + (w === me ? 'me ' : '') + (x.left ? 'left' : '') + '"><em>' + x.rank + '</em><i style="background:' + col + '"></i><span dir="auto">' + esc(w === me ? S.you : x.name) + '</span>' + (res.winners.indexOf(x.uid) >= 0 ? '<u>' + esc(S.winner) + '</u>' : '') + '<b>' + x.score + ' ' + esc(S.wins) + '</b><small>\u2726' + x.kills + '</small></li>';
    }).join('');
    elEnd.classList.add('show'); elPick.classList.remove('show'); elOut.className = 'wz-out';
    if (o.onEnd) try { o.onEnd(res); } catch (e) { console.error(e); }
  }
  function resolveLocal() {
    var cfg = { players: {} }, d = { e: {}, d: {}, l: {} };
    list.forEach(function (w) { cfg.players[w.uid] = { i: w.idx, name: w.name }; if (w.left) d.l[w.uid] = { at: 1 }; });
    Object.keys(rounds).forEach(function (n) { d.e[n] = { w: rounds[n].w }; });
    Object.keys(deaths).forEach(function (n) { Object.keys(deaths[n]).forEach(function (u) { (d.d[u] = d.d[u] || {})[n] = { by: deaths[n][u] }; }); });
    return resolve(cfg, d);
  }
  resize();
  raf = requestAnimationFrame(frame);

  return {
    stop: function () {
      if (stopped) return; stopped = true; cancelAnimationFrame(raf);
      if (net && me && !sessionOver) net.leave();
      window.removeEventListener('resize', resize); window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku);
      window.removeEventListener('pointermove', pm); window.removeEventListener('pointerup', pu); window.removeEventListener('pointercancel', pu);
      if (rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    },
    state: function () { return { round: curN, phase: curN >= 0 ? phase(curN, now()) : '', over: sessionOver, result: endRes, wizards: list.map(function (w) { return { uid: w.uid, wins: w.wins, kills: w.kills, hp: Math.round(w.hp), alive: w.alive, P: Object.keys(w.P).filter(function (k) { return w.P[k]; }).join(',') }; }) }; },
    ended: function () { return sessionOver; }
  };
}

var WizGame = { start: start, drawWizard: drawWizard, genMap: genMap, offers: offers, POWERS: POWERS, COLORS: COLORS };
root.WizGame = WizGame; root.WizNet = WizNet;
if (typeof module !== 'undefined' && module.exports) module.exports = { WizGame: WizGame, WizNet: WizNet };
})(typeof window !== 'undefined' ? window : globalThis);
