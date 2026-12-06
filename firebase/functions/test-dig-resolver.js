// Unit tests for DigCore.resolveMatch / itemAt (the Dig payout judge) and index.js digStandings. Pure node, no emulator,
// no network, no writes anywhere. Run: node firebase/functions/test-dig-resolver.js
'use strict';
process.env.GCLOUD_PROJECT = 'demo-dig-fn';
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: 'https://demo-dig-fn.firebaseio.com', projectId: 'demo-dig-fn' });
const path = require('path');
const sync = require('./sync-dig-core.js');
const D = require('./dig-core.js');

let fails = 0, passes = 0;
function ok(cond, label, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' | ' + label + (extra !== undefined ? ' | ' + extra : '')); if (cond) passes++; else fails++; }

ok(sync.same(), 'firebase/functions/dig-core.js is a verbatim copy of games/dig-core.js (run sync-dig-core.js if not)');
const G = require(path.resolve(__dirname, '..', '..', 'games', 'dig-core.js'));
ok(typeof G.resolveMatch === 'function' && G.SLACK === D.SLACK && G.LAG_SLACK === D.LAG_SLACK, 'games copy exports the same resolver');

const SEED = 12345, N = 3, T0 = 1763112000000, LEAD = D.LEAD_MS, END = T0 + LEAD + D.MATCH_SEC * 1000;
const W = D.genWorld(SEED);
const at = (t) => Math.round(T0 + LEAD + t * 1000);
const STRIP = D.R_BODY + D.STRIP_BAND;
// the match time from which an item at depth y is inside the strip (as judged, with LAG_SLACK)
const stripT = (y) => 6 * (-30 + Math.sqrt(900 + (y - STRIP) / 3)) + D.LAG_SLACK;
const PLAYERS = [{ uid: 'a', idx: 0 }, { uid: 'b', idx: 1 }, { uid: 'c', idx: 2 }];
const freshP = () => ({ a: { at: END - 1000 }, b: { at: END - 1000 }, c: { at: END - 1000 } });
function input(over) { return Object.assign({ seed: SEED, n: N, t0: T0, leadMs: LEAD, players: PLAYERS, c: {}, o: {}, e: {}, l: {}, p: freshP() }, over || {}); }
function C(c, id, uid, t, x, y) { (c[id] = c[id] || {})[uid] = { i: id, at: at(t), x, y }; }
function O(o, id, uid, t, x, y) { (o[id] = o[id] || {})[uid] = { at: at(t), x, y }; }
function E(e, uid, src, k, t, x, y) { (e[uid] = e[uid] || {})[src] = { k, at: at(t), x, y, fx: 0, fy: 1 }; }
const row = (r, uid) => r.ranking.find(q => q.uid === uid);
const items = W.items;
// a plain gem / big / pop gem / bubbles, deep enough to be claimable for the first ~60 s
const pick = (f) => items.find(it => it.y > 2500 && it.y < 4000 && f(it));
const gem = pick(it => it.type === 'gem' && !it.pop), gem2 = items.find(it => it.type === 'gem' && !it.pop && it.y > gem.y + 200);
const popGem = pick(it => it.pop && it.type === 'gem');
const magnetB = pick(it => it.type === 'magnet'), shieldB = pick(it => it.type === 'shield');
ok(gem && gem2 && popGem && magnetB && shieldB, 'test world has the items needed', [gem.id, gem2.id, popGem.id, magnetB.id, shieldB.id].join(','));

// ── itemAt ──
{
  const w = D.genWorld(SEED);
  let bad = 0;
  for (let k = 1; k <= 120; k++) D.genWave(w, SEED, k, N).forEach(it => { const q = D.itemAt(w, it.id, N); if (!q || q.x !== it.x || q.y !== it.y || q.type !== it.type || q.value !== it.value || q.readyAt !== it.readyAt) bad++; });
  D.EVENTS.forEach((ev, k) => D.makeEvent(w, SEED, k, N).items.forEach(it => { const q = D.itemAt(w, it.id, N); if (!q || q.x !== it.x || q.y !== it.y || q.type !== it.type || q.readyAt !== it.readyAt) bad++; }));
  w.items.forEach(it => { const q = D.itemAt(w, it.id, N); if (!q || q.x !== it.x || q.pop !== !!it.pop || (it.pop && (q.lx !== it.lx || q.ly !== it.ly))) bad++; });
  ok(bad === 0, 'itemAt matches every base, wave (k 1..120) and event item', 'mismatches ' + bad);
  const nulls = [w.items.length, 99999, 100000, 100007 + 0, 100000 + 121 * 8, 200000 + 64 + 0, 200000 + 16, 300000 + 64 + (6 + N), 400000, 400002 + 1, 400006, -1, 1.5, '5', NaN];
  ok(nulls.every(id => D.itemAt(w, id, N) === null), 'itemAt returns null for ids that do not exist (beyond the base list, wave 0/121, wrong event kind, surge j >= 6+n, junk)');
  ok(D.itemAt(w, 300000 + 64 + 8, 3) !== null && D.itemAt(w, 300000 + 64 + 8, 2) === null, 'surge size depends on n (j=8 exists for n=3, not for n=2)');
}

// ── determinism ──
{
  const c = {}, o = {}, e = {};
  C(c, gem.id, 'a', 10, gem.x, gem.y); C(c, gem.id, 'b', 10, gem.x, gem.y); C(c, gem2.id, 'c', 12, gem2.x + 3, gem2.y);
  O(o, popGem.id, 'b', 11, popGem.x, popGem.y); C(c, popGem.id, 'b', 12, popGem.lx, popGem.ly); C(c, 77777, 'a', 13, 0, 0);
  const r1 = D.resolveMatch(input({ c, o, e })), r2 = D.resolveMatch(input({ c, o, e }));
  // same data, reversed key insertion order
  const rev = (obj) => { const out = {}; Object.keys(obj).reverse().forEach(k => { const inner = {}; Object.keys(obj[k]).reverse().forEach(u => { inner[u] = obj[k][u]; }); out[k] = inner; }); return out; };
  const r3 = D.resolveMatch(input({ c: rev(c), o: rev(o), e, players: PLAYERS.slice().reverse() }));
  ok(JSON.stringify(r1) === JSON.stringify(r2) && JSON.stringify(r1) === JSON.stringify(r3), 'deterministic: same result on a re-run and with reversed key / player order');
  ok(r1.claims[gem.id] === 'a', 'same server ms: the lower uid (code unit) wins');
}

// ── earliest valid wins / invalid earlier skipped ──
{
  const c = {};
  C(c, gem.id, 'a', 20, gem.x, gem.y); C(c, gem.id, 'b', 19.9, gem.x + 5, gem.y);
  let r = D.resolveMatch(input({ c }));
  ok(r.claims[gem.id] === 'b' && row(r, 'b').score === 1 && row(r, 'a').score === 0, 'earliest valid claim wins (b 100 ms earlier)');
  const c2 = {};
  C(c2, gem.id, 'a', 20, gem.x, gem.y); C(c2, gem.id, 'b', 19.9, gem.x + 40, gem.y);
  r = D.resolveMatch(input({ c: c2 }));
  ok(r.claims[gem.id] === 'a' && r.rejected.some(x => x.uid === 'b' && x.reason === 'reach'), 'an earlier claim out of reach (40 px) is skipped, the later valid one wins');
  const c3 = {};
  C(c3, gem.id, 'a', 20, gem.x + D.R_PICK + D.SLACK - 0.5, gem.y); C(c3, gem2.id, 'a', 21, gem2.x + D.R_PICK + D.SLACK + 0.5, gem2.y);
  r = D.resolveMatch(input({ c: c3 }));
  ok(r.claims[gem.id] === 'a' && !r.claims[gem2.id], 'reach edge: R_PICK + SLACK - 0.5 accepted, + 0.5 rejected');
}

// ── pop-out landing gating ──
{
  const c = {}, o = {};
  C(c, popGem.id, 'a', 15, popGem.x, popGem.y);
  let r = D.resolveMatch(input({ c, o }));
  ok(!r.claims[popGem.id] && r.rejected.some(x => x.reason === 'pop-not-landed'), 'a pop item cannot be claimed before anyone popped it');
  const c2 = {}, o2 = {};
  O(o2, popGem.id, 'a', 15, popGem.x, popGem.y);
  C(c2, popGem.id, 'b', 15.2, popGem.lx, popGem.ly);                       // before landing - READY_SLACK
  C(c2, popGem.id, 'c', 15.3, popGem.lx, popGem.ly);                       // 15 + 0.42 - 0.15 = 15.27: ok
  r = D.resolveMatch(input({ c: c2, o: o2 }));
  ok(r.claims[popGem.id] === 'c' && r.rejected.some(x => x.uid === 'b' && x.reason === 'pop-not-landed'), 'claims before the landing are dropped; the first after it wins (anyone, not only the popper)');
  const c3 = {}, o3 = {};
  O(o3, popGem.id, 'a', 15, popGem.x, popGem.y); C(c3, popGem.id, 'a', 16, popGem.x, popGem.y);
  r = D.resolveMatch(input({ c: c3, o: o3 }));
  ok(!r.claims[popGem.id] && r.rejected.some(x => x.reason === 'reach'), 'after a pop the item is only at its landing spot (a claim at the old spot is out of reach)');
  const c4 = {}, o4 = {};
  O(o4, popGem.id, 'a', 15, popGem.x + 60, popGem.y); O(o4, popGem.id, 'b', 16, popGem.x, popGem.y); C(c4, popGem.id, 'a', 16.2, popGem.lx, popGem.ly); C(c4, popGem.id, 'b', 16.5, popGem.lx, popGem.ly);
  r = D.resolveMatch(input({ c: c4, o: o4 }));
  ok(r.claims[popGem.id] === 'b' && r.rejected.some(x => x.kind === 'o' && x.uid === 'a' && x.reason === 'reach'), 'an invalid pop does not start the landing; the first VALID pop does');
  const o5 = {}; O(o5, gem.id, 'a', 15, gem.x, gem.y);
  r = D.resolveMatch(input({ o: o5 }));
  ok(r.rejected.some(x => x.kind === 'o' && x.reason === 'not-pop'), 'a pop-out of an item that does not pop is rejected');
}

// ── magnet ──
{
  const far = (it, d) => [it.x, it.y - d];
  const c = {}, e = {};
  C(c, magnetB.id, 'a', 5, magnetB.x, magnetB.y); E(e, 'a', magnetB.id, 'magnet', 6, magnetB.x, magnetB.y);
  C(c, gem.id, 'a', 7, ...far(gem, 80));
  C(c, gem2.id, 'a', 6 + D.MAGNET_SEC + D.LAG_SLACK + 0.2, ...far(gem2, 80));
  let r = D.resolveMatch(input({ c, e }));
  ok(r.claims[gem.id] === 'a', 'magnet: a claim 80 px away inside the window counts');
  ok(!r.claims[gem2.id] && r.rejected.some(x => x.id === gem2.id && x.reason === 'reach'), 'magnet: the same claim after the window (+LAG_SLACK) is out of reach');
  const c2 = {}; C(c2, gem.id, 'a', 7, ...far(gem, 100));
  r = D.resolveMatch(input({ c: c2 }));
  ok(!r.claims[gem.id], 'no magnet use: a 100 px claim is rejected');
  const c3 = {}, e3 = {}; C(c3, magnetB.id, 'a', 5, magnetB.x, magnetB.y); E(e3, 'a', magnetB.id, 'boost', 6, magnetB.x, magnetB.y); C(c3, gem.id, 'a', 7, ...far(gem, 100));
  r = D.resolveMatch(input({ c: c3, e: e3 }));
  ok(!r.claims[gem.id] && r.rejected.some(x => x.kind === 'e' && x.reason === 'not-held'), 'a power use whose kind differs from the bubble grants nothing');
  const c4 = {}, e4 = {}; E(e4, 'a', magnetB.id, 'magnet', 6, magnetB.x, magnetB.y); C(c4, gem.id, 'a', 7, ...far(gem, 100));
  r = D.resolveMatch(input({ c: c4, e: e4 }));
  ok(!r.claims[gem.id], 'a magnet use without owning the bubble grants nothing');
  const c5 = {}, e5 = {}; C(c5, magnetB.id, 'b', 4, magnetB.x, magnetB.y); C(c5, magnetB.id, 'a', 5, magnetB.x, magnetB.y); E(e5, 'a', magnetB.id, 'magnet', 6, magnetB.x, magnetB.y); C(c5, gem.id, 'a', 7, ...far(gem, 100));
  r = D.resolveMatch(input({ c: c5, e: e5 }));
  ok(r.claims[magnetB.id] === 'b' && !r.claims[gem.id], 'a bubble won by a rival cannot be used');
  // same-ms magnet use and first claim (the client claims in the same step): the use is judged first
  const c6 = {}, e6 = {}; C(c6, magnetB.id, 'a', 5, magnetB.x, magnetB.y); E(e6, 'a', magnetB.id, 'magnet', 6, magnetB.x, magnetB.y); C(c6, gem.id, 'a', 6, ...far(gem, 80));
  r = D.resolveMatch(input({ c: c6, e: e6 }));
  ok(r.claims[gem.id] === 'a', 'magnet use and first magnet claim in the same server ms: the claim counts');
  const jp = D.itemAt(W, 400002, N);
  const c7 = {}, e7 = {}; C(c7, magnetB.id, 'a', 74, magnetB.x, magnetB.y); E(e7, 'a', magnetB.id, 'magnet', 76.5, magnetB.x, magnetB.y); C(c7, 400002, 'a', 78, jp.x, jp.y - 80);
  r = D.resolveMatch(input({ c: c7, e: e7 }));
  ok(!r.claims[400002], 'the magnet never takes the jackpot (80 px away)');
}

// ── jackpot ──
{
  const jp = D.itemAt(W, 400002, N);
  const reach = D.R_PICK + D.JACKPOT_PICK + D.SLACK;
  const c = {}; C(c, 400002, 'a', jp.readyAt - D.READY_SLACK - 0.05, jp.x, jp.y);
  let r = D.resolveMatch(input({ c }));
  ok(!r.claims[400002] && r.rejected.some(x => x.reason === 'early'), 'jackpot before readyAt - READY_SLACK is rejected');
  const c2 = {}; C(c2, 400002, 'a', jp.readyAt + 0.2, jp.x + reach + 1, jp.y); C(c2, 400002, 'b', jp.readyAt + 0.3, jp.x + reach - 1, jp.y);
  r = D.resolveMatch(input({ c: c2 }));
  ok(r.claims[400002] === 'b' && row(r, 'b').score === D.JACKPOT_VALUE, 'jackpot reach R_PICK + JACKPOT_PICK + SLACK; worth 15', 'reach ' + reach);
}

// ── cave-in strip and the shield exemption ──
{
  const ts = stripT(gem.y);
  const c = {}; C(c, gem.id, 'a', ts - 0.05, gem.x, gem.y); C(c, gem2.id, 'a', stripT(gem2.y) + 0.05, gem2.x, gem2.y);
  let r = D.resolveMatch(input({ c }));
  ok(r.claims[gem.id] === 'a' && !r.claims[gem2.id] && r.rejected.some(x => x.id === gem2.id && x.reason === 'strip'), 'strip: just below the judged line counts, just inside it is rejected', 't* ' + ts.toFixed(2));
  const c2 = {}, e2 = {};
  C(c2, shieldB.id, 'a', 5, shieldB.x, shieldB.y); E(e2, 'a', shieldB.id, 'shield', stripT(gem2.y) - 1, shieldB.x, shieldB.y);
  C(c2, gem2.id, 'a', stripT(gem2.y) + 2, gem2.x, gem2.y);
  r = D.resolveMatch(input({ c: c2, e: e2 }));
  ok(r.claims[gem2.id] === 'a', 'shield: a claim inside the strip during the shield window counts');
  const c3 = {}, e3 = {};
  C(c3, shieldB.id, 'a', 5, shieldB.x, shieldB.y); E(e3, 'a', shieldB.id, 'shield', stripT(gem2.y) + 2 - D.SHIELD_SEC - D.LAG_SLACK - 0.5, shieldB.x, shieldB.y);
  C(c3, gem2.id, 'a', stripT(gem2.y) + 2, gem2.x, gem2.y);
  r = D.resolveMatch(input({ c: c3, e: e3 }));
  ok(!r.claims[gem2.id], 'shield expired (SHIELD_SEC + LAG_SLACK ago): the strip claim is rejected');
  const o4 = {}, c4 = {}; O(o4, popGem.id, 'a', stripT(popGem.y) + 0.5, popGem.x, popGem.y);
  r = D.resolveMatch(input({ o: o4, c: c4 }));
  ok(r.rejected.some(x => x.kind === 'o' && x.reason === 'strip'), 'pop-outs obey the strip too');
}

// ── scores, ties, ranking ──
{
  const c = {};
  C(c, gem.id, 'a', 20, gem.x, gem.y); C(c, gem2.id, 'b', 21, gem2.x, gem2.y);
  let r = D.resolveMatch(input({ c }));
  ok(r.winners.length === 2 && r.winners.indexOf('a') >= 0 && r.winners.indexOf('b') >= 0 && row(r, 'a').rank === 1 && row(r, 'b').rank === 1 && row(r, 'c').rank === 3,
    'tie on the top score: both are winners and share rank 1', JSON.stringify(r.winners));
  ok(r.ranking[0].uid === 'a' && r.ranking[1].uid === 'b', 'tied stayers are listed by the earlier last win first (a at 20 s, b at 21 s)');
  r = D.resolveMatch(input({}));
  ok(r.winners.length === 0, 'nobody scored: no winners (nobody is paid)');
  // leavers rank after stayers
  const c2 = {}, l2 = { c: { at: at(100), won: false } };
  C(c2, gem.id, 'a', 20, gem.x, gem.y); C(c2, gem2.id, 'c', 21, gem2.x, gem2.y); const big = items.find(it => it.type === 'big' && !it.pop && it.y > 2500);
  C(c2, big.id, 'c', 22, big.x, big.y);
  r = D.resolveMatch(input({ c: c2, l: l2 }));
  ok(r.ranking.map(q => q.uid).join(',') === 'a,b,c' && r.winners.join(',') === 'a' && row(r, 'c').left && row(r, 'c').score === 6 && row(r, 'c').leftAt === at(100),
    'a leaver with the best score (6) ranks after the stayers; the best stayer wins', r.ranking.map(q => q.uid + ':' + q.score).join(' '));
  const c3 = {}, l3 = { c: { at: at(100), won: false } };
  C(c3, gem.id, 'c', 22, gem.x, gem.y); C(c3, gem2.id, 'c', 30, gem2.x, gem2.y); C(c3, big.id, 'c', 101, big.x, big.y);
  r = D.resolveMatch(input({ c: c3, l: l3 }));
  ok(row(r, 'c').score === 2 && r.rejected.some(x => x.uid === 'c' && x.reason === 'after-leave'), 'events after the leave record are dropped');
  const l4 = { a: { at: END + 5000, won: false } }, c4 = {}; C(c4, gem.id, 'a', 20, gem.x, gem.y);
  r = D.resolveMatch(input({ c: c4, l: l4 }));
  ok(!row(r, 'a').left && r.winners.join(',') === 'a', 'a leave record written after the end (on the results screen) is not leaving');
}

// ── 20 s stale rule ──
{
  const c = {}; C(c, gem.id, 'b', 20, gem.x, gem.y); C(c, gem2.id, 'a', 21, gem2.x, gem2.y);
  const p = freshP(); p.b = { at: END - 21000 };
  let r = D.resolveMatch(input({ c, p }));
  ok(row(r, 'b').left && row(r, 'b').leftAt === END - 21000 && r.winners.join(',') === 'a', 'last pose 21 s before the end: counts as left');
  p.b = { at: END - 19000 };
  r = D.resolveMatch(input({ c, p }));
  ok(!row(r, 'b').left && r.winners.length === 2, 'last pose 19 s before the end: still in (a short drop is not leaving)');
  const p2 = freshP(); delete p2.c;
  r = D.resolveMatch(input({ c, p: p2 }));
  ok(row(r, 'c').left, 'a player who never sent a pose counts as left');
}

// ── left alone ──
{
  const l = { a: { at: at(30), won: false }, b: { at: at(40), won: false }, c: { at: at(50), won: false } };
  let r = D.resolveMatch(input({ l }));
  ok(row(r, 'c').wonAlone && !row(r, 'a').wonAlone && !row(r, 'b').wonAlone && r.winners.join(',') === 'c' && r.ranking[0].uid === 'c',
    'the last leaver after both others had left wins alone (with 0 diamonds), ranked first');
  const lf = { a: { at: at(30), won: true }, b: { at: at(40), won: true } };
  r = D.resolveMatch(input({ l: lf }));
  ok(!row(r, 'a').wonAlone && !row(r, 'b').wonAlone && r.winners.length === 0, 'forged won:true flags are ignored (c was still playing when a and b left)');
  const ps = freshP(); ps.a = { at: at(10) }; ps.b = { at: at(12) };
  const ls = { c: { at: at(40), won: false } };
  r = D.resolveMatch(input({ l: ls, p: ps }));
  ok(row(r, 'c').wonAlone && r.winners.join(',') === 'c', 'leaving while every other player is stale > 20 s (no l records) is a win alone');
  const ps2 = freshP(); ps2.a = { at: at(25) }; ps2.b = { at: at(12) };
  r = D.resolveMatch(input({ l: ls, p: ps2 }));
  ok(!row(r, 'c').wonAlone && r.winners.length === 0, 'not alone when one rival was seen only 15 s before the leave');
  const ps3 = freshP(); ps3.a = { at: at(170) }; ps3.b = { at: at(12) };
  r = D.resolveMatch(input({ l: ls, p: ps3 }));
  ok(!row(r, 'c').wonAlone, 'not alone when a rival came back later (a pose after the leave)');
  const ltie = { a: { at: at(30), won: false }, b: { at: at(50), won: false }, c: { at: at(50), won: false } };
  r = D.resolveMatch(input({ l: ltie }));
  ok(!row(r, 'b').wonAlone && !row(r, 'c').wonAlone && r.winners.length === 0, 'two players leaving in the same ms: neither left alone');
}

// ── hash mismatch ──
{
  const c = {}; C(c, gem.id, 'a', 20, gem.x, gem.y); const big = items.find(it => it.type === 'big' && !it.pop && it.y > 2500); C(c, big.id, 'a', 22, big.x, big.y); C(c, gem2.id, 'b', 21, gem2.x, gem2.y);
  const r = D.resolveMatch(input({ c, hashMismatch: { a: true } }));
  ok(r.winners.join(',') === 'b' && row(r, 'a').hashMismatch && r.ranking[2].uid === 'a', 'a hash-mismatch player with the top score is excluded from winning (ranked last); the next stayer wins');
  const idx = require('./index.js');
  const good = D.matchHash(D.genWorld(SEED), SEED, N);
  const dig = { cfg: { seed: SEED, t0: T0, n: N, ver: 1, players: { a: { i: 0, name: 'A' }, b: { i: 1, name: 'B' }, c: { i: 2, name: 'C' } } },
    h: { a: 'deadbeef', b: good }, c, p: freshP() };
  const s = idx.digStandings(dig);
  const ra = s.ranking.find(q => q.uid === 'a'), rc = s.ranking.find(q => q.uid === 'c');
  ok(s.winners.join(',') === 'b' && ra.hash === 'mismatch' && rc.hash === 'missing', 'digStandings: h/<uid> checked against matchHash(seed, n); mismatch excluded, missing only flagged');
  const dig2 = { cfg: Object.assign({}, dig.cfg, { players: { a: { i: 0, name: 'A' }, b: { i: 0, name: 'B' }, c: { i: 2, name: 'C' }, z: { i: 7, name: 'Z' } } }), c, p: freshP() };
  const s2 = idx.digStandings(dig2);
  ok(s2.ranking.map(q => q.uid).sort().join(',') === 'a,c', 'digStandings: duplicate cfg indexes keep one uid, an index >= n is dropped', s2.ranking.map(q => q.uid).join(','));
}

// ── garbage and duplicates ──
{
  const c = { '0123': { a: { i: 123, at: at(20), x: 0, y: 0 } }, abc: { a: { at: at(20), x: 0, y: 0 } }, '-1': { a: { at: at(20), x: 0, y: 0 } }, '1e3': { a: { at: at(20), x: 0, y: 0 } } };
  C(c, 999999, 'a', 20, 0, 0);
  c[gem.id] = { a: { i: gem.id, at: 'now', x: gem.x, y: gem.y }, b: null, zz: { i: gem.id, at: at(19), x: gem.x, y: gem.y }, c: { i: gem.id, at: at(21), x: '1', y: gem.y } };
  C(c, gem.id, 'b', 22, gem.x, gem.y);
  c[gem2.id] = 'junk';
  const o = { [popGem.id]: { a: { at: at(20), x: NaN, y: 0 } } };
  const e = { a: { [magnetB.id]: { k: 7, at: at(20), x: 0, y: 0 } }, b: 'x' };
  const r = D.resolveMatch(input({ c, o, e, l: { a: 'junk', b: { at: 'x' } }, p: { a: { at: 'x' }, b: { at: END - 1000 }, c: { at: END - 1000 } } }));
  const reasons = {}; r.rejected.forEach(x => { reasons[x.reason] = (reasons[x.reason] || 0) + 1; });
  ok(r.claims[gem.id] === 'b' && row(r, 'b').score === 1 && reasons['bad-id'] === 4 && reasons['no-item'] === 1 && reasons['not-player'] === 1 && reasons.malformed >= 4,
    'garbage ids, non-numeric fields, null records, a non-player\'s earlier claim and junk leave/pose records are ignored; the valid claim wins', JSON.stringify(reasons));
  ok(row(r, 'a').left && !row(r, 'b').left, 'a junk pose time counts as no pose; a junk leave record is ignored');
  const c2 = {}; C(c2, gem.id, 'a', 20, gem.x, gem.y); C(c2, gem.id, 'b', 20.5, gem.x, gem.y);
  const r2 = D.resolveMatch(input({ c: c2 }));
  ok(row(r2, 'a').score + row(r2, 'b').score === 1, 'an id claimed twice is counted once');
  const c3 = {}; C(c3, gem.id, 'a', -0.5, gem.x, gem.y); C(c3, gem2.id, 'a', D.MATCH_SEC + 1.6, gem2.x, gem2.y);
  const r3 = D.resolveMatch(input({ c: c3 }));
  ok(!r3.claims[gem.id] && !r3.claims[gem2.id] && r3.rejected.filter(x => x.reason === 'time').length === 2, 'claims before match t=0 or after 181.5 s are dropped');
}

// ── 11k-claim flood from one player ──
{
  // honest a/b/c claim real items; x floods 11k claims: every base id at its exact position but 1 s AFTER the honest claims,
  // 3000 far-away claims earlier than the honest ones, junk ids, and a burst of valid-looking claims on items nobody else takes
  const honest = items.filter(it => it.value && !it.pop && it.y > 1500 && it.y < 4500).slice(0, 60);
  const c = {}, players = PLAYERS.concat([{ uid: 'x', idx: 3 }]);
  honest.forEach((it, k) => { const t = Math.min(stripT(it.y) - 2, 20 + k * 0.5); C(c, it.id, PLAYERS[k % 3].uid, t, it.x, it.y); it._t = t; });
  const base = D.resolveMatch(input({ c: JSON.parse(JSON.stringify(c)) }));
  let n = 0;
  honest.forEach(it => { C(c, it.id, 'x', it._t + 1, it.x, it.y); n++; });
  for (let k = 0; k < 3000; k++) { const it = honest[k % honest.length]; if (c[it.id].x) continue; C(c, it.id, 'x', 5, it.x + 200, it.y); n++; }
  for (let id = 0; n < 11000; id++) { if (c[id] && c[id].x) continue; if (id > 5000) { C(c, 500000 + id, 'x', 30, 0, 0); n++; continue; } const it = items[id]; if (!it) continue; C(c, id, 'x', 40 + (id % 1000) / 1000, it.x, it.y); n++; }
  const pp = freshP(); pp.x = { at: END - 1000 };
  const t1 = Date.now();
  const r = D.resolveMatch(input({ c, players, n: 4, p: pp }));
  const ms = Date.now() - t1;
  const same = ['a', 'b', 'c'].every(u => row(r, u).score === row(base, u).score);
  const xr = r.rejected.filter(q => q.uid === 'x'); const why = {}; xr.forEach(q => { why[q.reason] = (why[q.reason] || 0) + 1; });
  const xAccepted = Object.keys(r.claims).filter(id => r.claims[id] === 'x').length;
  ok(n === 11000 && same, '11k-claim flood from one player does not change the other players\' scores', 'a/b/c ' + ['a', 'b', 'c'].map(u => row(r, u).score).join('/') + ', ' + ms + ' ms');
  ok(xAccepted <= D.BURST_MAX && why['q-cap'] > 0, 'the flood is bounded: at most BURST_MAX claims in its 1 s burst, the rest hit the q cap / burst limit', 'accepted ' + xAccepted + ' ' + JSON.stringify(why));
  ok(ms < 5000, 'resolver runtime on 11k events', ms + ' ms');
  // burst limit on its own: 30+ valid-looking claims inside one second, late enough that the q budget is large
  const deep = items.filter(it => it.value && !it.pop && it.y > 4300 && it.y < 8000).slice(0, 40), cb = {};
  deep.forEach((it, k) => C(cb, it.id, 'x', 100 + k * 0.02, it.x, it.y));
  const rb = D.resolveMatch(input({ c: cb, players, n: 4, p: pp }));
  ok(deep.length > D.BURST_MAX && Object.keys(rb.claims).length === D.BURST_MAX && rb.rejected.filter(q => q.reason === 'burst').length === deep.length - D.BURST_MAX, 'burst limit: only 25 claims inside one second count', deep.length + ' items, ' + Object.keys(rb.claims).length + ' counted');
}

console.log((fails ? 'FAILED ' + fails : 'ALL PASS') + ' (' + passes + ' passed)');
process.exit(fails ? 1 : 0);
