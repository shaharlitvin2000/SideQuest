// Server replay of a solo run (Sky Hop / Dodge Run / Roof Run).
//
// solo-sim.js is a VERBATIM copy of tools/solo/solo-games.src.js (tools/solo/build.js writes it; never edit it by hand).
// It is the same game code the browser runs. Here it is loaded into a bare sandbox (no page, no canvas: every DOM call
// hits a do-nothing stub) with __SOLO_SIM__ = true, and its __soloReplay plays a recorded run again from its seed and
// inputs in fixed steps. The score that comes out is the only score the leaderboard trusts.
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const SIM_FILE = path.join(__dirname, 'solo-sim.js');
let script = null;
function getScript() {
  if (!script) script = new vm.Script(fs.readFileSync(SIM_FILE, 'utf8'), { filename: 'solo-sim.js' });
  return script;
}

// One object that is every DOM thing at once: any property is itself, calling or constructing it gives itself,
// setting anything is accepted, and it turns into '' / 0 when used as a value.
function makeStub() {
  let proxy;
  const target = function () {};
  proxy = new Proxy(target, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'then') return undefined;           // never looks like a promise
      if (k === 'length') return 0;
      return proxy;
    },
    set() { return true; },
    apply() { return proxy; },
    construct() { return proxy; },
    has() { return true; },
  });
  return proxy;
}

function makeContext() {
  const stub = makeStub();
  const noop = () => {};
  const ctx = {
    __SOLO_SIM__: true,
    document: stub,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0, cancelAnimationFrame: noop,
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
    toast: noop, gpvQueue: noop, applyTranslations: noop, _flatCat: noop, roomFn: () => noop,
    _t: (k) => String(k), curLang: 'en', _FL: '#000',
    innerWidth: 400, innerHeight: 800, devicePixelRatio: 1,
    console: { log: noop, warn: noop, error: noop },
  };
  ctx.window = ctx;
  vm.createContext(ctx, { codeGeneration: { strings: false, wasm: false } });
  getScript().runInContext(ctx, { timeout: 2000 });
  return ctx;
}

// rec: {g, seed, vw, vh, ev:[step, code, value, ...] with absolute steps}. Returns {s, t, dead} or null.
function replaySoloRun(rec, end, timeoutMs) {
  const ctx = makeContext();
  ctx.__in = JSON.stringify({ rec, end });   // plain data into the sandbox, no objects from this realm
  const out = vm.runInContext('JSON.stringify(__soloReplay.apply(null, (function(x){return [x.rec, x.end];})(JSON.parse(__in))))', ctx, { timeout: timeoutMs || 10000 });
  return out ? JSON.parse(out) : null;
}

module.exports = { replaySoloRun, SIM_FILE };
