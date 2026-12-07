/* Side Quest — Dig (working title). Top-down digging race for 2–8 players.
 *
 * STAGE 1: single-device prototype. The other drills are local practice bots; nothing is sent over the network.
 * The module is self-contained so the room integration (stage 2) only has to mount it and feed it remote players:
 *   var game = DigGame.start({ mount: element, seed: 123, name: 'Me', bots: 3, strings: {...}, onEnd: fn });
 *   game.stop();
 * Everything that must match on every phone (terrain, diamonds, power-ups, the cave-in) is derived from `seed` and
 * the match clock alone, so it never needs to be synchronised.
 *
 * ONLINE MODE (stage 2): DigGame.start({ mode:'online', net, me:{uid,idx,name}, players:[{uid,idx,name,color?}], seed, n, clock, t0, ... }).
 * No bots; the other drills are the remote players, shown from the poses they send. All traffic goes through an abstract `net` adapter, documented
 * in full above the 'ONLINE MODE' section further down. Offline mode (bots) is unchanged.
 */
(function () {
'use strict';

// ── tuning: everything that must match on every phone lives in dig-core.js (window.DigCore); this file only adds layout, look, input, bots and the match loop ──
var C = window.DigCore;
var CELL = C.CELL, COLS = C.COLS, ROWS = C.ROWS, REF_COLS = C.REF_COLS, W = C.W, H = C.H, EMPTY = C.EMPTY, DIRT = C.DIRT, STONE = C.STONE, ROCK = C.ROCK;
var R_BODY = C.R_BODY, R_DIG = C.R_DIG, R_PICK = C.R_PICK, SPEED = C.SPEED, UP_EASE = C.UP_EASE, LOOK = C.LOOK, BIOME_ROW = C.BIOME_ROW, BIOME_HALF = C.BIOME_HALF, PACK_MULT = C.PACK_MULT;
var BOOST_MULT = C.BOOST_MULT, BOOST_SEC = C.BOOST_SEC, SHIELD_SEC = C.SHIELD_SEC, MAGNET_R = C.MAGNET_R, MAGNET_SEC = C.MAGNET_SEC, MAGNET_GAP = C.MAGNET_GAP, MAGNET_RUSH_CAP = C.MAGNET_RUSH_CAP, PULL_SEC = C.PULL_SEC;
var EVENTS = C.EVENTS, RUSH_LEAD = C.RUSH_LEAD, RUSH_TITLE = C.RUSH_TITLE, RUSH_LIVE = C.RUSH_LIVE, RUSH_R = C.RUSH_R, RUSH_CR = C.RUSH_CR, SURGE_BASE = C.SURGE_BASE, JACKPOT_VALUE = C.JACKPOT_VALUE, JACKPOT_PICK = C.JACKPOT_PICK;
var BOMB_R = C.BOMB_R, BOMB_STUN_R = C.BOMB_STUN_R, BOMB_HOP = C.BOMB_HOP, STUN_SEC = C.STUN_SEC, PUSH_BAND = C.PUSH_BAND, STRIP_BAND = C.STRIP_BAND, PUSH_GAIN = C.PUSH_GAIN, POP_SEC = C.POP_SEC, WAVE_EVERY = C.WAVE_EVERY;
var LEAD_MS = C.LEAD_MS || 6000;   // server ms between the match start (cfg t0) and match clock 0: the load time plus the visible 3-2-1
var MATCH_SEC = C.MATCH_SEC, COUNTDOWN_SEC = C.COUNTDOWN_SEC, STEP = C.STEP, SPAWN_Y = C.SPAWN_Y, POWERS = C.POWERS, ZONE_H = C.ZONE_H;
var ceilSpeed = C.ceilSpeed, ceilY = C.ceilY, floorY = C.floorY, clamp = C.clamp, hyp = C.hyp, rng32 = C.rng32, bombThrow = C.bombThrow;
var genWorld = C.genWorld, genWave = C.genWave, goldRush = C.goldRush, powerSurge = C.powerSurge, jackpot = C.jackpot, makeEvent = C.makeEvent;
var COLORS = ['#3EEDCD', '#FF8A5B', '#FFD166', '#6FC3FF', '#C792EA', '#FF6B8B', '#9BE564', '#F4F1EA'];
var BOT_NAMES = ['Ziv', 'Noa', 'Tal', 'Gil', 'Mor', 'Adi', 'Roy'];
var EV_TITLE = { gold: 'goldRush', surge: 'powerSurge', jackpot: 'jackpot' };
var POWER_COLOR = { boost: '#FFC857', shield: '#6FC3FF', bomb: '#FF6B5E', magnet: '#E56BD9' };
var STRINGS = {
  go: 'Dig!', results: 'Results', again: 'Play again', caveIn: 'Cave-in! Dig down', you: 'You', keyHint: 'Space',
  biome2: 'Stone depths', biome3: 'The deep', goldRush: 'Gold Rush!', powerSurge: 'Power Surge!', jackpot: 'Jackpot!', finalSeconds: 'Final 20 seconds', youAlone: "You're alone", youAloneExit: "You're alone — exit and win!",
  leaveQ: 'Leave match?', leave: 'Leave', stay: 'Stay', exitLabel: 'Leave match', left: 'left',
  waiting: 'Waiting for results', checking: 'checking', youWon: 'You won!', youWonTie: 'You won! Tied for first', winner: 'Winner',
  watching: 'Watching', hintTouch: 'Drag to steer. Tap the button to use a power-up.', hintKeys: 'Hold the mouse button to dig toward the cursor, or use arrows / WASD. Right-click or Space uses a power-up.'
};

var PAD_TOP = 64, PAD_BOTTOM = 190;                                         // CSS px kept clear for the HUD above and the phone's controls below (landscape = desktop: bottom pad 40)

// The look of an event on the whole scene, as a pure function of the match clock: nothing here is stored, so every phone agrees and it can never
// start early or linger. T0 = the event's time, kind-independent (the palette is chosen at draw time). Lead-in: a gold wash and a vignette ramp up over the
// title and the 3-2-1, pulsing once a second on the beats (stronger on 1), each beat a brief flash. At T0: one strong flash and a shock ring. Then, for
// FX_LIVE s, light streaks and a rim light that fade out with the event.
var FX_LIVE = 10;   // default live window; an event passes its own
function sstep(k) { k = clamp(k, 0, 1); return k * k * (3 - 2 * k); }
function fxTimeline(T0, t, live) {
  var FL = live || FX_LIVE, o = { active: false, tint: 0, vig: 0, pulse: 0, flash: 0, ring: -1, rays: 0, rim: 0 }, u = t - (T0 - RUSH_LEAD), v = t - T0, n, b, k;
  if (u < 0 || v >= FL) return o;
  o.active = true;
  if (v < 0) {
    k = sstep(u / RUSH_LEAD); o.tint = 0.15 + 0.1 * k; o.vig = 0.7 * sstep(u / 2.5);
    for (n = 3; n >= 1; n--) {
      b = t - (T0 - n); if (b < 0) continue;
      if (b < 0.6) o.pulse = Math.max(o.pulse, (n === 1 ? 1 : 0.6) * (1 - b / 0.6) * (1 - b / 0.6));
      if (b < 0.12) o.flash = Math.max(o.flash, (n === 1 ? 0.35 : 0.25) * (1 - b / 0.12) * (1 - b / 0.12));
    }
    o.tint += 0.1 * o.pulse;
  } else {
    k = 1 - v / FL; o.tint = 0.14 * k + 0.06 * Math.max(0, 1 - v / 0.6); o.vig = 0.7 * Math.max(0, 1 - v / 1.5);
    if (v < 0.25) o.flash = 0.5 * (1 - v / 0.25) * (1 - v / 0.25);
    if (v < 0.9) o.ring = v / 0.9;
    o.rays = clamp((v - 0.3) / 1, 0, 1) * clamp((FL - v) / 2, 0, 1);
    o.rim = o.rays * (0.85 + 0.15 * Math.sin(v * 4.5));
  }
  return o;
}
// Per-kind palette: wash / flash / shock ring / rim light / streaks (r,g,b), `vig` the vignette's colour, `col` the colour of the preview marker and the chevron.
var FX_PAL = {
  gold: { wash: '255,196,80', flash: '255,238,176', ring: '255,214,110', rim: '255,190,60', ray: '255,228,150', vig: '0,0,0', col: '#FFD166' },
  surge: { wash: '229,107,217', flash: '246,206,242', ring: '229,107,217', rim: '190,80,235', ray: '240,170,235', vig: '20,8,52', col: '#E56BD9' },
  jackpot: { wash: '255,168,48', flash: '255,250,228', ring: '255,238,176', rim: '255,160,32', ray: '255,244,205', vig: '34,14,0', col: '#FFF0B8' }
};
// The ground marker that previews an event, a pure function of the clock: present from the title (T - RUSH_LEAD) up to T, fading in over 0.6 s and pulsing once a second
// on the beats of the 3-2-1 (T-3, T-2, T-1). `pulse` is 1 right on a beat and falls to 0 within half a second.
function previewTimeline(T0, t) {
  var u = t - (T0 - RUSH_LEAD), s;
  if (u < 0 || t >= T0) return { on: false, fade: 0, pulse: 0 };
  s = ((t - T0) % 1 + 1) % 1;
  return { on: true, fade: clamp(u / 0.6, 0, 1), pulse: Math.pow(Math.max(0, 1 - s / 0.5), 2) };
}

// ── styles + HUD markup (built once per start; layout is physical, so it is pinned to LTR) ───────────────────
// Art direction: the ground and the drills are the picture. The HUD sits on the cave-in rubble above the play band, so it needs no
// panels at all: plain type, one accent (teal), one warning colour (ember, only for the cave-in).
var CSS = '.dig-root{position:absolute;inset:0;overflow:hidden;background:linear-gradient(180deg,#1B110B 0%,#2A1A10 100%);direction:ltr;touch-action:none;user-select:none;-webkit-user-select:none;font-family:var(--font,system-ui,-apple-system,"Segoe UI",sans-serif);color:#EFECE7}' +
  '.dig-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}' +
  '.dig-top{position:absolute;top:calc(12px + env(safe-area-inset-top,0px));left:calc(14px + env(safe-area-inset-left,0px));right:calc(12px + env(safe-area-inset-right,0px));display:flex;align-items:flex-start;justify-content:space-between;pointer-events:none;text-shadow:0 1px 2px rgba(0,0,0,.7)}' +
  '.dig-left{display:flex;flex-direction:column;align-items:flex-start;gap:4px}' +
  '.dig-exit{pointer-events:auto;width:34px;height:34px;margin:0 0 0 -8px;padding:0;border:0;background:none;color:rgba(239,236,231,.5);display:flex;align-items:center;justify-content:center;cursor:pointer;-webkit-tap-highlight-color:transparent}.dig-exit svg{width:18px;height:18px}.dig-exit:hover{color:rgba(239,236,231,.9)}' +
  '.dig-me{display:flex;align-items:center;gap:7px;font-size:22px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:.01em}.dig-me svg{width:17px;height:17px}' +
  '.dig-timer{position:absolute;left:50%;transform:translateX(-50%);top:2px;font-size:17px;font-weight:600;letter-spacing:.08em;font-variant-numeric:tabular-nums;opacity:.9}' +
  '.dig-timer.late{color:#F26A3B;opacity:1}' +
  '.dig-board{list-style:none;margin:0;padding:8px 6px 8px 34px;margin:-8px -6px 0 0;min-width:92px;font-size:12px;line-height:1.6;font-weight:600;background:radial-gradient(ellipse at 100% 50%,rgba(10,7,6,.72) 30%,rgba(10,7,6,0) 75%)}' +
  '.dig-board.dense{line-height:1.38}.dig-board li.gap{margin-top:3px}' +
  '.dig-board li{display:flex;align-items:center;gap:7px;opacity:.72}.dig-board li.me{opacity:1;font-weight:800}.dig-board li.left{opacity:.3}' +
  '.dig-board i{width:3px;height:11px;border-radius:1px;flex:none}.dig-board span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:74px}.dig-board b{font-weight:inherit;font-variant-numeric:tabular-nums}' +
  '.dig-stick{position:absolute;width:112px;height:112px;margin:-56px 0 0 -56px;pointer-events:none;opacity:1;transition:opacity .15s}' +
  '.dig-stick.on{opacity:1}.dig-knob{position:absolute;left:50%;top:50%;width:56px;height:56px;margin:-28px 0 0 -28px;border-radius:50%;background:rgba(239,236,231,.38) url(\"data:image/svg+xml;utf8,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27white%27 stroke-width=%272%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E%3Cpath d=%27M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3%27/%3E%3C/svg%3E\") center/26px 26px no-repeat;border:2.5px solid #EFECE7;box-shadow:0 0 0 1.5px rgba(8,6,5,.55),0 2px 8px rgba(0,0,0,.4)}' +
  '.dig-power{position:absolute;right:calc(22px + env(safe-area-inset-right,0px));bottom:calc(34px + env(safe-area-inset-bottom,0px));width:80px;height:80px;border-radius:50%;border:0;background:radial-gradient(circle at 50% 28%,#2d2824,#14100e 72%);color:rgba(239,236,231,.22);display:flex;align-items:center;justify-content:center;padding:0;font:inherit;-webkit-tap-highlight-color:transparent;cursor:pointer;' +
    'box-shadow:inset 0 2px 0 rgba(255,255,255,.09),inset 0 -4px 8px rgba(0,0,0,.55),0 0 0 2px #090706,0 0 0 3.5px rgba(239,236,231,.16),0 8px 16px rgba(0,0,0,.5);transition:transform .08s,box-shadow .15s}' +
  '.dig-power::before{content:"";position:absolute;inset:0;border-radius:50%;background:currentColor;opacity:0;transition:opacity .15s}' +
  '.dig-power span{position:relative;display:flex}.dig-power svg{width:38px;height:38px}' +
  '.dig-power.full{box-shadow:inset 0 2px 0 rgba(255,255,255,.14),inset 0 -4px 8px rgba(0,0,0,.45),0 0 0 2px #090706,0 0 0 4px currentColor,0 8px 16px rgba(0,0,0,.5)}.dig-power.full::before{opacity:.17}' +
  '.dig-power:active{transform:translateY(2px) scale(.96)}' +
  '.dig-power kbd{position:absolute;bottom:-26px;left:50%;transform:translateX(-50%);font-family:inherit;font-weight:600;font-size:11px;line-height:1;letter-spacing:.08em;color:rgba(239,236,231,.5);display:none}' +
  '.dig-banner{position:absolute;left:0;right:0;top:30%;text-align:center;font-size:60px;font-weight:800;letter-spacing:.02em;pointer-events:none;opacity:0;transition:opacity .2s;text-shadow:0 3px 14px rgba(0,0,0,.65)}' +
  '.dig-banner.show{opacity:1}.dig-banner.small{font-size:15px;font-weight:800;letter-spacing:.03em;top:calc(46px + env(safe-area-inset-top,0px));color:#F26A3B;text-shadow:0 1px 3px rgba(0,0,0,.8)}' +
  '.dig-ann{position:absolute;left:0;right:0;top:max(calc(12% + env(safe-area-inset-top,0px)),var(--annmin,0px));padding:0 12px;text-align:center;pointer-events:none;font-size:clamp(46px,15vw,84px);font-weight:800;line-height:1.05;letter-spacing:.01em;color:#7CF0DC;opacity:0;transform:scale(.82);transition:opacity .25s ease,transform .45s cubic-bezier(.2,.8,.2,1);text-shadow:0 3px 14px rgba(0,0,0,.65)}' +
  '.dig-ann.show{opacity:1;transform:none}.dig-ann.warn{color:#F26A3B}.dig-ann.sub{font-size:clamp(28px,8.5vw,44px);color:#EFECE7}' +
  '.dig-alone{pointer-events:auto;display:none;max-width:176px;margin-top:4px;padding:8px 12px;border:1px solid rgba(239,236,231,.35);border-radius:12px;background:rgba(10,8,7,.72);color:#EFECE7;font:inherit;font-weight:700;font-size:13px;line-height:1.25;text-align:start;cursor:pointer;-webkit-tap-highlight-color:transparent;text-shadow:none}.dig-alone.show{display:block}' +
  '.dig-leave{position:absolute;inset:0;z-index:5;display:none;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:rgba(8,6,5,.62)}.dig-leave.show{display:flex}.dig-leave p{margin:0;font-size:22px;font-weight:800}.dig-leave div{display:flex;gap:12px}' +
  '.dig-leave button{padding:12px 26px;border-radius:10px;border:0;font-family:inherit;font-weight:800;font-size:16px;line-height:1;cursor:pointer}.dig-leave .stay{background:#3EEDCD;color:#04211C}.dig-leave .out{background:transparent;color:#EFECE7;border:1.5px solid rgba(239,236,231,.4)}' +
  '.dig-hint span{display:inline-block}.dig-hint{position:absolute;left:16px;right:16px;bottom:calc(200px + env(safe-area-inset-bottom,0px));text-align:center;font-size:13px;font-weight:600;color:rgba(239,236,231,.78);text-shadow:0 1px 3px rgba(0,0,0,.9);pointer-events:none;transition:opacity .4s}' +
  '.dig-end{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:rgba(8,6,5,.9);padding:24px}' +
  '.dig-end.show{display:flex}.dig-end h2{margin:0 0 4px;font-size:24px;font-weight:800;letter-spacing:.02em}' +
  '.dig-end ol{list-style:none;margin:0;padding:0;width:min(300px,100%);font-size:16px;font-weight:600}' +
  '.dig-end li{display:flex;align-items:center;gap:12px;padding:9px 4px;border-bottom:1px solid rgba(239,236,231,.08)}.dig-end li.me{font-weight:800}.dig-end li.left{opacity:.45}.dig-end li u{text-decoration:none;font-size:12px;letter-spacing:.06em;opacity:.8}' +
  '.dig-end li em{width:18px;font-style:normal;opacity:.5;font-variant-numeric:tabular-nums}.dig-end li i{width:4px;height:16px;border-radius:1px}.dig-end li span{flex:1}.dig-end li b{font-weight:inherit;font-variant-numeric:tabular-nums}' +
  '.dig-end button{margin-top:8px;padding:13px 30px;border:0;border-radius:10px;background:#3EEDCD;color:#04211C;font-family:inherit;font-weight:800;font-size:16px;line-height:1;letter-spacing:.02em;cursor:pointer}.dig-end button:active{transform:translateY(1px)}' +
  '.dig-chk{font-size:11px;font-weight:600;letter-spacing:.04em;opacity:.65;align-self:center}.dig-chk:empty{display:none}' +
  '.dig-end.online button{display:none}.dig-end.wait ol{opacity:.6}.dig-end li.win{font-weight:800}.dig-end li.win u{color:#3EEDCD;opacity:1}.dig-end li.win em{color:#3EEDCD;opacity:1}' +
  '.dig-dev{position:absolute;left:8px;bottom:6px;font-size:10px;color:#F26A3B;pointer-events:none}' +
  '.dig-hint .dig-keys{display:none}' +
  '@media (hover:hover) and (pointer:fine){.dig-stick{display:none}.dig-power kbd{display:block}.dig-hint .dig-touch{display:none}.dig-hint .dig-keys{display:inline-block}.dig-hint{bottom:40px}}' +
  // desktop only: a bigger own score (2x) and a bigger, roomier leaderboard (1.4x); phones keep the sizes above
  '@media (hover:hover) and (pointer:fine) and (min-width:900px){.dig-me{font-size:44px;gap:12px}.dig-me svg{width:34px;height:34px}.dig-board{font-size:17px;line-height:1.9;min-width:130px;padding:10px 8px 10px 44px}.dig-board.dense{line-height:1.5}.dig-board li{gap:10px}.dig-board i{width:4px;height:16px}.dig-board span{max-width:110px}.dig-exit svg{width:24px;height:24px}}' +
  // watch mode: no controls, the score widget becomes a small "Watching · name" label
  '.dig-root.dig-watch .dig-exit,.dig-root.dig-watch .dig-alone,.dig-root.dig-watch .dig-stick,.dig-root.dig-watch .dig-power,.dig-root.dig-watch .dig-hint,.dig-root.dig-watch .dig-me svg,.dig-root.dig-watch .dig-me small{display:none}.dig-root.dig-watch .dig-me{font-size:14px;font-weight:700;opacity:.85;max-width:44vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}';
var GEM_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2 20 7v10l-8 5-8-5V7z" fill="#17998A"/><path d="M12 2 20 7 12 12 4 7z" fill="#7CF0DC"/><path d="M4 7 12 12v10L4 17z" fill="#46D7C0"/><path d="M20 7 12 12 12 22l8-5z" fill="#0E7E71"/><path d="M12 8 16 10.5 12 13 8 10.5z" fill="#C9FFF6"/></svg>';
var POWER_SVG = {
  none: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/></svg>',
  boost: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.5 2 5 13.5h5.5L9 22l9-12.5h-5.5z"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6z"/></svg>',
  bomb: '<svg viewBox="0 0 24 24"><circle cx="11" cy="14" r="7" fill="currentColor"/><path d="M15 8.5 18 5.5M18 5.5l2.5-.5M18 5.5 18.5 3" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>',
  magnet: '<svg viewBox="0 0 24 24"><path d="M5 3.5h4.6V12a2.4 2.4 0 0 0 4.8 0V3.5H19V12a7 7 0 0 1-14 0z" fill="currentColor"/><path d="M5 8h4.6M14.4 8H19" stroke="#14100e" stroke-width="1.6"/></svg>'
};
var EXIT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H5v16h5M9 12h11M16 8l4 4-4 4"/></svg>';

// ── pickup sprites: painted once into small canvases at 3x, then stamped per frame (cheap) ──
var SPR = 3, sprites = null;
function mkSprite(half, fn) {
  var cv = document.createElement('canvas'); cv.width = cv.height = half * 2 * SPR;
  var g = cv.getContext('2d'); g.setTransform(SPR, 0, 0, SPR, half * SPR, half * SPR); g.lineJoin = 'round'; fn(g);
  return { cv: cv, half: half };
}
function rrect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function poly(g, pts) { g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (var i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]); g.closePath(); }
function softShadow(g, rx, ry) { g.fillStyle = 'rgba(0,0,0,.34)'; g.beginPath(); g.ellipse(1.2, 2.4, rx, ry, 0, 0, 6.2832); g.fill(); }
// a cut gem seen from above: six faces around a table, lit from the top left
function paintGem(g, s) {
  var o = [[0, -s], [0.82 * s, -0.5 * s], [0.82 * s, 0.5 * s], [0, s], [-0.82 * s, 0.5 * s], [-0.82 * s, -0.5 * s]], t = o.map(function (q) { return [q[0] * 0.5, q[1] * 0.5 - s * 0.04]; });
  var face = ['#7CF0DC', '#2CC5AE', '#0E7E71', '#17998A', '#46D7C0', '#A6F8EA'], i, j;
  softShadow(g, s * 0.85, s * 0.55);
  for (i = 0; i < 6; i++) { j = (i + 1) % 6; poly(g, [o[i], o[j], t[j], t[i]]); g.fillStyle = face[i]; g.fill(); }
  poly(g, t); g.fillStyle = '#BDFCF0'; g.fill();
  poly(g, [t[2], t[3], t[4]]); g.fillStyle = 'rgba(20,140,125,.35)'; g.fill();
  poly(g, o); g.strokeStyle = 'rgba(4,58,52,.85)'; g.lineWidth = 0.9; g.stroke();
  g.strokeStyle = 'rgba(4,58,52,.4)'; g.lineWidth = 0.6; for (i = 0; i < 6; i++) { g.beginPath(); g.moveTo(o[i][0], o[i][1]); g.lineTo(t[i][0], t[i][1]); g.stroke(); }
}
function makeSprites() {
  sprites = {
    gem: mkSprite(10, function (g) { paintGem(g, 6.5); }),
    big: mkSprite(14, function (g) { paintGem(g, 11); }),
    jackpot: mkSprite(32, function (g) { paintGem(g, 26.4); }),
    // three silhouettes: amber hexagon (boost), blue shield, charcoal bomb with a lit fuse
    boost: mkSprite(15, function (g) {
      var h = []; for (var i = 0; i < 6; i++) h.push([Math.sin(i * 1.0472) * 12, -Math.cos(i * 1.0472) * 12]);
      softShadow(g, 11, 6); var gr = g.createLinearGradient(0, -12, 0, 12); gr.addColorStop(0, '#FFD777'); gr.addColorStop(1, '#E39A1F');
      poly(g, h); g.fillStyle = gr; g.fill(); g.strokeStyle = 'rgba(70,40,0,.7)'; g.lineWidth = 1; g.stroke();
      poly(g, [[1.8, -8], [-5, 1.2], [-0.8, 1.2], [-2, 8], [5, -2], [0.8, -2]]); g.fillStyle = '#4A2F05'; g.fill();
    }),
    shield: mkSprite(15, function (g) {
      softShadow(g, 10, 5.5); var gr = g.createLinearGradient(0, -12, 0, 12); gr.addColorStop(0, '#8ECFFF'); gr.addColorStop(1, '#3E86D2');
      g.beginPath(); g.moveTo(0, -12); g.lineTo(10, -8); g.lineTo(10, 0); g.quadraticCurveTo(9, 8, 0, 13); g.quadraticCurveTo(-9, 8, -10, 0); g.lineTo(-10, -8); g.closePath();
      g.fillStyle = gr; g.fill(); g.strokeStyle = 'rgba(8,36,70,.75)'; g.lineWidth = 1; g.stroke();
      g.beginPath(); g.moveTo(0, -8); g.lineTo(6, -5.5); g.lineTo(6, 0); g.quadraticCurveTo(5.5, 5, 0, 8.5); g.quadraticCurveTo(-5.5, 5, -6, 0); g.lineTo(-6, -5.5); g.closePath();
      g.strokeStyle = '#E4F4FF'; g.lineWidth = 1.5; g.stroke();
    }),
    bomb: mkSprite(15, function (g) {
      softShadow(g, 9.5, 5.5); var gr = g.createRadialGradient(-3, -1, 1, 0, 2, 11); gr.addColorStop(0, '#5A616C'); gr.addColorStop(1, '#16191E');
      g.fillStyle = gr; g.beginPath(); g.arc(0, 2, 10, 0, 6.2832); g.fill(); g.strokeStyle = 'rgba(175,185,200,.5)'; g.lineWidth = 1; g.stroke();
      g.fillStyle = '#FF6B5E'; g.fillRect(-3.2, -8.6, 6.4, 3); g.fillStyle = 'rgba(255,255,255,.28)'; g.beginPath(); g.ellipse(-4, -1.5, 2.2, 3, -0.5, 0, 6.2832); g.fill();
      g.strokeStyle = '#C9AA78'; g.lineWidth = 1.8; g.lineCap = 'round'; g.beginPath(); g.moveTo(0, -8.6); g.quadraticCurveTo(1, -12, 5, -12.5); g.stroke();
      g.fillStyle = '#FFB347'; poly(g, [[5, -14.8], [5.9, -13.2], [7.5, -12.5], [5.9, -11.8], [5, -10.2], [4.1, -11.8], [2.5, -12.5], [4.1, -13.2]]); g.fill();
    }),
    // horseshoe magnet: violet U with pale pole caps
    magnet: mkSprite(15, function (g) {
      softShadow(g, 10, 5.5); g.lineCap = 'butt';
      function U(w) { g.lineWidth = w; g.beginPath(); g.moveTo(-8, -10); g.lineTo(-8, 1); g.arc(0, 1, 8, Math.PI, 0, true); g.lineTo(8, -10); g.stroke(); }
      g.strokeStyle = 'rgba(52,12,50,.85)'; U(8.4); g.strokeStyle = '#E56BD9'; U(6); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(-9.6, -3); g.lineTo(-9.6, 1.5); g.arc(0, 1, 9.6, Math.PI, Math.PI * 0.62, true); g.stroke();
      g.fillStyle = '#F4ECF6'; g.fillRect(-11, -11, 6, 5); g.fillRect(5, -11, 6, 5); g.strokeStyle = 'rgba(52,12,50,.7)'; g.lineWidth = 0.8; g.strokeRect(-11, -11, 6, 5); g.strokeRect(5, -11, 6, 5);
    })
  };
  // held-power icons above the drills: a small dark plate with the flat silhouette in the power's colour
  [['boost', function (g) { poly(g, [[1.9, -5.4], [-3.4, 0.9], [-0.5, 0.9], [-1.9, 5.4], [3.4, -1.1], [0.5, -1.1]]); g.fill(); }],
   ['shield', function (g) { g.beginPath(); g.moveTo(0, -5.4); g.lineTo(4.4, -3.7); g.lineTo(4.4, 0); g.quadraticCurveTo(4, 3.6, 0, 5.6); g.quadraticCurveTo(-4, 3.6, -4.4, 0); g.lineTo(-4.4, -3.7); g.closePath(); g.fill(); }],
   ['bomb', function (g) { g.beginPath(); g.arc(-0.6, 1.6, 4, 0, 6.2832); g.fill(); g.lineWidth = 1.5; g.lineCap = 'round'; g.beginPath(); g.moveTo(1.6, -1.4); g.quadraticCurveTo(2.8, -3.8, 4.4, -4.2); g.stroke(); }],
   ['magnet', function (g) { g.lineWidth = 2.8; g.lineCap = 'butt'; g.beginPath(); g.moveTo(-3.7, -4.6); g.lineTo(-3.7, 0.2); g.arc(0, 0.2, 3.7, Math.PI, 0, true); g.lineTo(3.7, -4.6); g.stroke(); g.strokeStyle = '#F4ECF6'; g.lineWidth = 2.8; g.beginPath(); g.moveTo(-3.7, -4.6); g.lineTo(-3.7, -2.8); g.moveTo(3.7, -4.6); g.lineTo(3.7, -2.8); g.stroke(); }]
  ].forEach(function (d) {
    sprites['i' + d[0]] = mkSprite(9, function (g) {
      g.fillStyle = 'rgba(14,11,10,.82)'; rrect(g, -8, -8, 16, 16, 4); g.fill(); g.strokeStyle = 'rgba(255,255,255,.2)'; g.lineWidth = 0.8; g.stroke();
      g.fillStyle = g.strokeStyle = POWER_COLOR[d[0]]; d[1](g);
    });
  });
}

function start(opts) {
  opts = opts || {};
  var T = Object.assign({}, STRINGS, opts.strings || {});
  var mount = opts.mount || document.body;
  if (!sprites) makeSprites();
  if (!document.getElementById('dig-css')) { var st = document.createElement('style'); st.id = 'dig-css'; st.textContent = CSS; document.head.appendChild(st); }
  var root = document.createElement('div'); root.className = 'dig-root';
  root.innerHTML = '<canvas class="dig-canvas"></canvas>' +
    '<div class="dig-top"><div class="dig-left"><div class="dig-me">' + GEM_SVG + '<span>0</span><small class="dig-chk"></small></div><button type="button" class="dig-exit">' + EXIT_SVG + '</button><button type="button" class="dig-alone" dir="auto"></button></div><div class="dig-timer">3:00</div><ol class="dig-board"></ol></div>' +
    '<div class="dig-banner small" dir="auto"></div><div class="dig-ann" dir="auto"></div>' +
    '<div class="dig-hint"><span class="dig-touch" dir="auto"></span><span class="dig-keys" dir="auto"></span></div>' +
    '<div class="dig-stick"><div class="dig-knob"></div></div>' +
    '<button type="button" class="dig-power" aria-label="Power-up"><span></span><kbd></kbd></button>' +
    '<div class="dig-leave"><p dir="auto"></p><div><button type="button" class="stay" dir="auto"></button><button type="button" class="out" dir="auto"></button></div></div>' +
    '<div class="dig-end"><h2 dir="auto"></h2><ol></ol><button type="button" dir="auto"></button></div>';
  mount.appendChild(root);
  if (opts.mode === 'online' && opts.watch) root.classList.add('dig-watch');
  var $ = function (s) { return root.querySelector(s); };
  var canvas = $('.dig-canvas'), ctx = canvas.getContext('2d');
  var elScore = $('.dig-me span'), elChk = $('.dig-chk'), elTimer = $('.dig-timer'), elBoard = $('.dig-board'), elStick = $('.dig-stick'), elKnob = $('.dig-knob');
  var elPower = $('.dig-power'), elPowerIcon = $('.dig-power span'), elWarn = $('.dig-banner.small'), elAnn = $('.dig-ann'), elAlone = $('.dig-alone'), elExit = $('.dig-exit'), elLeave = $('.dig-leave'), elHint = $('.dig-hint'), elEnd = $('.dig-end');
  $('.dig-touch').textContent = T.hintTouch; $('.dig-keys').textContent = T.hintKeys; $('.dig-power kbd').textContent = T.keyHint;
  $('.dig-leave p').textContent = T.leaveQ; $('.dig-leave .stay').textContent = T.stay; $('.dig-leave .out').textContent = T.leave; elExit.setAttribute('aria-label', T.exitLabel); elAlone.textContent = T.youAloneExit;
  $('.dig-end h2').textContent = T.results; $('.dig-end button').textContent = T.again;

  // ── match state ──
  var world, cells, players, me, parts, bombs, t, phase, countdown, shake, lastBoard, warned, matchSeed, waveK, biomeSeen, running = true;
  var evs, evI, schedule, schedI, cdShown, fx, fxLow = false, fxCostN = 0, fxCostSum = 0, fxMaps = {}, fxRay = {}, pulls, anyLeft, alone, ann, annQ, annFree, annLog, aclk, finalSaid, leaveOpen, boardH = 0, api;
  var vw = 1, vh = 1, dpr = 1, scale = 1, res = 1, rubblePat = null, ox = 0;   // ox: screen px of dark wall on each side of the shaft
  var chunks = new Map(), CH = 16, CHPX = CH * CELL;
  var input = { x: 0, y: 0 }, keys = {}, stick = null, hintTimer = 0, mouse = null;   // mouse: { id, sx, sy } while the left button is held (screen px in the root)
  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);   // no flashes, rays, ring, shards or shake: only the slow wash
  var online = opts.mode === 'online', watch = online && !!opts.watch, fol = null, folPin = null, net = online ? opts.net : null, clock = opts.clock || Date.now, t0Ms = opts.t0 || 0, resolveFn = opts.resolve || C.resolveMatch;
  var catching = false, matchN = 1, byUid = {}, waveCache = {}, offs = [], L, tried, acked, useQ, lostSeen, claimsMap, lastRes, dirty, lastResolve, resolveCost, checkUntil, official, claimsCount, hashMismatch, lastPoseSent, lastPoseV, lastStale, handlers;

  function newMatch(seed) {
    clearTimeout(hintTimer); matchSeed = seed; waveK = 0; waveCache = {}; byUid = {}; world = genWorld(seed); cells = world.cells; chunks.clear();
    var n = online ? (opts.n || opts.players.length) : 1 + clamp(opts.bots == null ? 3 : opts.bots, 0, 7), i;
    matchN = n;
    evs = EVENTS.map(function (e, k) { return makeEvent(world, seed, k, n); }); fx = []; evs.forEach(function (ev) { startEventFx(ev.kind, ev.ta, ev.x, ev.y, ev.live); }); evI = schedI = 0; cdShown = null; schedule = [];
    evs.forEach(function (ev) { schedule = schedule.concat(eventSchedule(ev.ta, RUSH_LEAD, T[EV_TITLE[ev.kind]])); }); pulls = []; anyLeft = alone = leaveOpen = finalSaid = false; ann = null; annQ = []; annFree = 0; annLog = []; aclk = 0;
    players = [];
    for (i = 0; i < (online ? opts.players.length : n); i++) {
      var pi = online ? opts.players[i] : null, ix = online ? (pi.idx == null ? i : pi.idx) : i;
      players.push({
        id: i, name: online ? pi.name : i === 0 ? (opts.name || T.you) : BOT_NAMES[(i - 1) % BOT_NAMES.length], color: online ? (pi.color || COLORS[ix % COLORS.length]) : COLORS[i % COLORS.length], bot: online ? false : i > 0 || !!opts.autopilot,
        x: W * (ix + 1) / (n + 1), y: SPAWN_Y, fx: 0, fy: 1, score: 0, power: null, gotAt: -9, boostT: 0, shieldT: 0, stunT: 0, magnetT: 0, magnetNext: 0, magnetRush: 0, left: false, push: 0, face: 0, digging: false,
        ai: { think: 0, target: null, lastX: 0, lastY: 0, stuck: 0, stuckN: 0, side: 0, sideT: 0, backT: 0, skip: null }
      });
      if (online) { var q0 = players[i]; q0.uid = pi.uid; q0.idx = ix; q0.remote = watch || pi.uid !== opts.me.uid; q0.buf = []; q0.cAt = -1; q0.lastAt = 0; q0.lag = 0; q0.delay = 150; q0.dAt = 0; q0.shown = false; q0.easing = false; q0.lagWin = []; q0.stale = false; q0.xleft = false; q0.shU = q0.boU = q0.maU = q0.stU = 0; byUid[pi.uid] = q0; }
    }
    me = watch ? { id: -1, uid: null, name: '', x: W / 2, y: SPAWN_Y, fx: 0, fy: 1, score: 0, power: null, boostT: 0, shieldT: 0, stunT: 0, magnetT: 0, left: false } : online ? byUid[opts.me.uid] : players[0]; fol = null; folPin = null; parts = []; bombs = []; t = 0; phase = 'countdown'; countdown = COUNTDOWN_SEC; shake = 0; lastBoard = -1; warned = false; biomeSeen = 0; elAnn.classList.remove('show'); elAlone.classList.remove('show'); elLeave.classList.remove('show');
    elEnd.classList.remove('show'); elHint.style.opacity = hintSeen() ? '0' : '1'; if (!watch) markHintSeen(); elWarn.classList.remove('show');
    renderHud(true);
    if (online) initOnline();
  }
  function waveItems(k) { return waveCache[k] || (waveCache[k] = genWave(world, matchSeed, k, matchN)); }
  // cell rules are pure and live in dig-core.js; these wrappers only bind this match's cells (and repaint what was opened)
  function face(x, y, fx, fy) { return C.face(cells, x, y, fx, fy); }
  function carve(x, y, rad) {
    var opened = C.carveCells(cells, x, y, rad);
    if (opened.length) repaint(opened);
    return opened.length;
  }
  function puff(x, y, n, color, speed, life) {
    if (catching) return;
    for (var i = 0; i < n && parts.length < 220; i++) { var a = Math.random() * 6.283, s = speed * (0.3 + Math.random() * 0.7); parts.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: life * (0.5 + Math.random() * 0.5), max: life, size: 1.5 + Math.random() * 2.5, color: color }); }
  }

  // a gem pickup: one soft flash and a few small four-point stars, the only sparkle in the game
  function spark(x, y, n) {
    if (catching) return;
    parts.push({ x: x, y: y, vx: 0, vy: 0, life: 0.3, max: 0.3, size: n > 3 ? 14 : 10, color: '#D9FFF8', star: true });
    for (var i = 0; i < n && parts.length < 220; i++) { var a = Math.random() * 6.283, s = 50 + Math.random() * 60; parts.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.45, max: 0.45, size: 3 + Math.random() * 3, color: '#7CF0DC', star: true }); }
  }

  // the jackpot taken: the usual flash, a short restrained burst of shards, and a small '+15' rising from the drill (cosmetic: nothing here feeds back into the match)
  function jackpotPop(x, y, p, value) {
    spark(x, y, 6); if (catching) return;
    for (var i = 0; i < 12 && !reduced; i++) { var a = i / 12 * 6.2832 + (i % 2) * 0.2, sp = 100 + (i % 3) * 35; parts.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.55, max: 0.55, size: 5, color: i % 2 ? '#FFF0B8' : '#FFB02E', shard: true }); }
    parts.push({ x: p.x, y: p.y - R_BODY - 12, vx: 0, vy: -70, drag: 0.96, life: 1, max: 1, size: 0, color: '#FFF0B8', txt: '+' + value });
  }

  // ── powers ──
  function usePower(p) {
    if (watch || phase !== 'play' || !p.power || p.stunT > 0) return;
    var kind = p.power; p.power = null;
    if (online) { useOnline(p, kind); return; }
    if (kind === 'boost') p.boostT = BOOST_SEC;
    else if (kind === 'shield') p.shieldT = SHIELD_SEC;
    else if (kind === 'magnet') { p.magnetT = MAGNET_SEC; p.magnetNext = t; p.magnetRush = 0; }
    else {
      bombs.push(bombThrow(p.x, p.y, p.fx, p.fy, t, p.id));   // tossed ahead; it explodes where it lands (see detonate)
    }
    if (p === me) renderHud(true);
  }
  function detonate(b) {
    carve(b.x1, b.y1, BOMB_R); puff(b.x1, b.y1, 40, '#FF6B5E', 260, 0.6); puff(b.x1, b.y1, 20, '#FFD166', 160, 0.45);
    if (!catching && (b.owner === me.id || hyp(b.x1 - me.x, b.y1 - me.y) < 420)) shake = 10;
    var stun = STUN_SEC;   // online: a bomb that landed a moment ago (its event arrived late) stuns for what is left of the stun, and only if its throw is valid
    if (online) { stun = STUN_SEC - (t - (b.t0 + b.fuse)); if (!bombValid(b)) stun = 0; }
    if (stun > 0) players.forEach(function (o) { if (!o.left && o.id !== b.owner && o.shieldT <= 0 && hyp(o.x - b.x1, o.y - b.y1) < BOMB_STUN_R) { o.stunT = stun; o.stU = t + stun; } });   // braces: stU drives the online stun, so without them every player was stunned   // the thrower is never stunned by its own bomb
  }

  // ── one drill, one step ──
  function stepPlayer(p, ix, iy, dt) {
    if (p.magnetT > 0) p.magnetT -= dt; if (p.boostT > 0) p.boostT -= dt; if (p.shieldT > 0) p.shieldT -= dt; if (p.stunT > 0) p.stunT -= dt;
    if (p.shieldRuleT > 0) p.shieldRuleT -= dt; if (p.magnetRuleT > 0) p.magnetRuleT -= dt;   // online: the windows as the server saw them start (the pickup rules are judged on those)
    if (p.stunT > 0) { ix = 0; iy = 0; }
    var mag = hyp(ix, iy); if (mag > 1) { ix /= mag; iy /= mag; mag = 1; }
    // how deep the drill is buried in the cave-in's leading band: 0 = clear of it, 1 = right at the front
    var front = ceilY(t) + R_BODY, fl = floorY(t) - R_BODY;
    p.push = clamp((front + PUSH_BAND - p.y) / PUSH_BAND, 0, 1);
    p.digging = false;
    if (mag > 0.05) {
      p.fx = ix / mag; p.fy = iy / mag;
      p.face = face(p.x, p.y, p.fx, p.fy);
      var sp = SPEED[p.face] * (p.face === DIRT ? 1 - (1 - PACK_MULT) * biomeW(clamp(Math.floor(p.y / CELL), 0, ROWS - 1))[2] : 1) * (p.face ? 1 + UP_EASE * (1 - p.fy) / 2 : 1) * (p.boostT > 0 ? BOOST_MULT : 1);
      p.x = clamp(p.x + ix * sp * dt, R_BODY, W - R_BODY); p.y = clamp(p.y + iy * sp * dt, R_BODY, H - R_BODY);
      p.digging = p.face > 0;
    }
    // the cave-in's push: a downward speed in proportion to how deep the drill is buried, so it builds gradually and never snaps.
    // It never removes a player and never weakens the drill's own drive.
    if (p.push > 0) {
      p.y += PUSH_GAIN * ceilSpeed(t) * p.push * dt;
      if (p === me && p.push > 0.25) { shake = Math.max(shake, 3 * p.push); if (Math.random() < p.push * 0.5) puff(p.x + (Math.random() - 0.5) * 34, front - R_BODY + Math.random() * 12, 1, '#8a6f5a', 80, 0.45); }
    }
    if (p.y < front) p.y = front;                                                                    // the front itself is solid
    if (p.y > fl) p.y = fl;                                                                          // and so is the locked floor
    if (carve(p.x, p.y, R_DIG) && Math.random() < 0.5) puff(p.x + p.fx * 8, p.y + p.fy * 8, 1, rgbOf(strataRGB(Math.floor(p.y / CELL)), 1.35, 10), 70, 0.35);
    // pickups: diamonds always, a power-up bubble only while the slot is empty (using the held one frees it again).
    // Anything inside the cave-in's strip cannot be collected (unless shielded), so falling behind costs something and idling never scores.
    var row = Math.floor(p.y / CELL), r, i, list, it;
    for (r = Math.max(0, row - 2); r <= Math.min(ROWS - 1, row + 2); r++) {   // two rows either way: the jackpot gem is wider than a cell row
      list = world.byRow[r];
      for (i = 0; i < list.length; i++) {
        it = list[i]; if (it.taken || t < it.readyAt || Math.abs(it.x - p.x) > R_PICK + (it.type === 'jackpot' ? JACKPOT_PICK : 4)) continue;
        if (online && p === me ? stripBlocked(it, front) : it.y < front + STRIP_BAND && p.shieldT <= 0) continue;
        if (hyp(it.x - p.x, it.y - p.y) > R_PICK + (it.type === 'big' ? 4 : it.type === 'jackpot' ? JACKPOT_PICK : 0)) continue;
        if (online && p === me) { if (claimTouch(it, list, i)) i--; continue; }
        if (it.pop) { popOut(it, list, i); i--; continue; }
        if (it.type === 'jackpot') { it.taken = true; p.score += it.value; jackpotPop(it.x, it.y, p, it.value); }
        else if (it.value) { it.taken = true; p.score += it.value; spark(it.x, it.y, it.type === 'big' ? 6 : 3); }
        else if (!p.power) { it.taken = true; p.power = it.type; p.gotAt = t; puff(it.x, it.y, 10, POWER_COLOR[it.type], 120, 0.4); if (p === me) renderHud(true); }
        else if (p === me && t - (it.busy === undefined ? -9 : it.busy) > 0.7) { it.busy = t; puff(it.x, it.y, 4, '#9AA0A6', 50, 0.3); }   // slot already full: the bubble shudders and dims for a moment
      }
    }
    if (p.magnetT > 0 && t >= p.magnetNext && (!(online && p === me) || p.magnetRuleT > 0.35)) magnetClaim(p, front);
  }
  // The magnet: every MAGNET_GAP s it claims the nearest diamond within MAGNET_R of the drill (ties: lowest id), whatever lies between them; the claim is
  // instant and belongs to that drill (first come), the fly-in is only a picture. Same rules as a touch: nothing in the cave-in strip (unless shielded),
  // no power bubbles, and an unopened diamond pops out first.
  function magnetClaim(p, front) {
    var row = Math.floor(p.y / CELL), span = Math.ceil(MAGNET_R / CELL) + 1, best = null, bd = 1e9, br = 0, bi = 0, r, i, j, list, it, d;
    for (r = Math.max(0, row - span); r <= Math.min(ROWS - 1, row + span); r++) {
      list = world.byRow[r];
      for (i = 0; i < list.length; i++) {
        it = list[i]; if (it.taken || !it.value || it.type === 'jackpot' || t < it.readyAt || Math.abs(it.x - p.x) > MAGNET_R || (online && p === me ? stripBlocked(it, front) || (it.wasPop && !popReady(it)) : (it.y < front + STRIP_BAND && p.shieldT <= 0))) continue;
        d = hyp(it.x - p.x, it.y - p.y); if (d > MAGNET_R) continue;
        if (it.rush !== undefined && p.magnetRush >= MAGNET_RUSH_CAP) continue;
        for (j = 0; j < players.length; j++) if (players[j] !== p && !players[j].left && hyp(players[j].x - it.x, players[j].y - it.y) <= R_PICK + 4) break;   // a rival is already on it
        if (j < players.length) continue;
        if (d < bd || (d === bd && it.id < best.id)) { best = it; bd = d; br = r; bi = i; }
      }
    }
    if (!best) return;
    p.magnetNext = t + MAGNET_GAP;
    if (best.pop) { if (online && p === me) popMine(best, world.byRow[br], bi); else popOut(best, world.byRow[br], bi); return; }
    if (best.rush !== undefined) p.magnetRush++;
    if (online && p === me) claimMine(best); else best.taken = true;
    if (!(online && p === me)) p.score += best.value;
    pulls.push({ x0: best.x, y0: best.y, t0: t, p: p, type: best.type });
    if (p === me) lastBoard = -1;
  }
  // a diamond that pops out: it flies to its pre-decided landing spot and can be collected (by anyone) once it lands
  function popOut(it, list, i, atT) {
    list.splice(i, 1); puff(it.x, it.y, 6, '#9BF6E6', 110, 0.35);
    it.pop = false; it.wasPop = true; it.sx = it.x; it.sy = it.y; it.x = it.lx; it.y = it.ly; it.readyAt = (atT === undefined ? t : atT) + POP_SEC; it.flight = POP_SEC;
    world.byRow[Math.floor(it.y / CELL)].push(it);
  }

  // ── practice bots (stage 1 only; real players replace them in stage 2) ──
  function gemsNear(b) {   // collectable diamonds within the magnet's reach
    var row = Math.floor(b.y / CELL), span = Math.ceil(MAGNET_R / CELL) + 1, dead = ceilY(t) + R_BODY + STRIP_BAND, n = 0, r, i, it, list;
    for (r = Math.max(0, row - span); r <= Math.min(ROWS - 1, row + span); r++) { list = world.byRow[r]; for (i = 0; i < list.length; i++) { it = list[i]; if (!it.taken && it.value && t >= it.readyAt && it.y > dead && hyp(it.x - b.x, it.y - b.y) <= MAGNET_R) n++; } }
    return n;
  }
  function rushNear(b) {
    for (var k = 0, i; k < evs.length; k++) if (evs[k].kind === 'gold' && evs[k].spawned && t < evs[k].ta + RUSH_LIVE) for (i = 0; i < evs[k].clusters.length; i++) if (hyp(b.x - evs[k].clusters[i].x, b.y - evs[k].clusters[i].y) < RUSH_R + 30) return true;   // near the nearest cluster centre
    return false;
  }
  function surgeOn() {   // a Power Surge is about to land or live: a bot holding a power uses it up so it has room for another
    for (var k = 0; k < evs.length; k++) if (evs[k].kind === 'surge' && t >= evs[k].ta - 1.5 && t < evs[k].ta + evs[k].live) return true;
    return false;
  }
  function botInput(b, dt) {
    var ai = b.ai, cy = ceilY(t), fy = floorY(t), i, it, best = null, bestD = 1e9;
    ai.think -= dt;
    if (ai.think <= 0 || !ai.target || ai.target.taken || ai.target.y < cy + 60) {
      ai.think = 0.5 + Math.random() * 0.6; ai.target = null;
      var r0 = clamp(Math.floor((cy + 70) / CELL), 0, ROWS - 1), r1 = clamp(Math.floor((fy - 12) / CELL), 0, ROWS - 1);
      for (var r = r0; r <= r1; r++) for (i = 0; i < world.byRow[r].length; i++) {
        it = world.byRow[r][i]; if (it.taken || t < it.readyAt || it === ai.skip || (!it.value && b.power)) continue;
        var d = hyp(it.x - b.x, it.y - b.y) * (it.type === 'big' ? 0.55 : it.type === 'jackpot' ? 0.12 : 1) * (it.rush !== undefined && t < EVENTS[it.rush].at + RUSH_LIVE ? 0.45 : 1) + (it.y < b.y ? 60 : 0);   // a Gold Rush diamond is worth a detour while it lasts
        if (d < bestD) { bestD = d; best = it; }
      }
      ai.target = best;
    }
    var tx = ai.target ? ai.target.x : b.x, ty = ai.target ? ai.target.y : b.y + 200;
    for (i = 0; i < evs.length; i++) if (!evs[i].spawned && t >= evs[i].ta - 2) { tx = evs[i].x; ty = evs[i].y; }   // from two seconds out the bots head for where the event will be
    if (b.y < cy + 110) { tx = b.x; ty = b.y + 200; }                        // cave-in is close: just go down
    var dx = tx - b.x, dy = ty - b.y, m = hyp(dx, dy) || 1; dx /= m; dy /= m;
    // unstick: if it has barely moved, slide sideways for a moment (or blast the rock if it holds a bomb)
    ai.stuck += dt;
    if (ai.stuck > 0.45) {
      if (hyp(b.x - ai.lastX, b.y - ai.lastY) < 8 && b.stunT <= 0) {
        ai.side = Math.random() < 0.5 ? -1 : 1; ai.sideT = 0.5; if (b.power === 'bomb') usePower(b);
        // still wedged after a sidestep: it is in a dead end, so back out and go for something else
        if (++ai.stuckN >= 2) { ai.backT = 0.7; ai.skip = ai.target; ai.target = null; ai.think = 0.7; ai.stuckN = 0; }
      } else ai.stuckN = 0;
      ai.stuck = 0; ai.lastX = b.x; ai.lastY = b.y;
    }
    var px = -dy * ai.side, py = dx * ai.side;
    if (ai.backT > 0) { ai.backT -= dt; dx = -dx + px * 0.8; dy = -dy + py * 0.8; }
    else if (ai.sideT > 0) { ai.sideT -= dt; dx = px * 0.9 + dx * 0.3; dy = py * 0.9 + dy * 0.3; }
    if (b.power && b.stunT <= 0 && surgeOn() && Math.random() < dt * 2) usePower(b);
    if (b.power === 'boost' && m > 240) usePower(b);
    if (b.power === 'shield' && b.y < cy + 80) usePower(b);
    if (b.power === 'magnet' && b.stunT <= 0 && (gemsNear(b) >= 3 || rushNear(b))) usePower(b);
    if (b.power === 'bomb' && b.stunT <= 0 && Math.random() < dt * 0.25) {   // throw it when it would land on someone, or on a mass of stone or rock, ahead
      var L = bombThrow(b.x, b.y, b.fx, b.fy, t, b.id), hard = 0, cc, rr;
      for (i = 0; i < players.length; i++) if (players[i] !== b && !players[i].left && hyp(players[i].x - L.x1, players[i].y - L.y1) < BOMB_STUN_R - 15) { hard = 99; break; }
      for (rr = Math.floor((L.y1 - BOMB_R) / CELL); hard < 12 && rr <= Math.floor((L.y1 + BOMB_R) / CELL); rr++) for (cc = Math.floor((L.x1 - BOMB_R) / CELL); cc <= Math.floor((L.x1 + BOMB_R) / CELL); cc++)
        if (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS && cells[rr * COLS + cc] >= STONE && hyp((cc + 0.5) * CELL - L.x1, (rr + 0.5) * CELL - L.y1) <= BOMB_R) hard++;
      if (hard >= 12) usePower(b);
    }
    return { x: dx * 0.9, y: dy * 0.9 };
  }

  function update(dt) {
    aclk += dt; tickAnn();
    if (phase === 'countdown') {
      if (online) return;   // online the countdown is read off the shared clock (onlineFrame)
      countdown -= dt;
      var cd = Math.ceil(countdown); if (cd > 0 && cd !== cdShown) { cdShown = cd; announce(String(cd), { ms: 900, priority: 5 }); }
      if (countdown <= 0) { phase = 'play'; announce(T.go, { ms: 800, priority: 5 }); clearTimeout(hintTimer); hintTimer = setTimeout(function () { elHint.style.opacity = '0'; }, 3500); }
      return;
    }
    if (phase !== 'play') return;
    t += dt;
    tickClock();
    var kx = (keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0), ky = (keys.ArrowDown || keys.KeyS ? 1 : 0) - (keys.ArrowUp || keys.KeyW ? 1 : 0);
    for (var i = 0; i < players.length; i++) {
      var p = players[i]; if (p.left) continue;
      if (p.remote) { remoteTimers(p); continue; }
      var inp = p.bot ? botInput(p, dt) : catching ? { x: 0, y: 0 } : (kx || ky ? { x: kx, y: ky } : mouse && p === me ? mouseInput(p) : input);
      stepPlayer(p, inp.x, inp.y, dt);
    }
    fuseBombs();
    for (i = pulls.length - 1; i >= 0; i--) if (t >= pulls[i].t0 + PULL_SEC) { spark(pulls[i].p.x, pulls[i].p.y, pulls[i].type === 'big' ? 5 : 2); pulls.splice(i, 1); }
    var a2; for (i = parts.length - 1; i >= 0; i--) { var q = parts[i]; q.x += q.vx * dt; q.y += q.vy * dt; a2 = q.drag || 0.94; q.vx *= a2; q.vy *= a2; q.life -= dt; if (q.life <= 0) parts.splice(i, 1); }
    checkAlone();
    if (shake > 0) shake *= 0.86;
    var gap = me.y - ceilY(t);
    if (watch) gap = 999;   // a watcher has no drill: no cave-in warning, no biome line
    if (gap < 73 && !warned) { warned = true; elWarn.textContent = T.caveIn; elWarn.classList.add('show'); } else if (gap > 110 && warned) { warned = false; elWarn.classList.remove('show'); }
    var bi = watch ? 0 : me.y / CELL >= BIOME_ROW[1] ? 2 : me.y / CELL >= BIOME_ROW[0] ? 1 : 0;   // the first time this drill reaches the middle of a new biome's blend band
    if (bi > biomeSeen) { biomeSeen = bi; announce(T['biome' + (bi + 1)], { tone: 'sub', ms: 2600, priority: 1 }); }
    if (!finalSaid && t >= MATCH_SEC - 20) { finalSaid = true; announce(T.finalSeconds, { tone: 'warn', ms: 2200, priority: 2 }); }
    if (t >= MATCH_SEC) finish();
  }
  // everything that is a pure function of the match clock: the announcement schedule, the event shakes, the event diamonds and the waves. Each is an in-order
  // while loop, so one call after any jump in t still fires everything that was passed (nothing is skipped after a hidden tab).
  function tickClock() {
    // events: the schedule (title, 3, 2, 1) is a function of the match clock; the diamonds themselves appear at the event time
    while (schedI < schedule.length && t >= schedule[schedI].t) { var sc = schedule[schedI++]; announce(sc.text, { ms: sc.ms, priority: sc.pri }); }
    for (var fj = 0; fj < fx.length; fj++) if (!fx[fj].shook && t >= fx[fj].T - 1) { fx[fj].shook = true; if (!reduced) shake = Math.max(shake, 4); }
    while (evI < evs.length && t >= evs[evI].spawnAt) { var ev = evs[evI++]; ev.spawned = true; burst(ev); ev.items.forEach(function (it) { world.items.push(it); world.byRow[Math.floor(it.y / CELL)].push(it); }); }
    // fresh diamonds shoot up from the floor of the zone every WAVE_EVERY seconds, so the supply never runs out
    while (waveK < Math.floor(t / WAVE_EVERY)) {
      waveK++;
      waveItems(waveK).forEach(function (it) { world.items.push(it); world.byRow[Math.floor(it.y / CELL)].push(it); });
    }
  }
  function fuseBombs() { for (var i = bombs.length - 1; i >= 0; i--) if (t >= bombs[i].t0 + bombs[i].fuse) { if (bombs[i].prov) { if (t >= bombs[i].t0 + bombs[i].fuse + 3) bombs.splice(i, 1); continue; } detonate(bombs.splice(i, 1)[0]); } }
  function ranking() { return players.slice().sort(function (a, b) { return b.score - a.score || a.id - b.id; }); }
  function finalRanking() { return players.slice().sort(function (a, b) { return (a.left ? 1 : 0) - (b.left ? 1 : 0) || b.score - a.score || a.id - b.id; }); }   // those who stayed first, then those who left
  function finish() {
    phase = 'over'; elWarn.classList.remove('show'); elAnn.classList.remove('show'); elAlone.classList.remove('show'); setLeave(false); ann = null; annQ = []; bombs = [];   // a bomb still in the air would hang frozen behind the results
    if (online) { finishOnline(); return; }
    var rows = finalRanking();
    $('.dig-end ol').innerHTML = rows.map(function (p, i) { return '<li class="' + (p === me ? 'me' : '') + (p.left ? ' left' : '') + '"><em>' + (i + 1) + '</em><i style="background:' + p.color + '"></i><span dir="auto"></span>' + (p.left ? '<u>' + T.left + '</u>' : '') + '<b>' + p.score + '</b></li>'; }).join('');
    Array.prototype.forEach.call(root.querySelectorAll('.dig-end li span'), function (el, i) { el.textContent = rows[i].name; });
    elEnd.classList.add('show');
    if (opts.onEnd) opts.onEnd(rows.map(function (p) { return { id: p.id, name: p.name, score: p.score, left: !!p.left }; }));
  }
  // ── announcements: one big line at a time, in the upper part of the screen. Higher priority replaces what is showing; equal or lower waits in a short queue
  // (stale ones are dropped; nothing queued starts while an event countdown is running). Digits and the event title are scheduled from the match clock.
  // The title and the 3-2-1 are plain type like every other announcement; the excitement is the scene effect layer (see fxDraw).
  function eventSchedule(T0, lead, title) {
    var a = [{ t: T0 - lead, text: title, ms: RUSH_TITLE * 1000, pri: 4 }];
    for (var n = 3; n >= 1; n--) a.push({ t: T0 - n, text: String(n), ms: 900, pri: 5 });
    return a;
  }
  function announce(text, o) {
    if (catching) return;   // replaying a hidden tab's missed time: nothing to announce
    var a = { text: text, tone: o.tone || 'big', ms: o.ms || 2200, pri: o.priority || 1, q: aclk };
    if ((!ann || a.pri > ann.pri) && !(a.pri < 4 && eventCountdown())) startAnn(a); else annQ.push(a);   // nothing but the title and the digits starts during an event countdown
  }
  function eventCountdown() {
    for (var k = 0; k < evs.length; k++) if (phase === 'play' && t >= evs[k].t0 && t < evs[k].ta) return true;
    return false;
  }
  // the big line sits below whatever the HUD has in the way: the board's actual bottom edge and, when it is showing, the 'you're alone' button
  function placeAnn() {
    var rb = root.getBoundingClientRect(), m = (elBoard.getBoundingClientRect().bottom || 0) - rb.top;
    if (elAlone.classList.contains('show')) m = Math.max(m, (elAlone.getBoundingClientRect().bottom || 0) - rb.top);
    elAnn.style.setProperty('--annmin', Math.ceil(m + 10) + 'px');
  }
  function startAnn(a) {
    if (ann) annLog[annLog.length - 1].end = aclk;
    placeAnn(); a.until = aclk + a.ms / 1000; ann = a; annLog.push({ text: a.text, start: aclk, end: null, t: t, pri: a.pri });
    elAnn.className = 'dig-ann ' + a.tone; elAnn.textContent = a.text; void elAnn.offsetWidth; elAnn.classList.add('show');
  }
  function tickAnn() {
    if (ann && aclk >= ann.until) { annLog[annLog.length - 1].end = aclk; elAnn.classList.remove('show'); ann = null; annFree = aclk + 0.2; }
    if (ann || aclk < annFree || !annQ.length || (phase !== 'play' && phase !== 'countdown')) return;
    if (eventCountdown()) return;
    annQ = annQ.filter(function (a) { return aclk - a.q < 7; }); if (!annQ.length) return;   // (stale after 7 s, so one held back by a countdown still shows after it)
    var b = 0, k; for (k = 1; k < annQ.length; k++) if (annQ[k].pri > annQ[b].pri) b = k;
    startAnn(annQ.splice(b, 1)[0]);
  }
  // when every other player has gone the match goes on; a plain button offers the way out (tapping it leaves like the exit control)
  function checkAlone() {
    var n = 0; players.forEach(function (p) { if (!p.left) n++; });
    var a = !watch && anyLeft && !me.left && n === 1 && phase !== 'over';
    if (a === alone) return;
    alone = a; elAlone.classList.toggle('show', a); if (a) announce(T.youAlone, { ms: 2200, priority: 3 });
  }
  // the steering hint is shown in a player's first match only (Shahar: explain the game once); remembered per device
  function hintSeen() { try { return localStorage.getItem('digHintSeen') === '1'; } catch (e) { return false; } }
  function markHintSeen() { try { localStorage.setItem('digHintSeen', '1'); } catch (e) {} }
  function setLeave(on) { leaveOpen = on; elLeave.classList.toggle('show', on); }
  function doLeave() {
    if (!running || watch) return;
    var won = alone;   // leaving while alone counts as winning the match
    me.left = true; anyLeft = true;
    if (online) { try { net.leave(won); } catch (e) {} }
    if (opts.onLeave) opts.onLeave({ id: me.id, name: me.name, score: me.score, won: won });
    api.stop();
  }
  // the moment an event's diamonds appear: small gem-shaped shards from the cluster and gold shards rising from the floor of the zone and drifting across
  // the view (at most 58 extra live particles, 20 on the low-cost path). Purely cosmetic: Math.random, outside every synced stream.
  var BURST = { gold: { n1: 18, cols: ['#FFD166', '#FF8A3D', '#E56BD9', '#7CF0DC'], up: ['#FFD166', '#FF9F1C'] }, surge: { n1: 18, cols: ['#E56BD9', '#B58CFF', '#FFC857', '#6FC3FF'], up: ['#E56BD9', '#B58CFF'] }, jackpot: { n1: 26, cols: ['#FFF0B8', '#FFB02E', '#FFFFFF', '#FFD166'], up: ['#FFF0B8', '#FFB02E'] } };
  function burst(ev) {
    if (reduced || catching) return;
    var i, a, sp, B = BURST[ev.kind], x = ev.kind === 'jackpot' ? ev.items[0].x : ev.x, y = ev.kind === 'jackpot' ? ev.items[0].y : ev.y, n1 = fxLow ? Math.round(B.n1 * 0.45) : B.n1, n2 = fxLow ? 12 : 40, fl = floorY(t);
    for (i = 0; i < n1; i++) { a = i / n1 * 6.2832 + (i % 2) * 0.15; sp = 150 + (i % 3) * 50; parts.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.5, max: 0.5, size: ev.kind === 'jackpot' ? 6 : 5, color: B.cols[i % 4], shard: true }); }
    for (i = 0; i < n2; i++) parts.push({ x: (i + 0.5) / n2 * W, y: fl, vx: (Math.random() - 0.5) * 180, vy: -(240 + Math.random() * 280), drag: 0.985, life: 0.9, max: 0.9, size: 3 + Math.random() * 2, color: B.up[i % 2], shard: true });
  }
  function startEventFx(kind, T0, x, y, live) { fx.push({ kind: kind, T: T0, x: x, y: y, live: live, shook: false }); }
  function fxMap(key, rgb) {   // a 96px radial map, clear in the middle and solid at the corners; drawn stretched over the view (cheap, no per-frame gradient)
    var m = fxMaps[key]; if (m) return m;
    m = fxMaps[key] = document.createElement('canvas'); m.width = m.height = 96;
    var g = m.getContext('2d'), gr = g.createRadialGradient(48, 48, 0, 48, 48, 56); gr.addColorStop(0, 'rgba(' + rgb + ',0)'); gr.addColorStop(0.45, 'rgba(' + rgb + ',0)'); gr.addColorStop(1, 'rgba(' + rgb + ',1)');
    g.fillStyle = gr; g.fillRect(0, 0, 96, 96); return m;
  }
  // the scene layer: a wash and vignette over the play view, beat flashes, a shock ring from the cluster, light streaks and a rim light while the event is live.
  // Drawn on the main canvas under the DOM, so the HUD and the announcement stay untinted and on top.
  function fxDraw(left, top) {
    var i, j, f, o, pal, x, a, x0 = ox, w = W * scale;   // the effects belong to the shaft; the dark walls beside it stay as they are
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.save(); ctx.beginPath(); ctx.rect(x0, 0, w, vh); ctx.clip();
    for (i = 0; i < fx.length; i++) {
      f = fx[i]; o = fxTimeline(f.T, t, f.live); if (!o.active) continue;
      pal = FX_PAL[f.kind];
      if (o.tint > 0) { ctx.fillStyle = 'rgba(' + pal.wash + ',' + o.tint.toFixed(3) + ')'; ctx.fillRect(x0, 0, w, vh); }
      if (o.vig > 0) { ctx.globalAlpha = o.vig; ctx.drawImage(fxMap('vig' + f.kind, pal.vig), x0, 0, w, vh); }
      if (o.rim > 0) { ctx.globalAlpha = o.rim * 0.7; ctx.drawImage(fxMap(f.kind, pal.rim), x0, 0, w, vh); }
      ctx.globalAlpha = 1;
      if (reduced) continue;
      if (o.flash > 0) { ctx.fillStyle = 'rgba(' + pal.flash + ',' + o.flash.toFixed(3) + ')'; ctx.fillRect(x0, 0, w, vh); }
      if (o.ring >= 0) { ctx.strokeStyle = 'rgba(' + pal.ring + ',' + (0.6 * (1 - o.ring)).toFixed(3) + ')'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x0 + (f.x - left) * scale, (f.y - top) * scale, o.ring * hyp(w, vh), 0, 6.2832); ctx.stroke(); }
      if (o.rays > 0 && !fxLow) {   // three soft diagonal streaks sweeping across, one cached gradient per kind moved by the transform
        if (!fxRay[f.kind]) { fxRay[f.kind] = ctx.createLinearGradient(-45, 0, 45, 0); fxRay[f.kind].addColorStop(0, 'rgba(' + pal.ray + ',0)'); fxRay[f.kind].addColorStop(0.5, 'rgba(' + pal.ray + ',1)'); fxRay[f.kind].addColorStop(1, 'rgba(' + pal.ray + ',0)'); }
        ctx.globalAlpha = 0.3 * o.rays; ctx.fillStyle = fxRay[f.kind];
        for (j = 0; j < 3; j++) { x = ((t - f.T) * w * 0.3 + j * w * 0.46) % (w + 240) - 120 + x0; ctx.setTransform(dpr, 0, 0, dpr, x * dpr, 0); ctx.transform(1, 0, -0.4, 1, 0, 0); ctx.fillRect(-45, 0, 90, vh); }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }

  // ── HUD ──
  function renderHud(force) {
    var left = Math.max(0, Math.ceil(MATCH_SEC - t)), tick = Math.floor(t * 4);
    elTimer.textContent = Math.floor(left / 60) + ':' + ('0' + left % 60).slice(-2);
    elTimer.classList.toggle('late', left <= 20);
    if (!force && tick === lastBoard) return;
    lastBoard = tick;
    elScore.textContent = watch ? T.watching + (fol ? ' · ' + fol.name : '') : me.score; elChk.textContent = online && checkUntil > clock() ? T.checking : '';
    // at most 5 rows: with many players the top 4 and, when you are not among them, you (so the board covers little of the play area and never changes height)
    var all = ranking(), mi = all.indexOf(watch ? fol : me), rows = all.length > 5 ? (mi < 4 ? all.slice(0, 5) : all.slice(0, 4).concat(all[mi])) : all;
    elBoard.classList.toggle('dense', all.length > 5);
    if (elBoard.children.length !== rows.length) { elBoard.innerHTML = rows.map(function () { return '<li><i></i><span dir="auto"></span><b></b></li>'; }).join(''); boardH = elBoard.offsetHeight || 0; }
    rows.forEach(function (p, i) { var li = elBoard.children[i]; li.className = (p === (watch ? fol : me) ? 'me' : '') + (p.left ? ' left' : '') + (i === 4 && mi > 4 ? ' gap' : ''); li.children[0].style.background = p.color; li.children[1].textContent = p.name; li.children[2].textContent = p.score; });
    elPowerIcon.innerHTML = POWER_SVG[me.power || 'none']; elPower.classList.toggle('full', !!me.power); elPower.style.color = me.power ? POWER_COLOR[me.power] : '';
  }

  // ── terrain rendering: cached 16x16-cell tiles, repainted a few cells at a time as drills open them ──
  // Three biomes by row, each its own ground: warm topsoil, cool slate-umber stone depths, violet-black packed deep. Everything that varies
  // (ground, tunnel shade, stone, light tint) is a pure function of the row, blended across a soft band at each boundary, so tiles and in-place
  // repaints always agree. Stone is a bevelled block (a lighter, more contrasting one in the stone depths), rock a pale faceted slate crystal;
  // a tunnel is the same ground made dark (never pure black) with its walls shaded inward and a lit lip on its floor.
  var BIOMES = [
    { g0: [124, 92, 64], g1: [108, 78, 57], tun: [0.25, 0], stone: [116, 8, 3, -7], lip: [255, 226, 190, 0.13], tint: [255, 225, 190, 0.07] },
    { g0: [96, 84, 78], g1: [82, 72, 73], tun: [0.25, 0], stone: [138, 7, 3, -4], lip: [214, 226, 242, 0.12], tint: [212, 226, 246, 0.06] },
    { g0: [50, 35, 57], g1: [40, 28, 49], tun: [0.25, 5], stone: [102, 12, 3, 20], lip: [200, 168, 236, 0.13], tint: [190, 150, 232, 0.06] }
  ], BIOME_END = [0, BIOME_ROW[0], BIOME_ROW[1], 431], rowW = [], rowP = [], rowRGB = [];
  function hh(c, r) { var h = Math.imul(c, 374761393) + Math.imul(r, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return (h ^ h >>> 16) >>> 0; }
  function rgbOf(a, m, add) { return 'rgb(' + Math.round(a[0] * m + add) + ',' + Math.round(a[1] * m + add) + ',' + Math.round(a[2] * m + add) + ')'; }
  function rgbaOf(v, a) { return 'rgba(' + Math.round(v[0]) + ',' + Math.round(v[1]) + ',' + Math.round(v[2]) + ',' + (a === undefined ? v[3] : a).toFixed(3) + ')'; }   // alpha defaults to the colour's own
  function biomeW(r) {   // how much of each biome row r is made of (sums to 1)
    var w = rowW[r]; if (w) return w;
    var x = r + 0.5, a = BIOME_ROW[0], b = BIOME_ROW[1], H2 = BIOME_HALF * 2, k;
    if (x < a - BIOME_HALF) w = [1, 0, 0]; else if (x < a + BIOME_HALF) { k = (x - a + BIOME_HALF) / H2; k = k * k * (3 - 2 * k); w = [1 - k, k, 0]; }
    else if (x < b - BIOME_HALF) w = [0, 1, 0]; else if (x < b + BIOME_HALF) { k = (x - b + BIOME_HALF) / H2; k = k * k * (3 - 2 * k); w = [0, 1 - k, k]; } else w = [0, 0, 1];
    return rowW[r] = w;
  }
  // Which biome's texture a cell gets. Outside the blend bands it is the row's biome; inside, each cell draws from a mix of low-frequency value noise (so the
  // two textures meet in organic patches) and a per-cell hash (so the patch edges are ragged), and the share of the new texture ramps 0 -> 1 with the same
  // smoothstep that blends the colours. Pure in (c, r): tiles and in-place repaints always agree.
  function vnoise(c, r) {
    var fx = c / 5, fy = r / 5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    var a = hh(x0, y0 + 500), b = hh(x0 + 1, y0 + 500), d = hh(x0, y0 + 501), e = hh(x0 + 1, y0 + 501);
    return ((a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty) / 4294967296;
  }
  function cellKind(c, r) {
    var w = biomeW(r); if (w[0] === 1) return 0; if (w[1] === 1) return 1; if (w[2] === 1) return 2;
    var u = 0.6 * vnoise(c, r) + 0.4 * (hh(c, r + 77) / 4294967296);
    return u < w[0] ? 0 : u < w[0] + w[1] ? 1 : 2;
  }
  function bmix(w, key) { var n = BIOMES[0][key].length, o = [], j, k, v; for (j = 0; j < n; j++) { v = 0; for (k = 0; k < 3; k++) v += w[k] * BIOMES[k][key][j]; o.push(v); } return o; }
  function rowParams(r) {   // blended biome parameters of row r, cached
    var q = rowP[r]; if (q) return q;
    var w = biomeW(r), lip = bmix(w, 'lip'), tint = bmix(w, 'tint'), stone = bmix(w, 'stone'), k, t, g = [0, 0, 0], j;
    for (k = 0; k < 3; k++) { t = clamp((r - BIOME_END[k]) / (BIOME_END[k + 1] - BIOME_END[k]), 0, 1); for (j = 0; j < 3; j++) g[j] += w[k] * (BIOMES[k].g0[j] + (BIOMES[k].g1[j] - BIOMES[k].g0[j]) * t); }
    return rowP[r] = { ground: g, tun: bmix(w, 'tun'), stone: stone, lip: rgbaOf(lip), tint: tint };
  }
  function strataRGB(r) {   // the ground colour of row r, with a tonal band every 4 rows
    var a = rowRGB[r]; if (a) return a;
    var g = rowParams(r).ground, off = ((hh(r >> 2, 7) % 1000) / 1000 - 0.5) * 9;
    return rowRGB[r] = [g[0] + off, g[1] + off, g[2] + off];
  }
  function isOpen(c, r) { return c >= 0 && c < COLS && r >= 0 && r < ROWS && cells[r * COLS + c] === EMPTY; }
  function matColor(type, r) { var st = rowParams(r).stone; return type === STONE ? 'rgb(' + Math.round(st[0] + 8 + st[1]) + ',' + Math.round(st[0] + 8 + st[2]) + ',' + Math.round(st[0] + 8 + st[3]) + ')' : type === ROCK ? '#8fa0b4' : rgbOf(strataRGB(r), 1, 0); }
  function tunnelPath(x, y, tl, tr, br, bl) {
    var p = new Path2D(), R = x + CELL, B = y + CELL;
    p.moveTo(x + tl, y); p.lineTo(R - tr, y); if (tr) p.quadraticCurveTo(R, y, R, y + tr); p.lineTo(R, B - br);
    if (br) p.quadraticCurveTo(R, B, R - br, B); p.lineTo(x + bl, B); if (bl) p.quadraticCurveTo(x, B, x, B - bl); p.lineTo(x, y + tl);
    if (tl) p.quadraticCurveTo(x, y, x + tl, y); p.closePath(); return p;
  }
  function shadeEdge(c2, path, x0, y0, x1, y1, a) {
    var g = c2.createLinearGradient(x0, y0, x1, y1); g.addColorStop(0, 'rgba(0,0,0,' + a + ')'); g.addColorStop(1, 'rgba(0,0,0,0)'); c2.fillStyle = g; c2.fill(path);
  }
  function notch(c2, x, y, sx, sy) {   // inside corner of a bend: where two walls meet the shadow pools
    var g = c2.createRadialGradient(x, y, 0, x, y, 9); g.addColorStop(0, 'rgba(0,0,0,.45)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c2.fillStyle = g; c2.fillRect(sx < 0 ? x - 9 : x, sy < 0 ? y - 9 : y, 9, 9);
  }
  // an open cell is a dark square of the same ground; its corners are rounded only where the tunnel actually ends, and every wall
  // that is still solid casts a soft shadow inward. Redrawing a cell fully replaces what was there, so it can be repainted in place.
  function drawEmpty(c2, c, r) {
    var x = c * CELL, y = r * CELL, R = CELL * 0.45, u = isOpen(c, r - 1), d = isOpen(c, r + 1), l = isOpen(c - 1, r), rt = isOpen(c + 1, r);
    var tl = u || l ? 0 : R, tr = u || rt ? 0 : R, br = d || rt ? 0 : R, bl = d || l ? 0 : R;
    if (tl || tr || br || bl) { c2.fillStyle = matColor(world.base[r * COLS + c], r); c2.fillRect(x, y, CELL, CELL); }   // what the rounded-off corners reveal
    var path = tunnelPath(x, y, tl, tr, br, bl);
    c2.fillStyle = rgbOf(strataRGB(r), rowParams(r).tun[0], rowParams(r).tun[1]); c2.fill(path);
    if (!u) shadeEdge(c2, path, 0, y, 0, y + 9, 0.55);
    if (!l) shadeEdge(c2, path, x, 0, x + 6, 0, 0.34);
    if (!rt) shadeEdge(c2, path, x + CELL, 0, x + CELL - 6, 0, 0.34);
    if (!d) { shadeEdge(c2, path, 0, y + CELL, 0, y + CELL - 5, 0.28); c2.fillStyle = rowParams(r).lip; c2.fillRect(x + bl, y + CELL - 1.5, CELL - bl - br, 1.5); }   // the ledge catches the light
    if (u && l && !isOpen(c - 1, r - 1)) notch(c2, x, y, 1, 1);
    if (u && rt && !isOpen(c + 1, r - 1)) notch(c2, x + CELL, y, -1, 1);
    if (d && l && !isOpen(c - 1, r + 1)) notch(c2, x, y + CELL, 1, -1);
    if (d && rt && !isOpen(c + 1, r + 1)) notch(c2, x + CELL, y + CELL, -1, -1);
  }
  // stone: a chunky bevelled block, warm grey, most with a crack
  function drawStone(c2, c, r) {
    var x = c * CELL, y = r * CELL, h = hh(c, r), st = rowParams(r).stone, L = Math.round(st[0]) + h % 18, B = 3, S = CELL;
    c2.fillStyle = 'rgb(' + Math.round(L + st[1]) + ',' + Math.round(L + st[2]) + ',' + Math.round(L + st[3]) + ')'; c2.fillRect(x, y, S, S);
    c2.fillStyle = 'rgba(255,246,230,.22)'; poly(c2, [[x, y], [x + S, y], [x + S - B, y + B], [x + B, y + B], [x + B, y + S - B], [x, y + S]]); c2.fill();
    c2.fillStyle = 'rgba(18,12,8,.32)'; poly(c2, [[x + S, y], [x + S, y + S], [x, y + S], [x + B, y + S - B], [x + S - B, y + S - B], [x + S - B, y + B]]); c2.fill();
    c2.strokeStyle = 'rgba(12,9,7,.55)'; c2.lineWidth = 1; c2.strokeRect(x + 0.5, y + 0.5, S - 1, S - 1);
    if ((h >> 8) % 3 !== 0) {
      var a = 4 + (h >>> 10) % 11, b = 3 + (h >>> 14) % 12, e = 4 + (h >>> 18) % 11;   // >>> : hh() is unsigned, and a signed shift goes negative and draws the crack outside the cell
      c2.strokeStyle = 'rgba(28,22,18,.65)'; c2.lineWidth = 1; c2.beginPath(); c2.moveTo(x + a, y + 2); c2.lineTo(x + b, y + 9); c2.lineTo(x + e, y + 13); c2.lineTo(x + b + 2, y + S - 3); c2.stroke();
      c2.strokeStyle = 'rgba(255,248,235,.13)'; c2.beginPath(); c2.moveTo(x + a + 1, y + 2); c2.lineTo(x + b + 1, y + 9); c2.lineTo(x + e + 1, y + 13); c2.stroke();
    }
    c2.fillStyle = 'rgba(20,14,10,.3)'; c2.fillRect(x + 5 + (h >>> 4) % 10, y + 6 + (h >>> 7) % 9, 2, 1.5);
  }
  // rock: pale faceted slate, four planes meeting at an off-centre point, lit from the top
  function drawRock(c2, c, r) {
    var x = c * CELL, y = r * CELL, h = hh(c, r), L = 146 + h % 16, S = CELL, mx = x + 6 + (h >>> 4) % 9, my = y + 6 + (h >>> 8) % 9, i;
    var corner = [[x, y], [x + S, y], [x + S, y + S], [x, y + S]], tone = [38, -6, -32, 14];   // top, right, bottom, left
    for (i = 0; i < 4; i++) {
      var d = tone[i] + ((h >> (12 + i * 3)) & 7) - 3;
      poly(c2, [corner[i], corner[(i + 1) % 4], [mx, my]]); c2.fillStyle = 'rgb(' + (L + d) + ',' + (L + d + 10) + ',' + (L + d + 22) + ')'; c2.fill();
      c2.strokeStyle = 'rgba(14,26,44,.4)'; c2.lineWidth = 0.8; c2.stroke();
    }
    c2.strokeStyle = 'rgba(255,255,255,.5)'; c2.lineWidth = 1; c2.beginPath(); c2.moveTo(x + 2, y + 0.8); c2.lineTo(x + S - 2, y + 0.8); c2.stroke();
    c2.strokeStyle = 'rgba(10,20,40,.35)'; c2.beginPath(); c2.moveTo(x + 0.5, y + S - 0.5); c2.lineTo(x + S, y + S - 0.5); c2.stroke();
  }
  function renderChunk(ch) {
    var c2 = ch.ctx, c, r, i, x0 = ch.cx * CHPX, y0 = ch.cy * CHPX, rnd = rng32(ch.cx * 7919 + ch.cy * 104729 + 17), rB = Math.min(ROWS, ch.cy * CH + CH), cB = Math.min(COLS, ch.cx * CH + CH);
    c2.setTransform(res, 0, 0, res, -x0 * res, -y0 * res); c2.lineJoin = 'round';
    for (r = ch.cy * CH; r < rB; r++) { c2.fillStyle = rgbOf(strataRGB(r), 1, 0); c2.fillRect(x0, r * CELL, CHPX, CELL + 1); }
    // sediment: faint layer lines that line up across tile borders (they are a function of world x). Topsoil: wavy bands; stone depths: flat,
    // thin, closer layers; the deep: sparse jagged mineral veins. In a blend band every line is cut into one-cell pieces and each piece keeps the
    // style of the biome that cell belongs to (see cellKind), so the styles interleave instead of swapping at a row.
    for (r = ch.cy * CH; r < rB; r++) {
      var rw = biomeW(r), rk, by = r * CELL + hh(r, 5) % CELL, x, yy, pen, xs, step;
      for (rk = 0; rk < 3; rk++) {
        if (rw[rk] <= 0 || hh(r, 3) % [4, 3, 6][rk]) continue;
        if (rk === 2) { c2.strokeStyle = 'rgba(176,132,214,.2)'; c2.lineWidth = 1; step = 14; xs = Math.floor((x0 - 2) / 14) * 14; }
        else { c2.strokeStyle = hh(r, 9) & 1 ? 'rgba(0,0,0,.14)' : rgbaOf(rowParams(r).tint, rk ? 0.1 : 0.12); c2.lineWidth = rk ? 1 + hh(r, 11) % 2 * 0.5 : 1.5 + hh(r, 11) % 2; step = 16; xs = Math.floor((x0 - 2) / 16) * 16; }
        c2.beginPath(); pen = false;
        for (x = xs; x <= x0 + CHPX + (rk === 2 ? 14 : 18); x += step) {
          yy = rk === 2 ? by + ((hh(x / 14, r) % 9) - 4) * 0.8 : by + Math.sin(x * 0.021 + r * 1.3) * (rk ? 1.2 : 3);
          if (rw[rk] < 1 && cellKind(Math.floor((x - step / 2) / CELL), r) !== rk && cellKind(Math.floor(x / CELL), r) !== rk) { pen = false; continue; }
          if (pen) c2.lineTo(x, yy); else c2.moveTo(x, yy); pen = true;
        }
        c2.stroke();
      }
    }
    // broad soft tonal patches (kept wholly inside the tile so no seam shows), then pebbles
    for (i = 0; i < 6; i++) {
      var pr = 24 + rnd() * 22, px = x0 + pr + rnd() * (CHPX - 2 * pr), py = y0 + pr + rnd() * (CHPX - 2 * pr), dark = rnd() < 0.55, g = c2.createRadialGradient(px, py, 0, px, py, pr);
      g.addColorStop(0, dark ? 'rgba(0,0,0,.1)' : rgbaOf(rowParams(clamp(Math.floor(py / CELL), 0, ROWS - 1)).tint)); g.addColorStop(1, 'rgba(0,0,0,0)'); c2.fillStyle = g; c2.fillRect(px - pr, py - pr, pr * 2, pr * 2);
    }
    // grains: round pebbles in the topsoil, flat chips in the stone depths, many small dark granules in the deep (packed dirt)
    for (i = 0; i < 24; i++) {
      var qx = x0 + 3 + rnd() * (CHPX - 6), qy = y0 + 3 + rnd() * (CHPX - 6), qr = 1.3 + rnd() * 2.2, qa = rnd(), qc = Math.floor(qx / CELL), qrow = Math.floor(qy / CELL), pk;
      if (qc >= COLS || cells[qrow * COLS + qc] !== DIRT) continue;
      pk = cellKind(qc, qrow); if (i >= 16 && pk !== 2) continue;
      var rx = pk === 1 ? qr * 1.5 : pk === 2 ? qr * 0.6 : qr, ry = pk === 1 ? qr * 0.5 : pk === 2 ? qr * 0.6 : qr * 0.8, rot = pk === 1 ? (qa - 0.5) * 0.9 : 0;
      c2.fillStyle = 'rgba(0,0,0,.3)'; c2.beginPath(); c2.ellipse(qx + 0.6, qy + 1.1, rx, ry, rot, 0, 6.2832); c2.fill();
      c2.fillStyle = rgbOf(strataRGB(qrow), pk === 2 ? 1.45 : 1.3, 8); c2.beginPath(); c2.ellipse(qx, qy, rx, ry, rot, 0, 6.2832); c2.fill();
      if (pk === 0) { c2.fillStyle = 'rgba(255,240,220,.22)'; c2.beginPath(); c2.ellipse(qx - qr * 0.3, qy - qr * 0.3, qr * 0.4, qr * 0.3, 0, 0, 6.2832); c2.fill(); }
    }
    var v;
    for (r = ch.cy * CH; r < rB; r++) for (c = ch.cx * CH; c < cB; c++) { v = cells[r * COLS + c]; if (v === EMPTY) drawEmpty(c2, c, r); else if (v === STONE) drawStone(c2, c, r); else if (v === ROCK) drawRock(c2, c, r); }
    if (ch.cx * CH + CH > COLS) { c2.fillStyle = '#0a0807'; c2.fillRect(W, y0, x0 + CHPX - W, CHPX); }
  }
  function getChunk(cx, cy) {
    var k = cy * 16 + cx, ch = chunks.get(k);
    if (!ch) { var cv = document.createElement('canvas'); cv.width = cv.height = CHPX * res; ch = { cx: cx, cy: cy, cv: cv, ctx: cv.getContext('2d') }; renderChunk(ch); chunks.set(k, ch); }
    return ch;
  }
  // cells just opened: repaint each of them and every open cell around them (their walls, corners and shadows change), once each
  function repaint(opened) {
    var seen = {}, i, dr, dc, c, r, k, ch;
    for (i = 0; i < opened.length; i++) for (dr = -1; dr <= 1; dr++) for (dc = -1; dc <= 1; dc++) {
      c = opened[i][0] + dc; r = opened[i][1] + dr; k = r * COLS + c;
      if (seen[k] || !isOpen(c, r)) continue; seen[k] = 1;
      ch = chunks.get(Math.floor(r / CH) * 16 + Math.floor(c / CH)); if (ch) drawEmpty(ch.ctx, c, r);
    }
  }

  function resize() {
    vw = root.clientWidth || 1; vh = root.clientHeight || 1; dpr = Math.min(window.devicePixelRatio || 1, 2);
    // every device shows the whole shaft (W world px) across, and the whole band (ZONE_H) fits between the HUD and the controls. A screen wider than the shaft
    // (desktop) keeps the same view scaled up and fills the sides with dark shaft wall; a tall phone has spare room under the band, which shows the ground ahead.
    scale = Math.max(0.3, Math.min(vw / W, (vh - PAD_TOP - (vw >= vh ? 40 : PAD_BOTTOM)) / ZONE_H));
    ox = Math.round((vw - W * scale) / 2); boardH = elBoard.offsetHeight || 0;
    var nr = Math.min(2, Math.ceil(scale * dpr)); if (nr !== res) { res = nr; chunks.clear(); rubblePat = null; }
    canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
    if (!stick) { elStick.style.left = '76px'; elStick.style.top = (vh - 84) + 'px'; }
  }

  function drawItem(it, now) {
    var x = it.x, y = it.y, grow = 1;
    if (t < it.readyAt) { // in the air: popped out of the dirt, or shot up from the floor
      var k = clamp(1 - (it.readyAt - t) / it.flight, 0, 1), e = 1 - (1 - k) * (1 - k), hop = Math.sin(k * Math.PI);
      if (it.appear) { x = it.x; y = it.y; grow = k < 0.7 ? k / 0.7 * 1.25 : 1.25 - (k - 0.7) / 0.3 * 0.25; }   // grows in place, with a small overshoot
      else { x = it.sx + (it.x - it.sx) * e; y = it.sy + (it.y - it.sy) * e - hop * 14; grow = 1 + hop * 0.5; }
    }
    var busy = it.busy !== undefined ? t - it.busy : 1;   // a bubble touched with a full slot: quick sideways shudder and a dim
    if (busy < 0.35) { x += Math.sin(busy * 70) * 2.2 * (1 - busy / 0.35); ctx.globalAlpha *= 0.6; }
    var s = sprites[it.type]; ctx.save(); ctx.translate(x, y); ctx.scale(grow, grow); ctx.drawImage(s.cv, -s.half, -s.half, s.half * 2, s.half * 2); ctx.restore(); if (busy < 0.35) ctx.globalAlpha /= 0.6;
  }
  // A tracked drill vehicle, drawn facing +x: tracks, a coloured hull with a dark cab at the back, and a conical steel bit with
  // screw threads that spin faster while it is cutting. Player colour is the dominant colour of the whole machine.
  function drawPlayer(p, now) {
    var v = p.v; if (!v) v = p.v = { x: p.x, y: p.y, ph: 0, bit: 0, ang: Math.atan2(p.fy, p.fx), t: now };
    var dt = clamp(now - v.t, 0, 0.05), mv = Math.min(8, hyp(p.x - v.x, p.y - v.y)), k, ta = Math.atan2(p.fy, p.fx);
    v.t = now; v.x = p.x; v.y = p.y; v.ph += mv; v.bit += (p.digging ? 40 : mv > 0.05 ? 9 : 1.5) * dt;
    v.ang += Math.atan2(Math.sin(ta - v.ang), Math.cos(ta - v.ang)) * Math.min(1, dt * 18);
    var ang = v.ang + (p.stunT > 0 ? now * 14 : 0);
    ctx.save(); ctx.translate(p.x + 2.2, p.y + 3.2); ctx.rotate(ang);   // soft ground shadow
    ctx.fillStyle = 'rgba(0,0,0,.32)'; rrect(ctx, -11, -9.5, 19, 19, 4); ctx.fill(); ctx.beginPath(); ctx.moveTo(8, -6.5); ctx.lineTo(25, 0); ctx.lineTo(8, 6.5); ctx.fill();
    ctx.restore();
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(ang); ctx.lineJoin = 'round';
    if (p.boostT > 0) {   // exhaust: tracks the boost, nothing more
      ctx.fillStyle = 'rgba(255,170,60,.92)'; ctx.beginPath(); ctx.moveTo(-10, -4); ctx.lineTo(-19 - Math.random() * 6, 0); ctx.lineTo(-10, 4); ctx.fill();
      ctx.fillStyle = '#FFF1B8'; ctx.beginPath(); ctx.moveTo(-10, -2); ctx.lineTo(-14 - Math.random() * 3, 0); ctx.lineTo(-10, 2); ctx.fill();
    }
    for (var side = -1; side <= 1; side += 2) {   // tracks with moving treads
      var ty = side < 0 ? -9.5 : 5.3;
      ctx.fillStyle = '#1b1816'; rrect(ctx, -11, ty, 19, 4.2, 1.6); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.17)'; for (k = 0; k < 5; k++) ctx.fillRect(-10.5 + (((k * 4 - v.ph) % 19) + 19) % 19 * 0.95, ty + 0.6, 1.2, 3);
    }
    // hull
    ctx.fillStyle = p.color; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = 1; rrect(ctx, -10, -6.6, 18.5, 13.2, 3.4); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,.2)'; rrect(ctx, -9.5, 1, 17.5, 5.2, 2.6); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.28)'; rrect(ctx, -8, -5.6, 14, 2.2, 1.1); ctx.fill();
    ctx.fillStyle = 'rgba(10,14,16,.84)'; rrect(ctx, -8.6, -3.8, 7.6, 7.6, 2.2); ctx.fill();            // cab
    ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(-7.6, -2.8); ctx.lineTo(-4.4, -2.8); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,.4)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(2, -3.4); ctx.lineTo(5.2, 0); ctx.lineTo(2, 3.4); ctx.stroke();   // hood chevron: which way is front
    // collar + bit
    ctx.fillStyle = '#3b4248'; ctx.fillRect(8, -5.2, 3, 10.4);
    ctx.fillStyle = '#d3dae0'; ctx.beginPath(); ctx.moveTo(11, -7.2); ctx.lineTo(26, 0); ctx.lineTo(11, 0); ctx.fill();
    ctx.fillStyle = '#8a949c'; ctx.beginPath(); ctx.moveTo(11, 7.2); ctx.lineTo(26, 0); ctx.lineTo(11, 0); ctx.fill();
    ctx.strokeStyle = 'rgba(35,42,48,.8)'; ctx.lineWidth = 1.3;
    for (k = 0; k < 4; k++) {
      var u = (k / 4 + v.bit * 0.25) % 1, bx = 11 + u * 13, h0 = 7.2 * (1 - (bx - 11) / 15), bx2 = bx + 2.2, h1 = 7.2 * (1 - (bx2 - 11) / 15);
      if (h1 < 0.8) continue; ctx.beginPath(); ctx.moveTo(bx, -h0); ctx.lineTo(bx2, h1); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(25,30,36,.75)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(11, -7.2); ctx.lineTo(26, 0); ctx.lineTo(11, 7.2); ctx.stroke();
    ctx.restore();
    if (p.shieldT > 0) {   // shield: a ring while it lasts, blinking in its last second
      var al = p.shieldT < 1 ? 0.35 + 0.4 * Math.abs(Math.sin(now * 12)) : 0.85;
      ctx.fillStyle = 'rgba(111,195,255,' + al * 0.14 + ')'; ctx.strokeStyle = 'rgba(150,215,255,' + al + ')'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(p.x, p.y, R_BODY + 8, 0, 6.2832); ctx.fill(); ctx.stroke();
    }
    if (p.magnetT > 0) {   // the magnet's reach: a thin ring at exactly MAGNET_R while it lasts, blinking in its last second
      var ma = p.magnetT < 1 ? 0.3 + 0.35 * Math.abs(Math.sin(now * 12)) : 0.6;
      ctx.strokeStyle = 'rgba(229,107,217,' + ma + ')'; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(p.x, p.y, MAGNET_R, 0, 6.2832); ctx.stroke();
    }
    if (p !== me) {
      if (watch && p === fol) { ctx.strokeStyle = 'rgba(239,236,231,.7)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p.x, p.y, R_BODY + 6, 0, 6.2832); ctx.stroke(); }   // the drill being followed
      ctx.font = '600 10px Assistant,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,8,7,.75)'; ctx.fillStyle = 'rgba(239,236,231,.92)';
      ctx.strokeText(p.name, p.x, p.y - R_BODY - 11); ctx.fillText(p.name, p.x, p.y - R_BODY - 11);
    } else { ctx.fillStyle = '#EFECE7'; ctx.strokeStyle = 'rgba(10,8,7,.7)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(p.x - 4.5, p.y - R_BODY - 15); ctx.lineTo(p.x + 4.5, p.y - R_BODY - 15); ctx.lineTo(p.x, p.y - R_BODY - 9); ctx.closePath(); ctx.stroke(); ctx.fill(); }
    if (p.stunT > 0) { ctx.fillStyle = '#FFD166'; for (var s = 0; s < 3; s++) { var a = now * 6 + s * 2.094; ctx.fillRect(p.x + Math.cos(a) * 13 - 1.5, p.y - 14 + Math.sin(a) * 4 - 1.5, 3, 3); } }
  }
  // a held power-up, shown to everyone above the drill (above its name tag or 'you' marker), always upright; it pops in when gained
  function drawHeld(p) {
    var age = t - p.gotAt, k = age < 0.15 ? 0.45 + 0.55 * age / 0.15 : 1, sp = sprites['i' + p.power], x = p.x, y = p.y - R_BODY - 31;
    ctx.save(); ctx.translate(x, y); ctx.scale(k, k); ctx.drawImage(sp.cv, -sp.half, -sp.half, sp.half * 2, sp.half * 2); ctx.restore();
  }
  // a bomb in flight: position and hop are pure functions of the clock; the shadow and the landing ring stay on the ground path
  function bombK(b) { return clamp((t - b.t0) / b.fuse, 0, 1); }
  function drawBombGround(b) {
    var k = bombK(b), hop = Math.sin(k * Math.PI), x = b.x0 + (b.x1 - b.x0) * k, y = b.y0 + (b.y1 - b.y0) * k, a = clamp((k - 0.64) / 0.36, 0, 1);
    if (a > 0) { ctx.strokeStyle = 'rgba(255,120,100,' + 0.6 * a + ')'; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(b.x1, b.y1, BOMB_R, 0, 6.2832); ctx.stroke(); }
    ctx.fillStyle = 'rgba(0,0,0,' + (0.34 - 0.14 * hop) + ')'; ctx.beginPath(); ctx.ellipse(x + 1, y + 3, 8 - 2.5 * hop, 4.6 - 1.5 * hop, 0, 0, 6.2832); ctx.fill();
  }
  function drawBombAir(b, now) {
    var k = bombK(b), hop = Math.sin(k * Math.PI), x = b.x0 + (b.x1 - b.x0) * k, y = b.y0 + (b.y1 - b.y0) * k - hop * BOMB_HOP, sc = 0.72 + 0.3 * hop, sp = sprites.bomb, i, f = Math.floor(now * 30);
    ctx.save(); ctx.translate(x, y); ctx.scale(sc, sc); ctx.drawImage(sp.cv, -sp.half, -sp.half, sp.half * 2, sp.half * 2);
    ctx.fillStyle = '#FFD166';   // a few flecks leaving the lit fuse
    for (i = 0; i < 3; i++) { var h = hh(f, i), fa = (h % 628) / 100, fr = 2 + (h >>> 10) % 5; ctx.globalAlpha = 0.85 - i * 0.22; ctx.fillRect(5 + Math.cos(fa) * fr - 0.7, -12.5 + Math.sin(fa) * fr - 0.7, 1.4, 1.4); }
    ctx.restore(); ctx.globalAlpha = 1;
  }
  function viewTop() { return ceilY(t) - PAD_TOP / scale; }   // world y at the top of the screen
  // tiling textures for the cave-in rubble and the locked floor; rebuilt when the tile resolution changes
  function makePatterns() {
    var S = 192, cv = document.createElement('canvas'), g = cv.getContext('2d'), rnd = rng32(99), i, j, n, a, dx, dy;
    cv.width = cv.height = S * res; g.setTransform(res, 0, 0, res, 0, 0); g.lineJoin = 'round'; g.fillStyle = '#1a1310'; g.fillRect(0, 0, S, S);
    var shades = ['#120c0a', '#1f1613', '#2a1f19', '#17100e'];
    for (i = 0; i < 48; i++) {
      var cx = rnd() * S, cy = rnd() * S, rad = 8 + rnd() * 15, pts = [], fill = shades[Math.floor(rnd() * 4)]; n = 6 + Math.floor(rnd() * 3);
      for (j = 0; j < n; j++) { a = (j + rnd() * 0.5) * 6.2832 / n; pts.push([Math.cos(a) * rad * (0.7 + rnd() * 0.4), Math.sin(a) * rad * (0.6 + rnd() * 0.4)]); }
      for (dx = -S; dx <= S; dx += S) for (dy = -S; dy <= S; dy += S) {
        if (cx + dx < -30 || cx + dx > S + 30 || cy + dy < -30 || cy + dy > S + 30) continue;
        g.save(); g.translate(cx + dx, cy + dy); poly(g, pts); g.fillStyle = fill; g.fill(); g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 1; g.stroke();
        g.strokeStyle = 'rgba(255,225,200,.1)'; g.beginPath(); for (j = 0; j < n; j++) { var q = pts[j], q2 = pts[(j + 1) % n]; if ((q[1] + q2[1]) / 2 < -rad * 0.2) { g.moveTo(q[0], q[1]); g.lineTo(q2[0], q2[1]); } } g.stroke(); g.restore();
      }
    }
    rubblePat = ctx.createPattern(cv, 'repeat'); if (rubblePat.setTransform) rubblePat.setTransform(new DOMMatrix([1 / res, 0, 0, 1 / res, 0, 0]));
  }
  // an irregular boulder: 8 corners with fixed jitter per boulder, turned by its roll angle
  function boulder(x, y, rad, ang, k, dy) {
    var i, a, rr; ctx.beginPath();
    for (i = 0; i < 8; i++) { a = ang + i * 0.7854; rr = rad * (0.8 + 0.2 * ((hh(k, i) % 100) / 100)); if (i) ctx.lineTo(x + Math.cos(a) * rr, y + dy + Math.sin(a) * rr); else ctx.moveTo(x + Math.cos(a) * rr, y + dy + Math.sin(a) * rr); }
    ctx.closePath();
  }
  function draw(now) {
    var viewW = W, viewH = vh / scale, i, p;
    // camera: the whole shaft is always in view, centred; vertically it is locked to the band, PAD_TOP CSS px above
    // the cave-in front, whatever the drill does. At the start that shows world above y = 0, which the rubble fill below covers.
    var sx = shake > 0.3 ? (Math.random() - 0.5) * shake : 0, sy = shake > 0.3 ? (Math.random() - 0.5) * shake : 0;
    var left = sx, top = viewTop() + sy;
    if (!rubblePat) makePatterns();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#241710'; ctx.fillRect(0, 0, vw, vh);
    ctx.save(); ctx.beginPath(); ctx.rect(ox, 0, viewW * scale, vh); ctx.clip();   // the world is drawn only inside its view; the rest is the dark wall
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, (ox - left * scale) * dpr, -top * scale * dpr);
    var cx0 = Math.max(0, Math.floor(left / CHPX)), cx1 = Math.min(Math.ceil(COLS / CH) - 1, Math.floor((left + viewW) / CHPX)), cy0 = Math.max(0, Math.floor(top / CHPX)), cy1 = Math.min(Math.ceil(ROWS / CH) - 1, Math.floor((top + viewH) / CHPX)), cx, cy;
    chunks.forEach(function (ch, k) { if (ch.cy < cy0 - 1 || ch.cy > cy1 + 1) chunks.delete(k); });   // drills only go down: drop tiles that scrolled away
    for (cy = cy0; cy <= cy1; cy++) for (cx = cx0; cx <= cx1; cx++) ctx.drawImage(getChunk(cx, cy).cv, cx * CHPX, cy * CHPX, CHPX + 0.5, CHPX + 0.5); // half a pixel of overlap hides tile seams at fractional zoom
    var gw;   // the shaft walls shade inward, so the play field reads as a cut through the ground
    gw = ctx.createLinearGradient(0, 0, 14, 0); gw.addColorStop(0, 'rgba(0,0,0,.5)'); gw.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = gw; ctx.fillRect(0, top, 14, viewH);
    gw = ctx.createLinearGradient(W, 0, W - 14, 0); gw.addColorStop(0, 'rgba(0,0,0,.5)'); gw.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = gw; ctx.fillRect(W - 14, top, 14, viewH);
    // below the locked floor the world simply continues at full brightness; only a thin line marks the floor
    var fy = floorY(t), cyl = ceilY(t);
    if (fy < top + viewH) {
      ctx.fillStyle = 'rgba(150,225,212,.6)'; ctx.fillRect(left, fy - 1, viewW, 2);
    }
    drawPreviews();
    var r0 = clamp(Math.floor(top / CELL) - 1, 0, ROWS - 1), r1 = clamp(Math.floor((top + viewH) / CELL) + 1, 0, ROWS - 1), r, list, it;
    var deadY = cyl + R_BODY + STRIP_BAND;   // items above this line cannot be collected (unless shielded): drawn faint
    for (r = r0; r <= r1; r++) {
      list = world.byRow[r];
      for (i = 0; i < list.length; i++) { it = list[i]; if (!it.taken && it.y > cyl - 10) { var dim = it.y < deadY && me.shieldT <= 0; if (dim) ctx.globalAlpha = 0.4; drawItem(it, now); if (dim) ctx.globalAlpha = 1; } }
    }
    for (i = 0; i < bombs.length; i++) drawBombGround(bombs[i]);
    for (i = 0; i < pulls.length; i++) drawPull(pulls[i]);
    for (i = players.length - 1; i >= 0; i--) { p = players[i]; if (!p.left && p.y > top - 40 && p.y < top + viewH + 40) { if (p.away) ctx.globalAlpha = 0.4; drawPlayer(p, now); ctx.globalAlpha = 1; } }
    for (i = 0; i < bombs.length; i++) drawBombAir(bombs[i], now);
    for (i = players.length - 1; i >= 0; i--) { p = players[i]; if (!p.left && p.power && p.y > top - 60 && p.y < top + viewH + 60) drawHeld(p); }
    var big;
    for (i = 0; i < parts.length; i++) {
      p = parts[i]; big = clamp(p.life / p.max, 0, 1); ctx.globalAlpha = big; ctx.fillStyle = p.color;
      if (p.shard) { var z = p.size * (0.5 + 0.5 * big); ctx.beginPath(); ctx.moveTo(p.x, p.y - z * 1.3); ctx.lineTo(p.x + z * 0.8, p.y); ctx.lineTo(p.x, p.y + z * 1.3); ctx.lineTo(p.x - z * 0.8, p.y); ctx.closePath(); ctx.fill(); }
      else if (p.txt) { ctx.font = '800 ' + Math.round(clamp(16 / scale, 16, 34)) + 'px Assistant,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3.5 / scale; ctx.strokeStyle = 'rgba(10,8,7,.8)'; ctx.strokeText(p.txt, p.x, p.y); ctx.fillText(p.txt, p.x, p.y); }
      else if (p.star) { var sz = p.size * (0.4 + 0.6 * big), th = sz * 0.22; ctx.beginPath(); ctx.moveTo(p.x, p.y - sz); ctx.lineTo(p.x + th, p.y - th); ctx.lineTo(p.x + sz, p.y); ctx.lineTo(p.x + th, p.y + th); ctx.lineTo(p.x, p.y + sz); ctx.lineTo(p.x - th, p.y + th); ctx.lineTo(p.x - sz, p.y); ctx.lineTo(p.x - th, p.y - th); ctx.closePath(); ctx.fill(); }
      else ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;
    // the cave-in: heavy rubble over everything above the line. The only warm light in the picture is the band that actually pushes.
    if (cyl > top) {
      ctx.fillStyle = rubblePat; ctx.fillRect(left, top - 20, viewW, cyl - top + 20);
      var g = ctx.createLinearGradient(0, cyl - 4, 0, cyl + PUSH_BAND + R_BODY); g.addColorStop(0, 'rgba(242,106,59,.55)'); g.addColorStop(0.2, 'rgba(242,106,59,.18)'); g.addColorStop(1, 'rgba(242,106,59,0)');
      ctx.fillStyle = g; ctx.fillRect(left, cyl - 4, viewW, PUSH_BAND + R_BODY + 4);   // exactly the band that pushes
      var x, kx;   // two rows of boulders along the front, fixed in world x; each turns by distance / radius (rolling without slipping)
      for (x = Math.floor(left / 30) * 30 - 15; x <= left + viewW + 30; x += 30) { kx = Math.round(x / 30) & 63; boulder(x, cyl - 15, 17, cyl / 17 + kx * 1.9, kx, 0); ctx.fillStyle = '#0d0908'; ctx.fill(); }
      for (x = Math.floor(left / 22) * 22; x <= left + viewW + 22; x += 22) {
        kx = Math.round(x / 22) & 63; var ra = cyl / 13 + kx * 2.3;
        boulder(x, cyl - 3, 13, ra, kx + 64, 1.8); ctx.fillStyle = 'rgba(255,125,70,.6)'; ctx.fill();      // the hot underside
        boulder(x, cyl - 3, 13, ra, kx + 64, 0); ctx.fillStyle = '#271c17'; ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.moveTo(x, cyl - 3); for (i = 0; i < 3; i++) ctx.lineTo(x + Math.cos(ra + i * 0.7854) * 12, cyl - 3 + Math.sin(ra + i * 0.7854) * 12); ctx.closePath(); ctx.fill();
      }
    }
    ctx.restore();
    fxDraw(left, top); eventMarkers(left, top);
  }
  // a diamond claimed by a magnet: it accelerates into the drill (position is a pure function of the clock) and leaves a short faint trail
  function drawPull(pl) {
    var k = clamp((t - pl.t0) / PULL_SEC, 0, 1), k2 = clamp(k - 0.22, 0, 1), dx = pl.p.x - pl.x0, dy = pl.p.y - pl.y0, x = pl.x0 + dx * k * k, y = pl.y0 + dy * k * k, s = sprites[pl.type], sc = 1 - 0.45 * k;
    ctx.strokeStyle = 'rgba(124,240,220,' + 0.4 * (1 - k) + ')'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(pl.x0 + dx * k2 * k2, pl.y0 + dy * k2 * k2); ctx.lineTo(x, y); ctx.stroke();
    ctx.save(); ctx.translate(x, y); ctx.scale(sc, sc); ctx.drawImage(s.cv, -s.half, -s.half, s.half * 2, s.half * 2); ctx.restore();
  }
  // The preview of an event, from its title until it arrives: a plain ring on the ground where it will happen, in the event's colour with a small icon of what is coming,
  // fixed in world coordinates (it scrolls with the ground), fading in and pulsing on the beats of the 3-2-1. Drawn in the world layer, over the terrain and under the drills.
  // It marks the area only: nothing is collectable before the event arrives.
  function drawPreviews() {
    var k, ev, pv, col, g, lw = 1 / scale, f;
    for (k = 0; k < evs.length; k++) {
      ev = evs[k]; pv = previewTimeline(ev.ta, t); if (!pv.on) continue;
      col = FX_PAL[ev.kind].col; g = 1 + 0.05 * pv.pulse; ctx.globalAlpha = pv.fade * (0.78 + 0.22 * pv.pulse); ctx.lineJoin = 'round';
      ctx.beginPath();
      if (ev.kind === 'gold') for (var ci = 0; ci < ev.clusters.length; ci++) { ctx.moveTo(ev.clusters[ci].x + RUSH_CR * g, ev.clusters[ci].y); ctx.arc(ev.clusters[ci].x, ev.clusters[ci].y, RUSH_CR * g, 0, 6.2832); }   // one circle per cluster
      else ctx.ellipse(ev.x, ev.y, ev.rx * g, ev.ry * g, 0, 0, 6.2832);
      ctx.strokeStyle = 'rgba(10,8,7,.8)'; ctx.lineWidth = 5 * lw; ctx.stroke(); ctx.strokeStyle = col; ctx.lineWidth = 2.2 * lw; ctx.stroke();
      if (ev.kind === 'surge') {   // a plain power orb: a disc with a dark rim and a pale highlight
        ctx.beginPath(); ctx.arc(ev.x, ev.y, 9 * lw, 0, 6.2832); ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = 'rgba(10,8,7,.85)'; ctx.lineWidth = 2 * lw; ctx.stroke();
        ctx.beginPath(); ctx.arc(ev.x - 3 * lw, ev.y - 3 * lw, 2.6 * lw, 0, 6.2832); ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.fill();
      } else {
        var sp = sprites[ev.kind === 'gold' ? 'gem' : 'big']; f = (ev.kind === 'gold' ? 22 : 30) * lw / (sp.half * 2);
        if (ev.kind === 'gold') ev.clusters.forEach(function (c) { ctx.drawImage(sp.cv, c.x - sp.half * f, c.y - sp.half * f, sp.half * 2 * f, sp.half * 2 * f); });
        else ctx.drawImage(sp.cv, ev.x - sp.half * f, ev.y - sp.half * f, sp.half * 2 * f, sp.half * 2 * f);
      }
    }
    ctx.globalAlpha = 1;
  }
  // Where an event is when it is off the screen: a plain chevron on the edge of the view pointing to it, in the event's colour. It starts with the title and, for a Gold
  // Rush or a Power Surge, goes on while enough of the cluster is still uncollected. It keeps clear of the board, the controls and the HUD.
  function eventMarkers(left, top) {
    var k, ev, i, n, sx, sy, x, y, a, deadY = ceilY(t) + R_BODY + STRIP_BAND, lo = PAD_TOP + 10, hi = vh - (vw >= vh ? 40 : PAD_BOTTOM) - 10, pre, pv;
    for (k = 0; k < evs.length; k++) {
      ev = evs[k]; pre = t >= ev.ta - RUSH_LEAD && t < ev.ta;
      if (!pre) {
        if (ev.kind === 'jackpot' || t < ev.ta || t >= ev.ta + ev.live) continue;
        n = 0; for (i = 0; i < ev.items.length; i++) if (!ev.items[i].taken && ev.items[i].y > deadY) n++;
        if (n < 4) continue;
      }
      sx = ox + (ev.x - left) * scale; sy = (ev.y - top) * scale;
      x = sx; y = clamp(sy, lo, hi);   // the whole shaft is always across the screen, so only the vertical position can be off-screen
      if (x === sx && y === sy) continue;
      if (x > vw - 150) y = Math.max(y, boardH + 30);
      a = Math.atan2(sy - y, sx - x); pv = pre ? previewTimeline(ev.ta, t).fade : 1;
      ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr); ctx.rotate(a); ctx.lineCap = ctx.lineJoin = 'round'; ctx.globalAlpha = pv;
      ctx.beginPath(); ctx.moveTo(-6, -11); ctx.lineTo(4, 0); ctx.lineTo(-6, 11);
      ctx.strokeStyle = 'rgba(10,8,7,.75)'; ctx.lineWidth = 5.5; ctx.stroke(); ctx.strokeStyle = FX_PAL[ev.kind].col; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.globalAlpha = 1; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  // ── input ──
  var STICK_R = 40, STICK_EDGE = 24, STICK_MIN = 16, STICK_DEAD = 0.18;
  function onDown(e) {
    if (watch) { if (phase !== 'over' && !elEnd.contains(e.target)) { cycleFol(); e.preventDefault(); } return; }   // a watcher only taps to switch drills
    if (e.target === elPower || elPower.contains(e.target)) { usePower(me); e.preventDefault(); return; }
    if (elExit.contains(e.target) || elAlone.contains(e.target) || elLeave.contains(e.target)) return;
    if (phase === 'over' || elEnd.contains(e.target)) return;
    if (e.pointerType === 'mouse') { onMouseDown(e); return; }
    if (stick) return;
    var b = root.getBoundingClientRect(); stick = { id: e.pointerId, x: e.clientX - b.left, y: e.clientY - b.top };
    elStick.style.left = stick.x + 'px'; elStick.style.top = stick.y + 'px'; elStick.classList.add('on'); e.preventDefault();
  }
  function onMove(e) {
    if (mouse && e.pointerId === mouse.id) { var mb = root.getBoundingClientRect(); mouse.sx = e.clientX - mb.left; mouse.sy = e.clientY - mb.top; return; }
    if (!stick || e.pointerId !== stick.id) return;
    // Full speed is reached STICK_R px from where the thumb landed, but the thumb cannot go past the edge of the screen: in each
    // direction the full-speed distance is shortened to the room that is really left (minus STICK_EDGE, the bezel / gesture bar), so a
    // touch low on the screen can still reach full speed downward (never less than STICK_MIN px of travel, to avoid a hair trigger).
    var b = root.getBoundingClientRect(), dx = e.clientX - b.left - stick.x, dy = e.clientY - b.top - stick.y;
    var rx = clamp(dx >= 0 ? vw - STICK_EDGE - stick.x : stick.x - STICK_EDGE, STICK_MIN, STICK_R), ry = clamp(dy >= 0 ? vh - STICK_EDGE - stick.y : stick.y - STICK_EDGE, STICK_MIN, STICK_R);
    var nx = dx / rx, ny = dy / ry, m = hyp(nx, ny);
    if (m > 1) { nx /= m; ny /= m; m = 1; }
    elKnob.style.transform = 'translate(' + nx * STICK_R + 'px,' + ny * STICK_R + 'px)';
    if (m < STICK_DEAD) { input.x = 0; input.y = 0; } else { input.x = nx; input.y = ny; }
  }
  function onUp(e) {
    if (mouse && e.pointerId === mouse.id) { mouse = null; return; }
    if (!stick || e.pointerId !== stick.id) return;
    stick = null; input.x = 0; input.y = 0; elKnob.style.transform = ''; elStick.classList.remove('on');
    elStick.style.left = '76px'; elStick.style.top = (vh - 84) + 'px';
  }
  // mouse: hold the left button and the drill heads for the cursor (full speed MOUSE_FULL world px or more away, easing in closer); right button uses the power
  var MOUSE_FULL = 40, MOUSE_DEAD = 4;
  function mouseInput(p) {
    var wx = (mouse.sx - ox) / scale, wy = mouse.sy / scale + viewTop(), dx = wx - p.x, dy = wy - p.y, d = hyp(dx, dy);
    if (d < MOUSE_DEAD) return { x: 0, y: 0 };
    var k = Math.min(1, d / MOUSE_FULL) / d; return { x: dx * k, y: dy * k };
  }
  function onMouseDown(e) {
    if (e.button === 2) { if (phase === 'play') usePower(me); e.preventDefault(); return; }
    if (e.button !== 0) return;
    var b = root.getBoundingClientRect(); mouse = { id: e.pointerId, sx: e.clientX - b.left, sy: e.clientY - b.top };
    try { root.setPointerCapture(e.pointerId); } catch (er) {}
    e.preventDefault();
  }
  var MOVE_KEYS = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, KeyW: 1, KeyA: 1, KeyS: 1, KeyD: 1 };
  function onKey(e) {
    if (!running || watch) return;
    if (e.code === 'Escape') { if (e.type === 'keydown' && !e.repeat && phase !== 'over') setLeave(!leaveOpen); e.preventDefault(); return; }
    if (e.code === 'Space') { if (e.type === 'keydown' && !e.repeat) usePower(me); e.preventDefault(); return; }
    if (!MOVE_KEYS[e.code]) return;
    keys[e.code] = e.type === 'keydown'; e.preventDefault();
  }
  function onBlur() { for (var k in keys) keys[k] = false; mouse = null; }   // a key held while the window loses focus never gets its keyup
  root.addEventListener('pointerdown', onDown); root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerup', onUp); root.addEventListener('pointercancel', onUp);
  root.addEventListener('contextmenu', function (e) { if (!watch) e.preventDefault(); });   // the right button is the power button
  window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey); window.addEventListener('resize', resize); window.addEventListener('blur', onBlur);
  if (online) elEnd.classList.add('online');   // online, what comes after the results is the host page's job (onEnd)
  $('.dig-end button').addEventListener('click', function () { if (!online) newMatch((Math.random() * 1e9) | 0); });
  elExit.addEventListener('click', function () { setLeave(true); });
  $('.dig-leave .stay').addEventListener('click', function () { setLeave(false); });
  $('.dig-leave .out').addEventListener('click', doLeave);
  elAlone.addEventListener('click', doLeave);
  elLeave.addEventListener('click', function (e) { if (e.target === elLeave) setLeave(false); });

  // ══ ONLINE MODE ═════════════════════════════════════════════════════════════════════════════════════════════
  // The network adapter `opts.net` (implemented by dig-net.js; the tests use a fake). Everything is fire-and-forget; the adapter queues, retries and keeps the q counters.
  //   net.sendPose({x, y, fx, fy, f})         my latest pose (x,y rounded to 0.1, fx,fy to 0.01); f = flag bits (1 boost, 2 shield, 4 magnet, 8 stunned, 16 digging, bits 5-7 = held power 0 none, 1 boost, 2 shield, 3 bomb, 4 magnet)
  //   net.claim(id, x, y)                     claim item `id` while at (x, y). Always preceded by a fresh sendPose.
  //   net.pop(id, x, y)                       pop-out of base item `id`
  //   net.usePower(src, kind, x, y, fx, fy)   use the power taken from bubble `src` (only called after the adapter delivered my own claim on `src`). Preceded by a fresh sendPose.
  //   net.leave(won)                          explicit leave; `won` is only a hint
  //   net.hash(str)                           DigCore.matchHash of my world, once
  //   net.on(name, cb) -> off()               subscribe; names and payloads (all `at` = server ms; every event is also delivered for my OWN writes - the echo is the ack):
  //       'pose'  {uid, x, y, fx, fy, f, at}          (remote players only is fine)
  //       'claim' {uid, id, x, y, at}   'pop' {uid, id, x, y, at}   'use' {uid, src, k, x, y, fx, fy, at}   'leave' {uid, at, won}   'hash' {uid, h}
  //     Events may arrive late, out of order or twice (idempotent); after a reconnect the adapter replays what was missed.
  //       'reject' {kind:'c'|'o', id}                  optional: my write was dropped or refused (offline, rules); the claim/pop is withdrawn locally. Without it, an unacknowledged claim/pop is withdrawn after 4 s.
  //   net.connected() -> bool                 optional; false suppresses the 20 s no-pose "left" rule (my own outage must not make everybody look gone)
  // opts: clock() -> server ms (offset corrected), t0 (server ms of the match start, cfg t0), resolve(input) (default DigCore.resolveMatch), onNeedResult(), onEnd(result), onLeave(info), dev (show the hash warning).
  var pristine = null, pendingOfficial = null, myHash = '', hashes = {}, unacked = [], lastExpire = 0;
  function tOf(at) { return (at - t0Ms - LEAD_MS) / 1000; }
  function r1(v) { return Math.round(v * 10) / 10; }
  function r2(v) { return Math.round(v * 100) / 100; }
  function connected() { return !net || !net.connected || net.connected(); }
  function initOnline() {
    L = { c: {}, o: {}, e: {}, l: {}, p: {} }; tried = {}; acked = {}; useQ = null; lostSeen = {}; claimsMap = {}; lastRes = null; dirty = false; lastResolve = -1e9; resolveCost = 0; checkUntil = 0; official = null; pendingOfficial = null; claimsCount = 0; hashMismatch = null; lastPoseSent = -1e9; lastPoseV = null; hashes = {};
    handlers = { pose: onPose, claim: onClaim, pop: onPop, use: onUse, leave: onLeave, hash: onHash, reject: onReject };
    unacked = [];
    Object.keys(handlers).forEach(function (k) { var off = net.on(k, handlers[k]); if (typeof off === 'function') offs.push(off); });
    myHash = C.matchHash(world, matchSeed, matchN);
    if (!watch) try { net.hash(myHash); } catch (e) {}
  }
  // an item by id, whether or not it has spawned in my sim yet (waves and events are pure functions of the seed)
  function itemOf(id) {
    var o = C.originOfId(id), list, i;
    if (o.kind === 'base') return world.items[id] && world.items[id].id === id ? world.items[id] : null;
    if (o.kind === 'wave') list = o.k >= 1 && o.k <= 120 ? waveItems(o.k) : [];
    else list = evs[o.k] ? evs[o.k].items : [];
    for (i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  // ── poses ──
  function poseFlags() { return (me.boostT > 0 ? 1 : 0) | (me.shieldT > 0 ? 2 : 0) | (me.magnetT > 0 ? 4 : 0) | (me.stunT > 0 ? 8 : 0) | (me.digging ? 16 : 0) | ((me.power ? POWERS.indexOf(me.power) + 1 : 0) << 5); }
  function sendPoseNow() {
    if (watch) return;
    var f = poseFlags(); lastPoseV = { x: me.x, y: me.y, f: f, fx: me.fx, fy: me.fy }; lastPoseSent = clock(); L.p[me.uid] = { at: lastPoseSent };
    net.sendPose({ x: r1(me.x), y: r1(me.y), fx: r2(me.fx), fy: r2(me.fy), f: f });
  }
  function poseTick(nowMs) {   // ~8 Hz while moving or when a flag changes, a 1 Hz keep-alive otherwise
    if (watch || me.left || nowMs - lastPoseSent < 125) return;
    var f = poseFlags(), moved = !lastPoseV || hyp(me.x - lastPoseV.x, me.y - lastPoseV.y) > 0.5 || f !== lastPoseV.f || Math.abs(me.fx - lastPoseV.fx) + Math.abs(me.fy - lastPoseV.fy) > 0.05;
    if (moved || nowMs - lastPoseSent >= 1000) sendPoseNow();
  }
  function onPose(ev) {
    var p = byUid[ev.uid]; if (!p) return;
    if (p === me) { if (!L.p[me.uid] || ev.at > L.p[me.uid].at) L.p[me.uid] = { at: ev.at }; return; }   // my own echo: only the freshness record the resolver needs
    var nowMs = clock(), b = p.buf, i = b.length, prev;
    if (ev.at > p.lastAt) p.lastAt = ev.at;
    L.p[ev.uid] = { at: p.lastAt };
    p.lagWin.push({ a: nowMs, v: nowMs - ev.at });
    if (ev.at <= p.cAt) return;   // already carved past it
    while (i > 0 && b[i - 1].at > ev.at) i--;
    if (i > 0 && b[i - 1].at === ev.at) return;   // duplicate
    prev = i > 0 ? b[i - 1] : p.cAt >= 0 ? { x: p.cx, y: p.cy, at: p.cAt } : null;
    if (prev) { var dtm = ev.at - prev.at; if (Math.abs(ev.x - prev.x) > 0.55 * dtm + 60 || Math.abs(ev.y - prev.y) > 0.55 * dtm + 60) return; }   // an absurd jump is not drawn
    b.splice(i, 0, { x: ev.x, y: ev.y, fx: ev.fx, fy: ev.fy, f: ev.f | 0, at: ev.at });
  }
  // where remote drill `p` was at server time `ms`: linear between its two poses; across a long gap between poses (a stall or it stood still) it holds the old one and then moves over the
  // last max(125 ms, distance / normal dig speed) of the gap, so it never teleports; past the newest pose it carries on along its last velocity for at most 150 ms
  function posAt(p, ms) {
    var b = p.buf, n = b.length, i, a, c, gap, s0, k, d, pv;
    if (!n) return null;
    if (ms <= b[0].at) return b[0];
    for (i = n - 1; i > 0 && b[i].at > ms; i--);
    a = b[i];
    if (i === n - 1) {
      pv = n > 1 ? b[i - 1] : null; gap = pv ? a.at - pv.at : 0; d = Math.min(ms - a.at, 150);
      if (pv && gap > 0 && gap <= 300) return { x: clamp(a.x + (a.x - pv.x) / gap * d, R_BODY, W - R_BODY), y: a.y + (a.y - pv.y) / gap * d, fx: a.fx, fy: a.fy, f: a.f };
      return a;
    }
    c = b[i + 1]; gap = c.at - a.at; s0 = gap > 300 ? c.at - Math.min(gap, Math.max(125, hyp(c.x - a.x, c.y - a.y) / (SPEED[0] / 1000))) : a.at;
    if (ms <= s0) return a;
    k = (ms - s0) / (c.at - s0);
    return { x: a.x + (c.x - a.x) * k, y: a.y + (c.y - a.y) * k, fx: c.fx, fy: c.fy, f: c.f };
  }
  function carveSeg(x0, y0, x1, y1) {
    var d = hyp(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(d / 6)), j;
    for (j = 1; j <= n; j++) carve(x0 + (x1 - x0) * j / n, y0 + (y1 - y0) * j / n, R_DIG);
  }
  // a remote tunnel: carve with the drill's radius along the path its poses describe, up to the time it is drawn at (never beyond its newest pose)
  function carveRemote(p, upto) {
    var b = p.buf, i, q, px, py, pa, e, keep;
    if (!b.length) return;
    if (p.cAt < 0) { p.cAt = b[0].at; p.cx = b[0].x; p.cy = b[0].y; }
    upto = Math.min(upto, b[b.length - 1].at);
    if (upto <= p.cAt) return;
    px = p.cx; py = p.cy; pa = p.cAt;
    for (i = 0; i < b.length; i++) { q = b[i]; if (q.at <= p.cAt) continue; if (q.at > upto) break; carveSeg(px, py, q.x, q.y); px = q.x; py = q.y; pa = q.at; }
    if (pa < upto) { e = posAt(p, upto); carveSeg(px, py, e.x, e.y); px = e.x; py = e.y; }
    p.cx = px; p.cy = py; p.cAt = upto;
    keep = 0; while (keep + 1 < b.length && b[keep + 1].at <= upto) keep++;
    if (keep > 0) b.splice(0, keep);
  }
  function stepRemotes(nowMs) {
    var i, p, rt, pos, w, lag, age, st, j, conn = connected(), dtm, tg, dd, k;
    for (i = 0; i < players.length; i++) {
      p = players[i]; if (!p.remote || p.xleft) continue;
      // playout delay: a high percentile of the recent arrival lag (+80 ms), eased toward so the render clock never jumps (it may slow to 0.4x when the delay grows, speed up to 1.25x when it shrinks)
      dtm = p.dAt ? clamp(nowMs - p.dAt, 0, 100) : 16; p.dAt = nowMs;
      w = p.lagWin; while (w.length && nowMs - w[0].a > 3000) w.shift();
      if (w.length) { lag = w.map(function (e) { return e.v; }).sort(function (a, b) { return a - b; })[Math.floor((w.length - 1) * 0.9)]; p.lag = lag; } else lag = p.lag;
      tg = clamp(lag + 80, 100, 1000); dd = (tg - p.delay) * (1 - Math.exp(-dtm / (tg > p.delay ? 100 : 700)));
      p.delay += clamp(dd, -0.25 * dtm, 0.6 * dtm);
      rt = nowMs - p.delay;
      pos = posAt(p, rt);
      if (pos) {   // the drawn position follows the true path, except that a jump of more than 25 px is eased in over ~150 ms
        p.fx = pos.fx; p.fy = pos.fy; p.digging = !!(pos.f & 16);
        if (!p.shown) { p.shown = true; p.x = pos.x; p.y = pos.y; }
        else {
          if (hyp(pos.x - p.x, pos.y - p.y) > 25) p.easing = true;
          if (p.easing) { k = 1 - Math.exp(-dtm / 50); p.x += (pos.x - p.x) * k; p.y += (pos.y - p.y) * k; if (hyp(pos.x - p.x, pos.y - p.y) < 3) p.easing = false; }
          else { p.x = pos.x; p.y = pos.y; }
        }
      }
      carveRemote(p, rt);
      age = nowMs - Math.max(p.lastAt, t0Ms + LEAD_MS); st = conn && phase !== 'over' && age > 20000;
      p.away = conn && phase !== 'over' && age > 8000;
      if (st !== p.stale) { p.stale = st; p.left = st; if (st) { p.power = null; anyLeft = true; } checkAlone(); lastBoard = -1; }
    }
  }
  // watch mode: `me` is only a camera stand-in sitting on the followed drill (the pinned one, else the leader: highest score, ties lowest id)
  function follow() {
    var c = folPin && !folPin.left ? folPin : null, r = ranking(), i;
    if (!c) { folPin = null; for (i = 0; i < r.length; i++) if (!r[i].left) { c = r[i]; break; } }
    if (c !== fol) { fol = c; lastBoard = -1; }
    if (fol) { me.x = fol.x; me.y = fol.y; }
  }
  function cycleFol() {
    var live = players.filter(function (p) { return !p.left; });
    if (live.length) { folPin = live[(live.indexOf(fol) + 1) % live.length]; follow(); }
  }
  function remoteTimers(p) {
    p.shieldT = Math.max(0, p.shU - t); p.boostT = Math.max(0, p.boU - t); p.magnetT = Math.max(0, p.maU - t); p.stunT = Math.max(0, (p.stU || 0) - t);
  }
  // ── claims, pops, powers: mine (sent) and everybody's (received) ──
  function stripBlocked(it, front) {   // the cave-in strip, plus the distance the front moves while my claim is on its way; a pop-out is never allowed in it, a shield only exempts claims
    return it.y < front + STRIP_BAND + 24 && (it.pop || !(me.shieldRuleT > 0.3));
  }
  function popReady(it) { return it.popAt != null && t >= tOf(it.popAt) + POP_SEC + 0.1; }
  function popMine(it, list, i) {
    var id = it.id;
    popOut(it, list, i);
    (L.o[id] || (L.o[id] = {}))[me.uid] = { at: clock(), x: r1(me.x), y: r1(me.y) }; dirty = true; reanchorPop(id);
    sendPoseNow(); net.pop(id, r1(me.x), r1(me.y)); unacked.push({ kind: 'o', id: id, at: clock() });
  }
  // a claim or pop of mine that never reached the server (offline, refused): take it back so the item is available again
  function withdraw(kind, id) {
    var m = kind === 'c' ? L.c : L.o, e = m[id] && m[id][me.uid], it;
    if (!e || acked[(kind === 'c' ? '' : 'o') + id]) return;
    delete m[id][me.uid]; if (!Object.keys(m[id]).length) delete m[id]; dirty = true;
    if (kind === 'c') {
      claimsCount--; delete tried[id]; it = itemOf(id); if (it && !L.c[id]) it.taken = false;
      if (me.powerSrc === id && me.power) me.power = null;
      if (useQ && useQ.src === id) { useQ = null; me.useWait = false; }
    } else reanchorPop(id);
  }
  function onReject(ev) { withdraw(ev.kind, +ev.id); }
  function expireUnacked(nowMs) {
    if (nowMs - lastExpire < 500) return; lastExpire = nowMs;
    if (me.useWait && !useQ && nowMs - (me.useSentAt || 0) > 5000) me.useWait = false;   // a power use the adapter dropped (its claim was refused late) never echoes back: do not block power pickups for the rest of the match
    unacked = unacked.filter(function (u) { if (acked[(u.kind === 'c' ? '' : 'o') + u.id]) return false; if (nowMs - u.at > 4000) { withdraw(u.kind, u.id); return false; } return true; });
  }
  function reanchorPop(id) {   // the first valid pop-out fixes the landing time for everybody
    var it = itemOf(id), ou = L.o[id], best = null, u, e, list, i;
    if (!it || !ou || (!it.pop && !it.wasPop)) return;
    for (u in ou) { e = ou[u]; if (!best || e.at < best.at || (e.at === best.at && u < best.uid)) best = { at: e.at, uid: u }; }
    if (it.pop) { list = world.byRow[Math.floor(it.y / CELL)]; i = list.indexOf(it); if (i < 0) return; popOut(it, list, i, tOf(best.at)); }
    if (best.uid === me.uid && !acked['o' + id]) { it.popAt = null; return; }   // my own, not yet confirmed by the server: no claim on it yet
    it.popAt = best.at; it.readyAt = tOf(best.at) + POP_SEC;
  }
  function claimTouch(it, list, i) {   // me touched `it`; true when the list lost an entry
    if (it.pop) { popMine(it, list, i); return true; }
    if (tried[it.id] || (it.wasPop && !popReady(it))) return false;
    if (!it.value && (me.power || me.useWait)) {
      if (t - (it.busy === undefined ? -9 : it.busy) > 0.7) { it.busy = t; puff(it.x, it.y, 4, '#9AA0A6', 50, 0.3); }
      return false;
    }
    claimMine(it); return false;
  }
  function claimMine(it) {
    var id = it.id;
    it.taken = true; tried[id] = 1; claimsCount++;
    (L.c[id] || (L.c[id] = {}))[me.uid] = { i: id, at: clock(), x: r1(me.x), y: r1(me.y) }; dirty = true;
    sendPoseNow(); net.claim(id, r1(me.x), r1(me.y)); unacked.push({ kind: 'c', id: id, at: clock() });
    if (it.type === 'jackpot') { me.score += it.value; jackpotPop(it.x, it.y, me, it.value); }
    else if (it.value) { me.score += it.value; spark(it.x, it.y, it.type === 'big' ? 6 : 3); }
    else { me.power = it.type; me.powerSrc = id; me.gotAt = t; puff(it.x, it.y, 10, POWER_COLOR[it.type], 120, 0.4); }
    lastBoard = -1;
  }
  function onClaim(ev) {
    var p = byUid[ev.uid]; if (!p) return;
    var id = +ev.id, cu = L.c[id] || (L.c[id] = {}), old = cu[ev.uid], it;
    if (old && !(p === me && !acked[id])) return;
    if (!old) claimsCount++;
    cu[ev.uid] = { i: id, at: ev.at, x: ev.x, y: ev.y }; dirty = true;
    if (p === me) { acked[id] = true; flushUse(); return; }
    it = itemOf(id);
    if (!it || it.taken) return;
    it.taken = true;
    if (t - tOf(ev.at) > 1) return;   // old news (a replay): no animation
    if (it.type === 'jackpot') jackpotPop(it.x, it.y, p, it.value);
    else if (it.value) { spark(it.x, it.y, it.type === 'big' ? 5 : 2); if (p.magnetT > 0 && hyp(it.x - p.x, it.y - p.y) > R_PICK + 8) pulls.push({ x0: it.x, y0: it.y, t0: t, p: p, type: it.type }); }
    else puff(it.x, it.y, 8, POWER_COLOR[it.type], 100, 0.35);
  }
  function onPop(ev) {
    var p = byUid[ev.uid]; if (!p) return;
    var id = +ev.id, ou = L.o[id] || (L.o[id] = {}), old = ou[ev.uid];
    if (old && !(p === me && !acked['o' + id])) return;
    ou[ev.uid] = { at: ev.at, x: ev.x, y: ev.y }; dirty = true;
    if (p === me) acked['o' + id] = true;
    reanchorPop(id);
  }
  function useOnline(p, kind) {
    var src = p.powerSrc, b;
    p.useWait = true;
    if (kind === 'boost') p.boostT = BOOST_SEC;
    else if (kind === 'shield') p.shieldT = SHIELD_SEC;
    else if (kind === 'magnet') { p.magnetT = MAGNET_SEC; p.magnetNext = t; p.magnetRush = 0; }
    else { b = bombThrow(p.x, p.y, p.fx, p.fy, t, p.id); b.prov = true; b.src = src; b.uid = p.uid; bombs.push(b); }   // a picture until the server's copy of the throw arrives
    useQ = { kind: kind, src: src, at: clock() };
    flushUse(); renderHud(true);
  }
  function flushUse() {   // the use goes out once the claim on its bubble is acknowledged
    if (!useQ || (!acked[useQ.src] && clock() - useQ.at < 3000)) return;
    var q = useQ; useQ = null; me.useSentAt = clock();
    sendPoseNow(); net.usePower(q.src, q.kind, r1(me.x), r1(me.y), r2(me.fx), r2(me.fy));
  }
  function onUse(ev) {
    var p = byUid[ev.uid]; if (!p) return;
    var src = +ev.src, eu = L.e[ev.uid] || (L.e[ev.uid] = {}), tu = tOf(ev.at), i, b;
    if (eu[src]) return;
    eu[src] = { k: ev.k, at: ev.at, x: ev.x, y: ev.y, fx: ev.fx, fy: ev.fy }; dirty = true;
    if (p === me) {
      p.useWait = false;
      if (ev.k === 'shield' || ev.k === 'magnet') {   // the window counts for the pickup rules only if the resolver agrees the power was really mine (my claim on its bubble may have lost to an earlier rival claim)
        resolve(true);
        if (claimsMap[src] === me.uid) { if (ev.k === 'shield') { p.shieldRuleT = SHIELD_SEC - (t - tu); p.shieldSrc = src; } else { p.magnetRuleT = MAGNET_SEC - (t - tu); p.magnetSrc = src; } }
      }
      for (i = bombs.length - 1; i >= 0; i--) if (bombs[i].prov && bombs[i].src === src) bombs.splice(i, 1);
    } else {
      if (ev.k === 'boost') p.boU = tu + BOOST_SEC; else if (ev.k === 'shield') p.shU = tu + SHIELD_SEC; else if (ev.k === 'magnet') p.maU = tu + MAGNET_SEC;
      p.power = null;
    }
    if (ev.k === 'bomb') { b = bombThrow(ev.x, ev.y, ev.fx, ev.fy, tu, p.id); b.src = src; b.uid = ev.uid; bombs.push(b); }
  }
  function bombValid(b) {
    if (b.uid === me.uid) return true;
    if (dirty) resolve(true);
    return claimsMap[b.src] === b.uid;
  }
  function onLeave(ev) {
    var p = byUid[ev.uid]; if (!p || p === me || L.l[ev.uid]) return;
    L.l[ev.uid] = { at: ev.at, won: !!ev.won }; dirty = true;
    p.xleft = true; p.left = true; p.power = null; anyLeft = true; checkAlone(); lastBoard = -1;
  }
  function onHash(ev) {
    hashes[ev.uid] = ev.h;
    if (ev.uid !== me.uid && ev.h !== myHash) {
      hashMismatch = ev.uid;
      if (opts.dev) { var d = root.querySelector('.dig-dev') || root.appendChild(document.createElement('div')); d.className = 'dig-dev'; d.textContent = 'world hash differs: ' + ev.uid; }
    }
  }
  // ── the live score: the shared event log re-run through the resolver (the same pure function the server runs). Provisional until the official result arrives. ──
  function resolve(force) {
    if (!resolveFn) return;
    var nowMs = clock(), c0, res, byU = {}, id, u, it, c, best = {};
    if (!force && nowMs - lastResolve < Math.max(500, resolveCost * 40)) return;   // at most 2 Hz (the resolver rebuilds the world each call: ~4 ms on a desktop, ~16 ms on a throttled phone)
    lastResolve = nowMs; dirty = false; c0 = performance.now();
    res = resolveFn({ world: pristine || (pristine = C.genWorld(matchSeed)), seed: matchSeed, n: matchN, t0: t0Ms, leadMs: LEAD_MS, players: players.map(function (p) { return { uid: p.uid, idx: p.idx }; }), c: L.c, o: L.o, e: L.e, l: L.l, p: L.p, endAt: t0Ms + LEAD_MS + MATCH_SEC * 1000 });
    resolveCost = resolveCost * 0.8 + (performance.now() - c0) * 0.2;
    lastRes = res; claimsMap = res.claims || {};
    res.ranking.forEach(function (r) { byU[r.uid] = r; });
    players.forEach(function (p) { if (byU[p.uid]) p.score = byU[p.uid].score; });
    for (id in tried) {   // my claims: a rival's earlier claim wins (show 'checking'); a claim the resolver does not accept is given back
      it = itemOf(+id); u = claimsMap[id];
      if (u === undefined) { if (it && it.taken) it.taken = false; if (me.powerSrc === +id && me.power) me.power = null; }
      else if (u !== me.uid && !lostSeen[id]) {
        lostSeen[id] = 1; checkUntil = nowMs + 3000;
        if (me.powerSrc === +id && me.power) me.power = null;
        if (useQ && useQ.src === +id) { useQ = null; me.useWait = false; }
      }
    }
    for (id in claimsMap) { it = itemOf(+id); if (it && !it.taken) it.taken = true; u = claimsMap[id]; if (it && !it.value && POWERS.indexOf(it.type) >= 0 && !(L.e[u] && L.e[u][id])) { c = L.c[id][u]; if (!best[u] || c.at > best[u].at) best[u] = { at: c.at, type: it.type }; } }
    players.forEach(function (p) { if (!p.remote) return; var ty = best[p.uid] && !p.left ? best[p.uid].type : null; if (ty !== p.power) { p.power = ty; if (ty) p.gotAt = t; } });
    if (me.magnetRuleT > 0 && claimsMap[me.magnetSrc] !== me.uid) me.magnetRuleT = 0;
    if (me.shieldRuleT > 0 && claimsMap[me.shieldSrc] !== me.uid) me.shieldRuleT = 0;
    lastBoard = -1;
    if (phase === 'over' && !official) renderEnd(provisionalRows(), false);
  }
  // ── end of the match ──
  function provisionalRows() {
    var rows = [], seen = {};
    if (lastRes) lastRes.ranking.forEach(function (r) { var p = byUid[r.uid]; if (p) { seen[r.uid] = 1; rows.push({ p: p, score: r.score, left: !!(r.left || p.left), win: false, rank: r.rank }); } });
    players.forEach(function (p) { if (!seen[p.uid]) rows.push({ p: p, score: p.score, left: !!p.left, win: false }); });
    return rows;
  }
  function renderEnd(rows, isOfficial, winners) {
    var h = T.results;
    if (!isOfficial) h = T.waiting;
    else if (winners.indexOf(me.uid) >= 0) h = winners.length > 1 ? T.youWonTie : T.youWon;
    $('.dig-end h2').textContent = h;
    $('.dig-end ol').innerHTML = rows.map(function (r, i) { return '<li class="' + (r.p === me ? 'me' : '') + (r.left ? ' left' : '') + (r.win ? ' win' : '') + '"><em>' + (r.rank || i + 1) + '</em><i style="background:' + r.p.color + '"></i><span dir="auto"></span>' + (r.win ? '<u>' + T.winner + '</u>' : r.left ? '<u>' + T.left + '</u>' : '') + '<b>' + r.score + '</b></li>'; }).join('');
    Array.prototype.forEach.call(root.querySelectorAll('.dig-end li span'), function (el, i) { el.textContent = rows[i].name || rows[i].p.name; });
    elEnd.classList.toggle('wait', !isOfficial); elEnd.classList.add('show');
  }
  function finishOnline() {
    resolve(true);
    if (pendingOfficial) { showOfficial(pendingOfficial); return; }
    renderEnd(provisionalRows(), false);
    if (opts.onNeedResult) opts.onNeedResult();
  }
  function showOfficial(res) {
    var win = res.winners || [], rows = res.ranking.map(function (r) { var p = byUid[r.uid] || { color: '#888', name: '' }; return { p: p, name: r.name, score: r.score, left: !!r.left, win: win.indexOf(r.uid) >= 0, rank: r.rank }; });
    official = res; pendingOfficial = null;
    renderEnd(rows, true, win);
    if (opts.onEnd) opts.onEnd(res);
  }
  // ── the frame: the match clock decides everything ──
  function jumpTo(nt) {   // too far behind to replay step by step: move the clock-driven state straight to nt (waves, events and fuses are in-order loops, so none is skipped)
    var d, ks = ['boostT', 'shieldT', 'magnetT', 'stunT', 'shieldRuleT', 'magnetRuleT'], front, fl;
    nt = Math.min(nt, MATCH_SEC); d = nt - t; if (d <= 0) return;
    t = nt; tickClock(); fuseBombs();
    ks.forEach(function (k) { if (me[k] > 0) me[k] = Math.max(0, me[k] - d); });
    front = ceilY(t) + R_BODY; fl = floorY(t) - R_BODY;
    if (me.y < front) me.y = front; if (me.y > fl) me.y = fl;
  }
  function onlineFrame(now) {
    var nowMs = clock(), tgt = (nowMs - t0Ms - LEAD_MS) / 1000, behind, n = 0, cd;
    var dtf = clamp((now - last) / 1000, 0, 0.1); last = now;
    stepRemotes(nowMs); if (watch) follow();
    if (phase === 'countdown') {
      aclk += dtf; tickAnn();
      if (tgt < 0 && tgt >= -COUNTDOWN_SEC) { cd = Math.ceil(-tgt); if (cd > 0 && cd !== cdShown) { cdShown = cd; announce(String(cd), { ms: 900, priority: 5 }); } }
      if (tgt >= -2.9) poseTick(nowMs);   // the first pose (at the spawn point) is accepted from 3 s before the start
      if (tgt < 0) return;
      phase = 'play'; announce(T.go, { ms: 800, priority: 5 }); clearTimeout(hintTimer); hintTimer = setTimeout(function () { elHint.style.opacity = '0'; }, 3500);
    }
    if (phase !== 'play') { if (dirty) resolve(false); return; }
    behind = tgt - t;
    if (behind > 900 * STEP) { catching = true; jumpTo(tgt - 900 * STEP); }
    while (phase === 'play' && t + STEP <= tgt && n < 900) { catching = tgt - t > 0.25; update(STEP); n++; }
    catching = false; if (behind > 0.25) shake = 0;
    if (phase === 'play' && behind <= 0.25) poseTick(nowMs);
    if (useQ) flushUse();
    expireUnacked(nowMs);
    if (dirty) resolve(false);
  }

  // ── loop: fixed 60Hz steps so the drill behaves the same at any frame rate ──
  var acc = 0, last = performance.now(), raf = 0;
  function frame(now) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    frameBody(now);
  }
  function frameBody(now) {
    var c0 = performance.now();
    if (online) onlineFrame(now); else { acc += Math.min(0.1, (now - last) / 1000); last = now; while (acc >= STEP) { update(STEP); acc -= STEP; } }
    renderHud(false); draw(now / 1000);
    if (!fxLow && fx.length && phase === 'play' && fx.some(function (f) { return fxTimeline(f.T, t, f.live).active; })) {   // a slow phone during an event: drop the streaks and most shards
      fxCostSum += performance.now() - c0; if (++fxCostN >= 60) { if (fxCostSum / fxCostN > 12) fxLow = true; fxCostN = 0; fxCostSum = 0; }
    } else { fxCostN = 0; fxCostSum = 0; }
  }
  resize(); newMatch(opts.seed == null ? (Math.random() * 1e9) | 0 : opts.seed);
  raf = requestAnimationFrame(frame);

  api = {
    stop: function () {
      running = false; cancelAnimationFrame(raf); offs.forEach(function (f) { try { f(); } catch (e) {} }); offs = [];
      window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); window.removeEventListener('resize', resize); window.removeEventListener('blur', onBlur); clearTimeout(hintTimer);
      if (root.parentNode) root.parentNode.removeChild(root);
    },
    // read-only snapshot, used by tests now and by the network layer in stage 2
    state: function () {
      var cy = ceilY(t), fy = floorY(t), gems = 0, r, i, list;
      for (r = clamp(Math.floor(cy / CELL), 0, ROWS - 1); r <= clamp(Math.floor(fy / CELL), 0, ROWS - 1); r++) { list = world.byRow[r]; for (i = 0; i < list.length; i++) if (list[i].value && !list[i].taken && list[i].y > cy && list[i].y < fy) gems++; }
      return { phase: phase, t: t, ceil: cy, floor: fy, scale: scale, scroll: ceilSpeed(t), tiles: chunks.size, particles: parts.length, bombs: bombs.map(function (b) { return { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, t0: b.t0, fuse: b.fuse, owner: b.owner }; }), gemsInZone: gems,
        players: players.map(function (p) { return { id: p.id, uid: p.uid, remote: !!p.remote, away: !!p.away, name: p.name, x: p.x, y: p.y, score: p.score, power: p.power, stun: p.stunT > 0, push: p.push, face: p.face, shield: p.shieldT > 0, boost: p.boostT > 0, magnet: p.magnetT > 0, left: !!p.left, bot: p.bot, lag: p.lag, delay: p.delay }; }),
        view: { top: viewTop(), h: vh / scale, w: W, ox: ox },
        events: evs.map(function (ev) { var n = 0, deadY = cy + R_BODY + STRIP_BAND; ev.items.forEach(function (it) { if (!it.taken && it.y > deadY) n++; }); return { k: ev.k, kind: ev.kind, titleAt: ev.t0, arriveAt: ev.ta, live: ev.live, x: ev.x, y: ev.y, spawned: ev.spawned, remaining: n, total: ev.items.length }; }),
        announce: ann ? { text: ann.text, tone: ann.tone, until: ann.until } : null, announceLog: annLog.map(function (a) { return { text: a.text, start: a.start, end: a.end, t: a.t, pri: a.pri }; }), alone: alone,
        online: online ? { waveK: waveK, evI: evI, schedI: schedI, bombsLive: bombs.length, tServer: (clock() - t0Ms - LEAD_MS) / 1000, claimsCount: claimsCount, checking: checkUntil > clock(), official: !!official, hashMismatch: hashMismatch, resolveCost: resolveCost, claims: claimsMap, provisional: lastRes ? lastRes.ranking : null,
          remotes: players.filter(function (p) { return p.remote; }).map(function (p) { return { uid: p.uid, idx: p.idx, x: p.x, y: p.y, left: p.left, away: !!p.away, power: p.power, buf: p.buf.length, lag: p.lag }; }) } : null };
    },
    // a remote player has left (stage 2 network layer; also how tests and the prototype simulate it). Leaving yourself is the same as the exit control.
    playerLeft: function (id) {
      if (online) { var q = byUid[id] || players.filter(function (o) { return o.id === id; })[0]; if (!q || phase === 'over' || q.xleft) return; if (q === me) doLeave(); else onLeave({ uid: q.uid, at: clock(), won: false }); return; }
      if (typeof id === 'string' && /^\d+$/.test(id)) id = +id;   // a numeric string from the network layer is the same id
      var p = players.filter(function (o) { return o.id === id; })[0]; if (!p || p.left || phase === 'over') return;
      if (p === me) { doLeave(); return; }
      p.left = true; p.power = null; anyLeft = true; checkAlone(); renderHud(true);
    },
    // test helper: move the local drill to (x, y) and open the ground around it
    place: function (x, y) { me.x = clamp(x, R_BODY, W - R_BODY); me.y = clamp(y, R_BODY, H - R_BODY); carve(me.x, me.y, R_DIG); },
    // online test helpers: run one frame without the browser's rAF; feed an event as if the adapter had delivered it; the official result from the Cloud Function; the raw log and terrain
    tick: function (now) { if (running) frameBody(now == null ? performance.now() : now); },
    injectRemote: function (ev) { var f = handlers && handlers[ev.type]; if (f) f(ev); },
    setOfficialResult: function (res) { if (!online || !res || !res.ranking) return; if (phase === 'over') showOfficial(res); else { pendingOfficial = res; finish(); } },
    use: function () { usePower(me); },
    eventLog: function () { return L; },
    cellsCopy: function () { return cells.slice(); },
    // test helper: run the simulation forward without drawing
    advance: function (sec) { for (var n = Math.round(sec / STEP); n > 0 && phase !== 'over'; n--) update(STEP); renderHud(true); }
  };
  return api;
}

window.DigGame = { start: start, fxTimeline: fxTimeline, genWorld: C.genWorld, genWave: C.genWave, goldRush: C.goldRush, powerSurge: C.powerSurge, jackpot: C.jackpot, previewTimeline: previewTimeline, get EVENTS() { return EVENTS.map(function (e) { return { kind: e.kind, at: e.at, live: e.live }; }); }, ceilY: C.ceilY, floorY: C.floorY, core: C, consts: { VIEW_W: W, JACKPOT_VALUE: JACKPOT_VALUE, SURGE_BASE: SURGE_BASE, FX_LIVE: FX_LIVE, RUSH_LEAD: RUSH_LEAD, RUSH_LIVE: RUSH_LIVE, MAGNET_R: MAGNET_R, MAGNET_SEC: MAGNET_SEC, PUSH_BAND: PUSH_BAND, ZONE_H: ZONE_H, CELL: CELL, COLS: COLS, ROWS: ROWS, MATCH_SEC: MATCH_SEC, EMPTY: EMPTY, DIRT: DIRT, STONE: STONE, ROCK: ROCK } };
})();
