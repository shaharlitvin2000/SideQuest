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
var MAX_ROUNDS = 10, LEAD_MS = 2500, PICK_MS = 0, COUNT_MS = 3000, ROUND_GAP_MS = 3500, STALE_MS = 6000, VER = 2, MAX_PLAYERS = 8;
var R = 14, SPEED = 175, HPMAX = 100;
var BOLT = { speed: 520, life: 0.85, dmg: 18, cd: 0.5, r: 5 };
var PICKUP = { first: 1, every: 2, life: 7, max: 70, r: 16 };   // about 3 on the floor at a time; each fades after 'life' s   // power orbs on the floor (seconds into the fight)
var LOB = { meteor: 1, quake: 1, hole: 1 };
var BOMB = { cd: 6, fly: 0.65, rad: 62, dmg: 40, maxD: 260, minD: 50 };
var DASH = { cd: 3.5, dur: 0.18, mult: 3.4 };
var SHIELD = { cd: 10, dur: 2 };
var STORM = { start: 18, end: 45, minR: 40, dps: 12, dps2: 35 };
var COLORS = ['#8B6CFF', '#FF5C7A', '#2EE6A6', '#FFC23D', '#3DB8FF', '#FF8A3D', '#E86CFF', '#B8F04A'];
// powers: r = rarity (0 common, 1 rare, 2 epic)
var POWERS = [
  { id: 'fire', r: 0 }, { id: 'bounce', r: 0 }, { id: 'frost', r: 0 }, { id: 'poison', r: 0 },
  { id: 'split', r: 1 }, { id: 'quake', r: 1 }, { id: 'chain', r: 1 }, { id: 'homing', r: 1 },
  { id: 'meteor', r: 2 }, { id: 'barrage', r: 2 }, { id: 'hole', r: 2 }
];
var RARITY_W = [6, 3, 1], RARITY_COL = ['#B8C2D9', '#4FB4FF', '#FFB52E'];
var STR = {
  you: 'You', go: 'Fight!', round: 'Round {n}', pick: 'Pick a power', picked: 'Waiting for the others\u2026', roundWin: '{name} wins the round!', youRound: 'You win the round!',
  draw: 'Nobody survived!', out: 'Out until the next round', alone: 'Everyone else left', results: 'Results', winner: 'Winner', wins: 'win|wins', kills: 'kills',
  self: 'own spell', boost: 'Dash', shield: 'Shield', bomb: 'Bomb', storm: 'storm', stormClosing: 'Storm closing!', youWon: 'You won!',
  rarity0: 'Common', rarity1: 'Rare', rarity2: 'Epic',
  next: 'Next shot: {p}', hintKeys: 'WASD to move \u00b7 mouse to aim \u00b7 click to cast \u00b7 grab glowing orbs for a power shot', hintTouch: 'Left thumb moves \u00b7 drag the fire button to aim, tap it to auto-aim',
  p_fire: 'Fire Trail', d_fire: 'Spells leave burning fire on the floor', p_bounce: 'Bouncing Orbs', d_bounce: 'Spells bounce off walls', p_frost: 'Frost', d_frost: 'Hits slow the enemy down', p_poison: 'Poison', d_poison: 'Hits poison the enemy',
  p_leap: 'Sky Dash', d_leap: 'Dash jumps through the air, over walls and spells', p_split: 'Split Shot', d_split: 'Spells burst into shards', p_quake: 'Earthquake', d_quake: 'Bombs crack the ground and slow enemies', p_chain: 'Chain Lightning', d_chain: 'Hits jump to nearby enemies',
  p_meteor: 'Meteor', d_meteor: 'Giant bombs that leave a sea of fire', p_barrage: 'Arcane Barrage', d_barrage: '5 spells per cast', p_homing: 'Seeker Magic', d_homing: 'Spells hunt enemies down, +25% damage', p_hole: 'Black Hole', d_hole: 'Bombs pull everyone in, then blow up'
};

function rng32(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function hashStr(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function hyp(x, y) { return Math.sqrt(x * x + y * y); }
function plu(forms, n, rule) {
  var f = String(forms).split("|"), i; n = Math.abs(+n || 0);
  if (rule === "ru") { var a = n % 10, b = n % 100; i = (a === 1 && b !== 11) ? 0 : (a >= 2 && a <= 4 && (b < 12 || b > 14)) ? 1 : 2; }
  else if (rule === "ar") { var c = n % 100; i = n === 1 ? 0 : n === 2 ? 1 : (c >= 3 && c <= 10) ? 2 : 3; }
  else if (rule === "fr") i = n < 2 ? 0 : 1;
  else i = n === 1 ? 0 : 1;
  return f[Math.min(i, f.length - 1)];
}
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
    listen(ref('c'), 'child_added', function (s) { var v = s.val(), m = /^(\d+)_(\d+)$/.exec(s.key); if (v && m) emit('claim', { n: +m[1], i: +m[2], u: v.u }); });
    listen(ref('e'), 'child_added', function (s) { var v = s.val(); if (v) emit('end', { n: +s.key, w: v.w || '', at: v.at }); });
    listen(ref('l'), 'child_added', function (s) { emit('leave', { uid: s.key }); });
    var poseBusy = 0, ended = {};
    return {
      clock: function () { return Date.now() + offset; },
      ready: function (ms) { return new Promise(function (res) { var a = Date.now(); (function w() { if (gotOff || Date.now() - a > (ms || 2500)) res(gotOff); else setTimeout(w, 40); })(); }); },
      on: function (n, cb) { (subs[n] || (subs[n] = [])).push(cb); },
      pose: function (p) {
        if (closed || left || poseBusy > 6) return; poseBusy++;
        ref('p/' + uid).set({ x: Math.round(p.x), y: Math.round(p.y), a: Math.round(p.a * 100) / 100, hp: Math.max(0, Math.round(p.hp)), f: p.f | 0, sk: p.sk | 0, at: TS }).then(function () { poseBusy--; }, function () { poseBusy--; });
      },
      shot: function (s) { if (closed || left) return; var b = { k: ++lastK, x: Math.round(s.x), y: Math.round(s.y), a: Math.round(s.a * 1000) / 1000, t: s.t, at: TS }; if (s.t === 1) b.d = Math.round(s.d); if (typeof s.p === 'number') b.p = s.p; ref('s/' + uid).set(b).catch(function () {}); },
      death: function (n, by) { if (closed || left) return; ref('d/' + uid + '/' + n).set({ by: by || '', at: TS }).catch(function (e) { console.warn('[Wiz] death', e && e.code); }); },
      pick: function (n, p) { if (closed || left) return; ref('k/' + uid + '/' + n).set(p).catch(function () {}); },
      claim: function (n, i) { if (closed || left) return; ref('c/' + n + '_' + i).set({ u: uid, at: TS }).catch(function () {}); },   // refused when someone else got there first
      end: function (n, w) { if (closed || left || ended[n]) return; ended[n] = 1; ref('e/' + n).set({ w: w || '', at: TS }).catch(function () {}); },   // refused when another device was first: fine
      leave: function () { if (closed || left) return; left = true; ref('l/' + uid).set({ at: TS }).catch(function () {}); },
      close: function () { if (closed) return; closed = true; offs.forEach(function (f) { f(); }); offs = []; subs = {}; }
    };
  }
};

// -- styles --
var CSS = '.wz-root{position:absolute;inset:0;overflow:hidden;background:#F6EEDC radial-gradient(rgba(29,26,22,.10) 1.2px,transparent 1.4px) 0 0/18px 18px;direction:ltr;touch-action:none;user-select:none;-webkit-user-select:none;font-family:var(--font,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);color:#1D1A16;cursor:crosshair}' +
  '.wz-root canvas.wz-cv{position:absolute;inset:0;width:100%;height:100%;display:block}' +
  '.wz-top{position:absolute;left:0;right:0;top:0;padding:calc(8px + env(safe-area-inset-top,0px)) 54px 10px 10px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;pointer-events:none}' +
  '.wz-board{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px;min-width:0;flex:0 1 230px}' +
  '.wz-board li{display:flex;align-items:center;gap:6px;height:22px;padding:0 8px 0 0;border-radius:7px;background:#FFF9EC;border:2px solid #1D1A16;box-shadow:2px 2px 0 #1D1A16;font-size:12px;font-weight:800;overflow:hidden}' +
  '.wz-board li{height:28px!important}.wz-board li em{width:16px;text-align:center;font-style:normal;font-size:11px;font-weight:900;opacity:.55;margin-left:4px}.wz-board li i{width:26px;align-self:stretch;display:flex;align-items:flex-end;justify-content:center;overflow:hidden;border-left:2px solid #1D1A16;border-right:2px solid #1D1A16}.wz-board li i img{width:30px;height:30px;display:block;margin-bottom:-6px}' +
  '.wz-board li span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wz-board li b{font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:2px;color:#1D1A16}.wz-board li b svg{width:12px;height:12px;color:#E0A100}.wz-board li small{font-size:10px;opacity:.6;font-variant-numeric:tabular-nums}' +
  '.wz-board li.me{background:#FFC531}.wz-board li.left{opacity:.35}.wz-board li.dead span{opacity:.5;text-decoration:line-through}' +
  '.wz-round{flex:0 0 auto;padding:4px 14px 5px;border-radius:12px;background:#FFF9EC;border:2.5px solid #1D1A16;box-shadow:3px 3px 0 #1D1A16;text-align:center;transform:rotate(1.5deg)}.wz-round small{display:block;font-size:10px;letter-spacing:.12em;font-weight:900;opacity:.65;text-transform:uppercase}.wz-round b{display:block;font-size:21px;font-weight:900;line-height:1.1;min-height:22px}' +
  '.wz-storm{margin-top:4px;font-size:10px;font-weight:900;letter-spacing:.08em;padding:2px 8px;border-radius:6px;background:#FF5A36;color:#1D1A16;border:2px solid #1D1A16;display:none;text-transform:uppercase}.wz-storm.show{display:block}' +
  '.wz-ann{position:absolute;left:0;right:0;top:38%;text-align:center;font-size:clamp(40px,12vw,80px);font-weight:900;pointer-events:none;opacity:0;transform:scale(.85) rotate(-3deg);transition:opacity .18s,transform .18s;color:#FFC531;-webkit-text-stroke:4px #1D1A16;paint-order:stroke fill;text-shadow:5px 5px 0 #1D1A16;padding:0 12px}' +
  '.wz-ann.show{opacity:1;transform:rotate(-3deg)}.wz-ann.sub{font-size:clamp(24px,7vw,42px);-webkit-text-stroke-width:3px;text-shadow:3px 3px 0 #1D1A16}' +
  '.wz-feed{position:absolute;left:10px;bottom:calc(14px + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;gap:4px;pointer-events:none;font-size:12px;font-weight:800}' +
  '.wz-feed div{padding:3px 8px;border-radius:7px;background:#FFF9EC;border:2px solid #1D1A16;box-shadow:2px 2px 0 #1D1A16;animation:wzf 4s forwards}.wz-feed em{font-style:normal;opacity:.6;margin:0 5px}' +
  '@keyframes wzf{0%{opacity:0;transform:translateX(-8px)}8%{opacity:1;transform:none}80%{opacity:1}100%{opacity:0}}' +
  '.wz-hp{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));width:min(240px,40vw);height:18px;border-radius:9px;background:#FFF9EC;border:2.5px solid #1D1A16;box-shadow:3px 3px 0 #1D1A16;overflow:hidden;pointer-events:none}' +
  '.wz-hp i{position:absolute;left:0;top:0;bottom:0;background:#3FC4A8;border-right:2px solid #1D1A16;transition:width .15s}.wz-hp i.low{background:#FF5A36}.wz-hp span{position:absolute;inset:0;text-align:center;font-size:11px;font-weight:900;line-height:13px;color:#1D1A16}' +
  '.wz-mine{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(40px + env(safe-area-inset-bottom,0px));display:flex;gap:4px;pointer-events:none;flex-wrap:wrap;justify-content:center;max-width:70vw}' +
  '.wz-mine span{font-size:10px;font-weight:900;padding:2px 7px;border-radius:7px;background:#FFF9EC;color:#1D1A16;border:2px solid #1D1A16;box-shadow:2px 2px 0 #1D1A16}' +
  '.wz-stick{position:absolute;left:calc(20px + env(safe-area-inset-left,0px));bottom:calc(36px + env(safe-area-inset-bottom,0px));width:124px;height:124px;border-radius:50%;background:rgba(255,249,236,.55);border:3px dashed #1D1A16;pointer-events:none;display:none}' +
  '.wz-stick i{position:absolute;left:50%;top:50%;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;background:#FFC531;border:3px solid #1D1A16;box-shadow:3px 3px 0 #1D1A16}' +
  '.wz-btns{position:absolute;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(30px + env(safe-area-inset-bottom,0px));width:200px;height:180px;pointer-events:none}' +
  '.wz-b{position:absolute;border-radius:50%;border:3px solid #1D1A16;background:#FFF9EC;color:#1D1A16;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;font-family:inherit;font-size:9px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;pointer-events:auto;padding:0;box-shadow:3px 3px 0 #1D1A16;touch-action:none;cursor:pointer;overflow:hidden}' +
  '.wz-b svg{width:22px;height:22px;position:relative}.wz-b span{position:relative}.wz-b kbd{position:relative;font:inherit;font-size:9px;opacity:.6}' +
  '.wz-b .cd{position:absolute;inset:0;background:conic-gradient(rgba(29,26,22,.45) var(--p,0%),transparent 0)}.wz-b.off{opacity:.8}' +
  '.wz-fire{right:0;bottom:0;width:92px;height:92px;background:#FF5A36;box-shadow:4px 4px 0 #1D1A16}.wz-fire:active{transform:translate(2px,2px);box-shadow:2px 2px 0 #1D1A16}.wz-fire svg{width:36px;height:36px}' +
  '.wz-boost{right:98px;bottom:0;width:58px;height:58px}.wz-shield{right:84px;bottom:80px;width:58px;height:58px}.wz-bomb,.wz-boost,.wz-shield{display:none!important}' +
  '.wz-root.desk .wz-stick{display:none}.wz-root.desk .wz-btns{bottom:calc(10px + env(safe-area-inset-bottom,0px));right:12px;width:auto;height:auto;display:flex;gap:8px}.wz-root.desk .wz-b{position:static;width:54px;height:54px}.wz-root.desk .wz-fire{display:none}' +
  '.wz-root.touch .wz-stick{display:block}.wz-root.touch .wz-b kbd{display:none}.wz-root.touch .wz-hp{bottom:calc(180px + env(safe-area-inset-bottom,0px));width:150px;height:16px}.wz-root.touch .wz-hp span{line-height:11px;font-size:10px}.wz-root.touch .wz-mine{bottom:calc(200px + env(safe-area-inset-bottom,0px))}.wz-root.touch .wz-feed{bottom:auto;top:calc(var(--maptop,140px) + 6px)}' +
  '.wz-root.touch.land .wz-hp{bottom:calc(6px + env(safe-area-inset-bottom,0px));width:min(180px,30vw)}.wz-root.touch.land .wz-mine{left:auto;right:calc(12px + env(safe-area-inset-right,0px));top:76px;bottom:auto;transform:none;max-width:22vw;justify-content:flex-end}.wz-root.touch.land .wz-feed{top:auto;bottom:calc(172px + env(safe-area-inset-bottom,0px))}.wz-root.touch.land .wz-board{flex-basis:min(230px,24vw)}' +
  '.wz-root.watch .wz-btns,.wz-root.watch .wz-stick,.wz-root.watch .wz-hp,.wz-root.watch .wz-mine{display:none}' +
  '.wz-hint{position:absolute;left:50%;transform:translateX(-50%);width:max-content;max-width:90%;bottom:calc(44px + env(safe-area-inset-bottom,0px));text-align:center;font-size:13px;font-weight:800;opacity:0;transition:opacity .4s;pointer-events:none;color:#1D1A16;background:#FFF9EC;border:2.5px solid #1D1A16;border-radius:10px;box-shadow:3px 3px 0 #1D1A16;padding:6px 12px}.wz-hint.show{opacity:1}' +
  '@media (orientation:landscape) and (max-height:520px){.wz-root.touch .wz-hint{max-width:calc(100% - 330px);font-size:12px;padding:4px 10px}}' +
  '.wz-out{position:absolute;left:0;right:0;top:46%;text-align:center;pointer-events:none;display:none;font-size:17px;font-weight:900;color:#FFF9EC;-webkit-text-stroke:3px #1D1A16;paint-order:stroke fill}.wz-out.show{display:block}' +
  '.wz-pick{position:absolute;inset:0;z-index:3;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(246,238,220,.9);padding:80px 14px 20px}.wz-pick.show{display:flex}' +
  '.wz-pick h3{margin:0;font-size:24px;font-weight:900;text-align:center}.wz-pick .tm{font-size:13px;font-weight:800;opacity:.7;font-variant-numeric:tabular-nums}' +
  '.wz-cards{display:flex;gap:12px;flex-wrap:wrap;justify-content:center;max-width:640px}' +
  '.wz-card{width:min(180px,29vw);min-height:190px;border-radius:16px;border:3px solid #1D1A16;border-top:10px solid var(--rc);background:#FFF9EC;color:#1D1A16;font-family:inherit;padding:12px 8px;display:flex;flex-direction:column;align-items:center;gap:6px;cursor:pointer;box-shadow:4px 4px 0 #1D1A16;transition:transform .12s}' +
  '.wz-card:hover{transform:translate(-2px,-2px)}.wz-card.sel{background:#FFC531;transform:rotate(-2deg) scale(1.04)}.wz-card.dim{opacity:.4}' +
  '.wz-card em{font-style:normal;font-size:10px;font-weight:900;letter-spacing:.1em;text-transform:uppercase;color:#1D1A16;background:var(--rc);padding:1px 7px;border-radius:6px;border:2px solid #1D1A16}.wz-card canvas{width:96px;height:96px}.wz-card b{font-size:15px;font-weight:900;line-height:1.15}.wz-card span{font-size:12px;font-weight:700;opacity:.75;line-height:1.3}' +
  '.wz-end{position:absolute;inset:0;z-index:4;display:none;flex-direction:column;align-items:center;justify-content:flex-start;padding:calc(70px + env(safe-area-inset-top,0px)) 20px 0;background:rgba(246,238,220,.94);gap:12px}.wz-end.show{display:flex}' +
  '.wz-end h2{margin:0;font-size:30px;font-weight:900;transform:rotate(-2deg)}.wz-end p{margin:0;opacity:.7;font-weight:800}.wz-end ol{list-style:none;margin:0;padding:6px 14px;width:min(380px,100%);background:#FFF9EC;border:3px solid #1D1A16;border-radius:14px;box-shadow:4px 4px 0 #1D1A16}' +
  '.wz-end li{display:flex;align-items:center;gap:10px;padding:9px 2px;border-bottom:2px dashed rgba(29,26,22,.25);font-weight:800}.wz-end li:last-child{border-bottom:0}.wz-end li.me{font-weight:900}.wz-end li.left{opacity:.5}' +
  '.wz-end li em{width:18px;font-style:normal;opacity:.6}.wz-end li i{width:14px;height:14px;border-radius:50%;border:2px solid #1D1A16}.wz-end li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wz-end li u{text-decoration:none;font-size:11px;padding:2px 7px;border-radius:6px;background:#FFC531;color:#1D1A16;border:2px solid #1D1A16;font-weight:900}.wz-end li b{font-variant-numeric:tabular-nums}.wz-end li small{opacity:.6;font-size:12px}';
var ICON = {
  trophy: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V18h3v3H8v-3h3v-3.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm-1 4v1a2 2 0 0 0 2 2V7zm12 0v3a2 2 0 0 0 2-2V7z"/></svg>',
  fire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.2 5.8L20 10l-5.8 2.2L12 18l-2.2-5.8L4 10l5.8-2.2z" fill="currentColor" fill-opacity=".35"/><path d="M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z"/></svg>',
  boost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="currentColor" fill-opacity=".3"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5z" fill="currentColor" fill-opacity=".3"/></svg>',
  bomb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="14" r="7" fill="currentColor" fill-opacity=".3"/><path d="M15 9l3-3M18 3v2M21 6h-2M20.5 3.5l-1.2 1.2"/></svg>'
};
function injectCss() { var old = document.getElementById('wz-css'); if (old && old.getAttribute('data-v') === String(VER)) return; if (old) old.remove(); var s = document.createElement('style'); s.id = 'wz-css'; s.setAttribute('data-v', String(VER)); s.textContent = CSS; document.head.appendChild(s); }

// -- the arena picture (drawn once per round and scale) --
var ARENAS = [
  { name: 'meadow', floor: '#9ED79A', blot: ['#8CCB88', '#B2E3A8'], top: '#5FB26E', side: '#3F7F4B', btop: '#3E8A4F', bside: '#2A5E36', deco: 'grass', wall: 'hedge' },
  { name: 'desert', floor: '#F3D597', blot: ['#E9C580', '#FAE3B4'], top: '#F6DDAA', side: '#D49A5A', btop: '#D9A066', bside: '#A86A36', deco: 'sand', wall: 'sandstone' },
  { name: 'snow', floor: '#E4F1F8', blot: ['#D3E8F4', '#F6FBFE'], top: '#F7FCFF', side: '#9ED3F0', btop: '#C9E7F8', bside: '#6FAED6', deco: 'snow', wall: 'ice' },
  { name: 'ruins', floor: '#CDBFAF', blot: ['#BFB09F', '#DCD0C2'], top: '#D8CFC4', side: '#8E8276', btop: '#9C8F82', bside: '#6A5F55', deco: 'rock', wall: 'stone' },
  { name: 'candy', floor: '#FFD3E1', blot: ['#FFC2D6', '#FFE3EC'], top: '#FFF4F8', side: '#C98A5B', btop: '#FFB3CB', bside: '#8C5A3A', deco: 'candy', wall: 'cake' }
];
// -- artist art (Kenney, CC0; see CREDITS.md): floor tiles, rocks, bushes, tree canopies. Hand drawing stays as the fallback --
var WAF = {"grass1":[0,0,128,128],"grass2":[130,0,128,128],"sand1":[260,0,128,128],"sand2":[390,0,128,128],"snow1":[520,0,128,128],"snow2":[650,0,128,128],"stone1":[780,0,128,128],"stone2":[0,130,128,128],"treeGreen_large":[130,130,96,96],"treeBrown_large":[228,130,96,96],"fir2":[326,130,53,96],"pine1":[381,130,38,92],"rock3":[421,130,76,70],"rock4":[499,130,76,70],"brock3":[577,130,76,70],"srock3":[655,130,76,70],"fir1":[733,130,37,66],"treeGreen_small":[772,130,64,64],"treeBrown_small":[838,130,64,64],"rock2":[904,130,76,64],"brock2":[0,260,76,64],"srock2":[78,260,76,64],"rock1":[156,260,64,56],"brock1":[222,260,64,56],"srock1":[288,260,64,56],"treeGreen_twigs":[354,260,64,54],"treeBrown_twigs":[420,260,64,54],"berry":[486,260,40,47],"bush":[528,260,40,46],"pebble":[570,260,36,32],"bpebble":[608,260,36,32],"stump":[646,260,28,30],"log":[676,260,72,30]};
var WIMG = null, WOK = false;
function wizArtLoad() { if (WIMG || typeof Image === 'undefined') return; WIMG = new Image(); WIMG.onload = function () { WOK = true; }; WIMG.src = '/art/wiz.png?v=278'; }
function wizArt() { return WOK ? WIMG : null; }
// one sprite centred on (x,y), w wide, turned by rot
function wspr(c, n, x, y, w, rot, alpha) { var f = WAF[n]; if (!f) return; var h = w * f[3] / f[2]; c.save(); c.translate(x, y); if (rot) c.rotate(rot); if (alpha !== undefined) c.globalAlpha = alpha; c.drawImage(WIMG, f[0], f[1], f[2], f[3], -w / 2, -h / 2, w, h); c.restore(); }
var WFLOOR = { meadow: ['grass1', 'grass2'], desert: ['sand1', 'sand2'], snow: ['snow1', 'snow2'], ruins: ['stone1', 'stone2'] };
var WPROP = { meadow: [['bush', 22], ['stump', 15], ['pebble', 9], ['berry', 14], ['log', 26]], desert: [['bpebble', 10], ['brock1', 20], ['brock2', 26], ['bush', 18]], snow: [['srock1', 20], ['pebble', 9], ['srock2', 24]], ruins: [['pebble', 9], ['rock1', 20], ['rock2', 26], ['bush', 18]] };
var WEDGE = { meadow: [['treeGreen_large', 62], ['treeGreen_small', 46], ['treeGreen_large', 58]], desert: [['brock2', 44], ['brock3', 50], ['treeBrown_small', 44]], snow: [['srock2', 46], ['srock3', 52], ['srock1', 40]], ruins: [['rock3', 50], ['rock4', 54], ['rock2', 44]] };
function paintMap(map, k, seed) {
  var A = ARENAS[(seed >>> 0) % ARENAS.length], dr = rng32((seed ^ 0xDEC0) >>> 0), ART = WFLOOR[A.name] && wizArt();
  var cv = document.createElement('canvas'); cv._art = !!ART || !WFLOOR[A.name]; cv.width = Math.ceil(MW * k); cv.height = Math.ceil(MH * k);
  var c = cv.getContext('2d'), x, y, FH = 12, OL = '#1D1A16';
  c.scale(k, k); c.lineCap = 'round'; c.lineJoin = 'round';
  function wall(x, y) { return x < 0 || y < 0 || x >= GW || y >= GH || map.g[y * GW + x] === 1; }
  // one wall tile as a shape: outer corners are rounded, corners that touch another wall stay square so blocks merge
  function tilePath(x, y, e, dx, dy) {
    var px = x * T - e + (dx || 0), py = y * T - e + (dy || 0), w = T + 2 * e, r = 9;
    var tl = !wall(x - 1, y) && !wall(x, y - 1) ? r : 0, tr = !wall(x + 1, y) && !wall(x, y - 1) ? r : 0, br = !wall(x + 1, y) && !wall(x, y + 1) ? r : 0, bl = !wall(x - 1, y) && !wall(x, y + 1) ? r : 0;
    c.beginPath(); c.moveTo(px + tl, py); c.lineTo(px + w - tr, py); c.arcTo(px + w, py, px + w, py + tr, tr || 0.01); c.lineTo(px + w, py + w - br); c.arcTo(px + w, py + w, px + w - br, py + w, br || 0.01);
    c.lineTo(px + bl, py + w); c.arcTo(px, py + w, px, py + w - bl, bl || 0.01); c.lineTo(px, py + tl); c.arcTo(px, py, px + tl, py, tl || 0.01); c.closePath();
  }
  // floor: one colour with soft painted patches (no grid)
  c.fillStyle = A.floor; c.fillRect(0, 0, MW, MH);
  var b, bx, by;
  if (ART) {   // artist floor: 128px tiles laid 80px apart (2x2 cells), the two variants mixed
    var fr = rng32((seed ^ 0xF100) >>> 0);
    for (by = 0; by < MH; by += 80) for (bx = 0; bx < MW; bx += 80) { var fn = WFLOOR[A.name][fr() < 0.7 ? 0 : 1], ff = WAF[fn]; c.drawImage(WIMG, ff[0], ff[1], ff[2], ff[3], bx, by, 80.5, 80.5); }
  } else if (A.deco === 'grass') {   // hundreds of little grass blades, two greens
    for (b = 0; b < 420; b++) { bx = dr() * MW; by = dr() * MH; c.strokeStyle = A.blot[b % 2]; c.lineWidth = 1.6; c.beginPath(); c.moveTo(bx - 2, by + 3); c.quadraticCurveTo(bx - 2.5, by, bx - 4 + dr() * 2, by - 3); c.moveTo(bx + 1, by + 3); c.quadraticCurveTo(bx + 1.5, by - 1, bx + 3 + dr() * 2, by - 4); c.stroke(); }
  } else if (A.deco === 'sand') {   // wind ripples across the dunes
    for (b = 0; b < 46; b++) { bx = dr() * MW; by = dr() * MH; var ln = 40 + dr() * 70; c.strokeStyle = A.blot[b % 2]; c.lineWidth = 2.2; c.beginPath(); c.moveTo(bx, by); for (var u = 1; u <= 8; u++) c.quadraticCurveTo(bx + (u - 0.5) * ln / 8, by + (u % 2 ? -3 : 3), bx + u * ln / 8, by); c.stroke(); }
  } else if (A.deco === 'snow') {   // drifting wind marks and little bird tracks
    for (b = 0; b < 70; b++) { bx = dr() * MW; by = dr() * MH; c.strokeStyle = A.blot[0]; c.lineWidth = 2; c.beginPath(); c.moveTo(bx, by); c.quadraticCurveTo(bx + 10, by - 3, bx + 22 + dr() * 14, by - 1); c.stroke(); }
    for (b = 0; b < 8; b++) { bx = 60 + dr() * (MW - 120); by = 60 + dr() * (MH - 120); var ta = dr() * 6; for (var st = 0; st < 5; st++) { var fx0 = bx + Math.cos(ta) * st * 11 + (st % 2 ? 3 : -3) * Math.sin(ta), fy0 = by + Math.sin(ta) * st * 11 - (st % 2 ? 3 : -3) * Math.cos(ta); c.strokeStyle = 'rgba(110,160,200,.45)'; c.lineWidth = 1.3; c.beginPath(); for (var cl = -1; cl <= 1; cl++) { c.moveTo(fx0, fy0); c.lineTo(fx0 + Math.cos(ta + cl * 0.6) * 4, fy0 + Math.sin(ta + cl * 0.6) * 4); } c.stroke(); } }
  } else if (A.deco === 'rock') {   // old flagstones, each one a slightly crooked slab
    for (var fy1 = 0; fy1 < GH; fy1 += 2) for (var fx1 = (fy1 / 2) % 2; fx1 < GW; fx1 += 2) {
      var j = function () { return (dr() - 0.5) * 7; }, x0 = fx1 * T - T * 0.5 * ((fy1 / 2) % 2), y0 = fy1 * T;
      c.fillStyle = dr() < 0.5 ? A.blot[0] : A.blot[1]; c.strokeStyle = 'rgba(29,26,22,.22)'; c.lineWidth = 1.8;
      c.beginPath(); c.moveTo(x0 + 3 + j(), y0 + 3 + j()); c.lineTo(x0 + 2 * T - 3 + j(), y0 + 3 + j()); c.lineTo(x0 + 2 * T - 3 + j(), y0 + 2 * T - 3 + j()); c.lineTo(x0 + 3 + j(), y0 + 2 * T - 3 + j()); c.closePath(); c.fill(); c.stroke();
    }
  } else {   // wafer: a criss-cross of thin lines
    c.strokeStyle = A.blot[0]; c.lineWidth = 2;
    for (b = -MH; b < MW; b += 22) { c.beginPath(); c.moveTo(b, 0); c.lineTo(b + MH, MH); c.moveTo(b + MH, 0); c.lineTo(b, MH); c.stroke(); }
  }
  c.globalAlpha = 1;
  // a few hand-drawn bits on the floor
  var SPR = ['#FF5A36', '#FFC531', '#3FC4A8', '#4C8DFF', '#FFF9EC'];
  for (var di = 0; di < 34; di++) {
    var tx = 1 + Math.floor(dr() * (GW - 2)), ty = 1 + Math.floor(dr() * (GH - 2)), dx0 = tx * T + 6 + dr() * (T - 12), dy0 = ty * T + 6 + dr() * (T - 12), v = dr();
    if (wall(tx, ty)) continue;
    if (ART) { if (di < 22) { var pp = WPROP[A.name][Math.floor(v * WPROP[A.name].length)]; wspr(c, pp[0], dx0, dy0, pp[1] * (0.85 + dr() * 0.3), (dr() - 0.5) * 1.2); } continue; }
    c.save();
    if (A.deco === 'grass') {
      if (v < 0.25) { c.fillStyle = '#FFF9EC'; c.strokeStyle = OL; c.lineWidth = 1.2; for (var pt = 0; pt < 5; pt++) { var pa = pt * 1.2566; c.beginPath(); wArc(c, dx0 + Math.cos(pa) * 3, dy0 + Math.sin(pa) * 3, 2.2); c.fill(); c.stroke(); } c.fillStyle = '#FFC531'; c.beginPath(); wArc(c, dx0, dy0, 2); c.fill(); }
      else { c.strokeStyle = '#5FAE70'; c.lineWidth = 2; c.beginPath(); c.moveTo(dx0 - 4, dy0 + 3); c.lineTo(dx0 - 5, dy0 - 3); c.moveTo(dx0, dy0 + 3); c.lineTo(dx0, dy0 - 5); c.moveTo(dx0 + 4, dy0 + 3); c.lineTo(dx0 + 5, dy0 - 3); c.stroke(); }
    } else if (A.deco === 'sand') {
      if (v < 0.4) { c.fillStyle = '#D9B377'; c.strokeStyle = '#8F6A3A'; c.lineWidth = 1.3; c.beginPath(); wEll(c, dx0, dy0, 3.5 + v * 3, 2.4 + v * 2, 0); c.fill(); c.stroke(); }
      else if (v < 0.55) { c.strokeStyle = '#3F8A4E'; c.fillStyle = '#62B06E'; c.lineWidth = 1.6; rrect(c, dx0 - 3, dy0 - 9, 6, 14, 3); c.fill(); c.stroke(); rrect(c, dx0 - 9, dy0 - 5, 5, 8, 2.5); c.fill(); c.stroke(); }
      else { c.strokeStyle = 'rgba(160,110,50,.45)'; c.lineWidth = 2; c.beginPath(); c.moveTo(dx0 - 7, dy0); c.quadraticCurveTo(dx0 - 3, dy0 - 3, dx0, dy0); c.quadraticCurveTo(dx0 + 3, dy0 + 3, dx0 + 7, dy0); c.stroke(); }
    } else if (A.deco === 'snow') {
      if (v < 0.3) { c.fillStyle = '#FFFFFF'; c.strokeStyle = '#9ED3F0'; c.lineWidth = 1.4; c.beginPath(); wArcE(c, dx0, dy0, 7, 3.5, Math.PI, 0); c.closePath(); c.fill(); c.stroke(); }
      else { c.strokeStyle = v < 0.65 ? '#A9D3EC' : '#FFFFFF'; c.lineWidth = 1.6; c.beginPath(); for (var sa = 0; sa < 3; sa++) { var a2 = sa * 1.047; c.moveTo(dx0 - Math.cos(a2) * 4, dy0 - Math.sin(a2) * 4); c.lineTo(dx0 + Math.cos(a2) * 4, dy0 + Math.sin(a2) * 4); } c.stroke(); }
    } else if (A.deco === 'rock') {
      if (v < 0.3) { c.fillStyle = '#A99A8A'; c.strokeStyle = OL; c.lineWidth = 1.4; c.beginPath(); c.moveTo(dx0 - 5, dy0 + 3); c.lineTo(dx0 - 3, dy0 - 3); c.lineTo(dx0 + 3, dy0 - 4); c.lineTo(dx0 + 6, dy0 + 2); c.closePath(); c.fill(); c.stroke(); }
      else { c.strokeStyle = '#8A7B6E'; c.lineWidth = 1.8; c.beginPath(); c.moveTo(dx0 - 8, dy0 - 3); c.lineTo(dx0 - 3, dy0 + 1); c.lineTo(dx0 + 1, dy0 - 2); c.lineTo(dx0 + 7, dy0 + 3); if (v < 0.6) { c.moveTo(dx0 - 3, dy0 + 1); c.lineTo(dx0 - 4, dy0 + 6); } c.stroke(); }
    } else {
      c.fillStyle = SPR[Math.floor(v * SPR.length)]; c.translate(dx0, dy0); c.rotate(v * 6); rrect(c, -4, -1.4, 8, 2.8, 1.4); c.fill();
    }
    c.restore();
  }
  // the middle of the arena: a chalk circle
  c.strokeStyle = 'rgba(29,26,22,.22)'; c.lineWidth = 3.5; c.setLineDash([10, 9]); c.beginPath(); wArc(c, MW / 2, MH / 2, 58); c.stroke(); c.setLineDash([]);
  // walls: a hard shadow, an ink outline, then every block painted as the arena's own material
  c.fillStyle = 'rgba(29,26,22,.2)';
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) if (wall(x, y)) { tilePath(x, y, 0, 5, 7); c.fill(); }
  c.fillStyle = OL;
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) if (wall(x, y)) { tilePath(x, y, 3); c.fill(); }
  for (y = 0; y < GH; y++) for (x = 0; x < GW; x++) {
    if (!wall(x, y)) continue;
    var px = x * T, py = y * T, open = y + 1 < GH && !wall(x, y + 1), openUp = !wall(x, y - 1), border = x === 0 || y === 0 || x === GW - 1 || y === GH - 1;
    var top = border ? A.btop : A.top, side = border ? A.bside : A.side, tr = rng32((seed ^ Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663)) >>> 0), fy = open ? T - FH : T;
    c.save(); tilePath(x, y, 0); c.clip();
    c.fillStyle = top; c.fillRect(px, py, T, T);
    if (open) { c.fillStyle = side; c.fillRect(px, py + fy, T, FH); }
    if (A.wall === 'hedge') {
      for (var i = 0; i < 16; i++) { var lx = px + 2 + tr() * (T - 4), ly = py + 2 + tr() * (fy - 4), la = tr() * 6.3, ll = 6 + tr() * 4; c.fillStyle = i % 3 ? shade(top, -0.16) : shade(top, 0.2); c.beginPath(); c.moveTo(lx - Math.cos(la) * ll / 2, ly - Math.sin(la) * ll / 2); c.quadraticCurveTo(lx - Math.sin(la) * ll * 0.45, ly + Math.cos(la) * ll * 0.45, lx + Math.cos(la) * ll / 2, ly + Math.sin(la) * ll / 2); c.quadraticCurveTo(lx + Math.sin(la) * ll * 0.45, ly - Math.cos(la) * ll * 0.45, lx - Math.cos(la) * ll / 2, ly - Math.sin(la) * ll / 2); c.fill(); c.strokeStyle = shade(top, -0.35); c.lineWidth = 0.8; c.beginPath(); c.moveTo(lx - Math.cos(la) * ll * 0.35, ly - Math.sin(la) * ll * 0.35); c.lineTo(lx + Math.cos(la) * ll * 0.35, ly + Math.sin(la) * ll * 0.35); c.stroke(); }
      if (tr() < 0.3) { c.fillStyle = '#FF5A36'; c.strokeStyle = OL; c.lineWidth = 1; c.beginPath(); wArc(c, px + 8 + tr() * (T - 16), py + 6 + tr() * (fy - 12), 2.4); c.fill(); c.stroke(); }
      if (open) { c.fillStyle = shade(side, -0.2); for (var j = 0; j < 7; j++) { var lx2 = px + 3 + j * 6; c.beginPath(); c.moveTo(lx2 - 3, py + fy); c.quadraticCurveTo(lx2 - 2, py + fy + 5, lx2 + 0.5, py + fy + 8 + (j % 2) * 2); c.quadraticCurveTo(lx2 + 2, py + fy + 4, lx2 + 3, py + fy); c.fill(); } }
    } else if (A.wall === 'sandstone') {
      c.strokeStyle = 'rgba(120,70,20,.35)'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(px, py + fy / 2); c.lineTo(px + T, py + fy / 2); c.moveTo(px + T / 2 + (y % 2 ? 8 : -6), py); c.lineTo(px + T / 2 + (y % 2 ? 8 : -6), py + fy / 2); c.stroke();
      if (tr() < 0.5) { c.beginPath(); var cx0 = px + 6 + tr() * 20, cy0 = py + fy / 2 + 3; c.moveTo(cx0, cy0); c.lineTo(cx0 + 4, cy0 + 4); c.lineTo(cx0 + 2, cy0 + 8); c.stroke(); }
      if (open) { c.beginPath(); c.moveTo(px + 13, py + fy); c.lineTo(px + 13, py + T); c.moveTo(px + 29, py + fy); c.lineTo(px + 29, py + T); c.stroke(); }
    } else if (A.wall === 'ice') {
      c.strokeStyle = 'rgba(255,255,255,.95)'; c.lineWidth = 3; c.beginPath(); c.moveTo(px + 7, py + fy - 6); c.lineTo(px + 16, py + 7); c.moveTo(px + 15, py + fy - 5); c.lineTo(px + 21, py + 13); c.stroke();
      c.strokeStyle = 'rgba(80,150,200,.35)'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(px + 26, py + 6); c.lineTo(px + 33, py + 14); c.stroke();
      if (openUp) { c.fillStyle = '#FFFFFF'; for (var s2 = 0; s2 < 4; s2++) { c.beginPath(); wArc(c, px + 5 + s2 * 10, py + 3, 6); c.fill(); } }
      if (open) { c.fillStyle = 'rgba(255,255,255,.5)'; c.beginPath(); c.moveTo(px + 8, py + fy); c.lineTo(px + 11, py + fy + 7); c.lineTo(px + 14, py + fy); c.moveTo(px + 26, py + fy); c.lineTo(px + 28, py + fy + 5); c.lineTo(px + 30, py + fy); c.fill(); }
    } else if (A.wall === 'stone') {
      c.strokeStyle = 'rgba(29,26,22,.28)'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(px, py + fy / 2 + (tr() - 0.5) * 4); c.lineTo(px + T, py + fy / 2 + (tr() - 0.5) * 4); c.moveTo(px + 14 + tr() * 12, py); c.lineTo(px + 12 + tr() * 14, py + fy / 2); c.stroke();
      if (tr() < 0.35) { c.fillStyle = '#7FA36A'; c.beginPath(); wArc(c, px + 6 + tr() * 6, py + 5 + tr() * 6, 4); wArc(c, px + 11 + tr() * 6, py + 4 + tr() * 6, 3); c.fill(); }
      if (open) { c.beginPath(); c.moveTo(px, py + fy + FH / 2); c.lineTo(px + T, py + fy + FH / 2); c.moveTo(px + (x % 2 ? 12 : 24), py + fy); c.lineTo(px + (x % 2 ? 12 : 24), py + fy + FH / 2); c.moveTo(px + (x % 2 ? 26 : 8), py + fy + FH / 2); c.lineTo(px + (x % 2 ? 26 : 8), py + T); c.stroke(); }
    } else {
      for (var q = 0; q < 6; q++) { c.fillStyle = SPR[Math.floor(tr() * 4)]; c.save(); c.translate(px + 5 + tr() * (T - 10), py + 5 + tr() * (fy - 10)); c.rotate(tr() * 6); rrect(c, -3, -1.1, 6, 2.2, 1.1); c.fill(); c.restore(); }
      if (open) { c.fillStyle = '#FF9FBD'; c.fillRect(px, py + fy + 5, T, 3); c.fillStyle = top; c.beginPath(); c.moveTo(px, py + fy); for (var dd = 0; dd < 4; dd++) { var dxx = px + dd * 10; c.lineTo(dxx, py + fy); c.quadraticCurveTo(dxx + 5, py + fy + 3 + (dd % 2) * 4 + 2, dxx + 10, py + fy); } c.lineTo(px + T, py + fy - 1); c.closePath(); c.fill(); }
    }
    c.restore();
    if (open) { c.strokeStyle = OL; c.lineWidth = 2; c.beginPath(); c.moveTo(px + (wall(x - 1, y) && !wall(x - 1, y + 1) ? 0 : 2), py + fy); c.lineTo(px + T - (wall(x + 1, y) && !wall(x + 1, y + 1) ? 0 : 2), py + fy); c.stroke(); }
  }
  // artist edge: the outer ring of wall gets trees (meadow) or big rocks on top, kept inside the ring
  if (ART) {
    var er = rng32((seed ^ 0xED6E) >>> 0), E = WEDGE[A.name];
    c.save(); c.beginPath(); c.rect(-T, -T, MW + 2 * T, MH + 2 * T); c.rect(T - 4, T - 4, MW - 2 * T + 8, MH - 2 * T + 8); c.clip('evenodd');
    for (var ei = 0; ei < 4 * (GW - 1); ei++) {
      var side2 = ei % 4, u = Math.floor(ei / 4) * T + T / 2 + (er() - 0.5) * 12, o = T / 2 + (er() - 0.5) * 8, ex = side2 === 0 ? u : side2 === 1 ? MW - o : side2 === 2 ? MW - u : o, ey = side2 === 0 ? o : side2 === 1 ? u : side2 === 2 ? MH - o : MH - u;
      var ee = E[Math.floor(er() * E.length)]; wspr(c, ee[0], ex, ey, ee[1] * (0.85 + er() * 0.3), er() * 6.28);
    }
    c.restore();
  }
  return cv;
}

// -- a wizard (3/4 view); every power adds something to the look --
// -- players are the site's cats (each player's own skin); powers show as badges above the name --
var CATFN = null, SKINLIST = null;
var PCOL = { fire: '#FF6A2B', bounce: '#46D16A', frost: '#5CC8FF', poison: '#8BE04A', leap: '#9FD4FF', split: '#D08CFF', quake: '#B08458', chain: '#FFD23F', meteor: '#FF3D2E', barrage: '#9B6BFF', homing: '#1EC4B0', hole: '#5A3AA8' };
// a power's icon: a coloured disc with a white symbol
function powerIcon(c, id, x, y, r, bare) {
  var p = null; POWERS.forEach(function (q) { if (q.id === id) p = q; });
  c.save(); c.translate(x, y); c.scale(r / 10, r / 10);
  c.fillStyle = PCOL[id] || '#888'; c.strokeStyle = p ? RARITY_COL[p.r] : '#fff'; c.lineWidth = p && p.r ? 2.4 : 1.6;
  if (!bare) { c.fillStyle = '#1D1A16'; c.beginPath(); wArc(c, 0, 0, 12); c.fill();
  c.fillStyle = PCOL[id] || '#888'; c.beginPath(); wArc(c, 0, 0, 10); c.fill(); c.stroke(); }
  c.fillStyle = '#fff'; c.strokeStyle = '#fff'; c.lineWidth = 1.8; c.lineCap = 'round'; c.lineJoin = 'round';
  if (id === 'fire') { c.beginPath(); c.moveTo(-4, 4); c.quadraticCurveTo(-6, -2, 0, -7); c.quadraticCurveTo(0, -2, 3, -3); c.quadraticCurveTo(6, 2, 4, 4); c.quadraticCurveTo(0, 7, -4, 4); c.fill(); }
  else if (id === 'bounce') { c.beginPath(); wArc(c, -3, 3, 3); c.fill(); c.beginPath(); c.moveTo(-3, -1); c.quadraticCurveTo(0, -9, 3, -2); c.quadraticCurveTo(5, -7, 7, -3); c.stroke(); }
  else if (id === 'frost') { c.beginPath(); for (var i = 0; i < 3; i++) { var a = i * Math.PI / 3; c.moveTo(Math.cos(a) * 6.5, Math.sin(a) * 6.5); c.lineTo(-Math.cos(a) * 6.5, -Math.sin(a) * 6.5); } c.stroke(); }
  else if (id === 'poison') { c.beginPath(); c.moveTo(0, -7); c.quadraticCurveTo(6, 1, 4, 4); wArcE(c, 0, 3, 4.2, 4.2, 0.2, Math.PI - 0.2); c.quadraticCurveTo(-6, 1, 0, -7); c.fill(); }
  else if (id === 'leap') { c.beginPath(); c.moveTo(-6, 5); c.quadraticCurveTo(-4, -6, 7, -6); c.quadraticCurveTo(4, -2, 5, 0); c.quadraticCurveTo(0, 0, -6, 5); c.fill(); }
  else if (id === 'split') { c.beginPath(); c.moveTo(0, -7); c.lineTo(2.5, -2); c.lineTo(0, 0); c.lineTo(-2.5, -2); c.closePath(); c.moveTo(-6, 5); c.lineTo(-2, 1.5); c.lineTo(-1, 4.5); c.closePath(); c.moveTo(6, 5); c.lineTo(2, 1.5); c.lineTo(1, 4.5); c.closePath(); c.fill(); }
  else if (id === 'quake') { c.beginPath(); c.moveTo(-7, 3); c.lineTo(-4, -4); c.lineTo(2, -6); c.lineTo(7, -1); c.lineTo(5, 5); c.lineTo(-3, 6); c.closePath(); c.fill(); c.strokeStyle = PCOL.quake; c.lineWidth = 1.4; c.beginPath(); c.moveTo(-1, -5); c.lineTo(0, 0); c.lineTo(-3, 3); c.moveTo(0, 0); c.lineTo(4, 2); c.stroke(); }
  else if (id === 'chain') { c.beginPath(); c.moveTo(2, -8); c.lineTo(-4, 1); c.lineTo(0, 1); c.lineTo(-2, 8); c.lineTo(4.5, -1.5); c.lineTo(0.5, -1.5); c.closePath(); c.fill(); }
  else if (id === 'meteor') { c.beginPath(); wArc(c, 2, 2, 4); c.fill(); c.beginPath(); c.moveTo(-1, -1); c.lineTo(-7, -7); c.moveTo(1.5, -2.5); c.lineTo(-3, -8); c.moveTo(-2.5, 1.5); c.lineTo(-8, -3); c.stroke(); }
  else if (id === 'barrage') { [-1, 0, 1].forEach(function (k) { c.beginPath(); c.moveTo(-5, k * 4.5); c.lineTo(5, k * 4.5 - 2.5); c.stroke(); c.beginPath(); wArc(c, 5.5, k * 4.5 - 2.7, 1.6); c.fill(); }); }
  else if (id === 'homing') { c.beginPath(); wEll(c, 0, 0, 7, 4.2, 0); c.fill(); c.fillStyle = PCOL.homing; c.beginPath(); wArc(c, 0, 0, 2.6); c.fill(); c.fillStyle = '#000'; c.beginPath(); wArc(c, 0, 0, 1.1); c.fill(); }
  else if (id === 'hole') { c.beginPath(); for (var u = 0; u <= 1.001; u += 0.05) { var aa = u * 9, rr = 1 + u * 6.5; if (!u) c.moveTo(Math.cos(aa) * rr, Math.sin(aa) * rr); else c.lineTo(Math.cos(aa) * rr, Math.sin(aa) * rr); } c.stroke(); }
  c.restore();
}
// a power on the floor (or held) is a little potion bottle, drawn by hand: wobbly belly, crooked neck, cork; rarity = cork colour
var CORK = ['#B07A4A', '#4C8DFF', '#FFC531'];
function drawPotion(c, id, x, y, sc, now) {
  var p = null; POWERS.forEach(function (q) { if (q.id === id) p = q; }); var rar = p ? p.r : 0, col = PCOL[id] || '#888', OL = '#1D1A16';
  c.save(); c.translate(x, y); c.scale(sc, sc); c.rotate(-0.12 + 0.06 * Math.sin(now * 2.3 + x)); c.lineJoin = 'round'; c.lineCap = 'round';
  // neck + lip
  c.fillStyle = '#EAF6F6'; c.strokeStyle = OL; c.lineWidth = 2.2;
  c.beginPath(); c.moveTo(-3.6, -7); c.lineTo(-3.2, -13); c.lineTo(3.4, -13.4); c.lineTo(3.8, -7); c.closePath(); c.fill(); c.stroke();
  // belly (glass) with the liquid inside
  c.beginPath(); wEll(c, 0, 1.5, 10.5, 9.8, 0.3); c.fillStyle = '#EAF6F6'; c.fill();
  c.save(); c.clip(); c.fillStyle = col; c.beginPath(); c.moveTo(-14, -4 + Math.sin(now * 3 + x) * 1.2); c.quadraticCurveTo(0, -1 - Math.sin(now * 3 + x) * 2, 14, -4.5 + Math.sin(now * 3 + x) * 1.2); c.lineTo(14, 14); c.lineTo(-14, 14); c.closePath(); c.fill();
  c.fillStyle = 'rgba(255,255,255,.55)'; c.beginPath(); wArc(c, 4 + Math.sin(now * 4 + x) * 1.5, 6 - ((now * 9 + x) % 8), 1.4); c.fill(); c.restore();
  c.beginPath(); wEll(c, 0, 1.5, 10.5, 9.8, 0.3); c.strokeStyle = OL; c.lineWidth = 2.2; c.stroke();
  // glint
  c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 1.8; c.beginPath(); c.moveTo(-6.5, -2); c.quadraticCurveTo(-7, 2, -5, 4.5); c.stroke();
  // cork
  c.fillStyle = CORK[rar]; c.strokeStyle = OL; c.lineWidth = 2; c.beginPath(); c.moveTo(-4.2, -13); c.lineTo(-3.6, -17.5); c.lineTo(4, -17.8); c.lineTo(4.4, -13.2); c.closePath(); c.fill(); c.stroke();
  // the power's own mark on the glass
  c.save(); c.translate(0, 4); powerIcon(c, id, 0, 0, 5.2, true); c.restore();
  c.restore();
}
function drawWizard(c, w, now, isMe, P) {
  var x = w.rx, y = w.ry, col = COLORS[w.idx % COLORS.length], a = w.ra, mv = w.moving, bob = mv ? Math.abs(Math.sin(now * 12 + w.idx)) * 2.2 : Math.sin(now * 3 + w.idx) * 0.5;
  var face = Math.cos(a), S = 1.4, cy = y - 6 - bob;
  c.save();
  if (w.prot) c.globalAlpha = 0.55 + 0.35 * Math.sin(now * 20);
  // a solid team-colour base under the cat (white rim on your own)
  function plate(e) { c.beginPath(); c.moveTo(x - 18 - e, y + 13); c.lineTo(x - 9 - e * 0.6, y + 7 - e * 0.6); c.lineTo(x + 9 + e * 0.6, y + 7 - e * 0.6); c.lineTo(x + 18 + e, y + 13); c.lineTo(x + 9 + e * 0.6, y + 19 + e * 0.6); c.lineTo(x - 9 - e * 0.6, y + 19 + e * 0.6); c.closePath(); }
  plate(0); c.fillStyle = col; c.fill(); c.strokeStyle = '#1D1A16'; c.lineWidth = 2.4; c.stroke();
  c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x - 13, y + 11.5); c.lineTo(x - 7, y + 9); c.lineTo(x + 6, y + 9); c.stroke();
  if (isMe) { plate(3.5); c.strokeStyle = '#FFF9EC'; c.lineWidth = 2; c.setLineDash([5, 4]); c.stroke(); c.setLineDash([]); }
  // the wand points where the cat aims
  function wand() {
    var hx = x + Math.cos(a) * 12, hy = cy + 6 + Math.sin(a) * 6, tx = hx + Math.cos(a) * 13, ty = hy + Math.sin(a) * 10 - 4;
    c.strokeStyle = '#1D1A16'; c.lineWidth = 4.4; c.lineCap = 'round'; c.beginPath(); c.moveTo(hx, hy); c.lineTo(tx, ty); c.stroke();
    c.strokeStyle = '#8A5A34'; c.lineWidth = 2.4; c.beginPath(); c.moveTo(hx, hy); c.lineTo(tx, ty); c.stroke();
    c.fillStyle = col; c.strokeStyle = '#1D1A16'; c.lineWidth = 2; c.beginPath(); wArc(c, tx, ty, 4.2); c.fill(); c.stroke(); c.fillStyle = '#fff'; c.beginPath(); wArc(c, tx - 1.2, ty - 1.2, 1.4); c.fill();
  }
  if (Math.sin(a) < -0.2) wand();
  if (CATFN && w.skin) { try { CATFN(c, { x: x, y: cy, sx: S * (1 + 0.2 * clamp((w.hitT || 0) / 0.16, 0, 1)), sy: S * (1 + (mv ? 0.04 * Math.sin(now * 24) : 0)) * (1 - 0.16 * clamp((w.hitT || 0) / 0.16, 0, 1)), eye: clamp(face, -1, 1), skin: w.skin, mood: w.air ? 'up' : 'idle' }); } catch (e) { CATFN = null; } }
  else { c.fillStyle = col; c.strokeStyle = '#1D1A16'; c.lineWidth = 2.4; c.beginPath(); wArc(c, x, cy, 14); c.fill(); c.stroke(); c.fillStyle = '#1D1A16'; c.fillRect(x - 6 + face * 2, cy - 4, 3, 6); c.fillRect(x + 3 + face * 2, cy - 4, 3, 6); }
  if (Math.sin(a) >= -0.2) wand();
  c.restore();
  if (w.shield) { c.save(); var sp2 = 25 + Math.sin(now * 10) * 1.2, sg = c.createRadialGradient(x, y - 4, sp2 * 0.6, x, y - 4, sp2); sg.addColorStop(0, 'rgba(120,220,255,.05)'); sg.addColorStop(1, 'rgba(120,220,255,.32)'); c.fillStyle = sg; c.strokeStyle = 'rgba(160,235,255,.95)'; c.lineWidth = 2.2; c.beginPath(); wArc(c, x, y - 4, sp2); c.fill(); c.stroke(); c.restore(); }
  // name, health and the power badges
  var ny = y - 50;
  var ids = []; POWERS.forEach(function (p) { if (P[p.id]) ids.push(p.id); });
  if (ids.length) {
    var r = 7.5, gap = 16.5, x0 = x - (ids.length - 1) * gap / 2, by = (w.name || isMe) ? ny - 21 : ny - 4;
    ids.forEach(function (id, i) {
      drawPotion(c, id, x0 + i * gap, by + 1, 0.62, now);
      if (P[id] > 1) { c.save(); c.font = '900 8px "M PLUS Rounded 1c",system-ui,sans-serif'; c.textAlign = 'center'; c.fillStyle = '#1D1A16'; c.beginPath(); wArc(c, x0 + i * gap + 5, by + 5, 4.2); c.fill(); c.fillStyle = '#fff'; c.fillText(String(P[id]), x0 + i * gap + 5, by + 7.8); c.restore(); }
    });
  }
  if (!w.name && !isMe) return;
  c.save(); c.font = '800 10px "M PLUS Rounded 1c",system-ui,sans-serif'; c.textAlign = 'center';
  var nm = isMe ? (w.youLabel || 'You') : w.name; if (nm.length > 12) nm = nm.slice(0, 11) + '…';
  var tw = c.measureText(nm).width + 10;
  rrect(c, x - tw / 2, ny - 10, tw, 14, 7); c.fillStyle = isMe ? '#fff' : '#1D1A16'; c.fill();
  c.fillStyle = isMe ? '#1D1A16' : '#fff'; c.fillText(nm, x, ny + 0.5);
  rrect(c, x - 18, ny + 6, 36, 7, 3.5); c.fillStyle = '#1D1A16'; c.fill();
  var hpk = clamp(w.hp / w.maxHp, 0, 1); if (hpk > 0) { rrect(c, x - 16.5, ny + 7.5, 33 * hpk, 4, 2); c.fillStyle = hpk > 0.35 ? '#3FC4A8' : '#FF5A36'; c.fill(); }
  c.restore();
}
// a spell in flight: its shape says what it is (star = plain, flame, ice shard, poison bubble, lightning)
function drawBolt(c, s, rc, now) {
  var P = s.P || {}, ang = Math.atan2(s.vy || 0, s.vx || 1), OL = '#1D1A16';
  c.save(); c.translate(s.x, s.y); c.lineJoin = 'round'; c.lineWidth = 2; c.strokeStyle = OL;
  if (P.fire) {
    c.rotate(ang); var fl = 1 + 0.12 * Math.sin(now * 40 + s.x);
    c.fillStyle = '#FF5A1F'; c.beginPath(); c.moveTo(rc * 1.1, 0); c.bezierCurveTo(rc * 1.1, -rc * 1.2, -rc * 0.6, -rc * 1.1, -rc * 2.6 * fl, 0); c.bezierCurveTo(-rc * 0.6, rc * 1.1, rc * 1.1, rc * 1.2, rc * 1.1, 0); c.fill(); c.stroke();
    c.fillStyle = '#FFC531'; c.beginPath(); c.moveTo(rc * 0.7, 0); c.bezierCurveTo(rc * 0.7, -rc * 0.6, -rc * 0.3, -rc * 0.5, -rc * 1.4 * fl, 0); c.bezierCurveTo(-rc * 0.3, rc * 0.5, rc * 0.7, rc * 0.6, rc * 0.7, 0); c.fill();
  } else if (P.frost) {
    c.rotate(ang); c.fillStyle = '#BFEAFF'; c.beginPath(); c.moveTo(rc * 1.8, 0); c.lineTo(0, -rc * 0.8); c.lineTo(-rc * 1.6, 0); c.lineTo(0, rc * 0.8); c.closePath(); c.fill(); c.stroke();
    c.strokeStyle = '#FFFFFF'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(rc * 1.1, -rc * 0.15); c.lineTo(-rc * 0.6, -rc * 0.35); c.stroke();
  } else if (P.poison) {
    c.fillStyle = '#8BE04A'; c.beginPath(); wArc(c, 0, 0, rc * 1.05); c.fill(); c.stroke();
    c.fillStyle = '#5FA82E'; c.beginPath(); wArc(c, rc * 0.3, rc * 0.25, rc * 0.35); c.fill();
    c.fillStyle = 'rgba(255,255,255,.85)'; c.beginPath(); wArc(c, -rc * 0.35, -rc * 0.35, rc * 0.28); c.fill();
  } else if (P.chain) {
    c.rotate(ang); c.fillStyle = '#FFE45C'; c.beginPath(); c.moveTo(rc * 1.6, -rc * 0.2); c.lineTo(rc * 0.1, -rc * 1.1); c.lineTo(rc * 0.2, -rc * 0.25); c.lineTo(-rc * 1.6, rc * 0.2); c.lineTo(-rc * 0.1, rc * 1.1); c.lineTo(-rc * 0.2, rc * 0.25); c.closePath(); c.fill(); c.stroke();
  } else {
    // a spinning four-point magic star in the caster's colour
    c.rotate(now * 9 + (s.x + s.y) * 0.01); var R1 = rc * 1.55, R2 = rc * 0.55;
    c.fillStyle = s.col; c.beginPath(); for (var i = 0; i < 8; i++) { var a = i * Math.PI / 4, rr = i % 2 ? R2 : R1; if (!i) c.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); } c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#FFF9EC'; c.beginPath(); wArc(c, 0, 0, rc * 0.38); c.fill();
  }
  c.restore();
}
// hand-drawn round shapes: no perfect circles or ellipses anywhere (the user asked); the wobble is fixed per size so a shape never flickers
function wEll(c, x, y, rx, ry, rot) {
  rx = Math.abs(rx); ry = Math.abs(ry); if (rx < 2.2 && ry < 2.2) { c.moveTo(x + rx, y); c.ellipse(x, y, rx, ry, rot || 0, 0, 7); return; }
  var n = 9, sd = 1.7, cr = Math.cos(rot || 0), sr = Math.sin(rot || 0), P = [];
  for (var i = 0; i < n; i++) { var a = i / n * Math.PI * 2 + 0.25 * Math.sin(sd + i), kk = 1 + 0.085 * Math.sin(sd * 1.3 + i * 2.7) + 0.045 * Math.sin(sd * 0.7 + i * 5.3), px = Math.cos(a) * rx * kk, py = Math.sin(a) * ry * kk; P.push([x + px * cr - py * sr, y + px * sr + py * cr]); }
  var m0 = [(P[n - 1][0] + P[0][0]) / 2, (P[n - 1][1] + P[0][1]) / 2]; c.moveTo(m0[0], m0[1]);
  for (i = 0; i < n; i++) { var q = P[i], nx = P[(i + 1) % n]; c.quadraticCurveTo(q[0], q[1], (q[0] + nx[0]) / 2, (q[1] + nx[1]) / 2); }
  c.closePath();
}
function wArc(c, x, y, r) { wEll(c, x, y, r, r * 0.97, 0.4); }
// a wobbly part of a round edge that joins the current path, like arc()
function wArcE(c, x, y, rx, ry, a0, a1) {
  if (a1 < a0) a1 += Math.PI * 2; var n = Math.max(4, Math.round((a1 - a0) * 2.2)), P = [];
  for (var i = 0; i <= n; i++) { var a = a0 + (a1 - a0) * i / n, k = (i === 0 || i === n) ? 1 : 1 + 0.09 * Math.sin(1.7 + i * 2.7); P.push([x + Math.cos(a) * rx * k, y + Math.sin(a) * ry * k]); }
  c.lineTo(P[0][0], P[0][1]);
  for (i = 1; i < n; i++) c.quadraticCurveTo(P[i][0], P[i][1], (P[i][0] + P[i + 1][0]) / 2, (P[i][1] + P[i + 1][1]) / 2);
  c.lineTo(P[n][0], P[n][1]);
}
function rrect(c, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function star(c, x, y, r) { for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; if (!i) c.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); else c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } c.closePath(); }
function shade(hex, k) { var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; function f(v) { return Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k); } return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')'; }
var SND = { ctx: null, last: {}, on: null };
function snd(kind, vol) {
  try {
    if (!(SND.on ? SND.on() : false)) return;
    var nowMs = Date.now(); if (nowMs - (SND.last[kind] || 0) < 45) return; SND.last[kind] = nowMs;
    var A = SND.ctx || (SND.ctx = new (window.AudioContext || window.webkitAudioContext)()); if (A.state === 'suspended') A.resume();
    var t = A.currentTime, v = (vol || 1) * 0.5;
    function tone(type, f0, f1, dur, g, at) { var o = A.createOscillator(), gn = A.createGain(); o.type = type; o.frequency.setValueAtTime(f0, t + (at || 0)); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + (at || 0) + dur); gn.gain.setValueAtTime(0.0001, t + (at || 0)); gn.gain.exponentialRampToValueAtTime(g * v, t + (at || 0) + 0.008); gn.gain.exponentialRampToValueAtTime(0.0001, t + (at || 0) + dur); o.connect(gn); gn.connect(A.destination); o.start(t + (at || 0)); o.stop(t + (at || 0) + dur + 0.02); }
    function noise(dur, g, hp) { var n = Math.floor(A.sampleRate * dur), b = A.createBuffer(1, n, A.sampleRate), d = b.getChannelData(0); for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n); var src = A.createBufferSource(), f = A.createBiquadFilter(), gn = A.createGain(); src.buffer = b; f.type = 'lowpass'; f.frequency.value = hp || 1200; gn.gain.value = g * v; src.connect(f); f.connect(gn); gn.connect(A.destination); src.start(t); }
    if (kind === 'pew') tone('square', 880, 330, 0.09, 0.05);
    else if (kind === 'power') { tone('sawtooth', 300, 1200, 0.18, 0.07); noise(0.15, 0.12, 2500); }
    else if (kind === 'hit') { noise(0.08, 0.25, 900); tone('triangle', 220, 90, 0.08, 0.12); }
    else if (kind === 'ouch') { tone('square', 300, 120, 0.16, 0.08); noise(0.1, 0.25, 700); }
    else if (kind === 'boom') { noise(0.45, 0.5, 500); tone('sine', 120, 40, 0.4, 0.3); }
    else if (kind === 'poof') { noise(0.3, 0.3, 1500); tone('triangle', 500, 120, 0.3, 0.1); }
    else if (kind === 'orb') { tone('sine', 660, 0, 0.09, 0.12); tone('sine', 990, 0, 0.14, 0.12, 0.07); }
    else if (kind === 'tick') tone('sine', 700, 0, 0.08, 0.12);
    else if (kind === 'go') { tone('square', 523, 0, 0.1, 0.08); tone('square', 1046, 0, 0.22, 0.08, 0.09); }
    else if (kind === 'win') { [523, 659, 784, 1046].forEach(function (f, i) { tone('square', f, 0, 0.16, 0.07, i * 0.1); }); }
  } catch (e) {}
}
function emptyP() { var o = {}; POWERS.forEach(function (p) { o[p.id] = 0; }); return o; }

// -- the game --
function start(o) {
  injectCss(); wizArtLoad();
  var S = Object.assign({}, STR, o.strings || {});
  CATFN = o.drawCat || null; SKINLIST = o.skins || null; SND.on = typeof o.sound === 'function' ? o.sound : null;
  function skinAt(k) { return SKINLIST && SKINLIST.length ? SKINLIST[((k | 0) % SKINLIST.length + SKINLIST.length) % SKINLIST.length] : null; }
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
      cdBolt: 0, cdBomb: 0, cdDash: 0, cdShield: 0, wins: 0, kills: 0, deaths: 0, sseq: 0, lastBy: '', lastAt: -99, left: false, buf: [], rx: 0, ry: 0, ra: 0, moving: false, shield: false, ai: null, youLabel: S.you, poseAt: Date.now(), picks: {}, P: emptyP(), skin: skinAt(mine ? o.mySkin : bot ? idx : 0) };
    W[uid] = w; list.push(w); if (mine) me = w;
  }
  var lastCnt = -1, rounds = {}, deaths = {}, curN = -1, map = null, mapImg = null, mapK = 0, shots = [], zones = [], fx = [], sessionOver = false, stopped = false, endRes = null, startedAt = Date.now();
  function roundStart(n) { if (n >= MAX_ROUNDS) return null; if (n === 0) return t0 + LEAD_MS; var e = rounds[n - 1]; return e ? e.at + ROUND_GAP_MS : null; }
  function roundOf(nw) { var n = 0; while (true) { var s = roundStart(n + 1); if (s === null || s > nw) return n; n++; } }
  function phase(n, nw) { var A = roundStart(n); if (nw < A + PICK_MS) return 'pick'; if (nw < A + PICK_MS + COUNT_MS) return 'count'; return rounds[n] ? 'over' : 'fight'; }
  function fightT(n, nw) { return (nw - (roundStart(n) + PICK_MS + COUNT_MS)) / 1000; }
  function powersOf(w, n) { var P = emptyP(); Object.keys(w.picks).forEach(function (k) { if (+k === n) { var id = POWERS[w.picks[k]] && POWERS[w.picks[k]].id; if (id) P[id]++; } }); return P; }
  function enterRound(n) {
    curN = n; map = genMap((seed ^ Math.imul(n + 1, 0x85EBCA6B)) >>> 0); mapK = 0; shots = []; zones = [];
    list.forEach(function (w) {
      if (w.bot && w.picks[n] === undefined) { var bo = offers(seed, w.uid, n); w.picks[n] = bo[Math.floor(Math.random() * bo.length)]; }
      w.P = emptyP(); w.hold = null;
      var sp = map.spawns[(w.idx + n) % map.spawns.length];
      w.x = w.rx = sp.x; w.y = w.ry = sp.y; w.a = w.ra = Math.atan2(MH / 2 - sp.y, MW / 2 - sp.x); w.buf = [];
      w.maxHp = HPMAX; w.hp = w.maxHp; w.alive = !w.left && !(deaths[n] && (w.uid in deaths[n])); w.lastBy = ''; w.lastAt = -99;
      w.cdBolt = w.cdBomb = w.cdDash = w.cdShield = 0; w.shieldUntil = w.dashUntil = w.protUntil = -99; w.stormAcc = 0; w.air = false; w.slowUntil = w.poisonUntil = -99; w.slowK = 0; w.dotAcc = 0;
    });
    makeOrbs(n); list.forEach(function (w) { w.claimWait = null; });
    resize(); renderBoard(); showPick(n);
  }

  // -- sizing: the whole arena on screen --
  var dpr = 1, cw = 0, ch = 0, scale = 1, offX = 0, offY = 0;
  function resize() {
    var r = rootEl.getBoundingClientRect(); cw = Math.max(200, r.width); ch = Math.max(200, r.height); dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    var top, bot, side = touch ? 6 : 12;
    var land = touch && cw > ch * 1.2; rootEl.classList.toggle('land', land);   // phone on its side: arena fills the height, board/stick/fire sit at the sides
    if (land) { top = 8; bot = watch ? 8 : 30; side = watch ? 6 : Math.min(240, Math.max(150, cw * 0.22)); }
    else if (touch && !watch) { top = 40 + 23 * Math.min(list.length, 8); bot = 214; }
    else { top = cw > ch * 1.25 ? 16 : 40 + 23 * Math.min(list.length, 8); bot = 74; }
    if (!touch && cw > ch * 1.25) side = 250;   // wide screens: the board sits beside the arena
    scale = Math.min((cw - side * 2) / MW, (ch - top - bot) / MH);
    if (touch && !watch && !land && scale < 0.5) { top = 100; bot = 190; scale = Math.min((cw - side * 2) / MW, (ch - top - bot) / MH); }
    offX = (cw - MW * scale) / 2; offY = top + Math.max(0, (ch - top - bot - MH * scale) / 2);
    rootEl.style.setProperty('--maptop', Math.round(offY) + 'px');
    var k = Math.min(3, scale * dpr); if (map && Math.abs(k - mapK) > 0.05) { mapK = k; mapImg = paintMap(map, k, seed + curN); }
  }
  window.addEventListener('resize', resize);

  // -- input --
  var keys = {}, mouse = { x: 0, y: 0, down: false, has: false }, stick = { id: null, ox: 0, oy: 0, dx: 0, dy: 0 }, aimT = { id: null, ox: 0, oy: 0, dx: 0, dy: 0, at: 0, moved: false };
  // keys by physical position (e.code), so WASD works on any keyboard language (Hebrew included); all keys are let go when the window loses focus
  var CODEK = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyQ: 'q', KeyE: 'e', KeyF: 'f', ArrowUp: 'arrowup', ArrowDown: 'arrowdown', ArrowLeft: 'arrowleft', ArrowRight: 'arrowright', Space: ' ', ShiftLeft: 'shift', ShiftRight: 'shift' };
  function keyOf(e) { return CODEK[e.code] || (e.key || '').toLowerCase(); }
  function kd(e) { var k = keyOf(e); if (k === ' ' || k.indexOf('arrow') === 0) e.preventDefault(); if (e.repeat && keys[k]) return; keys[k] = true; }
  function ku(e) { keys[keyOf(e)] = false; if (!e.shiftKey) keys.shift = false; }
  function releaseAll() { keys = {}; mouse.down = false; }
  function visRel() { if (document.hidden) releaseAll(); }
  window.addEventListener('keydown', kd); window.addEventListener('keyup', ku); window.addEventListener('blur', releaseAll); document.addEventListener('visibilitychange', visRel);
  function toWorld(px, py) { return { x: (px - offX) / scale, y: (py - offY) / scale }; }
  function pd(e) {
    var r = rootEl.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, btn = e.target.closest && e.target.closest('.wz-b');
    if (e.target.closest && e.target.closest('.wz-card')) return;
    if (e.pointerType === 'mouse') { if (btn) { act(btn.getAttribute('data-k')); e.preventDefault(); return; } mouse.x = px; mouse.y = py; mouse.has = true; if (e.button === 0) mouse.down = true; return; }
    e.preventDefault();
    try { rootEl.setPointerCapture(e.pointerId); } catch (_) {}   // keep this finger's moves even if the thing under it is redrawn
    if (btn) { var k = btn.getAttribute('data-k'); if (k === 'fire') { aimT.id = e.pointerId; aimT.ox = px; aimT.oy = py; aimT.dx = aimT.dy = 0; aimT.at = Date.now(); aimT.moved = false; } else act(k); return; }
    if (px < cw * 0.55 && e.pointerId !== aimT.id) { stick.id = e.pointerId; stick.ox = px; stick.oy = py; stick.dx = stick.dy = 0; elStick.style.left = (px - 62) + 'px'; elStick.style.top = (py - 62) + 'px'; elStick.style.bottom = 'auto'; }
  }
  // a new left-side touch always takes the stick, so a lost finger can't freeze movement
  function pm(e) {
    var r = rootEl.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (e.pointerType === 'mouse') { mouse.x = px; mouse.y = py; mouse.has = true; if (!(e.buttons & 1)) mouse.down = false; return; }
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
  function pIndex(id) { for (var i = 0; i < POWERS.length; i++) if (POWERS[i].id === id) return i; return -1; }
  function oneP(id) { var P = emptyP(); if (id) P[id] = 1; return P; }
  // a cast: a plain bolt, or, when holding a power, that power's one shot (then the hand is free again)
  function lobTarget(w, a) {   // where a thrown power ball will land (the same rule for casting and for the preview)
    var tx, ty;
    if (w === me && !touch && mouse.has) { var wp = toWorld(mouse.x, mouse.y); tx = wp.x; ty = wp.y; }
    else if (w === me && touch && aimT.id !== null && aimT.moved) { var dd = clamp(hyp(aimT.dx, aimT.dy) * 3.2, BOMB.minD, BOMB.maxD); tx = w.x + Math.cos(a) * dd; ty = w.y + Math.sin(a) * dd; }
    else { var e = nearestEnemy(w, BOMB.maxD + 80, false); if (e) { tx = e.rx; ty = e.ry; } else { tx = w.x + Math.cos(a) * 180; ty = w.y + Math.sin(a) * 180; } }
    var ba = Math.atan2(ty - w.y, tx - w.x), bd = clamp(hyp(tx - w.x, ty - w.y), BOMB.minD, BOMB.maxD);
    return { a: ba, d: bd, x: w.x + Math.cos(ba) * bd, y: w.y - 6 + Math.sin(ba) * bd };
  }
  function fire(w, a) {
    if (!w.alive || !fighting() || w.air) return; var t = ft(); if (t < w.cdBolt) return;
    var pid = w.hold; w.cdBolt = t + BOLT.cd * (pid ? 1.6 : 1); w.a = a;
    if (pid) { w.hold = null; w.P = emptyP(); burst(w.x, w.y - 6, PCOL[pid] || '#fff', 18); if (w === me) shake = Math.max(shake, 5); }
    if (w === me) snd(pid ? 'power' : 'pew');
    if (pid && LOB[pid]) {
      var lt = lobTarget(w, a), ba = lt.a, bd = lt.d;
      spawnShot(w, 1, w.x, w.y - 6, ba, bd, 0, oneP(pid));
      if (w === me && net) net.shot({ k: ++w.sseq, x: w.x, y: w.y - 6, a: ba, t: 1, d: bd, p: pIndex(pid) });
      return;
    }
    var x = w.x + Math.cos(a) * 18, y = w.y - 6 + Math.sin(a) * 18;
    spawnShot(w, 0, x, y, a, 0, 0, oneP(pid));
    if (w === me && net) { var sh = { k: ++w.sseq, x: x, y: y, a: a, t: 0 }; if (pid) sh.p = pIndex(pid); net.shot(sh); }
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
  function spawnShot(w, kind, x, y, a, d, age, P) {
    P = P || emptyP(); var col = COLORS[w.idx % COLORS.length];
    if (kind === 1) {
      var s1 = { kind: 1, owner: w.uid, P: P, col: col, x: x, y: y, sx: x, sy: y, a: a, d: d, age: 0, fly: BOMB.fly * (P.meteor ? 0.8 : 1), rad: BOMB.rad * (1 + 0.9 * P.meteor + 0.4 * P.quake + 0.2 * P.hole), dmg: BOMB.dmg * (1 + 0.9 * P.meteor + 0.4 * P.quake + 0.4 * P.hole), done: false };
      shots.push(s1); if (age > 0) stepShot(s1, Math.min(age, 0.3)); return;
    }
    var isPow = POWERS.some(function (q) { return P[q.id]; }), n = 1 + 6 * P.barrage, spread = 0.13;
    for (var i = 0; i < n; i++) {
      var aa = a + (i - (n - 1) / 2) * spread;
      var s = { kind: 0, owner: w.uid, P: P, col: boltCol(P, col), x: x, y: y, vx: Math.cos(aa) * BOLT.speed, vy: Math.sin(aa) * BOLT.speed, age: 0, done: false, trail: [], r: BOLT.r * (isPow ? 2.2 : 1), dmg: BOLT.dmg * (isPow ? (P.barrage ? 1.5 : 2.2) : 1), bounce: 7 * P.bounce, homing: P.homing, life: BOLT.life * (P.bounce ? 3 : P.homing ? 1.8 : 1) };
      shots.push(s); if (age > 0) stepShot(s, Math.min(age, 0.3));
    }
    if (!(age > 0)) { fx.push({ ring: true, x: x, y: y, t: 0, life: 0.16, r: isPow ? 20 : 12, col: '#FFF9EC' }); burst(x, y, boltCol(P, col), isPow ? 8 : 3); }
  }
  // a bolt is over: fire puddle, split shards
  function boltEnd(s, hitWall) {
    var P = s.P;
    if (P.fire && !s.child) zones.push({ kind: 'fire', x: s.x, y: s.y, r: 48, t0: ft(), life: 5, dps: 26, owner: s.owner });
    if (P.split && !s.child) {
      var base = Math.atan2(s.vy, s.vx) + (hitWall ? Math.PI : 0), m = 8 * P.split;
      for (var i = 0; i < m; i++) { var aa = base + i * Math.PI * 2 / m, px = s.x - s.vx * 0.012, py = s.y - s.vy * 0.012;
        shots.push({ kind: 0, child: true, bounced: true, owner: s.owner, P: P, col: '#D98CFF', x: px, y: py, vx: Math.cos(aa) * BOLT.speed * 0.8, vy: Math.sin(aa) * BOLT.speed * 0.8, age: 0, done: false, trail: [], r: 4, dmg: 16, bounce: 0, homing: 0, life: 0.45 }); }
    }
  }
  function dmgText(x, y, n, big) { fx.push({ txt: '-' + Math.round(n), x: x + 24 + (Math.random() - 0.5) * 8, y: y + 8, vx: 0, vy: -55, t: 0, life: 0.85, big: !!big }); }
  function onHit(s, w) {   // every device: a bolt hit wizard w (damage only where w is local)
    var P = s.P;
    snd(w === me ? 'ouch' : 'hit', w === me ? 1 : 0.6);
    w.flash = 0.12; w.hitT = 0.16; if (w.local) dmgText(w.rx, w.ry - 34, s.dmg, s.r > BOLT.r * 1.5);
    fx.push({ pow: true, x: s.x, y: s.y, t: 0, life: 0.16, r: s.r > BOLT.r * 1.5 ? 16 : 11, col: s.col });
    if (w.local) hurt(w, s.dmg, s.owner, s);
    if (P.chain && !s.child) {
      var from = w, done = [w.uid];
      for (var j = 0; j < P.chain + 4; j++) {
        var nx = null, bd = 240; list.forEach(function (o2) { if (done.indexOf(o2.uid) >= 0 || !o2.alive || o2.left) return; var d = hyp(o2.rx - from.rx, o2.ry - from.ry); if (d < bd) { bd = d; nx = o2; } });
        if (!nx) break; done.push(nx.uid);
        fx.push({ bolt: true, x: from.rx, y: from.ry - 8, x2: nx.rx, y2: nx.ry - 8, t: 0, life: 0.25, col: '#FFE45C' });
        if (nx.local) { hurt(nx, 26, s.owner, null); dmgText(nx.rx, nx.ry - 34, 26, false); } nx.hitT = 0.16;
        from = nx;
      }
    }
  }
  function pastPos(w, ms) { var h = w.hist, t = Date.now() - ms; if (!h || !h.length) return null; for (var i = h.length - 1; i >= 0; i--) if (h[i].t <= t) return h[i]; return h[0]; }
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
        if (s.bounce > 0) { s.bounce--; s.bounced = true; var bx = wallAtP(nx, s.y + 6), by = wallAtP(s.x, ny + 6); if (bx) s.vx = -s.vx; if (by) s.vy = -s.vy; if (!bx && !by) { s.vx = -s.vx; s.vy = -s.vy; } poof(s.x, s.y, '#2EE6A6', 4); continue; }
        s.done = true; poof(s.x, s.y, s.col, 9); boltEnd(s, true); break;
      }
      s.x = nx; s.y = ny;
      for (var j = 0; j < list.length; j++) {
        var w = list[j]; if ((w.uid === s.owner && !s.bounced) || !w.alive || w.left || w.air) continue;   // a spell that bounced off a wall can hit its own caster
        var past = (w === me && s.owner !== w.uid) ? pastPos(w, 190) : null;
        if (hyp(s.x - w.rx, s.y - (w.ry - 6)) < R + s.r || (past && hyp(s.x - past.x, s.y - (past.y - 6)) < R + s.r)) { s.done = true; poof(s.x, s.y, s.col, 12); onHit(s, w); boltEnd(s, false); break; }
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
    poof(s.x, s.y, P.meteor ? '#FF5A1F' : '#FF9A3D', P.meteor ? 40 : 26); fx.push({ ring: true, x: s.x, y: s.y, t: 0, life: 0.45, r: s.rad, col: '#FFB35C' }); shake = Math.max(shake, P.meteor ? 9 : 5); snd('boom', P.meteor ? 1 : 0.7);
    list.forEach(function (w) { if (!w.local || !w.alive || w.air) return; var d = hyp(w.x - s.x, w.y - s.y); if (d < s.rad + R) hurt(w, s.dmg * (1 - 0.45 * clamp(d / s.rad, 0, 1)), s.owner, null); });
    if (P.meteor) zones.push({ kind: 'fire', x: s.x, y: s.y, r: s.rad * 0.9, t0: ft(), life: 3.2 + 0.8 * P.meteor, dps: 18 + 5 * P.meteor, owner: s.owner, big: true });
    if (P.quake) zones.push({ kind: 'quake', x: s.x, y: s.y, r: s.rad * 1.15, t0: ft(), life: 2.8 + 0.6 * P.quake, dps: 8, slow: Math.min(0.75, 0.5 + 0.1 * P.quake), owner: s.owner, seed: Math.random() * 1000 });
  }
  function hurt(w, dmg, by, s) {
    if (!w.alive || !fighting() || w.air) return; var t = ft();
    if (t < w.shieldUntil || t < w.protUntil) { burst(w.x, w.y - 6, '#9EE8FF', 6); return; }
    w.hp -= dmg; if (by !== 'storm') { w.lastBy = by; w.lastAt = t; }
    if (s && s.P.frost) { w.slowUntil = t + 3.5; w.slowK = Math.max(w.slowK || 0, 0.85); }
    if (s && s.P.poison) { w.poisonUntil = t + 5; w.poisonDps = 14; w.poisonBy = by; }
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
        if (!w.local || !w.alive || w.air) return;   // your own fire, quake and black hole hurt you too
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
    w.hp = 0; w.alive = false; burst(w.x, w.y - 6, COLORS[w.idx % COLORS.length], 30); poof(w.x, w.y - 6, '#FFF9EC', 12); spirit(w.x, w.y); shake = Math.max(shake, 5); snd('poof');
    if (w === me && net) { sendPose(true); net.death(curN, by); }
    else onDeath(w.uid, curN, by);
  }
  function onDeath(victim, n, by) {
    var v = W[victim]; if (!v) return;
    deaths[n] = deaths[n] || {}; if (victim in deaths[n]) return; deaths[n][victim] = by;
    v.deaths++; if (by && by !== victim && W[by]) W[by].kills++;
    if (n === curN) { v.alive = false; if (!v.local) { burst(v.rx, v.ry - 6, COLORS[v.idx % COLORS.length], 24); spirit(v.rx, v.ry); snd('poof', 0.7); } addFeed(by && by !== victim && W[by] ? W[by] : null, v, by === victim); }
    renderBoard();
  }
  function addFeed(k, v, self) {
    var d = document.createElement('div');
    function nm(w) { return '<b style="color:' + shade(COLORS[w.idx % COLORS.length], -0.4) + '">' + esc(w === me ? S.you : w.name) + '</b>'; }
    d.innerHTML = k ? nm(k) + '<em>\u2726</em>' + nm(v) : self ? nm(v) + '<em>\u21BA</em>' + esc(S.self || 'own spell') : nm(v) + '<em>\u2601</em>' + esc(S.storm);
    elFeed.appendChild(d); while (elFeed.children.length > 4) elFeed.removeChild(elFeed.firstChild);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 4100);
  }
  function onEnd(n, w, at) {
    if (rounds[n]) return; rounds[n] = { w: w, at: at };
    if (W[w]) W[w].wins++;
    if (n === curN) {
      var who = W[w];
      ann(!who ? S.draw : who === me ? S.youRound : S.roundWin.replace('{name}', who.name), true, ROUND_GAP_MS - 400);
      if (who) snd(who === me ? 'win' : 'go');
      if (n >= MAX_ROUNDS - 1) setTimeout(function () { if (!stopped) finishSession(true); }, ROUND_GAP_MS - 300);   // the match is at most 10 rounds
      if (who) { var CF = ['#FF5A36', '#FFC531', '#3FC4A8', '#4C8DFF', '#FF7BA6', '#6B5BFF']; for (var ci = 0; ci < 70; ci++) { var rr2 = Math.random(); fx.push({ conf: true, x: who.rx, y: who.ry - 24, vx: (Math.random() - 0.5) * 420, vy: -160 - rr2 * 300, rot: rr2 * 6, vr: (Math.random() - 0.5) * 16, t: 0, life: 1.5 + rr2 * 0.7, col: CF[ci % CF.length], s: 3 + rr2 * 3 }); } }
    }
    else if (n >= MAX_ROUNDS - 1) finishSession(true);
    renderBoard();
  }

  // -- picking a power --
  var pickShown = -1, cardEls = [];
  function showPick(n) {
    return;
    pickShown = n; var off = offers(seed, me.uid, n);
    elPick.querySelector('h3').textContent = S.round.replace('{n}', n + 1) + ' \u00b7 ' + S.pick;
    var wrap = elPick.querySelector('.wz-cards'); wrap.innerHTML = ''; cardEls = [];
    off.forEach(function (pi, i) {
      var p = POWERS[pi], el = document.createElement('button'); el.type = 'button'; el.className = 'wz-card'; el.style.setProperty('--rc', RARITY_COL[p.r]);
      el.innerHTML = '<em>' + esc(S['rarity' + p.r]) + '</em><canvas width="200" height="200"></canvas><b dir="auto">' + esc(S['p_' + p.id]) + '</b><span dir="auto">' + esc(S['d_' + p.id]) + '</span>';
      el.addEventListener('click', function () { pickCard(i); });
      var cc = el.querySelector('canvas').getContext('2d'); cc.scale(2.5, 2.5); var Pp = emptyP(); Pp[p.id] = 1; var demo = { rx: 40, ry: 58, ra: 0.3, idx: me.idx, moving: true, hp: 1, maxHp: 1, name: '', shield: false, prot: false };
      el._draw = function (tt) { cc.clearRect(0, 0, 80, 80); powerIcon(cc, p.id, 40, 40 + Math.sin(tt * 3 + i) * 2, 26); };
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
    if (me.hold) { var hp0 = POWERS[pIndex(me.hold)]; h = '<span style="color:' + RARITY_COL[hp0.r] + '">' + esc(S.next.replace('{p}', S['p_' + me.hold])) + '</span>'; }
    if (elMine._h !== h) { elMine._h = h; elMine.innerHTML = h; }
  }


  // -- power orbs on the floor: the same places, times and powers on every device; the first to touch one gets it (write-once claim) --
  var orbs = [], claims = {};
  function makeOrbs(n) {
    orbs = [];
    for (var i = 0; i < PICKUP.max; i++) {
      var r = rng32((seed ^ Math.imul(n + 7, 0x27D4EB2D) ^ Math.imul(i + 1, 0x165667B1)) >>> 0), tx = 0, ty = 0;
      for (var tr = 0; tr < 40; tr++) { tx = 1 + Math.floor(r() * (GW - 2)); ty = 1 + Math.floor(r() * (GH - 2)); if (!map.wall(tx, ty)) break; }
      var x0 = r() * 10, rar = x0 < RARITY_W[0] ? 0 : x0 < RARITY_W[0] + RARITY_W[1] ? 1 : 2, pool = [];
      POWERS.forEach(function (p) { if (p.r === rar) pool.push(p.id); });
      orbs.push({ i: i, x: tx * T + T / 2, y: ty * T + T / 2, t: PICKUP.first + i * PICKUP.every, pid: pool[Math.floor(r() * pool.length)] });
    }
  }
  function orbLive(o) { var t = ft(); return fighting() && t >= o.t && t < o.t + PICKUP.life && !claims[curN + '_' + o.i]; }
  function nearestOrb(w, maxD) { var b = null, bd = maxD; orbs.forEach(function (o) { if (!orbLive(o)) return; var d = hyp(o.x - w.x, o.y - w.y); if (d < bd) { bd = d; b = o; } }); return b; }
  function tryClaims() {
    list.forEach(function (w) {
      if (w.claimWait && Date.now() - w.claimAt > 2500) w.claimWait = null;   // no answer (write refused): let them try again
      if (!w.local || !w.alive || w.left || w.air || w.hold || w.claimWait) return;
      orbs.forEach(function (o) {
        if (w.hold || w.claimWait || !orbLive(o) || hyp(o.x - w.x, o.y - w.y) > R + PICKUP.r) return;
        if (net && w === me) { w.claimWait = curN + '_' + o.i; w.claimAt = Date.now(); net.claim(curN, o.i); } else onClaim(curN, o.i, w.uid);
      });
    });
  }
  function onClaim(n, i, u) {
    var key = n + '_' + i; if (me && me.claimWait === key) me.claimWait = null;
    if (claims[key]) return; claims[key] = u;
    if (n !== curN || !orbs[i]) return;
    var o = orbs[i], w = W[u]; poof(o.x, o.y, PCOL[o.pid] || '#fff', 16);
    if (w && w.alive && !w.left) { w.hold = o.pid; if (w === me) snd('orb'); if (w === me) ann(S.next.replace('{p}', S['p_' + o.pid]), true, 1100); }
  }
  function drawOrbs(tnow) {
    orbs.forEach(function (o) {
      if (!orbLive(o)) return;
      var age = ft() - o.t, k = clamp(Math.min(age / 0.4, (PICKUP.life - age) / 0.8), 0, 1), rar = POWERS[pIndex(o.pid)].r, bob = Math.sin(tnow * 3 + o.i) * 2.5, col = PCOL[o.pid];
      ctx.save(); ctx.globalAlpha = k;
      ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); wEll(ctx, o.x, o.y + 9, 13 - bob * 0.8, 4.5, 0); ctx.fill();
      if (rar === 2) { ctx.save(); ctx.translate(o.x, o.y - 10 + bob); ctx.rotate(tnow * 1.5); ctx.fillStyle = 'rgba(255,197,49,.45)'; for (var rb = 0; rb < 6; rb++) { ctx.rotate(Math.PI / 3); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-5, -26); ctx.lineTo(5, -26); ctx.closePath(); ctx.fill(); } ctx.restore(); }
      drawPotion(ctx, o.pid, o.x, o.y - 10 + bob, 1.35 * (0.7 + 0.3 * k), tnow);
      ctx.font = '800 9px "M PLUS Rounded 1c",system-ui,sans-serif'; ctx.textAlign = 'center'; var lt = S['p_' + o.pid], lw = ctx.measureText(lt).width + 10;
      rrect(ctx, o.x - lw / 2, o.y + 17, lw, 13, 6.5); ctx.fillStyle = '#1D1A16'; ctx.fill(); ctx.fillStyle = '#fff'; ctx.fillText(lt, o.x, o.y + 26.5);
      ctx.restore();
    });
  }

  // -- network in --
  if (net) {
    net.on('pose', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local || !v) return;
      w.buf.push({ t: typeof v.at === 'number' ? v.at : now(), x: v.x, y: v.y, a: v.a }); if (w.buf.length > 12) w.buf.shift();
      if (typeof v.hp === 'number' && v.hp < w.hp - 0.5 && w.alive && fighting()) dmgText(w.rx, w.ry - 34, w.hp - v.hp, w.hp - v.hp > 25);
      w.poseAt = Date.now(); w.hp = v.hp; w.shield = !!(v.f & 2); w.prot = !!(v.f & 4); w.air = !!(v.f & 8); if (typeof v.sk === 'number') w.skin = skinAt(v.sk);
    });
    net.on('shot', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local || !w.alive) return;
      if (!fighting()) { if (curN >= 0 && phase(curN, now()) === 'count') early.push(e); return; }
      var age = Math.max(0, (now() - (typeof v.at === 'number' ? v.at : now())) / 1000); if (age > 1) return;
      var pid = typeof v.p === 'number' && POWERS[v.p] ? POWERS[v.p].id : null; if (pid) { w.hold = null; }
      spawnShot(w, v.t === 1 ? 1 : 0, v.x, v.y, v.a, v.d || 0, age, oneP(pid));
    });
    net.on('death', function (e) { onDeath(e.uid, e.n, e.by); });
    net.on('claim', function (e) { onClaim(e.n, e.i, e.u); });
    net.on('end', function (e) { onEnd(e.n, e.w, typeof e.at === 'number' ? e.at : now()); });
    net.on('leave', function (e) { var w = W[e.uid]; if (w) { w.left = true; w.alive = false; renderBoard(); } });
  }
  var early = [];   // spells that arrived a moment before this device's round started
  var lastPose = 0;
  function sendPose(force) {
    if (!net || !me) return; var n = Date.now(), gap = fighting() ? 100 : 1000; if (!force && n - lastPose < gap) return; lastPose = n;
    var t = fighting() ? ft() : -99; net.pose({ x: me.x, y: me.y, a: me.a, hp: Math.min(me.hp, 400), f: (me.alive ? 1 : 0) | (t < me.shieldUntil ? 2 : 0) | (t < me.protUntil ? 4 : 0) | (me.air ? 8 : 0), sk: o.mySkin | 0 });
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
    if (t > ai.next || ai.next - t > 5) { ai.next = t + 0.4 + Math.random() * 0.3; ai.tgt = nearestEnemy(w, 2000, false); ai.strafe = Math.random() < 0.5 ? 1 : -1; var po = !w.hold && nearestOrb(w, 260), goal = outside ? c : po ? po : !ai.tgt ? c : { x: ai.tgt.rx, y: ai.tgt.ry }; ai.path = path(w.x, w.y, goal.x, goal.y); ai.pi = 0; }
    if (ai.fireAt - t > 5) ai.fireAt = 0;
    var po0 = null, e = ai.tgt, mvx = 0, mvy = 0, seeE = e && e.alive && los(w.x, w.y - 6, e.rx, e.ry - 6);
    if (seeE && !outside && !(po0 = !w.hold && nearestOrb(w, 260))) {
      var a = Math.atan2(e.ry - w.y, e.rx - w.x), d = hyp(e.rx - w.x, e.ry - w.y); w.a = a + (Math.random() - 0.5) * 0.3;
      mvx = Math.cos(a + Math.PI / 2) * ai.strafe + (d > 220 ? Math.cos(a) : d < 110 ? -Math.cos(a) : 0); mvy = Math.sin(a + Math.PI / 2) * ai.strafe + (d > 220 ? Math.sin(a) : d < 110 ? -Math.sin(a) : 0);
      if (t > ai.fireAt) { fire(w, w.a); ai.fireAt = t + 0.4 + Math.random() * 0.45; }
      if (w.P.leap && t >= w.cdDash && d < 120 && Math.random() < 0.02) { w.dx = Math.cos(a + 1.6); w.dy = Math.sin(a + 1.6); w.leap = true; w.dashUntil = t + 0.45; w.cdDash = t + dashCd(w.P); }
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
  function spirit(x, y) { fx.push({ spirit: true, x: x, y: y - 14, vx: 0, vy: -38, t: 0, life: 1.4 }); }
  function poof(x, y, col, n) { burst(x, y, col, n); fx.push({ ring: true, x: x, y: y, t: 0, life: 0.22, r: 14, col: col }); }
  var boardKey = '';
  var headCache = {};
  function catHead(w) {   // a small picture of the player's own cat for the scoreboard
    if (!CATFN || !w.skin) return '';
    var key = w.skin.id || JSON.stringify(w.skin).length + '_' + w.idx; if (headCache[key]) return headCache[key];
    try { var hc = document.createElement('canvas'); hc.width = hc.height = 48; var g = hc.getContext('2d'); CATFN(g, { x: 24, y: 30, sx: 1.9, sy: 1.9, eye: 0.3, skin: w.skin, mood: 'idle' }); headCache[key] = hc.toDataURL(); } catch (e) { headCache[key] = ''; }
    return headCache[key];
  }
  function renderBoard() {
    var rows = list.slice().sort(function (a, b) { return (b.wins - a.wins) || (b.kills - a.kills) || (a.idx - b.idx); });
    var h = rows.map(function (w, i) {
      return '<li class="' + (w === me ? 'me ' : '') + (w.left ? 'left ' : '') + (!w.alive ? 'dead' : '') + '"><em>' + (i + 1) + '</em><i style="background:' + COLORS[w.idx % COLORS.length] + '">' + (catHead(w) ? '<img alt="" src="' + catHead(w) + '">' : '') + '</i><span dir="auto">' + esc(w === me ? S.you : w.name) + '</span><small>\u2726' + w.kills + '</small><b>' + ICON.trophy + w.wins + '</b></li>';
    }).join('');
    if (h !== boardKey) { boardKey = h; elBoard.innerHTML = h; }
  }
  var annKey = '', annT = 0;
  function ann(txt, sub, ms) { if (annKey === txt) return; annKey = txt; elAnn.textContent = txt; elAnn.className = 'wz-ann show' + (sub ? ' sub' : ''); clearTimeout(annT); annT = setTimeout(function () { elAnn.className = 'wz-ann'; annKey = ''; }, ms || 900); }
  var hintShown = false;
  function hud() {
    var nw = now(), ph = phase(curN, nw), A = roundStart(curN);
    elRoundS.textContent = S.round.replace('{n}', (curN + 1) + '/' + MAX_ROUNDS);
    var tt = '';
    if (ph === 'pick') tt = String(Math.max(0, Math.ceil((A + PICK_MS - nw) / 1000)));
    else if (ph === 'fight') { var tl = Math.floor(ft()); tt = Math.floor(tl / 60) + ':' + ('0' + tl % 60).slice(-2); }
    if (elRoundB.textContent !== tt) elRoundB.textContent = tt;
    var stormOn = ph === 'fight' && ft() > STORM.start - 3; elStorm.textContent = S.stormClosing; elStorm.className = 'wz-storm' + (stormOn ? ' show' : '');
    if (ph === 'count') { var cn = Math.ceil((A + PICK_MS + COUNT_MS - nw) / 1000); ann(String(cn), false, 700); if (cn !== lastCnt) { lastCnt = cn; snd('tick'); } }
    else if (ph === 'fight' && ft() < 0.8) { ann(S.go, false, 800); if (lastCnt !== 0) { lastCnt = 0; snd('go'); } }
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
    if (live && early.length) { var eq = early; early = []; eq.forEach(function (e) { var w = W[e.uid], v = e.v; if (!w || !w.alive) return; var age = Math.max(0, Math.min(0.3, (now() - (typeof v.at === 'number' ? v.at : now())) / 1000)); var pid = typeof v.p === 'number' && POWERS[v.p] ? POWERS[v.p].id : null; if (pid) w.hold = null; spawnShot(w, v.t === 1 ? 1 : 0, v.x, v.y, v.a, v.d || 0, age, oneP(pid)); }); }
    if (!live && ph !== 'count') early = [];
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
      if (w === me) { (w.hist = w.hist || []).push({ t: Date.now(), x: w.x, y: w.y }); if (w.hist.length > 40) w.hist.shift(); }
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
      var nx, ny;
      if (rt >= p1.t) { var pv = b2.length > 1 ? b2[b2.length - 2] : p1, ex = Math.min(rt - p1.t, 160), dtp = Math.max(1, p1.t - pv.t); nx = p1.x + (p1.x - pv.x) / dtp * ex; ny = p1.y + (p1.y - pv.y) / dtp * ex; if (wallAtP(nx, ny + 6)) { nx = p1.x; ny = p1.y; } p0 = p1; k = 1; }
      else { nx = p0.x + (p1.x - p0.x) * k; ny = p0.y + (p1.y - p0.y) * k; }
      w.moving = hyp(nx - w.rx, ny - w.ry) > 0.3; w.rx = nx; w.ry = ny;
      var da = p1.a - p0.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; w.ra = p0.a + da * k;
    });
    shots.forEach(function (s) { stepShot(s, dt); }); shots = shots.filter(function (s) { return !s.done; });
    fx.forEach(function (f) { f.t += dt; if (f.ring || f.bolt || f.pow) return; if (f.conf) { f.vy += 420 * dt; f.vx *= 0.985; f.rot += f.vr * dt; f.x += f.vx * dt; f.y += f.vy * dt; return; } if (f.txt || f.spirit) { f.y += f.vy * dt; f.vy *= 0.965; return; } f.x += f.vx * dt; f.y += f.vy * dt; f.vx *= 0.9; f.vy *= 0.9; }); fx = fx.filter(function (f) { return f.t < f.life; });
    list.forEach(function (w) {
      if (w.flash > 0) w.flash -= dt; if (w.hitT > 0) w.hitT -= dt;
      // little dust puffs at the feet while walking
      if (w.alive && !w.left && w.moving && !w.air && Math.random() < dt * 9) fx.push({ x: w.rx + (Math.random() - 0.5) * 12, y: w.ry + 13, vx: (Math.random() - 0.5) * 30, vy: -14, t: 0, life: 0.4, col: 'rgba(255,255,255,.8)', s: 3.2, soft: true });
    });
    if (live) tryClaims();
    stepZones(dt);
    checkEnd(); checkSession();
    draw(ph, nowP / 1000);
    if (nowP - lastHud > 90) { lastHud = nowP; hud(); renderBoard(); }
  }
  function draw(ph, tnow) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    var sx = 0, sy = 0; if (shake > 0) { sx = (Math.random() - 0.5) * shake; sy = (Math.random() - 0.5) * shake; shake *= 0.86; if (shake < 0.3) shake = 0; }
    var k = scale * dpr; ctx.setTransform(k, 0, 0, k, (offX + sx) * dpr, (offY + sy) * dpr);
    if (mapImg && !mapImg._art && wizArt()) mapImg = paintMap(map, mapK, seed + curN);   // art arrived after the arena was painted
    if (mapImg) { ctx.fillStyle = '#1D1A16'; ctx.fillRect(9, 9, MW, MH); ctx.drawImage(mapImg, 0, 0, MW, MH); ctx.lineWidth = 5; ctx.strokeStyle = '#1D1A16'; ctx.strokeRect(-2.5, -2.5, MW + 5, MH + 5); }
    list.forEach(function (w) { if (w.alive || w.left || ph !== 'fight' && ph !== 'over') return; var x = w.rx, y = w.ry; ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); wEll(ctx, x, y + 10, 12, 4, 0); ctx.fill(); ctx.fillStyle = '#E4DCCB'; ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(x - 9, y + 10); ctx.lineTo(x - 9, y - 6); wArcE(ctx, x, y - 6, 9, 9, Math.PI, 0); ctx.lineTo(x + 9, y + 10); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.fillStyle = COLORS[w.idx % COLORS.length]; ctx.fillRect(x - 1.5, y - 10, 3, 12); ctx.fillRect(x - 5, y - 6, 10, 3); });
    zones.forEach(function (z) {
      var t = fighting() ? ft() : z.t0, age = t - z.t0, k = clamp(1 - age / z.life, 0, 1), fadeIn = clamp(age / 0.15, 0, 1);
      ctx.save(); ctx.globalAlpha = Math.min(1, k * 3) * fadeIn;
      if (z.kind === 'fire') {
        var g = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, z.r); g.addColorStop(0, 'rgba(255,200,80,.55)'); g.addColorStop(0.6, 'rgba(255,90,20,.35)'); g.addColorStop(1, 'rgba(160,20,0,0)'); ctx.fillStyle = g; ctx.beginPath(); wArc(ctx, z.x, z.y, z.r); ctx.fill();
        var nf = z.big ? 9 : 4; for (var i = 0; i < nf; i++) { var ang = i * 2.4 + z.t0 * 7, rr = (i / nf) * z.r * 0.75, fx0 = z.x + Math.cos(ang) * rr, fy0 = z.y + Math.sin(ang) * rr * 0.6, fh = (6 + 4 * Math.sin(tnow * 12 + i * 1.3)) * (z.big ? 1.4 : 1); ctx.fillStyle = i % 2 ? '#FFB02E' : '#FF5A1F'; ctx.beginPath(); ctx.moveTo(fx0 - 3.5, fy0); ctx.quadraticCurveTo(fx0 + Math.sin(tnow * 9 + i) * 2, fy0 - fh * 2, fx0 + 3.5, fy0); ctx.closePath(); ctx.fill(); }
      } else if (z.kind === 'quake') {
        ctx.fillStyle = 'rgba(90,60,30,.45)'; ctx.beginPath(); wArc(ctx, z.x, z.y, z.r); ctx.fill();
        ctx.strokeStyle = 'rgba(40,24,10,.85)'; ctx.lineWidth = 2.2; ctx.beginPath(); for (var c2 = 0; c2 < 7; c2++) { var ca = z.seed + c2 * 0.9, cr = z.r * 0.95; ctx.moveTo(z.x, z.y); ctx.lineTo(z.x + Math.cos(ca + 0.2) * cr * 0.5, z.y + Math.sin(ca + 0.2) * cr * 0.5); ctx.lineTo(z.x + Math.cos(ca) * cr, z.y + Math.sin(ca) * cr); } ctx.stroke();
        for (var rk = 0; rk < 6; rk++) { var ra = z.seed * 3 + rk * 1.1, rd = z.r * (0.3 + (rk % 3) * 0.22), rx2 = z.x + Math.cos(ra) * rd, ry2 = z.y + Math.sin(ra) * rd, up = Math.min(1, age * 6) * (5 + rk % 3 * 2); ctx.fillStyle = '#8A6A48'; ctx.strokeStyle = '#3A2614'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(rx2 - 5, ry2 + 2); ctx.lineTo(rx2 - 2, ry2 - up); ctx.lineTo(rx2 + 3, ry2 - up * 0.7); ctx.lineTo(rx2 + 5, ry2 + 2); ctx.closePath(); ctx.fill(); ctx.stroke(); }
      } else if (z.kind === 'hole') {
        var hr = z.r * (0.35 + 0.65 * Math.min(1, age * 3)), g2 = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, hr); g2.addColorStop(0, 'rgba(0,0,0,1)'); g2.addColorStop(0.25, 'rgba(20,0,40,.95)'); g2.addColorStop(0.6, 'rgba(120,50,220,.35)'); g2.addColorStop(1, 'rgba(120,50,220,0)'); ctx.fillStyle = g2; ctx.beginPath(); wArc(ctx, z.x, z.y, hr); ctx.fill();
        ctx.strokeStyle = 'rgba(200,150,255,.7)'; ctx.lineWidth = 2; for (var sp = 0; sp < 4; sp++) { ctx.beginPath(); for (var u = 0; u < 1; u += 0.05) { var aa2 = -tnow * 6 + sp * Math.PI / 2 + u * 5, r3 = hr * (1 - u) * 0.9; if (u === 0) ctx.moveTo(z.x + Math.cos(aa2) * r3, z.y + Math.sin(aa2) * r3); else ctx.lineTo(z.x + Math.cos(aa2) * r3, z.y + Math.sin(aa2) * r3); } ctx.stroke(); }
      }
      ctx.restore();
    });
    drawOrbs(tnow);
    shots.forEach(function (s) { if (s.kind !== 1) return; var tx = s.sx + Math.cos(s.a) * s.d, ty = s.sy + Math.sin(s.a) * s.d; ctx.strokeStyle = 'rgba(255,140,60,.55)'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]); ctx.beginPath(); wArc(ctx, tx, ty + 6, s.rad * 0.9); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); wEll(ctx, s.x, s.y + 8, 8, 3, 0); ctx.fill(); });
    list.filter(function (w) { return w.alive && !w.left; }).sort(function (a, b) { return a.ry - b.ry; }).forEach(function (w) {
      if (w.air) { ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); wEll(ctx, w.rx, w.ry + 13, 10, 3.5, 0); ctx.fill(); var oy = w.ry; w.ry -= 18; drawWizard(ctx, w, tnow, w === me, oneP(w.hold)); w.ry = oy; }
      else drawWizard(ctx, w, tnow, w === me, oneP(w.hold));
      if (w.flash > 0) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.beginPath(); wArc(ctx, w.rx, w.ry - 6, 18); ctx.fill(); ctx.restore(); }
      if (ph === 'over' && rounds[curN] && rounds[curN].w === w.uid) { ctx.fillStyle = '#FFD45C'; ctx.beginPath(); star(ctx, w.rx, w.ry - 70, 9); ctx.fill(); }
    });
    ctx.save();
    shots.forEach(function (s) {
      if (s.kind === 1) { var y = s.y - (s.h || 0), rr = 7 * (s.rad / BOMB.rad); ctx.fillStyle = '#FF8A2B'; ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 2.5; ctx.beginPath(); wArc(ctx, s.x, y, rr); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#FFE0A0'; ctx.beginPath(); wArc(ctx, s.x - rr * 0.3, y - rr * 0.3, rr * 0.35); ctx.fill(); return; }
      var tr = s.trail, rc = s.r + 1.5; ctx.strokeStyle = s.col; ctx.lineCap = 'round';
      for (var i = 2; i < tr.length; i += 2) { if (i % 6 === 0) { ctx.globalAlpha = i / tr.length * 0.9; ctx.fillStyle = '#FFF9EC'; ctx.beginPath(); wArc(ctx, tr[i] + Math.sin(i + tnow * 20) * 3, tr[i + 1] + Math.cos(i + tnow * 20) * 3, 1.6); ctx.fill(); } ctx.globalAlpha = i / tr.length * 0.45; ctx.lineWidth = rc * 1.2 * i / tr.length; ctx.beginPath(); ctx.moveTo(tr[i - 2], tr[i - 1]); ctx.lineTo(tr[i], tr[i + 1]); ctx.stroke(); }
      ctx.globalAlpha = 1; drawBolt(ctx, s, rc, tnow);
      if (s.owner && s.bounced) { ctx.strokeStyle = '#FF4D6D'; ctx.lineWidth = 1.5; ctx.beginPath(); wArc(ctx, s.x, s.y, rc + 3.5); ctx.stroke(); }
    });
    fx.forEach(function (f) {
      var k2 = 1 - f.t / f.life;
      if (f.bolt) { ctx.globalAlpha = k2; ctx.strokeStyle = f.col; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(f.x, f.y); for (var q = 1; q < 6; q++) { var u2 = q / 6; ctx.lineTo(f.x + (f.x2 - f.x) * u2 + (Math.random() - 0.5) * 14, f.y + (f.y2 - f.y) * u2 + (Math.random() - 0.5) * 14); } ctx.lineTo(f.x2, f.y2); ctx.stroke(); }
      else if (f.ring) { ctx.globalAlpha = k2; ctx.strokeStyle = f.col; ctx.lineWidth = 3 * k2 + 1; ctx.beginPath(); wArc(ctx, f.x, f.y, f.r * (1 - k2 * 0.7)); ctx.stroke(); }
      else if (f.pow) { ctx.globalAlpha = 1; ctx.fillStyle = '#FFF9EC'; ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 2; ctx.beginPath(); for (var pi2 = 0; pi2 < 16; pi2++) { var pa2 = pi2 * Math.PI / 8 + f.x, pr2 = (pi2 % 2 ? 0.45 : 1) * f.r * (0.7 + 0.6 * (1 - k2)); if (!pi2) ctx.moveTo(f.x + Math.cos(pa2) * pr2, f.y + Math.sin(pa2) * pr2); else ctx.lineTo(f.x + Math.cos(pa2) * pr2, f.y + Math.sin(pa2) * pr2); } ctx.closePath(); ctx.fill(); ctx.stroke(); }
      else if (f.conf) { ctx.globalAlpha = Math.min(1, k2 * 3); ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.rot); ctx.fillStyle = f.col; ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 1; ctx.fillRect(-f.s, -f.s * 0.45, f.s * 2, f.s * 0.9); ctx.strokeRect(-f.s, -f.s * 0.45, f.s * 2, f.s * 0.9); ctx.restore(); }
      else if (f.spirit) { ctx.globalAlpha = Math.min(1, k2 * 2); var gx = f.x + Math.sin(f.t * 6) * 4, gy = f.y; ctx.fillStyle = '#FFF9EC'; ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 2; ctx.beginPath(); wArcE(ctx, gx, gy, 9, 9, Math.PI, 0); ctx.lineTo(gx + 9, gy + 10); for (var gq = 0; gq < 3; gq++) { ctx.quadraticCurveTo(gx + 9 - gq * 6 - 1.5, gy + 6, gx + 9 - gq * 6 - 3, gy + 10); ctx.quadraticCurveTo(gx + 9 - gq * 6 - 4.5, gy + 14, gx + 9 - gq * 6 - 6, gy + 10); } ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#1D1A16'; ctx.beginPath(); wArc(ctx, gx - 3.2, gy - 1, 1.6); wArc(ctx, gx + 3.2, gy - 1, 1.6); ctx.fill(); }
      else if (f.txt) { ctx.globalAlpha = Math.min(1, k2 * 2.5); ctx.font = '900 ' + (f.big ? 17 : 13) + 'px "M PLUS Rounded 1c",system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.lineJoin = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = '#1D1A16'; ctx.strokeText(f.txt, f.x, f.y); ctx.fillStyle = f.big ? '#FFC531' : '#FFF9EC'; ctx.fillText(f.txt, f.x, f.y); }
      else if (f.ghost) { ctx.globalAlpha = k2 * 0.35; ctx.fillStyle = f.col; ctx.beginPath(); wArc(ctx, f.x, f.y, f.s + 4); ctx.fill(); }
      else if (f.soft) { ctx.globalAlpha = k2 * 0.8; ctx.fillStyle = f.col; ctx.beginPath(); wArc(ctx, f.x, f.y, f.s * k2 + 0.5); ctx.fill(); }
      else { ctx.globalAlpha = k2; if (f.rot === undefined) f.rot = Math.random() * 6; var ds = f.s * k2 + 0.8, dc = Math.cos(f.rot + f.t * 8), dsn = Math.sin(f.rot + f.t * 8); ctx.fillStyle = f.col; ctx.beginPath(); ctx.moveTo(f.x + dc * ds * 1.6, f.y + dsn * ds * 1.6); ctx.lineTo(f.x - dsn * ds * 0.7, f.y + dc * ds * 0.7); ctx.lineTo(f.x - dc * ds * 1.6, f.y - dsn * ds * 1.6); ctx.lineTo(f.x + dsn * ds * 0.7, f.y - dc * ds * 0.7); ctx.closePath(); ctx.fill(); if (ds > 2.2) { ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 1.1; ctx.stroke(); } }
    });
    ctx.restore(); ctx.globalAlpha = 1;
    if (me && me.alive && ph === 'fight' && (!touch || (aimT.id !== null && aimT.moved))) {
      ctx.save(); ctx.strokeStyle = 'rgba(29,26,22,.45)'; ctx.lineWidth = 2.5; ctx.setLineDash([4, 7]); ctx.lineCap = 'round';
      if (me.hold && LOB[me.hold]) {
        // a thrown power ball: a dotted arc to where it lands, and the blast area drawn on the floor
        var L = lobTarget(me, me.a), P1 = oneP(me.hold), rad = BOMB.rad * (1 + 0.9 * P1.meteor + 0.4 * P1.quake + 0.2 * P1.hole), sx0 = me.x, sy0 = me.y - 6, hh = 36 + L.d * 0.16;
        ctx.beginPath(); ctx.moveTo(sx0, sy0); for (var q = 1; q <= 16; q++) { var u = q / 16; ctx.lineTo(sx0 + (L.x - sx0) * u, sy0 + (L.y - sy0) * u - Math.sin(u * Math.PI) * hh); } ctx.stroke();
        ctx.setLineDash([7, 6]); ctx.lineDashOffset = -tnow * 30; ctx.fillStyle = 'rgba(255,90,54,.16)'; ctx.strokeStyle = PCOL[me.hold] || '#FF5A36'; ctx.lineWidth = 3;
        ctx.beginPath(); wEll(ctx, L.x, L.y + 6, rad, rad * 0.8, 0); ctx.fill(); ctx.stroke();
        ctx.setLineDash([]); ctx.strokeStyle = '#1D1A16'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(L.x - 7, L.y + 1); ctx.lineTo(L.x + 7, L.y + 11); ctx.moveTo(L.x + 7, L.y + 1); ctx.lineTo(L.x - 7, L.y + 11); ctx.stroke();
      } else if (me.hold === 'bounce') {
        // a bouncing spell: show its path off the walls
        var bx = me.x + Math.cos(me.a) * 18, by = me.y - 6 + Math.sin(me.a) * 18, vx = Math.cos(me.a), vy = Math.sin(me.a), left = 520, bn = 0;
        ctx.beginPath(); ctx.moveTo(bx, by);
        while (left > 0 && bn < 4) { var nx2 = bx + vx * 6, ny2 = by + vy * 6; if (wallAtP(nx2, ny2 + 6)) { var hx = wallAtP(nx2, by + 6), hy = wallAtP(bx, ny2 + 6); if (hx) vx = -vx; if (hy) vy = -vy; if (!hx && !hy) { vx = -vx; vy = -vy; } bn++; ctx.lineTo(bx, by); continue; } bx = nx2; by = ny2; left -= 6; }
        ctx.lineTo(bx, by); ctx.strokeStyle = PCOL.bounce; ctx.lineWidth = 3; ctx.stroke();
      } else { ctx.beginPath(); ctx.moveTo(me.x + Math.cos(me.a) * 22, me.y - 6 + Math.sin(me.a) * 22); ctx.lineTo(me.x + Math.cos(me.a) * 100, me.y - 6 + Math.sin(me.a) * 100); ctx.stroke(); }
      ctx.restore();
    }
    if (ph === 'fight' || ph === 'over') {
      var sr = stormR(ph === 'fight' ? ft() : fightT(curN, rounds[curN] ? rounds[curN].at : now()));
      if (sr < hyp(MW, MH) / 2 + 10) { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, MW, MH); ctx.clip(); ctx.fillStyle = 'rgba(29,26,22,.30)'; ctx.beginPath(); ctx.rect(0, 0, MW, MH); wArc(ctx, MW / 2, MH / 2, Math.max(1, sr)); ctx.fill('evenodd'); ctx.strokeStyle = '#FF5A36'; ctx.lineWidth = 3; ctx.setLineDash([14, 8]); ctx.lineDashOffset = -tnow * 40; ctx.beginPath(); wArc(ctx, MW / 2, MH / 2, Math.max(1, sr)); ctx.stroke(); ctx.restore(); }
    }
  }
  function finishSession(full) {
    if (sessionOver) return; sessionOver = true; shots = [];
    var res = resolveLocal(); endRes = res;
    elEnd.querySelector('h2').textContent = me && res.winners.indexOf(me.uid) >= 0 ? S.youWon : S.results;
    elEnd.querySelector('p').textContent = full ? S.round.replace('{n}', MAX_ROUNDS + '/' + MAX_ROUNDS) : S.alone;
    elEnd.querySelector('ol').innerHTML = res.ranking.map(function (x) {
      var w = W[x.uid], col = w ? COLORS[w.idx % COLORS.length] : '#888';
      return '<li class="' + (w === me ? 'me ' : '') + (x.left ? 'left' : '') + '"><em>' + x.rank + '</em><i style="background:' + col + '"></i><span dir="auto">' + esc(w === me ? S.you : x.name) + '</span>' + (res.winners.indexOf(x.uid) >= 0 ? '<u>' + esc(S.winner) + '</u>' : '') + '<b>' + x.score + ' ' + esc(plu(S.wins, x.score, S.plRule)) + '</b><small>\u2726' + x.kills + '</small></li>';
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
      window.removeEventListener('resize', resize); window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', releaseAll); document.removeEventListener('visibilitychange', visRel);
      window.removeEventListener('pointermove', pm); window.removeEventListener('pointerup', pu); window.removeEventListener('pointercancel', pu);
      if (rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    },
    state: function () { return { round: curN, phase: curN >= 0 ? phase(curN, now()) : '', over: sessionOver, result: endRes, wizards: list.map(function (w) { return { uid: w.uid, x: Math.round(w.x), y: Math.round(w.y), hold: w.hold || '', slow: w.slowK || 0, wins: w.wins, kills: w.kills, hp: Math.round(w.hp), alive: w.alive, P: Object.keys(w.P).filter(function (k) { return w.P[k]; }).join(',') }; }) }; },
    ended: function () { return sessionOver; }
  };
}

var WizGame = { start: start, drawWizard: drawWizard, drawPotion: drawPotion, powerIcon: powerIcon, setCat: function (f, s) { CATFN = f; SKINLIST = s; }, genMap: genMap, offers: offers, POWERS: POWERS, COLORS: COLORS };
root.WizGame = WizGame; root.WizNet = WizNet;
if (typeof module !== 'undefined' && module.exports) module.exports = { WizGame: WizGame, WizNet: WizNet };
})(typeof window !== 'undefined' ? window : globalThis);
