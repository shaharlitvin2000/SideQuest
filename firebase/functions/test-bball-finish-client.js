// Unit test for BballNet.requestFinish (games/bball-net.js): the client's call to finishBballGame, its retries and its failure path.
// Pure node, no emulator, no network: the callable is a fake and timers are virtual. Run: node firebase/functions/test-bball-finish-client.js
'use strict';
const path = require('path');
const G = path.resolve(__dirname, '..', '..', 'games');
global.NetCore = require(path.join(G, 'net-core.js'));
const BballNet = require(path.join(G, 'bball-net.js'));

let fails = 0, passes = 0;
function ok(cond, label, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' | ' + label + (extra !== undefined ? ' | ' + extra : '')); if (cond) passes++; else fails++; }

// virtual timers: setTimeout queues, flush() runs them in time order
let queue = [], clock = 0;
const realST = global.setTimeout, realCT = global.clearTimeout;
global.setTimeout = (fn, ms) => { const t = { fn, at: clock + ms, id: Symbol() }; queue.push(t); return t.id; };
global.clearTimeout = (id) => { queue = queue.filter(t => t.id !== id); };
const tickMicro = () => new Promise(r => realST(r, 0));
async function flush() { for (let i = 0; i < 100; i++) { await tickMicro(); if (!queue.length) return; queue.sort((a, b) => a.at - b.at); const t = queue.shift(); clock = t.at; t.fn(); } }
const err = (code) => Object.assign(new Error(code), { code });

async function run(script) {
  queue = []; clock = 0;
  const calls = [], out = { result: [], fail: [] };
  const h = BballNet.requestFinish({ roomCode: 'ABCDE', call: (d) => { calls.push({ d, at: clock }); return script(calls.length); },
    onResult: (r) => out.result.push(r), onFail: (c) => out.fail.push(c) });
  await flush();
  return { calls, out, h };
}

(async () => {
  let r = await run(() => Promise.resolve({ data: { success: true, bballResult: { winners: ['u1'] } } }));
  ok(r.calls.length === 1 && r.calls[0].d.roomCode === 'ABCDE' && r.out.result.length === 1 && r.out.result[0].winners[0] === 'u1' && !r.out.fail.length, 'a result on the first call: onResult once, one call with {roomCode}');

  r = await run((n) => n < 3 ? Promise.reject(err('functions/failed-precondition')) : Promise.resolve({ data: { bballResult: { winners: [] } } }));
  ok(r.calls.length === 3 && r.calls[1].at - r.calls[0].at === 1600 && r.out.result.length === 1, '"not over yet" is retried every 1.6 s until the result comes', r.calls.map(c => c.at).join(','));

  r = await run((n) => n < 2 ? Promise.resolve({ data: { success: true, alreadyFinished: true, bballResult: null } }) : Promise.resolve({ data: { bballResult: { winners: [] } } }));
  ok(r.calls.length === 2 && r.calls[1].at - r.calls[0].at === 4000 && r.out.result.length === 1, 'no result yet (another caller mid-way) is asked again after 4 s');

  for (const c of ['functions/unauthenticated', 'functions/permission-denied', 'functions/not-found', 'functions/invalid-argument', 'permission-denied']) {
    r = await run(() => Promise.reject(err(c)));
    ok(r.calls.length === 1 && r.out.fail.length === 1 && r.out.fail[0] === c.replace('functions/', '') && !r.out.result.length, c + ': onFail at once, no retry');
  }

  r = await run(() => Promise.reject(err('functions/unavailable')));
  ok(r.calls.length === 10 && r.out.fail.length === 1 && r.out.fail[0] === 'gave-up', 'network errors: 10 tries, then onFail("gave-up") once', r.calls.length + ' calls');

  r = await run(() => { throw new Error('sync throw'); });
  ok(r.calls.length === 10 && r.out.fail[0] === 'gave-up', 'a callable that throws synchronously is treated like a network error (no exception escapes)');

  // cancel: nothing is called back afterwards
  queue = []; clock = 0;
  let n = 0; const got = [];
  const h = BballNet.requestFinish({ roomCode: 'ABCDE', call: () => { n++; return Promise.reject(err('functions/failed-precondition')); }, onResult: (x) => got.push(x), onFail: (x) => got.push(x) });
  await tickMicro(); h.cancel(); await flush();
  ok(n === 1 && got.length === 0, 'cancel() stops the retries and no callback fires');

  global.setTimeout = realST; global.clearTimeout = realCT;
  console.log(fails ? 'FAILED ' + fails + ' (' + passes + ' passed)' : 'ALL PASS (' + passes + ')');
  process.exit(fails ? 1 : 0);
})();
