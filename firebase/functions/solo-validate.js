// Checks the shape of a solo run sent to soloSubmit and turns it back into absolute steps for solo-replay.js.
// Everything here comes from the client, so nothing is trusted: wrong types, sizes or codes reject the whole run.
'use strict';

const SOLO_GAMES = { dodge: [3, 5], tower: [3, 4], roof: [1, 2, 3], stack: [1, 3] };   // event codes each game may record
const SOLO_VER = 1;
const MAX_STEPS = 240 * 60 * 20;          // 20 minutes of play at 240 steps a second
const MAX_EV_NUMS = 3 * 300000;           // 300k events

function isInt(n) { return typeof n === 'number' && Number.isInteger(n); }
// a real screen: phones (portrait ~0.45) up to a desktop window with DevTools docked below (~3.5). Extreme sizes made
// near-empty worlds (a 200x5000 Dodge Run, a 5000-wide first roof) that scored with no skill. Same check in the client
// (_soloScreenOk), which does not send a run that left these limits.
function screenOk(w, h) {
  return isInt(w) && isInt(h) && w >= 240 && h >= 240 && w <= 4000 && h <= 4000 && w / h >= 0.4 && w / h <= 3.6;
}

function unpackSoloRun(d) {
  if (!d || typeof d !== 'object') return { ok: false, error: 'no data' };
  const codes = SOLO_GAMES[d.g];
  if (!codes) return { ok: false, error: 'game' };
  if (d.v !== SOLO_VER) return { ok: false, error: 'version' };
  if (!isInt(d.seed) || d.seed < 0 || d.seed > 0xFFFFFFFF) return { ok: false, error: 'seed' };
  if (!screenOk(d.vw, d.vh)) return { ok: false, error: 'size' };
  if (!isInt(d.end) || d.end < 1 || d.end > MAX_STEPS) return { ok: false, error: 'end' };
  if (!Array.isArray(d.ev) || d.ev.length % 3 !== 0 || d.ev.length > MAX_EV_NUMS) return { ok: false, error: 'events' };
  const ev = new Array(d.ev.length);
  let t = 0;
  for (let i = 0; i < d.ev.length; i += 3) {
    const dt = d.ev[i], c = d.ev[i + 1], v = d.ev[i + 2];
    if (!isInt(dt) || dt < 0) return { ok: false, error: 'event step' };
    t += dt;
    if (t > d.end) return { ok: false, error: 'event after end' };
    if (!codes.includes(c)) return { ok: false, error: 'event code' };
    if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: 'event value' };
    if (c === 3) {   // resize: vw*65536+vh, both in range
      if (!isInt(v) || !screenOk(Math.floor(v / 65536), v % 65536)) return { ok: false, error: 'resize' };
    } else if (c === 4) {
      if (v !== -1 && v !== 0 && v !== 1) return { ok: false, error: 'direction' };
    } else if (c === 5) {
      if (v < 0 || v > 5000) return { ok: false, error: 'height' };
    } else if (v !== 0 && v !== 1) {   // press / release carry 0 or 1
      return { ok: false, error: 'press' };
    }
    ev[i] = t; ev[i + 1] = c; ev[i + 2] = v;
  }
  return { ok: true, rec: { g: d.g, seed: d.seed, vw: d.vw, vh: d.vh, ev }, end: d.end };
}

// a nickname as shown on the board: no control or direction characters, single spaces, at most 20 characters
function cleanSoloName(n) {
  const s = String(typeof n === 'string' ? n : '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, 20).join('') || 'Player';
}

module.exports = { unpackSoloRun, cleanSoloName, screenOk, SOLO_GAMES, MAX_STEPS };
