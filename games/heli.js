/* Side Mission - Chopper Strike (room game id 'heli'). A side-view night battlefield, 2-10 players in two teams, one match of up to 2:00.
 *
 * OMEGA (air, red) shares one helicopter: the first air player is the pilot (moves it, nose gun), the others are door gunners (aim + shoot).
 * ALPHA (ground, blue) are soldiers on the ground. Next to cover a soldier can HIDE: no damage at all, but no shooting and a meter that runs out.
 * The chopper has one shared health bar. Last team standing wins; when the time runs out the team with more health left (in %) wins.
 *
 * Sync (rooms/<code>/heli): cfg {seed,t0,n,ver,players}; p/<uid> pose (~10 Hz; the pilot's pose carries the chopper: x, y, hp);
 * s/<uid> my latest shot {k,x,y,a,t} (t 1 = rocket / grenade); d/<uid>/0 {by,at} a soldier's death, written by the soldier's own device;
 * e/0 {w,by,at} the end ('air' | 'ground' | '' = draw), write-once, by whichever device sees it first; l/<uid> {at} left.
 * Damage is decided where the target lives: a soldier's device for the soldier, the pilot's device for the chopper.
 *
 *   HeliNet.create({ db, ts, roomCode, uid, t0, players })   HeliNet.startUpdates(code, seed, list, TS)   HeliNet.resolve(cfg, data)
 *   HeliGame.start({ mount, net|null, me, players, seed, t0, clock, strings, bots, watch, onEnd, drawCat, skins, mySkin, sound }) -> { stop(), state(), ended() }
 */
(function (root) {
'use strict';

// -- tuning --
var WW = 2400, GY = 880, TOPY = 40;
var LEAD_MS = 2500, COUNT_MS = 3000, FIGHT_S = 120, END_GAP_MS = 2800, ROUND_GAP_MS = 5000, ROUNDS = 2, VER = 2, MAX_PLAYERS = 10;
var SOL = { speed: 210, hp: 100, jump: 560, grav: 1500 };
var GUN = { speed: 1150, dmg: 7, cd: 0.15, life: 1.3, spread: 0.035 };
var ROCKET = { speed: 720, dmg: 45, rad: 85, cd: 4.5, life: 2 };
var NADE = { speed: 860, dmg: 40, rad: 95, cd: 4.5, fuse: 1.6, grav: 620 };
var COVER = { max: 10, regen: 0.8, reach: 32 };
var ONE_V_ONE = { dmg: 0.6, heliHp: 400 };   // one soldier on the ground: easier for them
var HELI = { speed: 330, acc: 950, minY: 130, maxY: 540, hpBase: 300, hpPer: 260 };
var CREW = ['rocket', 'repair', 'bomb', 'shield'], PCD = { rocket: 2.2, repair: 7, bomb: 2.4, shield: 12 }, BOMB = { dmg: 55, rad: 95, grav: 700 }, SHIELD_S = 3, REPAIR_K = 0.12;
var SEATS = [[6, 20], [-18, 21], [28, 21], [-40, 21]], HS = 1.25, SS = 1.4;
var AIRC = '#FF5A36', GRC = '#4C8DFF', OL = '#141826';

var STR = {
  you: 'You', lastTeam: 'LAST TEAM STANDING', alpha: 'ALPHA', omega: 'OMEGA', pilot: 'PILOT', gunner: 'GUNNER', soldier: 'SOLDIER',
  rolePilot: 'You fly the chopper', roleGunner: 'You shoot from the chopper door', roleSoldier: 'You fight on the ground',
  cover: 'COVER', grenade: 'GRENADE', rocket: 'ROCKET', fire: 'FIRE', hiding: 'HIDING', go: 'Fight!',
  airWins: 'OMEGA wins!', groundWins: 'ALPHA wins!', tie: 'Draw!', youWon: 'You won!', results: 'Results', kills: 'kill|kills', winner: 'Winner',
  impact: 'IMPACT!', rpg: 'ROCKET!', nade: 'GRENADE!', critical: 'CRITICAL!', down: 'CHOPPER DOWN!', timeUp: 'TIME!', noCover: 'Get next to cover to hide',
  out: 'You are out. Watch your team!', heliDown: 'took down the chopper', left: 'left',
  youWin: 'You won!', youLose: 'You lost', round: 'Round {n}/2', swap: 'Round 2: teams swap!', roundWins: 'round|rounds', roleCrew: 'Your power: {p}',
  pRocket: 'MISSILES', pRepair: 'REPAIR', pBomb: 'BOMBS', pShield: 'SHIELD', repaired: '+HP', shielded: 'SHIELD!', rotate: 'Turn your phone sideways to play', rotateBtn: 'Full screen', rotateSkip: 'Play like this', coverOut: 'COVER OVER!',
  hintKeysS: 'A D to move · W to jump · mouse to aim · click to shoot · E grenade · Shift to hide behind cover',
  hintKeysP: 'WASD to fly · mouse to aim · click to shoot · E rocket', hintKeysG: 'mouse to aim · click to use your power',
  hintTouchS: 'Left thumb moves (push up to jump) · hold FIRE to shoot, drag it to aim · drag GRENADE to aim, let go to throw · COVER next to cover hides you',
  hintTouchP: 'Left thumb flies the chopper · hold FIRE to shoot, drag it to aim · drag ROCKET to aim, let go to fire', hintTouchG: 'Press your power button (drag it to aim)'
};

// -- helpers --
function rng32(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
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
function poly(c, p) { c.beginPath(); c.moveTo(p[0], p[1]); for (var i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]); c.closePath(); }
function fillP(c, p, col, ol, lw) { poly(c, p); c.fillStyle = col; c.fill(); if (ol) { c.strokeStyle = ol; c.lineWidth = lw || 2; c.lineJoin = 'round'; c.stroke(); } }
// a lumpy n-sided stone shape (never a perfect circle)
function jag(c, x, y, r, n, s, j, ry) { c.beginPath(); for (var i = 0; i < n; i++) { var a = i / n * Math.PI * 2 + s, k = 1 - j + j * ((Math.sin(s * 7.3 + i * 2.17) + 1) / 2) * 2; var px = x + Math.cos(a) * r * k, py = y + Math.sin(a) * (ry || r) * k; if (!i) c.moveTo(px, py); else c.lineTo(px, py); } c.closePath(); }
function mix(a, b, k) { var x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16); function ch(s) { return Math.round(((x >> s) & 255) * (1 - k) + ((y >> s) & 255) * k); } return 'rgb(' + ch(16) + ',' + ch(8) + ',' + ch(0) + ')'; }
function rrect(c, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function shieldPath(c, x, y, s) { poly(c, [x, y - 9 * s, x + 7.5 * s, y - 6 * s, x + 6.5 * s, y + 3 * s, x, y + 9 * s, x - 6.5 * s, y + 3 * s, x - 7.5 * s, y - 6 * s]); }

// -- teams: half the players (rounded down) fly; from the seed, so every device agrees --
function teamsOf(cfg, n) {
  var P = (cfg && cfg.players) || {}, ids = Object.keys(P).sort(function (a, b) { return P[a].i - P[b].i; }), r = rng32(((cfg && cfg.seed) ^ 0x7EA3) >>> 0), sh = ids.slice();
  for (var i = sh.length - 1; i > 0; i--) { var j = Math.floor(r() * (i + 1)), t = sh[i]; sh[i] = sh[j]; sh[j] = t; }
  var nA = Math.max(1, Math.floor(ids.length / 2)), team = {}, air = [], ground = [];
  sh.forEach(function (u, k) { team[u] = (k < nA) !== !!(n & 1) ? 'air' : 'ground'; });
  ids.forEach(function (u) { (team[u] === 'air' ? air : ground).push(u); });
  return { team: team, air: air, ground: ground };
}

// -- the world: rolling rocky ground, 7 covers, campfires, ruins (all from the seed) --
var KINDS = ['sand', 'rock', 'truck', 'wall', 'crates'];
var CDIM = { sand: [116, 40], rock: [140, 74], truck: [156, 62], wall: [92, 96], crates: [92, 58] };
function genWorld(seed) {
  var r = rng32((seed ^ 0xA11C) >>> 0), step = 100, n = Math.ceil(WW / step) + 2, pts = [], y = GY, i;
  for (i = 0; i < n; i++) { y += (r() - 0.5) * 30; y = clamp(y, GY - 46, GY + 26); y += (GY - y) * 0.18; pts.push(y); }
  function gy(x) { var f = clamp(x / step, 0, n - 1.001), k = Math.floor(f), u = f - k; return pts[k] * (1 - u) + pts[k + 1] * u; }
  var kinds = ['sand', 'rock', 'truck', 'wall', 'crates', 'sand', 'rock'];
  for (i = kinds.length - 1; i > 0; i--) { var j = Math.floor(r() * (i + 1)), t = kinds[i]; kinds[i] = kinds[j]; kinds[j] = t; }
  var covers = kinds.map(function (k, q) {
    var x = 190 + q * (WW - 380) / (kinds.length - 1) + (r() - 0.5) * 90, d = CDIM[k], base = Math.min(gy(x - d[0] / 2), gy(x), gy(x + d[0] / 2));   // stands on the highest ground under it; a dirt bank fills in below
    return { kind: k, x: x, w: d[0], h: d[1], base: base, top: base - d[1], s: r() * 10 };
  });
  var fires = [], rocks = [], ruins = [], peaks = [], stars = [], poles = [];
  for (i = 0; i < covers.length - 1; i++) if (r() < 0.75) { var fx = (covers[i].x + covers[i + 1].x) / 2 + (r() - 0.5) * 80; fires.push({ x: fx, y: gy(fx) - 3, s: r() * 10 }); }
  for (i = 0; i < 26; i++) { var rx = r() * WW; var rr0 = 6 + r() * 14; rocks.push({ x: rx, y: gy(rx) - rr0 * 0.55, r: rr0, s: r() * 10, n: 5 + Math.floor(r() * 3) }); }
  var bx = -100; while (bx < WW) { var bw = 70 + r() * 120; ruins.push({ x: bx, w: bw, h: 90 + r() * 190, s: r() * 10, win: r() }); bx += bw + 30 + r() * 140; }
  var px = -200; while (px < WW + 200) { peaks.push({ x: px, h: 70 + r() * 150 }); px += 220 + r() * 220; }
  for (i = 0; i < 160; i++) stars.push({ x: r(), y: r() * 0.62, s: 0.6 + r() * 1.6, tw: r() * 6 });
  for (i = 0; i < 4; i++) poles.push({ x: 300 + i * 560 + r() * 200, h: 150 + r() * 60, s: r() });
  return { gy: gy, pts: pts, step: step, covers: covers, fires: fires, rocks: rocks, ruins: ruins, peaks: peaks, stars: stars, poles: poles };
}

// -- standings: the winning team first, then kills --
function resolve(cfg, d) {
  var P = (cfg && cfg.players) || {}, rows = {}, E = (d && d.e) || {}, D = (d && d.d) || {}, L = (d && d.l) || {}, nr = 0;
  Object.keys(P).forEach(function (u) { rows[u] = { uid: u, i: P[u].i, name: P[u].name || '', wins: 0, kills: 0, deaths: 0, left: !!L[u] }; });
  for (var n = 0; n < ROUNDS; n++) {
    var T = teamsOf(cfg, n), e = E[n];
    if (e) { nr++; if (e.w) Object.keys(rows).forEach(function (u) { if (T.team[u] === e.w) rows[u].wins++; }); }
    Object.keys(D).forEach(function (v) { var x = D[v] && D[v][n]; if (!x || !rows[v]) return; rows[v].deaths++; if (x.by && x.by !== v && rows[x.by] && T.team[x.by] === 'air') rows[x.by].kills++; });
  }
  var list = Object.keys(rows).map(function (u) { return rows[u]; });
  list.sort(function (a, b) { return (b.wins - a.wins) || (b.kills - a.kills) || (a.deaths - b.deaths) || (a.i - b.i); });
  var rank = 0, prev = null;
  list.forEach(function (x, k) { if (!prev || x.wins !== prev.wins || x.kills !== prev.kills) rank = k + 1; x.rank = rank; prev = x; });
  var winners = list.filter(function (x) { return x.rank === 1 && x.wins > 0 && !x.left; }).map(function (x) { return x.uid; });
  return { ranking: list.map(function (x) { return { uid: x.uid, name: x.name, score: x.wins, wins: x.wins, kills: x.kills, deaths: x.deaths, left: x.left, rank: x.rank }; }), winners: winners, rounds: nr };
}
function roundEnd(cfg, e) { e = e || {}; if (e[ROUNDS - 1]) return 0; var k = 0; while (k < ROUNDS - 1 && e[k]) k++; return (k ? e[k - 1].at + ROUND_GAP_MS : cfg.t0 + LEAD_MS) + COUNT_MS + FIGHT_S * 1000; }

// -- network adapter (Firebase compat) --
var HeliNet = {
  VER: VER, MAX_PLAYERS: MAX_PLAYERS, LEAD_MS: LEAD_MS, COUNT_MS: COUNT_MS, FIGHT_S: FIGHT_S, resolve: resolve, teamsOf: teamsOf,
  roundEnd: roundEnd, ROUNDS: ROUNDS,
  startUpdates: function (code, seed, list, TS) {
    var u = {}, players = {};
    list.forEach(function (p, i) { players[p.uid] = { i: i, name: String(p.name || '').slice(0, 40) }; });
    u['rooms/' + code + '/heli/cfg'] = { seed: seed, t0: TS, n: list.length, ver: VER, players: players };
    u['rooms/' + code + '/games/current/status'] = 'active';
    return u;
  },
  create: function (o) {
    var lastK = 0, db = o.db, TS = o.ts, base = 'rooms/' + o.roomCode + '/heli/', uid = o.uid, offset = 0, gotOff = false, offs = [], subs = {}, pend = {}, closed = false, left = false;
    function ref(p) { return db.ref(base + p); }
    function emit(n, v) { if (!subs[n]) { (pend[n] || (pend[n] = [])).push(v); return; } subs[n].slice().forEach(function (cb) { try { cb(v); } catch (e) { console.warn('[Heli] ' + n, e); } }); }
    function listen(r, ev, cb) { r.on(ev, cb, function (e) { console.warn('[Heli] listener', e && e.message); }); offs.push(function () { try { r.off(ev, cb); } catch (e) {} }); }
    listen(db.ref('.info/serverTimeOffset'), 'value', function (s) { var v = s.val(); if (typeof v === 'number') { offset = v; gotOff = true; } });
    function pose(s) { if (s.key !== uid) emit('pose', { uid: s.key, v: s.val() }); }
    listen(ref('p'), 'child_added', pose); listen(ref('p'), 'child_changed', pose);
    function shot(s) { var v = s.val(); if (!v) return; if (s.key === uid) { if (typeof v.k === 'number' && v.k > lastK) lastK = v.k; return; } emit('shot', { uid: s.key, v: v }); }
    listen(ref('s'), 'child_added', shot); listen(ref('s'), 'child_changed', shot);
    (o.players || []).forEach(function (p) { listen(ref('d/' + p.uid), 'child_added', function (s) { var v = s.val(); if (v) emit('death', { uid: p.uid, n: +s.key, by: v.by || '' }); }); });
    listen(ref('e'), 'child_added', function (s) { var v = s.val(); if (v) emit('end', { n: +s.key, w: v.w || '', by: v.by || '', at: v.at }); });
    listen(ref('l'), 'child_added', function (s) { emit('leave', { uid: s.key }); });
    var poseBusy = 0, ended = {};
    return {
      clock: function () { return Date.now() + offset; },
      ready: function (ms) { return new Promise(function (res) { var a = Date.now(); (function w() { if (gotOff || Date.now() - a > (ms || 2500)) res(gotOff); else setTimeout(w, 40); })(); }); },
      on: function (n, cb) { (subs[n] || (subs[n] = [])).push(cb); var q = pend[n]; if (q) { delete pend[n]; q.forEach(function (v) { try { cb(v); } catch (e) { console.warn('[Heli] ' + n, e); } }); } },   // events that came in before the game listened are handed over
      pose: function (p) {
        if (closed || left || poseBusy > 6) return; poseBusy++;
        ref('p/' + uid).set({ x: Math.round(clamp(p.x, 0, WW)), y: Math.round(clamp(p.y, 0, 1200)), a: Math.round(p.a * 100) / 100, hp: Math.max(0, Math.round(p.hp)), f: p.f | 0, sk: p.sk | 0, at: TS }).then(function () { poseBusy--; }, function () { poseBusy--; });
      },
      shot: function (s) { if (closed || left) return; ref('s/' + uid).set({ k: ++lastK, x: Math.round(clamp(s.x, 0, WW)), y: Math.round(clamp(s.y, 0, 1200)), a: Math.round(s.a * 1000) / 1000, t: s.t, at: TS }).catch(function () {}); },
      death: function (n, by) { if (closed || left) return; ref('d/' + uid + '/' + n).set({ by: by || '', at: TS }).catch(function (e) { console.warn('[Heli] death', e && e.code); }); },
      end: function (n, w, by) { if (closed || left || ended[n]) return; ended[n] = 1; var v = { w: w || '', at: TS }; if (by) v.by = by; ref('e/' + n).set(v).catch(function () {}); },   // refused when another device was first: fine
      leave: function () { if (closed || left) return; left = true; ref('l/' + uid).set({ at: TS }).catch(function () {}); },
      close: function () { if (closed) return; closed = true; offs.forEach(function (f) { f(); }); offs = []; subs = {}; }
    };
  }
};

// -- styles (paper HUD over the night battlefield) --
var CSS = '.hc-root{position:absolute;inset:0;overflow:hidden;background:#0B1433;direction:ltr;touch-action:none;user-select:none;-webkit-user-select:none;font-family:var(--font,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);color:#1D1A16;cursor:crosshair}' +
  '.hc-cv{position:absolute;inset:0;width:100%;height:100%;display:block}' +
  '.hc-top{position:absolute;left:50%;top:calc(8px + env(safe-area-inset-top,0px));transform:translateX(-50%);background:#FFF9EC;border:2.5px solid #1D1A16;box-shadow:3px 3px 0 #1D1A16;border-radius:6px 14px 6px 14px;padding:3px 16px 4px;text-align:center;pointer-events:none;min-width:120px}' +
  '.hc-top small{display:block;font-size:10px;font-weight:900;letter-spacing:.08em;opacity:.7}.hc-top b{display:block;font-size:24px;font-weight:900;line-height:1.05;font-variant-numeric:tabular-nums}.hc-top b.low{color:#E2381B}' +
  '.hc-roster{position:absolute;left:calc(8px + env(safe-area-inset-left,0px));top:calc(8px + env(safe-area-inset-top,0px));display:flex;flex-direction:column;gap:4px;pointer-events:none;width:156px}' +
  '.hc-tm{background:rgba(255,249,236,.94);border:2px solid #1D1A16;border-radius:5px 10px 5px 10px;padding:3px 6px;box-shadow:2px 2px 0 #1D1A16}.hc-tm h4{margin:0 0 2px;font-size:11px;font-weight:900;letter-spacing:.06em;display:flex;justify-content:space-between;align-items:center}' +
  '.hc-tm h4 span{color:#fff;padding:0 6px;border-radius:3px 6px 3px 6px}.hc-tm.a h4 span{background:' + GRC + '}.hc-tm.o h4 span{background:' + AIRC + '}' +
  '.hc-row{display:flex;align-items:center;gap:4px;font-size:11px;font-weight:800;height:15px}.hc-row .n{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.hc-row.me .n{text-decoration:underline}.hc-row.dead{opacity:.45}.hc-row.dead .n{text-decoration:line-through}' +
  '.hc-row i{width:38px;height:6px;background:#1D1A16;border-radius:2px;position:relative;flex:none}.hc-row i b{position:absolute;left:1px;top:1px;bottom:1px;background:#3FC4A8;border-radius:1px}.hc-row i b.low{background:#FF5A36}.hc-row svg{width:11px;height:11px;flex:none}' +
  '.hc-hbar{height:9px;background:#1D1A16;border-radius:3px;position:relative;margin:1px 0 3px}.hc-hbar b{position:absolute;left:1.5px;top:1.5px;bottom:1.5px;background:#FFC531;border-radius:2px;transition:width .15s}.hc-hbar b.low{background:#FF5A36}' +
  '.hc-radar{position:absolute;right:calc(8px + env(safe-area-inset-right,0px));top:calc(86px + env(safe-area-inset-top,0px));width:150px;height:62px;pointer-events:none}' +
  '.hc-feed{position:absolute;left:calc(10px + env(safe-area-inset-left,0px));bottom:calc(12px + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;gap:3px;pointer-events:none;font-size:12px;font-weight:800}' +
  '.hc-feed div{background:rgba(255,249,236,.92);border:2px solid #1D1A16;border-radius:4px 8px 4px 8px;padding:1px 7px;animation:hcIn .2s ease-out}.hc-feed .a{color:#2456C8}.hc-feed .o{color:#D23A1C}@keyframes hcIn{from{transform:translateX(-12px);opacity:0}}' +
  '.hc-ann{position:absolute;left:50%;top:36%;transform:translate(-50%,-50%);font-size:58px;font-weight:900;color:#FFC531;-webkit-text-stroke:3px #1D1A16;text-shadow:4px 4px 0 #1D1A16;pointer-events:none;opacity:0;transition:opacity .15s;white-space:nowrap;text-align:center}.hc-ann.show{opacity:1}.hc-ann small{display:block;font-size:20px;-webkit-text-stroke:0;text-shadow:none;color:#FFF9EC;background:#1D1A16;padding:3px 12px;border-radius:4px 10px 4px 10px;margin-top:6px}' +
  '.hc-hint{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));width:max-content;max-width:min(560px,80%);text-align:center;font-size:12.5px;font-weight:800;background:#FFF9EC;border:2px solid #1D1A16;border-radius:5px 12px 5px 12px;padding:5px 12px;pointer-events:none;transition:opacity .5s}' +
  '.hc-stick{position:absolute;left:calc(22px + env(safe-area-inset-left,0px));bottom:calc(30px + env(safe-area-inset-bottom,0px));width:124px;height:124px;display:none;pointer-events:none;background:rgba(255,249,236,.16);border:2.5px solid rgba(255,249,236,.55);clip-path:polygon(30% 0,70% 0,100% 30%,100% 70%,70% 100%,30% 100%,0 70%,0 30%)}' +
  '.hc-stick i{position:absolute;left:50%;top:50%;width:54px;height:54px;margin:-27px 0 0 -27px;background:#FFF9EC;border:3px solid #1D1A16;clip-path:polygon(30% 0,70% 0,100% 30%,100% 70%,70% 100%,30% 100%,0 70%,0 30%)}' +
  '.hc-btns{position:absolute;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(22px + env(safe-area-inset-bottom,0px));width:210px;height:190px;pointer-events:none}' +
  '.hc-b{position:absolute;pointer-events:auto;border:3px solid #1D1A16;box-shadow:4px 4px 0 #1D1A16;color:#1D1A16;font:inherit;font-weight:900;font-size:11px;letter-spacing:.04em;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:0;cursor:pointer;overflow:hidden;touch-action:none}' +
  '.hc-b:active,.hc-b.on{transform:translate(2px,2px);box-shadow:2px 2px 0 #1D1A16}.hc-b svg{width:24px;height:24px;position:relative}.hc-b span{position:relative}.hc-b kbd{position:relative;font:inherit;font-size:9px;opacity:.6}' +
  '.hc-b .cd{position:absolute;left:0;right:0;bottom:0;height:0;background:rgba(29,26,22,.38)}' +
  '.hc-fire{right:0;bottom:0;width:96px;height:96px;background:#FF5A36;border-radius:18px 34px 22px 30px}.hc-fire svg{width:34px;height:34px}' +
  '.hc-nade{right:104px;bottom:6px;width:68px;height:68px;background:#FFC531;border-radius:14px 22px 12px 24px}' +
  '.hc-cover{right:18px;bottom:110px;width:70px;height:70px;background:#3FC4A8;border-radius:22px 14px 24px 12px}.hc-cover.on{background:#9CF0DC}' +
  '.hc-cover i{position:absolute;left:6px;right:6px;bottom:5px;height:5px;background:#1D1A16;border-radius:2px}.hc-cover i b{position:absolute;left:1px;top:1px;bottom:1px;background:#FFF9EC;border-radius:1px}' +
  '.hc-cover kbd{display:none}.hc-root.air .hc-cover{display:none}.hc-root.watch .hc-btns,.hc-root.watch .hc-stick,.hc-root.dead .hc-btns{display:none!important}' +
  '.hc-root.desk .hc-btns{width:auto;height:auto;display:flex;gap:8px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px))}.hc-root.desk .hc-b{position:relative;right:auto;bottom:auto;width:74px;height:60px}.hc-root.desk .hc-fire{width:84px}' +
  '.hc-root.touch .hc-stick{display:block}.hc-root.touch .hc-b kbd{display:none}.hc-root.touch .hc-hint{bottom:auto}.hc-root.touch .hc-feed{bottom:calc(166px + env(safe-area-inset-bottom,0px))}' +
  '.hc-role{position:absolute;left:50%;transform:translateX(-50%);top:calc(70px + env(safe-area-inset-top,0px));pointer-events:none;font-size:13px;font-weight:900;color:#fff;padding:4px 12px;border:2px solid #1D1A16;border-radius:4px 10px 4px 10px;box-shadow:2px 2px 0 #1D1A16;transition:opacity .6s}' +
  '.hc-root.touch .hc-role{top:34%}.hc-root.touch .hc-hint{top:40%}' +
  '.hc-rot{position:absolute;inset:0;z-index:5;background:rgba(11,20,51,.94);display:none;flex-direction:column;align-items:center;justify-content:center;gap:16px;color:#FFF9EC;text-align:center;padding:24px;font-weight:900;font-size:20px}.hc-root.port .hc-rot{display:flex}.hc-rot.gone{display:none!important}' +
  '.hc-rot svg{width:96px;height:96px;animation:hcRot 1.8s ease-in-out infinite}@keyframes hcRot{0%,25%{transform:rotate(0)}60%,100%{transform:rotate(-90deg)}}.hc-rot button{font:inherit;font-size:16px;font-weight:900;background:#FFC531;color:#1D1A16;border:3px solid #1D1A16;box-shadow:4px 4px 0 #1D1A16;border-radius:8px 16px 8px 16px;padding:10px 20px}.hc-rot a{color:#FFF9EC;opacity:.7;font-size:14px;text-decoration:underline}' +
  '.hc-root.land .hc-stick{width:104px;height:104px;bottom:calc(14px + env(safe-area-inset-bottom,0px))}.hc-root.land .hc-stick i{width:46px;height:46px;margin:-23px 0 0 -23px}.hc-root.land .hc-btns{bottom:calc(10px + env(safe-area-inset-bottom,0px));width:180px;height:150px}' +
  '.hc-root.land .hc-fire{width:78px;height:78px}.hc-root.land .hc-nade{right:86px;bottom:2px;width:58px;height:58px}.hc-root.land .hc-cover{right:8px;bottom:88px;width:58px;height:58px}.hc-root.land .hc-b span{font-size:9px}' +
  '.hc-root.land .hc-roster{width:112px}.hc-root.land .hc-row{font-size:9.5px;height:12px}.hc-root.land .hc-row i{width:26px}.hc-root.land .hc-tm h4{font-size:9.5px}.hc-root.land .hc-top{padding:1px 10px 2px;min-width:0}.hc-root.land .hc-top small{font-size:8px}.hc-root.land .hc-top b{font-size:17px}' +
  '.hc-root.land .hc-radar{top:calc(8px + env(safe-area-inset-top,0px));right:calc(50px + env(safe-area-inset-right,0px));width:110px;height:44px}.hc-root.land .hc-feed{left:50%;transform:translateX(-50%);bottom:6px;align-items:center}.hc-root.land .hc-hint{top:56px;font-size:11px}.hc-root.land .hc-role{top:auto;bottom:40%}.hc-root.land .hc-ann{font-size:40px}' +
  '.hc-root.crew .hc-nade,.hc-root.crew .hc-cover,.hc-root.crew .hc-stick{display:none!important}.hc-rnd{display:block;font-size:9px;font-weight:900;opacity:.6}' +
  '@media (max-width:640px){.hc-roster{width:118px}.hc-row{font-size:10px;height:13px}.hc-row i{width:28px}.hc-tm h4{font-size:10px}.hc-top{min-width:0;padding:2px 10px 3px}.hc-top small{font-size:8px}.hc-top b{font-size:19px}.hc-radar{width:116px;height:48px}.hc-ann{font-size:44px}}' +
  '.hc-end{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(380px,90%);max-height:78%;overflow:auto;background:#FFF9EC;border:3px solid #1D1A16;box-shadow:6px 6px 0 #1D1A16;border-radius:8px 18px 8px 18px;padding:14px 16px 80px;display:none;z-index:3;cursor:default}' +
  '.hc-end.show{display:block}.hc-end h2{margin:0 0 2px;font-size:24px;font-weight:900;text-align:center}.hc-end p{margin:0 0 8px;text-align:center;font-weight:800;opacity:.7}.hc-end ol{list-style:none;margin:0;padding:0}' +
  '.hc-end li{display:flex;align-items:center;gap:8px;padding:7px 2px;border-bottom:2px dashed rgba(29,26,22,.25);font-weight:800}.hc-end li:last-child{border-bottom:0}.hc-end li em{font-style:normal;width:18px;text-align:center;opacity:.6}.hc-end li i{width:12px;height:12px;border:2px solid #1D1A16;transform:rotate(45deg);flex:none}' +
  '.hc-end li b{white-space:nowrap}.hc-end li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hc-end li.me span{text-decoration:underline}.hc-end li.left{opacity:.5}.hc-end li u{text-decoration:none;font-size:11px;background:#FFC531;border:2px solid #1D1A16;padding:0 5px;border-radius:3px 6px 3px 6px}';
function injectCss() { var old = document.getElementById('hc-css'); if (old && old.getAttribute('data-v') === String(VER)) return; if (old) old.remove(); var s = document.createElement('style'); s.id = 'hc-css'; s.setAttribute('data-v', String(VER)); s.textContent = CSS; document.head.appendChild(s); }
var ICON = {
  fire: '<svg viewBox="0 0 24 24" fill="none" stroke="#1D1A16" stroke-width="2.4" stroke-linejoin="round"><path d="M3 12h4M17 12h4M12 3v4M12 17v4"/><path d="M12 8.5l3.5 3.5-3.5 3.5-3.5-3.5z" fill="#FFF9EC"/></svg>',
  nade: '<svg viewBox="0 0 24 24" fill="none" stroke="#1D1A16" stroke-width="2.2" stroke-linejoin="round"><path d="M8 9l3-2 4 1 3 4-1 5-4 3-5-1-2-4z" fill="#5E7A3A"/><path d="M11 7l1-3h3l1 2M15 4l3-1"/></svg>',
  rocket: '<svg viewBox="0 0 24 24" fill="none" stroke="#1D1A16" stroke-width="2.2" stroke-linejoin="round"><path d="M4 20l3-7 8-8 5-1-1 5-8 8z" fill="#FFF9EC"/><path d="M7 13l4 4M4 20l2-5 3 3z" fill="#FF5A36"/></svg>',
  cover: '<svg viewBox="0 0 24 24" fill="none" stroke="#1D1A16" stroke-width="2.4" stroke-linejoin="round"><path d="M12 3l7 3-1 8-6 7-6-7-1-8z" fill="#FFF9EC"/></svg>',
  shieldS: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3-1 8-6 7-6-7-1-8z" fill="#3FC4A8" stroke="#1D1A16" stroke-width="2.4"/></svg>',
  skull: '<svg viewBox="0 0 24 24"><path d="M5 10l2-5 5-2 5 2 2 5-2 4v4H7v-4z" fill="#1D1A16"/><path d="M8 10h3v3H8zM13 10h3v3h-3z" fill="#fff"/></svg>'
};

// -- sounds (tiny synth, off when the site's sound is off) --
var SND = { ctx: null, last: {}, on: null };
function snd(kind, vol) {
  if (!SND.on || !SND.on()) return;
  var t = performance.now(); if (SND.last[kind] && t - SND.last[kind] < (kind === 'gun' ? 45 : 90)) return; SND.last[kind] = t;
  try {
    var c = SND.ctx || (SND.ctx = new (window.AudioContext || window.webkitAudioContext)()), n = c.currentTime, g = c.createGain(), v = (vol || 1) * 0.16;
    g.connect(c.destination);
    if (kind === 'gun' || kind === 'boom' || kind === 'hit') {
      var len = kind === 'boom' ? 0.6 : 0.07, b = c.createBuffer(1, Math.floor(c.sampleRate * len), c.sampleRate), d = b.getChannelData(0);
      for (var i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, kind === 'boom' ? 2 : 3);
      var s = c.createBufferSource(), f = c.createBiquadFilter(); s.buffer = b; f.type = 'lowpass'; f.frequency.value = kind === 'boom' ? 420 : kind === 'hit' ? 2400 : 1500;
      s.connect(f); f.connect(g); g.gain.setValueAtTime(kind === 'boom' ? v * 3 : v * (kind === 'hit' ? 0.6 : 0.8), n); s.start(n);
    } else {
      var o = c.createOscillator(); o.type = kind === 'launch' ? 'sawtooth' : 'triangle'; o.connect(g);
      o.frequency.setValueAtTime(kind === 'launch' ? 180 : 520, n); o.frequency.exponentialRampToValueAtTime(kind === 'launch' ? 70 : 880, n + 0.25);
      g.gain.setValueAtTime(v * 0.5, n); g.gain.exponentialRampToValueAtTime(0.001, n + 0.3); o.start(n); o.stop(n + 0.32);
    }
  } catch (e) {}
}

// -- drawing: the chopper (low-poly, faces right, flipped by dir) --
function drawHeli(c, H, now, crew, CAT) {
  c.save(); c.translate(H.rx, H.ry); c.rotate(H.tilt || 0); c.scale(H.dir * HS, HS);
  var hurt = 1 - clamp(H.hp / H.max, 0, 1), red = '#E9542D', redL = '#FF7B45', redD = '#B33A21', redDD = '#86291A';
  // main rotor: two long faceted blades that sweep (no discs)
  var ra = now * 26, L1 = 158 * Math.cos(ra), L2 = 158 * Math.cos(ra + Math.PI / 2);
  c.globalAlpha = 0.18; fillP(c, [-160, -46, 0, -50, 160, -46, 0, -42], '#C9D6FF'); c.globalAlpha = 1;
  fillP(c, [-4, -36, 4, -36, 3, -46, -3, -46], '#2A2F3F', OL, 1.5);
  fillP(c, [0, -49, L1, -47, L1, -44, 0, -45], '#3A4052', OL, 1.4); fillP(c, [0, -49, L2, -47, L2, -44, 0, -45], '#3A4052', OL, 1.4);
  fillP(c, [-9, -46, 9, -46, 6, -51, -6, -51], '#2A2F3F', OL, 1.5);
  // tail boom, fin, tail rotor
  fillP(c, [-62, -18, -178, -10, -182, -2, -60, 10], redD, OL, 2.2);
  fillP(c, [-62, -18, -178, -10, -178, -6, -62, -6], red);
  fillP(c, [-160, -8, -184, -44, -170, -46, -146, -7], red, OL, 2.2); fillP(c, [-160, -8, -184, -44, -177, -45], redL);
  fillP(c, [-176, -2, -192, 10, -174, 8], redD, OL, 2);
  var tr = now * 40; c.strokeStyle = '#2A2F3F'; c.lineWidth = 3; c.beginPath(); c.moveTo(-178 + Math.cos(tr) * 20, -22 + Math.sin(tr) * 20); c.lineTo(-178 - Math.cos(tr) * 20, -22 - Math.sin(tr) * 20); c.moveTo(-178 + Math.cos(tr + 1.6) * 20, -22 + Math.sin(tr + 1.6) * 20); c.lineTo(-178 - Math.cos(tr + 1.6) * 20, -22 - Math.sin(tr + 1.6) * 20); c.stroke();
  // skids
  c.strokeStyle = OL; c.lineWidth = 4; c.beginPath(); c.moveTo(-34, 28); c.lineTo(-40, 46); c.moveTo(34, 28); c.lineTo(38, 46); c.stroke();
  fillP(c, [-74, 44, 70, 44, 82, 38, 84, 42, 72, 50, -72, 50], '#2A2F3F', OL, 1.8);
  // hull (faceted)
  var hull = [-66, -22, -20, -36, 44, -32, 80, -14, 96, 6, 82, 26, 30, 34, -44, 30, -70, 10];
  fillP(c, hull, red, OL, 2.6);
  fillP(c, [-66, -22, -20, -36, 44, -32, 30, -18, -30, -16], redL);
  fillP(c, [-70, 10, -44, 30, 30, 34, 82, 26, 60, 18, -20, 18], redD);
  fillP(c, [30, 34, 82, 26, 96, 6, 80, 12], redDD);
  // engine housing
  fillP(c, [-30, -36, 26, -38, 30, -30, -26, -30], '#4A5063', OL, 2); fillP(c, [-24, -38, -6, -44, 8, -44, 20, -38], '#5A6176', OL, 2);
  // cockpit glass with the pilot inside
  var pilot = crew[0];
  if (pilot && CAT) { c.save(); poly(c, [42, -30, 78, -13, 92, 5, 50, 6, 36, -10]); c.clip(); c.fillStyle = '#1B3550'; c.fill(); drawCatHead(c, CAT, pilot, 60, -2, 0.62, 1, AIRC); c.restore(); }
  c.globalAlpha = pilot ? 0.42 : 0.9; fillP(c, [42, -30, 78, -13, 92, 5, 50, 6, 36, -10], '#7FD0FF'); c.globalAlpha = 1;
  fillP(c, [42, -30, 60, -22, 46, -12, 36, -10], 'rgba(255,255,255,.35)');
  poly(c, [42, -30, 78, -13, 92, 5, 50, 6, 36, -10]); c.strokeStyle = OL; c.lineWidth = 2.4; c.stroke();
  // open side door with the gunners leaning out
  fillP(c, [-46, -22, 22, -26, 24, 20, -48, 20], '#2A1715', OL, 2.2); fillP(c, [-46, -22, 22, -26, 20, -16, -44, -12], '#3E221D');
  for (var i = 1; i < crew.length; i++) { var g = crew[i], st = SEATS[(i - 1) % SEATS.length]; if (g) drawGunner(c, CAT, g, st[0], st[1] - 18, H.dir); }
  // nose gun
  c.save(); c.translate(86, 16); var pa = pilot ? localAim(pilot.ra, H) : 0.6; c.rotate(pa); fillP(c, [-6, -4, 22, -3, 22, 3, -6, 4], '#2A2F3F', OL, 1.6); c.restore();
  // stripes, number
  fillP(c, [-60, 0, -52, -2, -50, 12, -58, 14], '#FFC531', OL, 1.2);
  // damage: dark facets, smoke and fire come from the chopper body (added to fx by the game)
  if (hurt > 0.5) { c.globalAlpha = 0.5; fillP(c, [-20, 6, 2, 0, 8, 14, -12, 18], '#1B0F0C'); fillP(c, [50, 14, 66, 10, 70, 20, 54, 22], '#1B0F0C'); c.globalAlpha = 1; }
  if (H.flash > 0) { c.globalAlpha = H.flash * 2; fillP(c, hull, '#fff'); c.globalAlpha = 1; }
  c.restore();
}
function localAim(a, H) { var cx = Math.cos(a), sy = Math.sin(a); return Math.atan2(sy, cx * H.dir) - (H.tilt || 0) * H.dir; }
function drawGunner(c, CAT, g, x, y, dir) {
  var la = Math.atan2(Math.sin(g.ra), Math.cos(g.ra) * dir);
  drawCatHead(c, CAT, g, x, y, 0.72, Math.cos(la) >= 0 ? 1 : -1, AIRC);
  c.save(); c.translate(x, y + 12); c.rotate(la); fillP(c, [-6, -3, 30, -2.5, 30, 2.5, -6, 4], '#2A2F3F', OL, 1.6); fillP(c, [4, -2, 14, -2, 14, 6, 6, 6], '#5A3A26', OL, 1.2); c.restore();
}
// a cat with a team helmet (the site's own cat drawing, skin and all)
function drawCatHead(c, CAT, w, x, y, s, face, team) {
  if (CAT && w.skin) { try { CAT(c, { x: x, y: y, sx: s * face, sy: s, eye: 0.6, skin: w.skin, mood: 'idle' }); } catch (e) {} }
  else { c.fillStyle = '#C9B8A6'; jag(c, x, y, 12 * s, 7, 0.4, 0.08); c.fill(); }
  c.save(); c.translate(x, y); c.scale(s * face, s);
  fillP(c, [-15, -6, -13, -15, -6, -21, 6, -21, 13, -15, 15, -6, 9, -9, -9, -9], team, OL, 2.2);
  fillP(c, [-13, -15, -6, -21, 0, -21, -4, -13], 'rgba(255,255,255,.3)');
  c.restore();
}
function drawSoldier(c, CAT, w, now, isMe, S) {
  var x = w.rx, y = w.ry, s = SS, crouch = w.hide ? 0.8 : 1, mv = w.moving && !w.hide, bob = mv ? Math.abs(Math.sin(now * 13 + w.idx)) * 2 : 0, cy = y - 15 * s * crouch - bob;
  var face = Math.cos(w.ra) >= 0 ? 1 : -1;
  c.save();
  if (w.flash > 0) c.globalAlpha = 0.6;
  // boots
  c.fillStyle = OL; var st = mv ? Math.sin(now * 13 + w.idx) * 4 : 0; c.fillRect(x - 9 + st, y - 4, 7, 4); c.fillRect(x + 2 - st, y - 4, 7, 4);
  if (CAT && w.skin) { try { CAT(c, { x: x, y: cy, sx: s * face, sy: s * crouch, eye: face * 0.8, skin: w.skin, mood: w.hide ? 'down' : 'idle' }); } catch (e) {} }
  else { c.fillStyle = '#C9B8A6'; jag(c, x, cy, 13, 7, 0.4, 0.08); c.fill(); }
  // armour vest + helmet
  c.translate(x, cy); c.scale(s * face, s * crouch);
  fillP(c, [-13, 1, 13, 1, 12, 11, -12, 11], GRC, OL, 2); fillP(c, [-13, 1, 0, 1, -3, 11, -12, 11], '#6FA3FF'); fillP(c, [3, 3, 9, 3, 9, 8, 3, 8], '#2D56B8', OL, 1.2);
  fillP(c, [-15, -6, -13, -15, -6, -21, 6, -21, 13, -15, 15, -6, 9, -9, -9, -9], '#3566D6', OL, 2.2); fillP(c, [-13, -15, -6, -21, 0, -21, -4, -13], 'rgba(255,255,255,.3)');
  c.restore(); c.save();
  // rifle
  if (!w.hide) { c.translate(x, y - 20 * s); c.rotate(w.ra); c.scale(1.25, 1.25); if (Math.cos(w.ra) < 0) c.scale(1, -1); fillP(c, [-4, -3, 28, -2.5, 28, 2.5, -4, 4], '#2A2F3F', OL, 1.6); fillP(c, [-10, -2, -2, -3, -2, 4, -10, 5], '#6B4A2E', OL, 1.4); fillP(c, [8, 2, 13, 2, 12, 9, 8, 9], '#2A2F3F', OL, 1.2); if (w.muz > 0) { c.fillStyle = '#FFE680'; poly(c, [28, 0, 38, -6, 35, 0, 40, 5]); c.fill(); } }
  c.restore();
  // shield tag while hiding
  if (w.hide) {
    var ty = y - 74; c.save(); c.fillStyle = 'rgba(63,196,168,.25)'; shieldPath(c, x, ty + 6, 2.6); c.fill();
    shieldPath(c, x, ty, 1.3); c.fillStyle = '#3FC4A8'; c.fill(); c.strokeStyle = OL; c.lineWidth = 2; c.stroke();
    c.font = '900 9px system-ui,sans-serif'; c.textAlign = 'center'; var tw = c.measureText(S.hiding).width + 8; rrect(c, x - tw / 2, ty + 12, tw, 12, 3); c.fillStyle = '#FFC531'; c.fill(); c.strokeStyle = OL; c.lineWidth = 1.5; c.stroke(); c.fillStyle = OL; c.fillText(S.hiding, x, ty + 21.5);
    if (w.local) { var mk = clamp(w.meter / COVER.max, 0, 1); rrect(c, x - tw / 2, ty + 26, tw, 5, 2); c.fillStyle = OL; c.fill(); c.fillStyle = mk < 0.25 && Math.sin(now * 18) > 0 ? '#FF5A36' : '#3FC4A8'; c.fillRect(x - tw / 2 + 1, ty + 27, (tw - 2) * mk, 3); }
    c.restore();
  }
  nameTag(c, x, y - (w.hide ? 98 : 66), isMe ? S.you : w.name, isMe, w.hp / SOL.hp, GRC);
}
function nameTag(c, x, y, nm, isMe, hpk, col) {
  if (!nm) return; c.save(); c.font = '800 10px system-ui,sans-serif'; c.textAlign = 'center'; if (nm.length > 12) nm = nm.slice(0, 11) + '…';
  var tw = c.measureText(nm).width + 10; rrect(c, x - tw / 2, y - 10, tw, 14, 4); c.fillStyle = isMe ? '#FFF9EC' : col; c.fill(); c.strokeStyle = OL; c.lineWidth = 1.5; c.stroke();
  c.fillStyle = isMe ? OL : '#fff'; c.fillText(nm, x, y + 0.5);
  if (hpk !== null) { rrect(c, x - 18, y + 6, 36, 6, 2); c.fillStyle = OL; c.fill(); var k = clamp(hpk, 0, 1); if (k > 0) { c.fillStyle = k > 0.35 ? '#3FC4A8' : '#FF5A36'; c.fillRect(x - 17, y + 7, 34 * k, 4); } }
  c.restore();
}

// -- artist art (Kenney CC0 packs, see CREDITS.md): scenery, crates, barrels and the wrecked tank come from /art/heli.png.
// Looks only (cover sizes and hit areas are unchanged). Until the picture loads, the hand-drawn shapes are used.
var HAF = {"town_tower":[0,0,150,503],"town_towerAlt":[152,0,150,503],"mountainC":[304,0,220,319],"mountainA":[526,0,220,218],"town_houseAlt1":[748,0,150,201],"mountainB":[0,505,220,180],"town_house1":[222,505,150,162],"rock":[374,505,140,140],"town_houseSmall2":[516,505,150,137],"barrelGrey":[668,505,96,119],"barrelRed":[766,505,96,119],"barrelGreen":[864,505,96,119],"town_castleSmall":[0,687,150,118],"moon":[152,687,110,113],"town_houseSmall1":[264,687,150,100],"crateWood":[416,687,96,96],"crateAmmo":[514,687,96,96],"crateArmor":[612,687,96,96],"crateRepair":[710,687,96,96]};
var HIMG = null, HPAT = null;
function heliArtLoad() { if (HIMG || typeof Image === 'undefined') return; try { HIMG = new Image(); HIMG.src = '/art/heli.png?v=277'; } catch (e) { HIMG = null; } }
function heliArt() { return !!(HIMG && HIMG.complete && HIMG.naturalWidth > 0); }
function hspr(c, n, x, y, w, h) { var f = HAF[n]; if (f) c.drawImage(HIMG, f[0], f[1], f[2], f[3], x, y, w, h); }
function hpat(c) {   // the rock texture as a repeating pattern (made once from its spot in the atlas)
  if (HPAT) return HPAT; var f = HAF.rock, cv = document.createElement('canvas'); cv.width = f[2]; cv.height = f[3];
  cv.getContext('2d').drawImage(HIMG, f[0], f[1], f[2], f[3], 0, 0, f[2], f[3]); HPAT = c.createPattern(cv, 'repeat'); return HPAT;
}
var HTOWN = ['town_house1', 'town_houseAlt1', 'town_houseSmall1', 'town_tower', 'town_towerAlt', 'town_castleSmall', 'town_houseSmall2'];

function start(o) {
  injectCss(); heliArtLoad();
  var S = Object.assign({}, STR, o.strings || {}), CAT = o.drawCat || null, SKINS = o.skins || null; SND.on = typeof o.sound === 'function' ? o.sound : null;
  function skinAt(k) { return SKINS && SKINS.length ? SKINS[((k | 0) % SKINS.length + SKINS.length) % SKINS.length] : null; }
  var mount = o.mount, net = o.net || null, watch = !!o.watch, clock = o.clock || function () { return Date.now(); }, t0 = o.t0, seed = o.seed >>> 0;
  var touch = matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
  var rootEl = document.createElement('div'); rootEl.className = 'hc-root ' + (touch ? 'touch' : 'desk') + (watch ? ' watch' : '');
  rootEl.innerHTML = '<canvas class="hc-cv"></canvas><div class="hc-roster"></div><div class="hc-top"><small dir="auto"></small><b>2:00</b><span class="hc-rnd" dir="auto"></span></div><canvas class="hc-radar"></canvas>' +
    '<div class="hc-role" dir="auto"></div><div class="hc-feed"></div><div class="hc-ann" dir="auto"></div><div class="hc-hint" dir="auto"></div><div class="hc-stick"><i></i></div>' +
    '<div class="hc-btns"><button type="button" class="hc-b hc-cover" data-k="cover"><div class="cd"></div>' + ICON.cover + '<span></span><kbd>Shift</kbd><i><b></b></i></button>' +
    '<button type="button" class="hc-b hc-nade" data-k="nade"><div class="cd"></div><em></em><span></span><kbd>E</kbd></button>' +
    '<button type="button" class="hc-b hc-fire" data-k="fire"><div class="cd"></div>' + ICON.fire + '<span></span><kbd>Click</kbd></button></div>' +
    '<div class="hc-end"><h2 dir="auto"></h2><p dir="auto"></p><ol></ol></div>' +
    '<div class="hc-rot"><svg viewBox="0 0 48 48" fill="none" stroke="#FFF9EC" stroke-width="3" stroke-linejoin="round"><path d="M15 4h18l2 3v34l-2 3H15l-2-3V7z" fill="#4C8DFF"/><path d="M20 39h8"/></svg><div dir="auto"></div><button type="button"></button><a href="#" dir="auto"></a></div>';
  mount.appendChild(rootEl);
  var $ = function (s) { return rootEl.querySelector(s); }, cv = $('.hc-cv'), ctx = cv.getContext('2d'), rcv = $('.hc-radar'), rctx = rcv.getContext('2d');
  var elRnd = $('.hc-rnd'), elRot = $('.hc-rot'), elTimer = $('.hc-top b'), elRoster = $('.hc-roster'), elFeed = $('.hc-feed'), elAnn = $('.hc-ann'), elHint = $('.hc-hint'), elRole = $('.hc-role'), elStick = $('.hc-stick'), elKnob = $('.hc-stick i'), elEnd = $('.hc-end');
  var bCover = $('.hc-cover'), bNade = $('.hc-nade'), bFire = $('.hc-fire');
  $('.hc-top small').textContent = S.lastTeam;
  bCover.querySelector('span').textContent = S.cover; bFire.querySelector('span').textContent = S.fire;
  elRot.querySelector('div').textContent = S.rotate; elRot.querySelector('button').textContent = S.rotateBtn; elRot.querySelector('a').textContent = S.rotateSkip;
  var fsOn = false;
  function releaseLand() {   // the game turned the phone sideways (full screen + landscape lock): give the site its normal screen back
    if (!fsOn) return; fsOn = false;
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
    try { if (document.fullscreenElement && document.exitFullscreen) { var px = document.exitFullscreen(); if (px && px.catch) px.catch(function () {}); } } catch (e) {}
  }
  elRot.querySelector('button').addEventListener('click', function () { var d = document.documentElement; try { var pr = d.requestFullscreen ? d.requestFullscreen({ navigationUI: 'hide' }) : null; if (pr && pr.then) pr.then(function () { fsOn = true; try { screen.orientation.lock('landscape').catch(function () {}); } catch (e) {} }).catch(function () {}); } catch (e) {} });
  elRot.querySelector('a').addEventListener('click', function (e) { e.preventDefault(); elRot.classList.add('gone'); });
  elRot.addEventListener('pointerdown', function (e) { e.stopPropagation(); });

  // -- players and teams --
  var W = {}, list = [], meUid = o.me ? o.me.uid : null, me = null, cfgP = {};
  (o.players || []).forEach(function (p) { cfgP[p.uid] = { i: p.idx, name: p.name }; });
  for (var b = 0; b < (o.bots || 0); b++) cfgP['bot' + b] = { i: Object.keys(cfgP).length, name: ['Rex', 'Maya', 'Bolt', 'Nova', 'Ziggy', 'Pip', 'Kiko', 'Juno', 'Taz'][b % 9], bot: true };
  var TEAMS = teamsOf({ seed: seed, players: cfgP }, 0), world = genWorld(seed), gy = world.gy;
  Object.keys(cfgP).sort(function (a, b) { return cfgP[a].i - cfgP[b].i; }).forEach(function (u) {
    var p = cfgP[u], mine = u === meUid && !watch, w = { uid: u, idx: p.i, name: p.name || '', bot: !!p.bot, local: mine || !!p.bot, team: TEAMS.team[u], alive: true, left: false, hp: SOL.hp,
      x: 0, y: 0, vx: 0, vy: 0, a: 0, rx: 0, ry: 0, ra: 0, tx: 0, ty: 0, hide: false, meter: COVER.max, cdGun: 0, cdNade: 0, flash: 0, muz: 0, kills: 0, moving: false, ground: true, lastBy: '', skin: skinAt(mine ? o.mySkin : p.i), ai: {}, poseAt: 0 };
    W[u] = w; list.push(w); if (mine) me = w;
  });
  var pendMine = null, ground = [], air = [], H = { alive: false }, role = '', curN = -1, ends = {}, deaths = {}, endInfo = null;
  var shots = [], fx = [], sessionOver = false, stopped = false, endRes = null, raf = 0, lastT = performance.now() / 1000, feedN = 0, fightAt = 0, endAt = 0;
  function owner() { for (var i = 0; i < air.length; i++) if (!air[i].left) return air[i]; return null; }
  function crew() { var p = owner(), out = [p]; air.forEach(function (w) { if (w !== p && !w.left) out.push(w); }); return out; }
  function powerOf(w) { var k = crew().indexOf(w); return k > 0 ? CREW[(k - 1) % CREW.length] : ''; }
  var PNAME = { rocket: 'pRocket', repair: 'pRepair', bomb: 'pBomb', shield: 'pShield' }, PICON = {
    rocket: ICON.rocket, bomb: ICON.nade,
    repair: '<svg viewBox="0 0 24 24" fill="none" stroke="#1D1A16" stroke-width="2.4" stroke-linejoin="round"><path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" fill="#FFF9EC"/></svg>',
    shield: ICON.cover };
  function setRole() {
    role = !me ? '' : me.team === 'ground' ? 'soldier' : owner() === me ? 'pilot' : 'gunner';
    var pw = role === 'gunner' ? powerOf(me) : '';
    elRole.textContent = role === 'pilot' ? S.rolePilot : role === 'gunner' ? S.roleCrew.replace('{p}', S[PNAME[pw]]) : role === 'soldier' ? S.roleSoldier : '';
    elRole.style.background = me && me.team === 'air' ? AIRC : GRC; elRole.style.display = role ? '' : 'none';
    elHint.textContent = !me ? '' : touch ? (role === 'pilot' ? S.hintTouchP : role === 'gunner' ? S.hintTouchG : S.hintTouchS) : (role === 'pilot' ? S.hintKeysP : role === 'gunner' ? S.hintKeysG : S.hintKeysS);
    elHint.style.display = me ? '' : 'none';
    rootEl.classList.toggle('air', !!(me && me.team === 'air')); rootEl.classList.toggle('crew', role === 'gunner');
    var ne = bNade.querySelector('svg,em'); if (ne) ne.outerHTML = me && me.team === 'air' ? ICON.rocket : ICON.nade;
    bNade.querySelector('span').textContent = me && me.team === 'air' ? S.rocket : S.grenade;
    var fe = bFire.querySelector('svg'); if (fe) fe.outerHTML = pw ? PICON[pw] : ICON.fire;
    bFire.querySelector('span').textContent = pw ? S[PNAME[pw]] : S.fire;
  }
  function roundStart(n) { if (n === 0) return t0 + LEAD_MS; var e = ends[n - 1]; return e ? e.at + ROUND_GAP_MS : null; }
  function enterRound(n) {
    curN = n; endInfo = ends[n] || null; if (endInfo && n >= ROUNDS - 1) setTimeout(finishSession, END_GAP_MS); TEAMS = teamsOf({ seed: seed, players: cfgP }, n); world = genWorld((seed + n * 7919) >>> 0); gy = world.gy; shots = []; fx = [];
    list.forEach(function (w) { w.team = TEAMS.team[w.uid]; w.alive = !w.left && !(deaths[n] && (w.uid in deaths[n])); w.hp = SOL.hp; w.hide = false; w.meter = COVER.max; w.cdGun = w.cdNade = 0; w.vx = w.vy = 0; w.ai = {}; w.flash = 0; w.rk = 0; });
    ground = list.filter(function (w) { return w.team === 'ground'; }); air = list.filter(function (w) { return w.team === 'air'; });
    ground.forEach(function (w, k) { var cv2 = world.covers[(k * 3 + 1) % world.covers.length]; w.pvx = 0; w.x = w.rx = w.tx = clamp(cv2.x + (k % 2 ? 1 : -1) * (cv2.w / 2 + 14), 40, WW - 40); w.y = w.ry = w.ty = gy(w.x); w.a = w.ra = -Math.PI / 2 - (w.x < WW * 0.7 ? -0.6 : 0.6); });
    H = { x: WW * 0.8, y: 260, rx: WW * 0.8, ry: 260, tx: WW * 0.8, ty: 260, vx: 0, vy: 0, dir: -1, tilt: 0, max: ground.length === 1 ? ONE_V_ONE.heliHp : HELI.hpBase + HELI.hpPer * ground.length, hp: 0, alive: true, flash: 0, lastBy: '', crit: false, smokeT: 0, shieldT: 0 };
    H.hp = H.max;
    air.forEach(function (w) { w.x = w.rx = H.x; w.y = w.ry = H.y; w.a = w.ra = Math.PI / 2 + 0.5; });
    rootEl.classList.remove('dead'); takeOwner(); setRole();
    fightAt = roundStart(n) + COUNT_MS; endAt = fightAt + FIGHT_S * 1000; annShown = ''; elAnn.classList.remove('show'); elHint.style.opacity = 1; elRole.style.opacity = 1;
    elRnd.textContent = S.round.replace('{n}', n + 1);
    if (n > 0 && me) { elRole.textContent = S.swap + ' ' + elRole.textContent; }
    rosterKey = ''; renderRoster(); snapCam = true;
  }
  function now() { return clock(); }
  function phase() { var n = now(); if (sessionOver || endInfo) return 'over'; if (n < fightAt) return 'count'; return 'fight'; }

  // -- sizing / camera: the whole height on screen, the camera follows sideways --
  var dpr = 1, cw = 0, ch = 0, scale = 1, camX = 0, viewW = 0, botPad = 0, vTop = TOPY, RW = 150, RH = 62;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2); cw = mount.clientWidth || window.innerWidth; ch = mount.clientHeight || window.innerHeight;
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    var land = touch && cw > ch && ch < 560; rootEl.classList.toggle('land', land); rootEl.classList.toggle('port', touch && ch > cw && !watch);
    botPad = land ? 6 : touch && !watch ? Math.min(190, ch * 0.24) : 50;
    scale = (ch - botPad) / (GY + 30 - (land ? 60 : TOPY)); if (cw < ch) scale = Math.min(scale, cw / 760); if (WW * scale < cw) scale = cw / WW;
    viewW = cw / scale; vTop = GY + 30 - (ch - botPad) / scale;
    RW = rcv.clientWidth || 150; RH = rcv.clientHeight || 62; rcv.width = RW * dpr; rcv.height = RH * dpr;
  }
  window.addEventListener('resize', resize);

  // -- input --
  var keys = {}, mouse = { x: 0, y: 0, down: false, has: false }, stick = { id: null, ox: 0, oy: 0, dx: 0, dy: 0 }, fireT = { id: null, ox: 0, oy: 0, moved: false, a: 0 }, nadeT = { id: null, ox: 0, oy: 0, moved: false, a: 0, rel: null }, want = { nade: false, cover: false, jump: false };
  var CODEK = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyQ: 'q', KeyE: 'e', KeyF: 'f', KeyC: 'c', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Space: ' ', ShiftLeft: 'shift', ShiftRight: 'shift' };
  function keyOf(e) { return CODEK[e.code] || (e.key || '').toLowerCase(); }
  function kd(e) { var k = keyOf(e); if (k === ' ' || k === 'up' || k === 'down') e.preventDefault(); if (e.repeat && keys[k]) return; keys[k] = true; if (k === 'e' || k === 'f') want.nade = true; if (k === 'shift' || k === 'q' || k === 'c') want.cover = true; if (k === 'w' || k === 'up' || k === ' ') want.jump = true; }
  function ku(e) { keys[keyOf(e)] = false; }
  function releaseAll() { keys = {}; mouse.down = false; fireT.id = null; nadeT.id = null; bNade.classList.remove('on'); stick.id = null; stick.dx = stick.dy = 0; elKnob.style.transform = ''; bFire.classList.remove('on'); }
  function visRel() { if (document.hidden) releaseAll(); }
  window.addEventListener('keydown', kd); window.addEventListener('keyup', ku); window.addEventListener('blur', releaseAll); document.addEventListener('visibilitychange', visRel);
  function toWorld(px, py) { return { x: px / scale + camX, y: py / scale + vTop }; }
  function rel(e) { var r = rootEl.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function pd(e) {
    var p = rel(e), btn = e.target.closest && e.target.closest('.hc-b');
    if (btn) {
      e.preventDefault(); var k = btn.getAttribute('data-k');
      if (k === 'fire') { fireT.id = e.pointerId; fireT.ox = p.x; fireT.oy = p.y; fireT.moved = false; bFire.classList.add('on'); try { btn.setPointerCapture(e.pointerId); } catch (x) {} }
      else if (k === 'nade') { if (touch && e.pointerType !== 'mouse') { nadeT.id = e.pointerId; nadeT.ox = p.x; nadeT.oy = p.y; nadeT.moved = false; bNade.classList.add('on'); try { btn.setPointerCapture(e.pointerId); } catch (x) {} } else want.nade = true; }
      else if (k === 'cover') want.cover = true;
      return;
    }
    if (touch) { if (p.x < cw * 0.5 && stick.id === null) { stick.id = e.pointerId; stick.ox = p.x; stick.oy = p.y; stick.dx = stick.dy = 0; elStick.style.left = (p.x - 62) + 'px'; elStick.style.top = (p.y - 62) + 'px'; elStick.style.bottom = 'auto'; } return; }
    if (e.button === 2) { want.nade = true; return; }
    mouse.down = true; mouse.x = p.x; mouse.y = p.y; mouse.has = true;
  }
  function pm(e) {
    var p = rel(e);
    if (e.pointerId === stick.id) { var dx = p.x - stick.ox, dy = p.y - stick.oy, d = hyp(dx, dy), m = 46; if (d > m) { dx *= m / d; dy *= m / d; } stick.dx = dx / m; stick.dy = dy / m; elKnob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; if (stick.dy < -0.6) want.jump = true; return; }
    if (e.pointerId === nadeT.id) { var nx2 = p.x - nadeT.ox, ny2 = p.y - nadeT.oy; if (hyp(nx2, ny2) > 14) { nadeT.moved = true; nadeT.a = Math.atan2(ny2, nx2); } return; }
    if (e.pointerId === fireT.id) { var fx2 = p.x - fireT.ox, fy2 = p.y - fireT.oy; if (hyp(fx2, fy2) > 14) { fireT.moved = true; fireT.a = Math.atan2(fy2, fx2); } return; }
    if (!touch) { mouse.x = p.x; mouse.y = p.y; mouse.has = true; }
  }
  function pu(e) {
    if (e.pointerId === stick.id) { stick.id = null; stick.dx = stick.dy = 0; elKnob.style.transform = ''; elStick.style.left = elStick.style.top = elStick.style.bottom = ''; }
    if (e.pointerId === fireT.id) { fireT.id = null; bFire.classList.remove('on'); }
    if (e.pointerId === nadeT.id) { nadeT.id = null; bNade.classList.remove('on'); if (e.type !== 'pointercancel') { want.nade = true; nadeT.rel = nadeT.moved ? nadeT.a : null; } }
    if (e.button === 0 || e.pointerType !== 'mouse') mouse.down = false;
  }
  rootEl.addEventListener('pointerdown', pd); window.addEventListener('pointermove', pm); window.addEventListener('pointerup', pu); window.addEventListener('pointercancel', pu);
  rootEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // -- geometry --
  function gunOrigin(w) {
    if (w.team === 'ground') return { x: w.x + Math.cos(w.a) * 34, y: w.y - 28 + Math.sin(w.a) * 34 };
    var cr = crew(), k = cr.indexOf(w), lx, ly;
    if (k <= 0) { lx = 92; ly = 18; } else { var st = SEATS[(k - 1) % SEATS.length]; lx = st[0]; ly = st[1] - 6; }
    var ct = Math.cos(H.tilt), sn = Math.sin(H.tilt), X = lx * H.dir * HS, Y = ly * HS;
    return { x: H.x + X * ct - Y * sn + Math.cos(w.a) * 22, y: H.y + X * sn + Y * ct + Math.sin(w.a) * 22 };
  }
  function heliLocal(x, y) { return { x: (x - H.rx) * H.dir / HS, y: (y - H.ry) / HS }; }
  function heliHit(x, y) { if (!H.alive) return false; var l = heliLocal(x, y); return (l.x > -74 && l.x < 98 && l.y > -38 && l.y < 36) || (l.x > -190 && l.x <= -74 && l.y > -46 && l.y < 10); }
  function heliDist(x, y) { var l = heliLocal(x, y), dx = Math.max(0, Math.abs(l.x - 10) - 84), dy = Math.max(0, Math.abs(l.y) - 32); return hyp(dx, dy) * HS; }
  function solHit(w, x, y) { return Math.abs(x - w.rx) < 18 && y > w.ry - (w.hide ? 40 : 50) && y < w.ry + 2; }
  function coverAt(x) { for (var i = 0; i < world.covers.length; i++) { var c = world.covers[i]; if (Math.abs(x - c.x) < c.w / 2 + COVER.reach) return c; } return null; }
  function coverBlocks(x, y) { for (var i = 0; i < world.covers.length; i++) { var c = world.covers[i]; if (x > c.x - c.w / 2 + 8 && x < c.x + c.w / 2 - 8 && y > c.top + 8 && y < c.base) return c; } return null; }

  // -- shooting --
  function fireGun(w, a) {
    var aa = a + (Math.random() - 0.5) * GUN.spread * 2; w.a = a; var o2 = gunOrigin(w);
    spawn(w, 0, o2.x, o2.y, aa); w.cdGun = GUN.cd; w.muz = 0.06;
    if (w === me && net) net.shot({ x: o2.x, y: o2.y, a: aa, t: 0 });
  }
  function fireSpecial(w, a) {
    w.a = a; var o2 = gunOrigin(w); spawn(w, 1, o2.x, o2.y, a); w.cdNade = w.team === 'air' ? ROCKET.cd : NADE.cd;
    if (w === me && net) net.shot({ x: o2.x, y: o2.y, a: a, t: 1 });
  }
  function spawn(w, t, x, y, a) {
    var air2 = w.team === 'air', s = { by: w.uid, team: w.team, t: t, x: x, y: y, px: x, py: y, age: 0, trail: [] };
    if (t === 0) { s.vx = Math.cos(a) * GUN.speed; s.vy = Math.sin(a) * GUN.speed; s.life = GUN.life; snd('gun', w === me ? 1 : 0.35); }
    else if (t === 4) { s.vx = a * 1000; s.vy = 40; s.life = 3; s.spin = 0; snd('launch', 0.3); }
    else if (air2) { s.vx = Math.cos(a) * ROCKET.speed; s.vy = Math.sin(a) * ROCKET.speed; s.life = ROCKET.life; callout(x + Math.cos(a) * 70, y + Math.sin(a) * 70, S.rpg, '#FFC531'); snd('launch'); }
    else { s.vx = Math.cos(a) * NADE.speed; s.vy = Math.sin(a) * NADE.speed; s.life = NADE.fuse; s.spin = 0; callout(x, y - 30, S.nade, '#FFC531'); snd('launch', 0.6); }
    shots.push(s);
  }
  function crewFx(w, t) {   // repair (2) and shield (3): every device shows them, the pilot's device applies the repair
    if (!H.alive) return;
    if (t === 2) { if (H.ownerLocal) H.hp = Math.min(H.max, H.hp + H.max * REPAIR_K); callout(H.rx, H.ry - 70, S.repaired, '#3FC4A8'); for (var i = 0; i < 6; i++) fx.push({ shard: 1, x: H.rx + (Math.random() - 0.5) * 120, y: H.ry, vx: 0, vy: -90, t: 0, life: 0.7, s: 5, col: '#3FC4A8', rot: 0 }); snd('launch', 0.3); }
    else { H.shieldT = SHIELD_S; callout(H.rx, H.ry - 70, S.shielded, '#9CF0DC'); }
  }
  function usePower(w, pw, a) {
    w.cdGun = PCD[pw];
    if (pw === 'rocket') { w.a = a; var o2 = gunOrigin(w); spawn(w, 1, o2.x, o2.y, a); if (w === me && net) net.shot({ x: o2.x, y: o2.y, a: a, t: 1 }); }
    else if (pw === 'bomb') { var bx = H.x, by = H.y + 40 * HS; spawn(w, 4, bx, by, H.vx / 1000); if (w === me && net) net.shot({ x: bx, y: by, a: H.vx / 1000, t: 4 }); }
    else { var t = pw === 'repair' ? 2 : 3; crewFx(w, t); if (w === me && net) net.shot({ x: H.x, y: H.y, a: 0, t: t }); }
  }
  function nadeAim(w, tx, ty) {   // the throw angle that lands a grenade near (tx, ty)
    var o2 = gunOrigin(w), dx = tx - o2.x, dy = ty - o2.y, d = hyp(dx, dy), t = d / NADE.speed;
    return Math.atan2(dy - 0.5 * NADE.grav * t * t, dx);
  }
  function autoAim(w) {
    if (w.team === 'ground') { if (!H.alive) return w.a; var o2 = gunOrigin(w), d = hyp(H.rx - o2.x, H.ry - o2.y), t = d / GUN.speed; return Math.atan2(H.ry + H.vy * t - o2.y, H.rx + H.vx * t - o2.x); }
    var o3 = gunOrigin(w), best = null, bd = 1e9;
    ground.forEach(function (g) { if (!g.alive || g.left || g.hide) return; var dd = hyp(g.rx - o3.x, g.ry - o3.y) + (Math.abs(g.rx - (camX + viewW / 2)) > viewW / 2 ? 400 : 0); if (dd < bd) { bd = dd; best = g; } });
    return best ? Math.atan2(best.ry - 18 - o3.y, best.rx - o3.x) : w.a;
  }
  function stepShots(dt) {
    for (var i = shots.length - 1; i >= 0; i--) {
      var s = shots[i], gone = false; s.age += dt; s.px = s.x; s.py = s.y;
      if (s.t === 1 && s.team === 'ground') { s.vy += NADE.grav * dt; s.spin += dt * 12; }
      if (s.t === 4) { s.vy += BOMB.grav * dt; s.vx *= 0.99; s.spin += dt * 3; }
      var steps = Math.max(1, Math.ceil(hyp(s.vx, s.vy) * dt / 10));
      for (var q = 0; q < steps && !gone; q++) {
        s.x += s.vx * dt / steps; s.y += s.vy * dt / steps;
        if (s.team === 'ground') { if (heliHit(s.x, s.y)) { gone = true; if (s.t >= 1) boom(s); else { spark(s.x, s.y, '#FFE680'); if (H.ownerLocal) hurtHeli(GUN.dmg, s.by); H.flash = 0.12; snd('hit', 0.5); } } }
        else ground.forEach(function (g) {
          if (gone || !g.alive || g.left || !solHit(g, s.x, s.y)) return;
          gone = true;
          if (g.hide) { ping(s.x, s.y); if (s.t >= 1) boom(s); return; }
          if (s.t >= 1) boom(s); else { spark(s.x, s.y, '#FF7B45'); if (g.local) hurtSol(g, GUN.dmg, s.by); g.flash = 0.1; }
        });
        if (!gone && (s.y >= gy(s.x) || coverBlocks(s.x, s.y))) { gone = true; if (s.t >= 1) boom(s); else dust(s.x, s.y); }
      }
      if (s.t === 1 || s.t === 4) { s.trail.push(s.x, s.y); if (s.trail.length > 36) s.trail.splice(0, 2); if (Math.random() < 0.6) fx.push({ smoke: 1, x: s.x, y: s.y, vx: (Math.random() - 0.5) * 20, vy: -10, t: 0, life: 0.9, s: 4 + Math.random() * 4, sd: Math.random() * 9 }); }
      if (!gone && s.age > s.life) { gone = true; if (s.t >= 1) boom(s); }
      if (!gone && (s.x < -100 || s.x > WW + 100 || s.y < -300)) gone = true;
      if (gone) shots.splice(i, 1);
    }
  }
  function boom(s) {
    var x = s.x, y = s.y, rad = s.t === 4 ? BOMB.rad : s.team === 'air' ? ROCKET.rad : NADE.rad, dmg = s.t === 4 ? BOMB.dmg : s.team === 'air' ? ROCKET.dmg : NADE.dmg;
    fx.push({ blast: 1, x: x, y: y, t: 0, life: 0.45, r: rad, sd: Math.random() * 9 });
    for (var i = 0; i < 14; i++) { var a = Math.random() * Math.PI * 2, v = 80 + Math.random() * 260; fx.push({ shard: 1, x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 80, t: 0, life: 0.5 + Math.random() * 0.4, s: 3 + Math.random() * 5, col: ['#FFC531', '#FF7B45', '#FFF3B0', '#E2381B'][i % 4], rot: Math.random() * 6 }); }
    for (var j = 0; j < 7; j++) fx.push({ smoke: 1, x: x + (Math.random() - 0.5) * rad * 0.6, y: y + (Math.random() - 0.5) * rad * 0.4, vx: (Math.random() - 0.5) * 40, vy: -30 - Math.random() * 30, t: 0, life: 1.2 + Math.random() * 0.6, s: 10 + Math.random() * 10, sd: Math.random() * 9, dark: 1 });
    callout(x, y - 30, S.impact, '#FFC531'); snd('boom', 0.9); shake = Math.min(1, shake + 0.5);
    if (s.team === 'ground') { var d = heliDist(x, y); if (d < rad && H.alive) { H.flash = 0.2; if (H.ownerLocal) hurtHeli(dmg * (1 - 0.5 * d / rad), s.by); } }
    else ground.forEach(function (g) { if (!g.alive || g.left || g.hide) return; var d2 = hyp(g.rx - x, g.ry - 22 - y); if (d2 < rad) { g.flash = 0.15; if (g.local) hurtSol(g, dmg * (1 - 0.5 * d2 / rad), s.by); } });
  }
  function spark(x, y, col) { for (var i = 0; i < 4; i++) { var a = Math.random() * 6.3; fx.push({ shard: 1, x: x, y: y, vx: Math.cos(a) * 120, vy: Math.sin(a) * 120, t: 0, life: 0.18, s: 2.5, col: col, rot: a }); } }
  function ping(x, y) { fx.push({ ping: 1, x: x, y: y, t: 0, life: 0.25 }); }
  function dust(x, y) { fx.push({ smoke: 1, x: x, y: y - 2, vx: (Math.random() - 0.5) * 30, vy: -20, t: 0, life: 0.4, s: 3 + Math.random() * 3, sd: Math.random() * 9 }); }
  function callout(x, y, txt, col) { fx.push({ txt: txt, x: x, y: y, vy: -40, t: 0, life: 0.9, col: col, rot: (Math.random() - 0.5) * 0.2 }); }
  function dmgText(x, y, n) { fx.push({ txt: '-' + Math.round(n), x: x + (Math.random() - 0.5) * 16, y: y, vy: -60, t: 0, life: 0.7, col: '#FFF9EC', small: 1, rot: 0 }); }

  // -- damage (only where the target lives) --
  function hurtSol(g, dmg, by) {
    if (!g.alive || g.hide || g.protT > 0 || phase() !== 'fight') return;
    if (ground.length === 1) dmg *= ONE_V_ONE.dmg;   // a lone soldier vs the chopper takes less damage
    g.hp -= dmg; g.lastBy = by; dmgText(g.x, g.y - 60, dmg);
    if (g.hp <= 0) { g.hp = 0; solDie(g, by, curN); if (g === me && net) { sendPose(true); net.death(curN, by); } }
  }
  function solDie(g, by, n) {
    var dn = deaths[n] || (deaths[n] = {}); if (dn[g.uid] !== undefined) return; dn[g.uid] = by || ''; if (n !== curN) return; g.alive = false; g.hide = false; g.hp = 0;
    var k = W[by]; if (k && k !== g && k.team === 'air') { k.kills++; k.rk++; }
    for (var i = 0; i < 10; i++) { var a = Math.random() * 6.3; fx.push({ shard: 1, x: g.rx, y: g.ry - 16, vx: Math.cos(a) * 140, vy: Math.sin(a) * 140 - 60, t: 0, life: 0.6, s: 4, col: i % 2 ? GRC : '#FFF9EC', rot: a }); }
    fx.push({ grave: 1, x: g.rx, y: gy(g.rx), t: 0, life: 1e9 });
    addFeed(by ? (W[by] ? W[by].name : '') + ' ✕ ' + g.name : g.name + ' ✕', 'o');
    if (g === me) { rootEl.classList.add('dead'); elRole.textContent = S.out; elRole.style.display = ''; elRole.style.opacity = 1; }
    renderRoster();
  }
  function hurtHeli(dmg, by) {
    if (!H.alive || phase() !== 'fight') return;
    if (H.shieldT > 0) return;
    H.hp -= dmg; H.lastBy = by; dmgText(H.rx, H.ry - 60, dmg);
    if (!H.crit && H.hp < H.max * 0.3) { H.crit = true; callout(H.rx, H.ry - 90, S.critical, '#FF5A36'); }
    if (H.hp <= 0) { H.hp = 0; sendPose(true); endMatch('ground', by); }
  }
  function heliDown() {
    if (!H.alive) return; H.alive = false;
    for (var i = 0; i < 3; i++) boom({ x: H.rx + (i - 1) * 60, y: H.ry, team: 'none' });
    [180, 380, 600].forEach(function (ms, q) { setTimeout(function () { if (!stopped) boom({ x: H.rx + (q - 1) * 70 * H.dir, y: H.ry - 20 + q * 10, team: 'none' }); }, ms); });
    for (var d2 = 0; d2 < 12; d2++) { var a2 = -Math.PI / 2 + (Math.random() - 0.5) * 2.6, v2 = 200 + Math.random() * 320; fx.push({ shard: 1, x: H.rx, y: H.ry, vx: Math.cos(a2) * v2, vy: Math.sin(a2) * v2, t: 0, life: 1.4 + Math.random() * 0.6, s: 7 + Math.random() * 9, col: d2 % 3 ? '#B33A21' : '#2A2F3F', rot: Math.random() * 6 }); }
    shake = 1;
    callout(H.rx, H.ry - 70, S.down, '#FF5A36');
    H.fall = { vx: H.vx * 0.5 + H.dir * 40, vy: -60, rot: 0, landed: false };
    air.forEach(function (w) { w.alive = false; });
    if (me && me.team === 'air') rootEl.classList.add('dead');
    renderRoster();
  }
  function addFeed(txt, cls) { var d = document.createElement('div'); d.className = cls; d.setAttribute('dir', 'auto'); d.textContent = txt; elFeed.appendChild(d); feedN++; while (elFeed.children.length > 4) elFeed.removeChild(elFeed.firstChild); setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 5000); }

  // -- the end --
  function teamHp() {
    var gs = 0; ground.forEach(function (g) { if (g.alive && !g.left) gs += Math.max(0, g.hp); });
    return { air: H.alive && owner() ? H.hp / H.max : 0, ground: gs / (SOL.hp * Math.max(1, ground.length)) };
  }
  function checkEnd() {
    if (endInfo || phase() !== 'fight') return;
    var gAlive = ground.filter(function (g) { return g.alive && !g.left; }).length, aIn = owner();
    if (H.hp <= 0 || !aIn) return endMatch('ground', H.lastBy);
    if (!gAlive) { var lk = ''; list.forEach(function (w) { if (w.team === 'air' && w.kills) lk = w.uid; }); return endMatch('air', ''); }
    if (now() >= endAt) { var th = teamHp(); callout(camX + viewW / 2, 300, S.timeUp, '#FFC531'); return endMatch(Math.abs(th.air - th.ground) < 0.005 ? '' : th.air > th.ground ? 'air' : 'ground', ''); }
  }
  function endMatch(w, by) { if (endInfo) return; if (net) net.end(curN, w, by); else onEnd(curN, w, by, now()); }
  function onEnd(n, w, by, at) {
    if (ends[n]) return; ends[n] = { w: w || '', by: by || '', at: typeof at === 'number' ? at : now() };
    if (n !== curN) return;
    endInfo = ends[n];
    if (w === 'ground') heliDown();
    if (w === 'air') ground.forEach(function (g) { if (g.alive) g.hide = false; });
    var big = !me ? (w === 'air' ? S.airWins : w === 'ground' ? S.groundWins : S.tie) : !w ? S.tie : me.team === w ? S.youWin : S.youLose, sub = '';
    if (w === 'air') sub = air.filter(function (x) { return !x.left; }).map(function (x) { return (x === me ? S.you : x.name) + ' ' + x.rk + ' ' + plu(S.kills, x.rk, S.plRule); }).join(' · ');
    else if (w === 'ground') sub = S.down;
    if (n < ROUNDS - 1) sub += (sub ? ' · ' : '') + S.swap;
    elAnn.innerHTML = esc(big) + (sub ? '<small>' + esc(sub) + '</small>' : '');
    elAnn.classList.add('show');
    if (by && W[by] && w === 'ground') addFeed(W[by].name + ' ' + S.heliDown, 'a');
    if (n >= ROUNDS - 1) setTimeout(finishSession, END_GAP_MS);
  }
  function finishSession() {
    if (sessionOver || stopped) return; sessionOver = true; elAnn.classList.remove('show'); elRot.classList.add('gone'); releaseLand();
    var res = resolveLocal(); endRes = res;
    elEnd.querySelector('h2').textContent = me && res.winners.indexOf(me.uid) >= 0 ? S.youWon : res.winners.length ? S.results : S.tie;
    elEnd.querySelector('p').textContent = me && res.winners.indexOf(me.uid) >= 0 ? S.results : '';
    elEnd.querySelector('ol').innerHTML = res.ranking.map(function (x) {
      return '<li class="' + (W[x.uid] === me ? 'me ' : '') + (x.left ? 'left' : '') + '"><em>' + x.rank + '</em><i style="background:' + (res.winners.indexOf(x.uid) >= 0 ? '#FFC531' : '#B8C2D9') + '"></i><span dir="auto">' + esc(W[x.uid] === me ? S.you : x.name) + '</span>' +
        (res.winners.indexOf(x.uid) >= 0 ? '<u>' + esc(S.winner) + '</u>' : '') + '<b>' + x.wins + ' ' + esc(plu(S.roundWins, x.wins, S.plRule)) + (x.kills ? ' · ' + x.kills + ' ' + esc(plu(S.kills, x.kills, S.plRule)) : '') + '</b></li>';
    }).join('');
    elEnd.classList.add('show');
    if (o.onEnd) try { o.onEnd(res); } catch (e) { console.error(e); }
  }
  function resolveLocal() {
    var d = { e: {}, d: {}, l: {} };
    list.forEach(function (w) { if (w.left) d.l[w.uid] = { at: 1 }; });
    Object.keys(ends).forEach(function (n) { d.e[n] = { w: ends[n].w, by: ends[n].by }; });
    Object.keys(deaths).forEach(function (n) { Object.keys(deaths[n]).forEach(function (u) { (d.d[u] = d.d[u] || {})[n] = { by: deaths[n][u] }; }); });
    return resolve({ seed: seed, players: cfgP }, d);
  }

  // -- network in --
  // how much later than usual an event reached this device (server stamp vs synced clock, minus this device's best case)
  var latBase = null, STALE_S = 0.45;
  function late(v) {
    if (!net || !v || typeof v.at !== 'number' || !net.clock) return 0;
    var l = (net.clock() - v.at) / 1000; if (latBase === null || l < latBase) latBase = l; else latBase += (l - latBase) * 0.01;
    return Math.max(0, l - latBase);
  }
  if (net) {
    net.on('pose', function (e) {
      var w = W[e.uid], v = e.v; if (!w || w.local || !v || ((v.f & 4) ? 1 : 0) !== (curN & 1)) return;
      var lt = late(v), pdt = v.at && w.pAt ? (v.at - w.pAt) / 1000 : 0.1; if (v.at && w.pAt && v.at < w.pAt) return; w.pAt = v.at || 0; pdt = clamp(pdt, 0.06, 1);
      if (w.team === 'ground') { var sv = SOL.speed * 1.3; w.pvx = lt > 0.4 || pdt > 0.5 ? 0 : clamp((v.x - w.tx) / pdt, -sv, sv); w.tx = v.x; w.ty = v.y; w.a = v.a; if (w.alive) w.hp = v.hp; w.hide = !!(v.f & 2) && w.alive; w.poseAt = Date.now(); }
      else { w.a = v.a; if (w === owner() && !H.ownerLocal) { var hv = HELI.speed * 1.2, still = lt > 0.4 || pdt > 0.5; H.vx = still ? 0 : clamp((v.x - H.tx) / pdt, -hv, hv); H.vy = still ? 0 : clamp((v.y - H.ty) / pdt, -hv, hv); H.tx = v.x; H.ty = v.y; if (v.hp < H.hp) H.flash = 0.12; H.hp = Math.min(H.hp, v.hp); H.poseAt = Date.now(); } }
      if (typeof v.sk === 'number' && SKINS) w.skin = skinAt(v.sk);
    });
    net.on('shot', function (e) { var w = W[e.uid], v = e.v; if (!w || w.local || !w.alive && w.team === 'ground') return; if (phase() !== 'fight') return; if (late(v) > STALE_S && v.t !== 2 && v.t !== 3) return; if (v.t === 2 || v.t === 3) { crewFx(w, v.t); return; } if ((v.t === 4 || v.t === 1 || v.t === 0) && (v.t === 4) !== (w.team === 'air' && powerOf(w) === 'bomb')) return; spawn(w, v.t, v.x, v.y, v.a); w.ra = w.a = v.a; w.muz = 0.06; });
    net.on('death', function (e) { var w = W[e.uid]; if (w) solDie(w, e.by, e.n); });
    net.on('end', function (e) { onEnd(e.n, e.w, e.by, e.at); });
    net.on('leave', function (e) { var w = W[e.uid]; if (!w || w.left) return; w.left = true; if (w.team === 'ground') { w.alive = false; } addFeed(w.name + ' ' + S.left, w.team === 'air' ? 'o' : 'a'); var wasOwner = H.ownerLocal; takeOwner(); setRole(); renderRoster(); });
  }
  function takeOwner() { var ow = owner(); H.ownerLocal = !!(ow && ow.local); if (H.ownerLocal) { H.x = H.rx; H.y = H.ry; } }
  takeOwner();
  var poseT = 0;
  var saveT = 0, saveKey = 'hc_last_' + seed + '_' + t0;
  try { var sv0 = JSON.parse(localStorage.getItem(saveKey) || 'null'); if (sv0 && me && sv0.u === me.uid) pendMine = sv0; } catch (e) {}
  function sendPose(force) {
    if (!net || !me || sessionOver) return; var t = performance.now(); if (!force && t - poseT < 100) return; poseT = t;
    if (t - saveT > 500 || force) { saveT = t; try { var alive = me.team === 'ground' ? me.alive : H.alive && H.ownerLocal; if (alive && phase() === 'fight') localStorage.setItem(saveKey, JSON.stringify({ u: me.uid, n: curN, at: now(), hp: Math.round(me.team === 'ground' ? me.hp : H.hp), x: Math.round(me.team === 'ground' ? me.x : H.x), y: Math.round(me.team === 'ground' ? me.y : H.y) })); } catch (e) {} }
    if (me.team === 'ground') net.pose({ x: me.x, y: me.y, a: me.a, hp: me.hp, f: (me.alive ? 1 : 0) | (me.hide ? 2 : 0) | ((curN & 1) ? 4 : 0), sk: SKINS ? Math.max(0, SKINS.indexOf(me.skin)) : 0 });
    else net.pose({ x: H.x, y: H.y, a: me.a, hp: H.ownerLocal ? H.hp : 0, f: (H.alive ? 1 : 0) | ((curN & 1) ? 4 : 0), sk: SKINS ? Math.max(0, SKINS.indexOf(me.skin)) : 0 });
  }

  // -- bots (practice only) --
  function botInput(w, dt) {
    var ai = w.ai, inp = { mx: 0, my: 0, fire: false, nade: false, cover: false, jump: false, a: w.a };
    ai.t = (ai.t || 0) - dt;
    if (w.team === 'ground') {
      if (!ai.goal || ai.t < 0) { ai.t = 2 + Math.random() * 3; var cs = world.covers.slice().sort(function (a, b) { return Math.abs(a.x - w.x) - Math.abs(b.x - w.x); }); ai.goal = cs[Math.floor(Math.random() * 2)].x + (Math.random() - 0.5) * 60; }
      var danger = w.hp < 40 || shots.some(function (s) { return s.team === 'air' && s.t === 1 && hyp(s.x - w.x, s.y - w.y) < 220; });
      if (w.hide) { if (!danger && (w.meter < 2 || Math.random() < dt * 0.5)) inp.cover = true; return inp; }
      if (danger && coverAt(w.x) && w.meter > 2) { inp.cover = true; return inp; }
      if (Math.abs(ai.goal - w.x) > 12) inp.mx = ai.goal > w.x ? 1 : -1;
      inp.a = autoAim(w) + (Math.random() - 0.5) * 0.25; inp.fire = H.alive && hyp(H.rx - w.x, H.ry - w.y) < 900 && Math.random() < 0.8;
      if (w.cdNade <= 0 && hyp(H.rx - w.x, H.ry - w.y) < 520 && Math.random() < dt) { inp.nade = true; inp.na = nadeAim(w, H.rx, H.ry); }
    } else {
      if (w === owner()) { var tg = 0, n = 0; ground.forEach(function (g) { if (g.alive) { tg += g.x; n++; } }); tg = n ? tg / n : WW / 2; ai.ph = (ai.ph || 0) + dt; var gx = tg + Math.sin(ai.ph * 0.4) * 420, gyy = 260 + Math.sin(ai.ph * 0.7) * 110; inp.mx = clamp((gx - H.x) / 200, -1, 1); inp.my = clamp((gyy - H.y) / 100, -1, 1); }
      inp.a = autoAim(w) + (Math.random() - 0.5) * 0.18; var bp = powerOf(w);
      if (!bp) { inp.fire = Math.random() < 0.85; if (w.cdNade <= 0 && Math.random() < dt * 0.5) inp.nade = true; }
      else inp.fire = bp === 'repair' ? H.hp < H.max * 0.85 : bp === 'shield' ? H.hp < H.max * 0.6 : bp === 'bomb' ? ground.some(function (g) { return g.alive && !g.hide && Math.abs(g.x - H.x) < 90; }) : Math.random() < dt * 2;
    }
    return inp;
  }
  function myInput() {
    var inp = { mx: 0, my: 0, fire: false, nade: want.nade, cover: want.cover, jump: want.jump, a: me.a };
    want.nade = want.cover = want.jump = false;
    if (touch) { inp.mx = Math.abs(stick.dx) > 0.2 ? stick.dx : 0; inp.my = Math.abs(stick.dy) > 0.2 ? stick.dy : 0; }
    else { inp.mx = (keys.d || keys.right ? 1 : 0) - (keys.a || keys.left ? 1 : 0); inp.my = (keys.s || keys.down ? 1 : 0) - (keys.w || keys.up ? 1 : 0); }
    var o2 = gunOrigin(me);
    if (touch) { if (fireT.id !== null) { inp.fire = true; inp.a = fireT.moved ? fireT.a : autoAim(me); } else if (nadeT.id !== null && nadeT.moved) inp.a = nadeT.a; if (inp.nade) { inp.a = nadeT.rel !== null ? nadeT.rel : autoAim(me); } }
    else if (mouse.has) { var wp = toWorld(mouse.x, mouse.y); inp.a = Math.atan2(wp.y - o2.y, wp.x - o2.x); inp.fire = mouse.down; inp.tx = wp.x; inp.ty = wp.y; }
    if (inp.nade && touch) { var rl = nadeT.rel; nadeT.rel = null; if (me.team === 'ground') inp.na = rl !== null ? rl : nadeAim(me, H.rx, H.ry); }
    else if (inp.nade && me.team === 'ground') inp.na = touch ? nadeAim(me, H.rx, H.ry) : nadeAim(me, inp.tx !== undefined ? inp.tx : H.rx, inp.ty !== undefined ? inp.ty : H.ry);
    return inp;
  }
  function stepLocal(w, inp, dt, fight) {
    w.cdGun -= dt; w.cdNade -= dt; w.a = inp.a; w.ra = inp.a;
    if (w.team === 'ground') {
      if (!w.alive) return;
      if (fight && inp.cover) {
        if (w.hide) { w.hide = false; w.protT = 0.6; sendPoseIf(w); }
        else if (coverAt(w.x) && w.meter > 0.6) { var cvh = coverAt(w.x); w.hide = true; w.vx = 0; w.x = clamp(w.x, cvh.x - cvh.w / 2 + 18, cvh.x + cvh.w / 2 - 18); w.y = gy(w.x); sendPoseIf(w); }
        else if (w === me) { callout(w.x, w.y - 70, S.noCover, '#FFF9EC'); }
      }
      w.protT = Math.max(0, (w.protT || 0) - dt);
      if (w.hide) { w.meter -= dt; if (w.meter <= 0) { w.meter = 0; w.hide = false; w.protT = 0.8; sendPoseIf(w); if (w === me) { callout(w.x, w.y - 80, S.coverOut, '#FF5A36'); snd('hit', 1); } } }
      else w.meter = Math.min(COVER.max, w.meter + COVER.regen * dt);
      w.vx = fight && !w.hide ? inp.mx * SOL.speed : 0;
      if (fight && inp.jump && w.ground && !w.hide) { w.vy = -SOL.jump; w.ground = false; }
      w.vy += SOL.grav * dt; w.x = clamp(w.x + w.vx * dt, 30, WW - 30); w.y += w.vy * dt;
      var g0 = gy(w.x); if (w.y >= g0) { w.y = g0; w.vy = 0; w.ground = true; }
      w.moving = Math.abs(w.vx) > 1; w.rx = w.x; w.ry = w.y;
      if (!fight || w.hide) return;
      if (inp.fire && w.cdGun <= 0) fireGun(w, inp.a);
      if (inp.nade && w.cdNade <= 0) fireSpecial(w, inp.na !== undefined ? inp.na : inp.a);
    } else {
      if (!H.alive) return;
      if (w === owner() && H.ownerLocal) {
        var mx = fight ? inp.mx : 0, my = fight ? inp.my : 0, m = hyp(mx, my); if (m > 1) { mx /= m; my /= m; }
        H.vx += clamp(mx * HELI.speed - H.vx, -HELI.acc * dt, HELI.acc * dt); H.vy += clamp(my * HELI.speed * 0.8 - H.vy, -HELI.acc * dt, HELI.acc * dt);
        H.x = clamp(H.x + H.vx * dt, 200, WW - 200); H.y = clamp(H.y + H.vy * dt + Math.sin(performance.now() / 500) * 0.15, HELI.minY, HELI.maxY);
        if (H.x <= 200 || H.x >= WW - 200) H.vx = 0;
      }
      if (!fight) return;
      var pw = powerOf(w);
      if (pw) { if (inp.fire && w.cdGun <= 0 && (pw !== 'repair' || H.hp < H.max)) usePower(w, pw, inp.a); return; }
      if (inp.fire && w.cdGun <= 0) fireGun(w, inp.a);
      if (inp.nade && w.cdNade <= 0) fireSpecial(w, inp.a);
    }
  }
  function sendPoseIf(w) { if (w === me) sendPose(true); }

  // -- the loop --
  var shake = 0, lastHud = 0, annShown = '', snapCam = false;
  function frame() {
    raf = requestAnimationFrame(frame);
    var t = performance.now() / 1000, dt = Math.min(0.05, t - lastT); lastT = t; if (stopped) return;
    if (pendMine && me && phase() === 'fight') {   // back after a refresh: carry on with the health and spot I had, not a fresh start
      var pm = pendMine; pendMine = null;
      if (pm.n === curN && now() - pm.at < 20000) {
        if (me.team === 'ground' && me.alive) { me.hp = Math.min(me.hp, Math.max(1, pm.hp)); me.x = me.rx = me.tx = pm.x; me.y = me.ry = me.ty = pm.y; sendPose(true); }
        else if (me.team === 'air' && me === owner() && H.ownerLocal && H.alive && pm.hp > 0) { H.hp = Math.min(H.hp, pm.hp); H.x = H.rx = pm.x; H.y = H.ry = pm.y; sendPose(true); }
      }
    }
    var nw0 = now(); if (!sessionOver && curN < ROUNDS - 1 && ends[curN] && roundStart(curN + 1) !== null && nw0 >= roundStart(curN + 1)) enterRound(curN + 1);
    var ph = phase(), fight = ph === 'fight', nw = now();
    H.shieldT = Math.max(0, (H.shieldT || 0) - dt);
    // countdown
    if (ph === 'count') { var c3 = Math.ceil((fightAt - nw) / 1000), txt = c3 > 3 ? '' : String(c3); if (txt !== annShown) { annShown = txt; elAnn.innerHTML = esc(txt); elAnn.classList.toggle('show', !!txt); } }
    else if (fight && annShown !== 'go' && nw - fightAt < 900) { annShown = 'go'; elAnn.innerHTML = esc(S.go); elAnn.classList.add('show'); setTimeout(function () { if (annShown === 'go') elAnn.classList.remove('show'); }, 800); }
    if (fight && nw - fightAt > 7000) { elHint.style.opacity = 0; if (me && me.alive) elRole.style.opacity = 0; }
    // local players
    list.forEach(function (w) {
      if (!w.local || w.left) return;
      var inp = w === me && !o.autoplay ? myInput() : botInput(w, dt);
      stepLocal(w, inp, dt, fight && !endInfo);
    });
    if (H.ownerLocal && H.alive) { H.rx = H.x; H.ry = H.y; }
    else if (H.alive) { var ex = Math.min(0.2, (Date.now() - (H.poseAt || 0)) / 1000), hdx = H.tx + H.vx * ex - H.rx, hdy = H.ty + H.vy * ex - H.ry, hd = hyp(hdx, hdy); if (hd > 900) { H.rx += hdx; H.ry += hdy; } else if (hd > 0.5) { var st = Math.min(hd, (HELI.speed * 1.4 + hd * 3) * dt) / hd; H.rx += hdx * st; H.ry += hdy * st; } H.x = H.rx; H.y = H.ry; }
    if (H.alive) { if (Math.abs(H.vx) > 30) H.dir = H.vx > 0 ? 1 : -1; H.tilt += ((H.vx / HELI.speed) * 0.22 * 1 - H.tilt) * Math.min(1, dt * 4); }
    else if (H.fall) { if (!H.fall.landed) { H.fall.vy += 600 * dt; H.rx = clamp(H.rx + H.fall.vx * dt, 100, WW - 100); H.ry += H.fall.vy * dt; H.tilt += dt * 1.6 * H.dir; if (H.ry >= gy(H.rx) - 30) { H.ry = gy(H.rx) - 30; H.fall.landed = true; boom({ x: H.rx, y: H.ry + 10, team: 'none' }); boom({ x: H.rx - 60, y: H.ry, team: 'none' }); world.fires.push({ x: H.rx, y: gy(H.rx), s: 3 }); world.fires.push({ x: H.rx - 70 * H.dir, y: gy(H.rx - 70 * H.dir), s: 5 }); shake = 1; } } if (Math.random() < 0.5) fx.push({ smoke: 1, x: H.rx + (Math.random() - 0.5) * 60, y: H.ry, vx: 0, vy: -40, t: 0, life: 1.6, s: 12, sd: Math.random() * 9, dark: 1 }); }
    // remote soldiers
    list.forEach(function (w) {
      if (w.local) return;
      if (w.team === 'ground') {   // run toward the last known spot (plus a short guess ahead), never teleport unless far off
        var ex2 = w.alive && !w.hide ? Math.min(0.2, (Date.now() - (w.poseAt || 0)) / 1000) : 0, gx = clamp(w.tx + (w.pvx || 0) * ex2, 20, WW - 20), ddx = gx - w.rx, ad = Math.abs(ddx);
        if (ad > 520) w.rx = gx; else w.rx += Math.sign(ddx) * Math.min(ad, (SOL.speed * 1.5 + ad * 4) * dt);
        var ty2 = Math.abs(gx - w.tx) > 1 && Math.abs(w.ty - gy(w.tx)) < 4 ? gy(gx) : w.ty, ddy = ty2 - w.ry; w.ry += Math.abs(ddy) > 300 ? ddy : ddy * Math.min(1, dt * 12);
        w.moving = ad > 1.5; w.x = w.rx; w.y = w.ry; }
      var da = Math.atan2(Math.sin(w.a - w.ra), Math.cos(w.a - w.ra)); w.ra += da * Math.min(1, dt * 14);
    });
    list.forEach(function (w) { w.flash = Math.max(0, w.flash - dt); w.muz = Math.max(0, w.muz - dt); });
    H.flash = Math.max(0, H.flash - dt);
    if (H.alive && H.hp < H.max * 0.5) { H.smokeT -= dt; if (H.smokeT < 0) { H.smokeT = H.hp < H.max * 0.25 ? 0.04 : 0.1; fx.push({ smoke: 1, x: H.rx - H.dir * 50, y: H.ry - 26, vx: -H.vx * 0.3, vy: -30, t: 0, life: 1.2, s: 7 + Math.random() * 5, sd: Math.random() * 9, dark: 1 }); if (H.hp < H.max * 0.25) fx.push({ shard: 1, x: H.rx - H.dir * 30, y: H.ry - 14, vx: (Math.random() - 0.5) * 40, vy: -50, t: 0, life: 0.4, s: 4, col: '#FFC531', rot: 0 }); } }
    stepShots(dt);
    fx.forEach(function (f) { f.t += dt; if (f.vx !== undefined) { f.x += f.vx * dt; f.y += f.vy * dt; if (f.shard) f.vy += 400 * dt; } else if (f.vy) f.y += f.vy * dt; });
    fx = fx.filter(function (f) { return f.t < f.life; });
    // embers from the fires
    world.fires.forEach(function (fi) { if (Math.random() < dt * 5) fx.push({ ember: 1, x: fi.x + (Math.random() - 0.5) * 16, y: fi.y - 10, vx: (Math.random() - 0.5) * 20, vy: -40 - Math.random() * 40, t: 0, life: 1.6 + Math.random(), s: 1.5 + Math.random() * 1.5 }); });
    if (fight && !endInfo) checkEnd();
    if (me && !me.left) sendPose(false);
    // camera
    var fx0 = me ? (me.team === 'ground' && me.alive ? me.rx + (H.alive ? clamp((H.rx - me.rx) * 0.5, -viewW * 0.32, viewW * 0.32) : 0) : H.rx) : H.rx;
    var tc = clamp(fx0 - viewW / 2, 0, Math.max(0, WW - viewW)); camX += (tc - camX) * Math.min(1, dt * 6); if (Math.abs(tc - camX) > viewW || snapCam) { camX = tc; snapCam = false; }
    shake = Math.max(0, shake - dt * 2.5);
    draw(t);
    if (t - lastHud > 0.12) { lastHud = t; hud(); }
  }

  // -- drawing --
  function draw(tn) {
    var c = ctx, sh = shake * 6;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    var sky = c.createLinearGradient(0, 0, 0, ch); sky.addColorStop(0, '#0A1230'); sky.addColorStop(0.55, '#1B2B5E'); sky.addColorStop(0.85, '#4A3A66'); sky.addColorStop(1, '#7A4A4A'); c.fillStyle = sky; c.fillRect(0, 0, cw, ch);
    world.stars.forEach(function (s) { var x = ((s.x * (cw + 200) - camX * scale * 0.04) % (cw + 200) + cw + 200) % (cw + 200) - 100, y = s.y * ch * 0.7, a = 0.5 + 0.5 * Math.sin(tn * 2 + s.tw); c.fillStyle = 'rgba(255,248,220,' + (0.35 + a * 0.6) + ')'; var r = s.s; c.beginPath(); c.moveTo(x, y - r * 1.6); c.lineTo(x + r * 0.5, y); c.lineTo(x, y + r * 1.6); c.lineTo(x - r * 0.5, y); c.closePath(); c.fill(); if (r > 1.6) c.fillRect(x - r * 1.4, y - 0.4, r * 2.8, 0.8); });
    // moon: an 11-sided faceted moon
    var mx = cw * 0.78 - camX * scale * 0.06, my = ch * 0.14, mr = Math.min(cw, ch) * 0.055 + 14;
    var ART = heliArt();
    if (ART) hspr(c, 'moon', mx - mr * 1.1, my - mr * 1.1, mr * 2.2, mr * 2.25); else {
    c.fillStyle = 'rgba(255,240,200,.05)'; jag(c, mx, my, mr * 1.45, 11, 0.3, 0.06); c.fill();
    jag(c, mx, my, mr, 11, 0.3, 0.05); c.fillStyle = '#F4EBCF'; c.fill();
    c.fillStyle = '#DCCFAE'; poly(c, [mx - mr * 0.2, my - mr * 0.5, mx + mr * 0.3, my - mr * 0.2, mx, my + mr * 0.2]); c.fill(); poly(c, [mx - mr * 0.6, my + mr * 0.1, mx - mr * 0.2, my + mr * 0.4, mx - mr * 0.5, my + mr * 0.6]); c.fill(); }
    c.save(); c.translate((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh);
    // far mountains (parallax)
    layer(c, 0.25, function () {
      var base = GY - 170; c.fillStyle = '#18234A';
      if (ART) { world.peaks.forEach(function (p, i) { var n = ['mountainA', 'mountainB', 'mountainC'][i % 3], f = HAF[n], h = p.h * 1.5 + 60, w = h * f[2] / f[3]; hspr(c, n, p.x - w / 2, base + 40 - h, w, h); }); c.fillStyle = '#141C3A'; c.fillRect(-400, base + 38, WW + 800, 400); return; }
      for (var i = 0; i < world.peaks.length - 1; i++) { var p = world.peaks[i], q = world.peaks[i + 1], mxp = (p.x + q.x) / 2;
        fillP(c, [p.x - 40, base + 200, p.x, base - p.h, mxp, base - Math.min(p.h, q.h) * 0.55, mxp, base + 200], i % 2 ? '#1A2550' : '#1D2A58');
        fillP(c, [p.x, base - p.h, mxp, base - Math.min(p.h, q.h) * 0.55, mxp, base + 200, p.x + 20, base + 200], '#152045'); }
    });
    // ruined buildings and power poles
    layer(c, 0.55, function () {
      var base = GY - 20;
      if (ART) { world.ruins.forEach(function (r) { var n = HTOWN[Math.floor(r.s * 7) % 7], f = HAF[n], h = r.h * 1.25, w = h * f[2] / f[3]; if (w > r.w * 1.6) { w = r.w * 1.6; h = w * f[3] / f[2]; } hspr(c, n, r.x + r.w / 2 - w / 2, base + 60 - h, w, h); }); }
      else world.ruins.forEach(function (r) {
        var rr = rng32((r.s * 1e6) | 0), top = base - r.h, pts = [r.x, base + 100, r.x, top + rr() * 30], n = 3 + Math.floor(rr() * 3);
        for (var i = 1; i <= n; i++) pts.push(r.x + r.w * i / (n + 1), top + rr() * 60);
        pts.push(r.x + r.w, top + rr() * 40, r.x + r.w, base + 100);
        fillP(c, pts, '#262C4C'); fillP(c, [r.x, base + 100, r.x, top + 20, r.x + r.w * 0.3, top + 30, r.x + r.w * 0.25, base + 100], '#2E355A');
        for (var wy = top + 40; wy < base - 20; wy += 34) for (var wx = r.x + 12; wx < r.x + r.w - 16; wx += 26) { var v = rr(); if (v < 0.5) { c.fillStyle = v < 0.07 && r.win > 0.4 ? '#FFB347' : '#141A33'; poly(c, [wx, wy, wx + 12, wy + 1, wx + 11, wy + 16, wx, wy + 15]); c.fill(); } }
      });
      world.poles.forEach(function (p) { var x = p.x, y = base + 40; c.strokeStyle = '#1C223F'; c.lineWidth = 4; c.beginPath(); c.moveTo(x - 14, y); c.lineTo(x, y - p.h); c.lineTo(x + 14, y); c.moveTo(x - 9, y - p.h * 0.5); c.lineTo(x + 9, y - p.h * 0.5); c.moveTo(x - 24, y - p.h + 14); c.lineTo(x + 24, y - p.h + 14); c.stroke(); });
    });
    // the battlefield
    c.setTransform(dpr * scale, 0, 0, dpr * scale, (-camX * scale + (Math.random() - 0.5) * sh) * dpr, (-vTop * scale) * dpr);
    var x0 = Math.max(0, camX - 60), x1 = Math.min(WW, camX + viewW + 60), bot = vTop + ch / scale + 20;
    // fire glow
    world.fires.forEach(function (fi) { if (fi.x < x0 - 300 || fi.x > x1 + 300) return; var g = c.createRadialGradient(fi.x, fi.y - 10, 4, fi.x, fi.y - 10, 260); g.addColorStop(0, 'rgba(255,150,60,.42)'); g.addColorStop(1, 'rgba(255,120,40,0)'); c.fillStyle = g; c.fillRect(fi.x - 270, fi.y - 280, 540, 380); });
    // ground: faceted strips
    var st = world.step, i0 = Math.max(0, Math.floor(x0 / st)), i1 = Math.min(world.pts.length - 2, Math.ceil(x1 / st));
    for (var i = i0; i <= i1; i++) {
      var ax = i * st, bx = ax + st, ay = world.pts[i], by = world.pts[i + 1], rr = ((i * 7919) % 13) / 13;
      if (ART) { fillP(c, [ax, ay, bx, by, bx, bot, ax, bot], hpat(c)); c.strokeStyle = '#8A6E5C'; c.lineWidth = 3; c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke(); continue; }
      fillP(c, [ax, ay, bx, by, bx, bot, ax, bot], '#2A211F');
      fillP(c, [ax, ay, bx, by, bx - 30, by + 26, ax + 20, ay + 30], mix('#6B5650', '#5A4842', rr));
      fillP(c, [ax + 20, ay + 30, bx - 30, by + 26, bx, by + 70, ax, ay + 62], mix('#46362F', '#3C2E29', rr));
      fillP(c, [ax, ay, ax + 20, ay + 30, ax, ay + 62], '#4E3E38');
      c.strokeStyle = '#8A6E5C'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke();
    }
    world.rocks.forEach(function (r) { if (r.x < x0 - 40 || r.x > x1 + 40) return; jag(c, r.x, r.y, r.r, r.n, r.s, 0.18, r.r * 0.7); c.fillStyle = '#5E4C46'; c.fill(); c.strokeStyle = OL; c.lineWidth = 1.5; c.stroke(); c.fillStyle = '#7A665C'; poly(c, [r.x - r.r * 0.6, r.y - r.r * 0.2, r.x, r.y - r.r * 0.65, r.x + r.r * 0.2, r.y - r.r * 0.1]); c.fill(); });
    // campfires
    world.fires.forEach(function (fi) { if (fi.x < x0 - 40 || fi.x > x1 + 40) return; drawFire(c, fi, tn); });
    // graves, hidden soldiers, covers, the rest
    fx.forEach(function (f) { if (f.grave) drawGrave(c, f.x, f.y); });
    ground.forEach(function (g) { if (g.alive && !g.left && g.hide) drawSoldier(c, CAT, g, tn, g === me, S); });
    world.covers.forEach(function (cv2) { if (cv2.x + cv2.w < x0 || cv2.x - cv2.w > x1) return; drawCover(c, cv2, tn); });
    ground.forEach(function (g) { if (g.alive && !g.left && !g.hide) drawSoldier(c, CAT, g, tn, g === me, S); });
    // cover hint ring under me
    if (me && me.team === 'ground' && me.alive && !me.hide && phase() === 'fight') { var cvn = coverAt(me.x); if (cvn) { c.strokeStyle = 'rgba(63,196,168,.9)'; c.lineWidth = 3; c.setLineDash([6, 5]); poly(c, [cvn.x - cvn.w / 2 - 6, cvn.base + 4, cvn.x - cvn.w / 2 + 4, cvn.top - 6, cvn.x + cvn.w / 2 - 4, cvn.top - 6, cvn.x + cvn.w / 2 + 6, cvn.base + 4]); c.stroke(); c.setLineDash([]); } }
    // chopper
    if (H.alive || H.fall) { drawHeli(c, H, tn, crew(), CAT);
      if (H.alive && H.shieldT > 0) { c.save(); c.globalAlpha = 0.35 + 0.25 * Math.sin(tn * 12); var sr = 150 * HS; poly(c, [H.rx - sr, H.ry - 10, H.rx - sr * 0.55, H.ry - 95, H.rx + sr * 0.55, H.ry - 95, H.rx + sr, H.ry - 10, H.rx + sr * 0.55, H.ry + 70, H.rx - sr * 0.55, H.ry + 70]); c.fillStyle = 'rgba(156,240,220,.25)'; c.fill(); c.strokeStyle = '#9CF0DC'; c.lineWidth = 4; c.stroke(); c.restore(); } var cr = crew(); if (cr[0]) { c.save(); c.font = '900 9px system-ui,sans-serif'; c.textAlign = 'center'; var lx = H.rx + H.dir * 80, ly = H.ry - 58; rrect(c, lx - 18, ly - 9, 36, 12, 3); c.fillStyle = OL; c.fill(); c.fillStyle = '#FFC531'; c.fillText(S.pilot, lx, ly + 0.5); c.restore(); }
      if (H.alive) { var names = cr.map(function (w) { return w === me ? S.you : w.name; }).filter(Boolean).join(' · '); nameTag(c, H.rx, H.ry - 96, names.length > 34 ? names.slice(0, 33) + '…' : names, cr.indexOf(me) >= 0, H.hp / H.max, AIRC); } }
    // shots
    shots.forEach(function (s) {
      if (s.t === 0) { var L = 0.022; c.strokeStyle = s.team === 'air' ? '#FFB347' : '#FFF0A0'; c.lineWidth = 3; c.lineCap = 'round'; c.beginPath(); c.moveTo(s.x - s.vx * L, s.y - s.vy * L); c.lineTo(s.x, s.y); c.stroke(); c.strokeStyle = '#fff'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(s.x - s.vx * L * 0.4, s.y - s.vy * L * 0.4); c.lineTo(s.x, s.y); c.stroke(); return; }
      var tr = s.trail; c.strokeStyle = 'rgba(240,240,255,.55)'; c.lineWidth = 6; c.lineCap = 'round'; c.beginPath(); for (var k = 0; k < tr.length; k += 2) { if (!k) c.moveTo(tr[k], tr[k + 1]); else c.lineTo(tr[k], tr[k + 1]); } c.stroke();
      c.save(); c.translate(s.x, s.y);
      if (s.t === 4) { c.rotate(Math.atan2(s.vy, s.vx)); fillP(c, [-12, -6, 6, -7, 14, 0, 6, 7, -12, 6], '#3A4052', OL, 1.8); fillP(c, [-12, -6, -20, -10, -20, 10, -12, 6], AIRC, OL, 1.4); }
      else if (s.team === 'air') { c.rotate(Math.atan2(s.vy, s.vx)); fillP(c, [-16, -4, 8, -4, 16, 0, 8, 4, -16, 4], '#E0E4EC', OL, 1.8); fillP(c, [-16, -4, -22, -9, -12, -4], AIRC, OL, 1.2); fillP(c, [-16, 4, -22, 9, -12, 4], AIRC, OL, 1.2); fillP(c, [-16, -3, -28 - Math.random() * 8, 0, -16, 3], '#FFC531'); }
      else { c.rotate(s.spin); fillP(c, [-6, -5, 2, -7, 7, -1, 5, 6, -3, 7, -7, 2], '#5E7A3A', OL, 1.8); fillP(c, [-6, -5, 2, -7, 0, -1], '#82A452'); }
      c.restore();
    });
    // effects
    fx.forEach(function (f) {
      var k = 1 - f.t / f.life;
      if (f.grave) return;
      if (f.smoke) { c.globalAlpha = k * (f.dark ? 0.75 : 0.5); jag(c, f.x, f.y, f.s * (1.6 - k * 0.6), 7, f.sd, 0.18); c.fillStyle = f.dark ? '#3A3640' : '#D8D8E0'; c.fill(); }
      else if (f.ember) { c.globalAlpha = k; c.fillStyle = k > 0.5 ? '#FFD36B' : '#FF7B45'; poly(c, [f.x, f.y - f.s, f.x + f.s * 0.6, f.y, f.x, f.y + f.s, f.x - f.s * 0.6, f.y]); c.fill(); }
      else if (f.shard) { c.globalAlpha = k; c.save(); c.translate(f.x, f.y); c.rotate(f.rot + f.t * 8); fillP(c, [-f.s, -f.s * 0.5, f.s, -f.s * 0.2, 0, f.s * 0.7], f.col); c.restore(); }
      else if (f.blast) {
        var e = 1 - k, r = f.r * (0.35 + e * 0.75); c.globalAlpha = Math.min(1, k * 1.6);
        c.beginPath(); for (var q = 0; q < 14; q++) { var a = q / 14 * Math.PI * 2 + f.sd, rq = r * (q % 2 ? 0.62 : 1) * (0.9 + 0.1 * Math.sin(f.sd + q * 3)); if (!q) c.moveTo(f.x + Math.cos(a) * rq, f.y + Math.sin(a) * rq); else c.lineTo(f.x + Math.cos(a) * rq, f.y + Math.sin(a) * rq); } c.closePath(); c.fillStyle = '#FF7B45'; c.fill();
        c.beginPath(); for (q = 0; q < 10; q++) { var a2 = q / 10 * Math.PI * 2 + f.sd * 2, r2 = r * 0.55 * (q % 2 ? 0.6 : 1); if (!q) c.moveTo(f.x + Math.cos(a2) * r2, f.y + Math.sin(a2) * r2); else c.lineTo(f.x + Math.cos(a2) * r2, f.y + Math.sin(a2) * r2); } c.closePath(); c.fillStyle = '#FFE680'; c.fill();
      }
      else if (f.ping) { c.globalAlpha = k; shieldPath(c, f.x, f.y, 1.4 + (1 - k)); c.strokeStyle = '#9CF0DC'; c.lineWidth = 2.5; c.stroke(); }
      else if (f.txt) {
        c.globalAlpha = Math.min(1, k * 2.5); c.save(); c.translate(f.x, f.y); c.rotate(f.rot || 0); var sz = f.small ? 15 : 22 + (1 - k) * 4;
        c.font = '900 ' + sz + 'px system-ui,sans-serif'; c.textAlign = 'center'; c.lineJoin = 'round'; c.lineWidth = f.small ? 4 : 6; c.strokeStyle = OL; c.strokeText(f.txt, 0, 0); c.fillStyle = f.col; c.fillText(f.txt, 0, 0); c.restore();
      }
      c.globalAlpha = 1;
    });
    // my aim line
    if (me && me.alive && phase() === 'fight' && !(me.team === 'ground' && me.hide) && nadeT.id !== null && nadeT.moved) {
      var on = gunOrigin(me); c.strokeStyle = 'rgba(255,197,49,.85)'; c.lineWidth = 3; c.setLineDash([9, 7]); c.beginPath(); c.moveTo(on.x, on.y); c.lineTo(on.x + Math.cos(nadeT.a) * 260, on.y + Math.sin(nadeT.a) * 260); c.stroke(); c.setLineDash([]);
    }
    if (me && me.alive && phase() === 'fight' && !(me.team === 'ground' && me.hide) && (!touch || fireT.moved)) {
      var og = gunOrigin(me); c.strokeStyle = 'rgba(255,249,236,.5)'; c.lineWidth = 2; c.setLineDash([5, 7]); c.beginPath(); c.moveTo(og.x, og.y); c.lineTo(og.x + Math.cos(me.a) * 160, og.y + Math.sin(me.a) * 160); c.stroke(); c.setLineDash([]);
    }
    c.restore();
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    // where is the chopper (off screen)
    if (me && me.team === 'ground' && H.alive) { var sx = (H.rx - camX) * scale; if (sx < 0 || sx > cw) { var ex = sx < 0 ? 18 : cw - 18, ey = clamp((H.ry - vTop) * scale, 150, ch - 200), dd = sx < 0 ? -1 : 1; c.fillStyle = AIRC; c.strokeStyle = OL; c.lineWidth = 2.5; poly(c, [ex + dd * 10, ey, ex - dd * 8, ey - 11, ex - dd * 4, ey, ex - dd * 8, ey + 11]); c.fill(); c.stroke(); } }
  }
  function layer(c, p, fn) { c.save(); c.setTransform(dpr * scale, 0, 0, dpr * scale, -camX * p * scale * dpr, -vTop * scale * dpr); fn(); c.restore(); }
  function drawFire(c, fi, tn) {
    var x = fi.x, y = fi.y;
    fillP(c, [x - 16, y - 2, x + 14, y - 9, x + 16, y - 4, x - 14, y + 3], '#4A2E1E', OL, 1.5); fillP(c, [x - 14, y - 9, x + 16, y - 1, x + 14, y + 3, x - 16, y - 4], '#5C3A24', OL, 1.5);
    var f1 = Math.sin(tn * 9 + fi.s) * 4, f2 = Math.sin(tn * 13 + fi.s * 2) * 3;
    fillP(c, [x - 12, y - 4, x - 4 + f2, y - 30 + f1, x + 2, y - 14, x + 7 + f1, y - 36 - f2, x + 12, y - 4], '#FF6A2B');
    fillP(c, [x - 7, y - 4, x - 1 + f1 * 0.5, y - 20 - f2, x + 5, y - 10, x + 8, y - 4], '#FFC531');
  }
  function drawGrave(c, x, y) { fillP(c, [x - 3, y, x - 3, y - 26, x + 3, y - 26, x + 3, y], '#7A6A5A', OL, 1.5); fillP(c, [x - 11, y - 20, x + 11, y - 20, x + 11, y - 14, x - 11, y - 14], '#7A6A5A', OL, 1.5); }
  function drawCover(c, v, tn) {
    var x = v.x, b = v.base, w = v.w, h = v.h, l = x - w / 2, r = x + w / 2, t = b - h - 6;
    // dirt bank: from the ground on each side up to the cover's flat footing, so it sits on the floor (not in it, not above it)
    var bank = [l - 14, gy(l - 14), l - 2, b, r + 2, b, r + 14, gy(r + 14)], st = world.step;
    for (var gi = Math.floor((r + 14) / st); gi * st > l - 14; gi--) bank.push(gi * st, world.pts[gi]);
    fillP(c, bank, '#6B5650'); c.strokeStyle = '#8A6E5C'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(l - 14, gy(l - 14)); c.lineTo(l - 2, b); c.lineTo(r + 2, b); c.lineTo(r + 14, gy(r + 14)); c.stroke();
    if (v.kind === 'sand') {
      for (var row = 0; row < 3; row++) { var n = 4 - row, bw = w / 4 - 2, yy = b - (row + 1) * 14, xs = x - n * (bw + 2) / 2;
        for (var i = 0; i < n; i++) { var bx = xs + i * (bw + 2); fillP(c, [bx + 3, yy, bx + bw - 3, yy - 1, bx + bw, yy + 7, bx + bw - 3, yy + 14, bx + 3, yy + 14, bx, yy + 7], (i + row) % 2 ? '#C9A66B' : '#BB9659', OL, 1.8); fillP(c, [bx + 3, yy, bx + bw - 3, yy - 1, bx + bw - 6, yy + 5, bx + 5, yy + 5], '#DDBE85'); } }
    } else if (v.kind === 'rock') {
      fillP(c, [l, b, l + 6, t + 30, l + 30, t + 4, x + 10, t - 4, r - 20, t + 10, r, t + 40, r + 4, b], '#5E5560', OL, 2.4);
      fillP(c, [l + 6, t + 30, l + 30, t + 4, x + 10, t - 4, x - 10, t + 22], '#7A7080'); fillP(c, [x + 10, t - 4, r - 20, t + 10, r, t + 40, x + 20, t + 26], '#4A4250');
      fillP(c, [x - 30, b, x - 26, t + 40, x - 6, t + 30, x + 18, t + 38, x + 28, b], '#140F14', OL, 2);
    } else if (v.kind === 'truck') {
      fillP(c, [l + 4, b - 14, l + 4, t + 30, x - 4, t + 30, x - 4, b - 14], '#7A5A48', OL, 2.2);
      fillP(c, [x - 4, b - 14, x - 4, t + 6, x + 34, t + 6, r - 6, t + 32, r, t + 34, r, b - 14], '#8C6450', OL, 2.2);
      fillP(c, [x + 4, t + 12, x + 30, t + 12, r - 14, t + 30, x + 4, t + 30], '#203040', OL, 1.6); fillP(c, [x + 8, t + 14, x + 18, t + 14, x + 8, t + 26], '#3A5268');
      fillP(c, [l + 4, t + 30, x - 4, t + 30, x - 8, t + 36, l + 8, t + 36], '#5E4436');
      [l + 28, r - 26].forEach(function (wx) { jag(c, wx, b - 15, 15, 8, 0.4, 0.02); c.fillStyle = '#1E1E26'; c.fill(); c.strokeStyle = OL; c.lineWidth = 2; c.stroke(); jag(c, wx, b - 15, 6, 6, 0.2, 0.02); c.fillStyle = '#6A6A78'; c.fill(); });
      fillP(c, [l + 20, t + 40, l + 30, t + 34, l + 36, t + 44, l + 24, t + 48], '#4A2E20');
      if (Math.sin(tn * 3 + v.s) > 0.3 && Math.random() < 0.1) fx.push({ smoke: 1, x: x + 20, y: t + 4, vx: 6, vy: -25, t: 0, life: 1.4, s: 6, sd: Math.random() * 9, dark: 1 });
    } else if (v.kind === 'wall') {
      fillP(c, [l, b, l, t + 18, l + 16, t + 6, l + 30, t + 20, x + 4, t, x + 20, t + 26, r - 10, t + 14, r, t + 34, r, b], '#7A5048', OL, 2.4);
      c.strokeStyle = 'rgba(20,24,38,.45)'; c.lineWidth = 1.6; c.beginPath(); for (var yy2 = b - 14; yy2 > t + 30; yy2 -= 14) { c.moveTo(l + 2, yy2); c.lineTo(r - 2, yy2); for (var xx = l + ((b - yy2) / 14 % 2 ? 12 : 24); xx < r - 4; xx += 24) { c.moveTo(xx, yy2); c.lineTo(xx, yy2 + 14); } } c.stroke();
      fillP(c, [l, t + 18, l + 16, t + 6, l + 30, t + 20, l + 14, t + 30], '#96665C');
      fillP(c, [r + 4, b, r + 8, b - 12, r + 20, b - 8, r + 18, b], '#7A5048', OL, 1.6);
    } else if (heliArt()) {   // crates: two wooden/ammo crates with one on top, and a barrel beside them
      var cn = ['crateWood', 'crateAmmo', 'crateArmor', 'crateRepair'], k0 = Math.floor(v.s) % 4;
      [[l + 2, b, w * 0.55, h * 0.55, cn[k0]], [l + w * 0.4, b, w * 0.58, h * 0.5, 'crateWood'], [l + w * 0.18, b - h * 0.52, w * 0.5, h * 0.48, cn[(k0 + 1) % 4]]].forEach(function (q) { hspr(c, q[4], q[0], q[1] - q[3], q[2], q[3]); });
    } else {
      [[l + 2, b, w * 0.55, h * 0.55], [l + w * 0.4, b, w * 0.58, h * 0.5], [l + w * 0.18, b - h * 0.52, w * 0.5, h * 0.48]].forEach(function (q) {
        var bx = q[0], by = q[1], bw = q[2], bh = q[3]; fillP(c, [bx, by, bx, by - bh, bx + bw, by - bh, bx + bw, by], '#9C6E3C', OL, 2.2);
        c.strokeStyle = '#6E4A24'; c.lineWidth = 3; c.beginPath(); c.moveTo(bx + 4, by - 4); c.lineTo(bx + bw - 4, by - bh + 4); c.moveTo(bx + bw - 4, by - 4); c.lineTo(bx + 4, by - bh + 4); c.stroke();
        c.strokeStyle = OL; c.lineWidth = 2; c.strokeRect(bx + 3, by - bh + 3, bw - 6, bh - 6);
      });
    }
  }

  // -- HUD --
  var rosterKey = '';
  function renderRoster() {
    function row(w, showHp) { var k = w.alive && !w.left ? clamp(w.hp / SOL.hp, 0, 1) : 0; return '<div class="hc-row' + (w === me ? ' me' : '') + (!w.alive || w.left ? ' dead' : '') + '"><span class="n" dir="auto">' + esc(w === me ? S.you : w.name) + '</span>' + (w.hide ? ICON.shieldS : !w.alive || w.left ? ICON.skull : '') + (showHp ? '<i><b class="' + (k < 0.35 ? 'low' : '') + '" style="width:' + Math.round(36 * k) + 'px"></b></i>' : '') + '</div>'; }
    var hk = clamp(H.hp / H.max, 0, 1), ow = owner();
    var h = '<div class="hc-tm a"><h4><span>' + esc(S.alpha) + '</span></h4>' + ground.map(function (w) { return row(w, true); }).join('') + '</div>' +
      '<div class="hc-tm o"><h4><span>' + esc(S.omega) + '</span>' + Math.round(H.hp) + '</h4><div class="hc-hbar"><b class="' + (hk < 0.3 ? 'low' : '') + '" style="width:calc(' + (hk * 100).toFixed(1) + '% - 3px)"></b></div>' +
      air.map(function (w) { var r2 = row(w, false); return w === ow ? r2.replace('</span>', '</span><small style="font-size:8px;opacity:.6">' + esc(S.pilot) + '</small>') : r2; }).join('') + '</div>';
    if (h !== rosterKey) { rosterKey = h; elRoster.innerHTML = h; }
  }
  function hud() {
    var nw = now(), left = endInfo ? 0 : Math.max(0, Math.min(FIGHT_S * 1000, endAt - Math.max(nw, fightAt))), s = Math.ceil(left / 1000), tt = Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2);
    if (elTimer.textContent !== tt) elTimer.textContent = tt; elTimer.classList.toggle('low', s <= 15 && !endInfo);
    renderRoster();
    if (me) {
      var mpw = me.team === 'air' ? powerOf(me) : ''; bFire.querySelector('.cd').style.height = mpw ? Math.round(clamp(me.cdGun / PCD[mpw], 0, 1) * 100) + '%' : '0%';
      bNade.querySelector('.cd').style.height = Math.round(clamp(me.cdNade / (me.team === 'air' ? ROCKET.cd : NADE.cd), 0, 1) * 100) + '%';
      if (me.team === 'ground') { bCover.classList.toggle('on', me.hide); bCover.querySelector('i b').style.width = 'calc(' + (me.meter / COVER.max * 100).toFixed(0) + '% - 2px)'; bCover.style.opacity = me.hide || coverAt(me.x) ? 1 : 0.55; }
    }
    radar();
  }
  function radar() {
    var c = rctx, w = RW, h = RH; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    poly(c, [8, 1, w - 8, 1, w - 1, 10, w - 1, h - 10, w - 8, h - 1, 8, h - 1, 1, h - 10, 1, 10]); c.fillStyle = 'rgba(16,22,48,.82)'; c.fill(); c.strokeStyle = '#FFF9EC'; c.lineWidth = 2; c.stroke();
    var kx = (w - 10) / WW, ky = (h - 12) / (GY + 40 - TOPY), X = function (x) { return 5 + x * kx; }, Y = function (y) { return 5 + (y - TOPY) * ky; };
    c.fillStyle = 'rgba(255,249,236,.12)'; c.fillRect(X(camX), 3, viewW * kx, h - 6);
    c.strokeStyle = '#8A6E5C'; c.lineWidth = 1.5; c.beginPath(); world.pts.forEach(function (p, i) { var x = X(i * world.step), y = Y(p); if (!i) c.moveTo(x, y); else c.lineTo(x, y); }); c.stroke();
    c.fillStyle = '#9C8A70'; world.covers.forEach(function (v) { c.fillRect(X(v.x) - 2, Y(v.top) , 4, Math.max(2, (v.base - v.top) * ky)); });
    ground.forEach(function (g) { if (!g.alive || g.left) return; c.fillStyle = g.hide ? '#9CF0DC' : GRC; var x = X(g.rx), y = Y(g.ry) - 2; poly(c, [x, y - 3, x + 3, y, x, y + 3, x - 3, y]); c.fill(); if (g === me) { c.strokeStyle = '#fff'; c.lineWidth = 1.2; c.stroke(); } });
    if (H.alive) { var hx = X(H.rx), hy = Y(H.ry); c.fillStyle = AIRC; poly(c, [hx - 6, hy - 2, hx + 6, hy - 3, hx + 7, hy + 2, hx - 5, hy + 3]); c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 1; c.stroke(); }
  }

  resize(); enterRound(0); hud();
  raf = requestAnimationFrame(frame);

  return {
    stop: function () {
      if (stopped) return; stopped = true; cancelAnimationFrame(raf); releaseLand();
      if (net && me && !sessionOver) net.leave();
      window.removeEventListener('resize', resize); window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', releaseAll); document.removeEventListener('visibilitychange', visRel);
      window.removeEventListener('pointermove', pm); window.removeEventListener('pointerup', pu); window.removeEventListener('pointercancel', pu);
      if (rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    },
    state: function () { return { round: curN, phase: phase(), over: sessionOver, end: endInfo, result: endRes, heli: { x: Math.round(H.rx), y: Math.round(H.ry), hp: Math.round(H.hp), max: H.max, alive: H.alive }, role: role, players: list.map(function (w) { return { uid: w.uid, team: w.team, x: Math.round(w.rx), y: Math.round(w.ry), hp: Math.round(w.hp), alive: w.alive, hide: w.hide, kills: w.kills }; }) }; },
    ended: function () { return sessionOver; }
  };
}

var HeliGame = { start: start, teamsOf: teamsOf, genWorld: genWorld };
root.HeliGame = HeliGame; root.HeliNet = HeliNet;
if (typeof module !== 'undefined' && module.exports) module.exports = { HeliGame: HeliGame, HeliNet: HeliNet };
})(typeof window !== 'undefined' ? window : globalThis);
