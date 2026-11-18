// Node tests for games/net-core.js + games/dig-net.js against an in-memory fake of the Realtime Database client (no emulator, no network):
// ordered queue, no write waits for an ack, q-counter recovery after a refused update, listener events -> adapter events, own events delivered on the ack,
// clock offset, offline drops, pose keep-alive, counter cap.   Run:  node firebase/functions/test-net-core.js
'use strict';
const path = require('path');
const D = require(path.join(__dirname, '..', '..', 'games', 'dig-core.js'));
global.DigCore = D;
const NetCore = require(path.join(__dirname, '..', '..', 'games', 'net-core.js'));
global.NetCore = NetCore;
const DigNet = require(path.join(__dirname, '..', '..', 'games', 'dig-net.js'));

let fails = 0, passes = 0;
function ok(cond, label, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' | ' + label + (extra !== undefined ? ' | ' + extra : '')); cond ? passes++ : fails++; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── fake server + per-client database ──
const TS = { '.sv': 'timestamp' };
function resolveTs(v, now) { if (v && typeof v === 'object') { if (v['.sv'] === 'timestamp') return now; const o = Array.isArray(v) ? [] : {}; Object.keys(v).forEach(k => { o[k] = resolveTs(v[k], now); }); return o; } return v; }
function getAt(obj, parts) { let c = obj; for (const p of parts) { if (c == null || typeof c !== 'object') return undefined; c = c[p]; } return c; }
function setAt(obj, parts, val) { let c = obj; for (let i = 0; i < parts.length - 1; i++) { if (c[parts[i]] == null || typeof c[parts[i]] !== 'object') c[parts[i]] = {}; c = c[parts[i]]; } if (val === null || val === undefined) delete c[parts[parts.length - 1]]; else c[parts[parts.length - 1]] = val; }
const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const split = (p) => p.split('/').filter(Boolean);

function makeServer(o) {
  o = o || {};
  const S = { data: {}, clients: [], skew: o.skew || 0, latency: o.latency === undefined ? 5 : o.latency, rejectIf: null, issued: [], now() { return Date.now() + S.skew; } };
  S.apply = function (uid, base, updates) {   // the "rules": write-once event nodes and the q sequence
    const q = updates[Object.keys(updates).find(k => /^q\//.test(k))];
    const evKey = Object.keys(updates).find(k => /^[ceo]\//.test(k));
    if (S.rejectIf && S.rejectIf(updates, uid)) return false;
    if (q) {
      const prev = getAt(S.data, split(base + '/q/' + uid + '/n'));
      if (q.n !== (prev === undefined ? 1 : prev + 1)) return false;
    }
    if (evKey && getAt(S.data, split(base + '/' + evKey)) !== undefined) return false;
    const now = S.now();
    Object.keys(updates).forEach(k => setAt(S.data, split(base + '/' + k), resolveTs(updates[k], now)));
    return true;
  };
  S.client = function (uid) {
    const C = { uid, listeners: [], offline: false, offsetEst: S.skew };
    function snap(key, val) { return { key, val: () => clone(val) }; }
    function notify(basePath, before, after, onlyLocal) {   // fire this client's listeners for what changed at/below the written paths
      C.listeners.forEach(L => {
        const pb = getAt(before, split(L.path)) || {}, pa = getAt(after, split(L.path)) || {};
        if (L.evt === 'value') { if (JSON.stringify(pb) !== JSON.stringify(pa)) L.cb(snap(L.path.split('/').pop(), pa)); return; }
        Object.keys(pa).forEach(k => {
          const had = pb[k] !== undefined;
          if (L.evt === 'child_added' && !had) L.cb(snap(k, pa[k]));
          else if (L.evt === 'child_changed' && had && JSON.stringify(pb[k]) !== JSON.stringify(pa[k])) L.cb(snap(k, pa[k]));
        });
      });
    }
    S.clients.push(C);
    C.notify = notify;
    C.db = {
      ref(p) {
        p = p.replace(/^\/+/, '');
        const R = {
          update(obj) { return write(p, obj); },
          set(v) { return write(p, null, v); },
          once() { return new Promise((res) => setTimeout(() => res(snap(p.split('/').pop(), getAt(S.data, split(p)))), S.latency)); },
          on(evt, cb) {
            if (p === '.info/serverTimeOffset') { setTimeout(() => cb(snap('o', S.skew)), 1); C.listeners.push({ path: p, evt, cb }); return; }
            if (p === '.info/connected') { setTimeout(() => cb(snap('c', !C.offline)), 1); C.listeners.push({ path: p, evt, cb }); return; }
            C.listeners.push({ path: p, evt, cb });
            if (evt === 'child_added') { const cur = getAt(S.data, split(p)) || {}; Object.keys(cur).forEach(k => cb(snap(k, cur[k]))); }
          },
          off(evt, cb) { C.listeners = C.listeners.filter(L => !(L.path === p && L.evt === evt && (!cb || L.cb === cb))); }
        };
        return R;
      }
    };
    function write(p, obj, val) {   // optimistic local event now, the server's answer after `latency`
      const base = p;
      const updates = obj ? clone(obj) : { '': val };
      S.issued.push({ uid, base, updates: clone(updates), at: Date.now() });
      const before = clone(S.data);
      const est = Date.now() + C.offsetEst;
      const local = clone(S.data);
      Object.keys(updates).forEach(k => setAt(local, split(base + '/' + k), resolveTs(updates[k], est)));
      C.notify(base, before, local);   // the SDK fires the local event synchronously
      return new Promise((res, rej) => setTimeout(() => {
        if (C.offline) return;   // queued by the SDK until reconnect: never resolves in this fake
        const b2 = clone(S.data);
        const ok2 = S.apply(uid, base, updates);
        if (!ok2) { rej(Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' })); return; }
        S.clients.forEach(c => { if (c === C) c.notify(base, local, S.data); else setTimeout(() => c.notify(base, b2, clone(S.data)), S.latency); });
        res();
      }, S.latency));
    }
    return C;
  };
  return S;
}

const CODE = 'T1234', ME = 'meU', OTHER = 'otherU';
const BASE = 'rooms/' + CODE + '/dig';
function mk(S, uid, extra) {
  const C = S.client(uid), t0 = S.now() - D.LEAD_MS - 10000;   // match clock reads 10 s
  const dn = DigNet.create(Object.assign({ db: C.db, ts: TS, roomCode: CODE, uid, t0 }, extra || {}));
  return { C, dn, net: dn.net, core: dn.core, t0 };
}
const qn = (S, uid) => getAt(S.data, split(BASE + '/q/' + (uid || ME) + '/n'));

(async () => {
  // 1. clock offset
  {
    const S = makeServer({ skew: 4321 }); const a = mk(S, ME);
    await a.dn.ready(1500);
    const off = a.dn.clock() - Date.now();
    ok(Math.abs(off - 4321) < 50, 'clock(): .info/serverTimeOffset applied', 'offset ' + off);
    a.dn.close();
  }
  // 2. ordered queue, nothing waits for an ack
  {
    const S = makeServer({ latency: 300 }); const a = mk(S, ME);
    await a.dn.ready(1500);
    const t = Date.now();
    a.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    a.net.claim(101, 160, 90); a.net.claim(102, 161, 95); a.net.pop(103, 162, 99); a.net.usePower(101, 'boost', 160, 99, 0, 1);
    const sent = S.issued.slice(), dt = Date.now() - t;
    ok(sent.length === 5 && dt < 50, 'all 5 writes issued immediately (before any ack, latency 300 ms)', sent.length + ' writes in ' + dt + ' ms');
    const ns = sent.filter(w => w.updates['q/' + ME]).map(w => w.updates['q/' + ME].n);
    ok(JSON.stringify(ns) === '[1,2,3,4]', 'counter n = 1,2,3,4 in call order', JSON.stringify(ns));
    const kinds = sent.filter(w => w.updates['q/' + ME]).map(w => w.updates['q/' + ME].k + ':' + w.updates['q/' + ME].i).join(',');
    ok(kinds === 'c:101,c:102,o:103,e:101', 'one event per update, k/i as the rules want', kinds);
    const first = sent[1].updates;
    ok(Object.keys(first).sort().join() === 'c/101/' + ME + ',q/' + ME && first['c/101/' + ME].i === 101 && JSON.stringify(first['c/101/' + ME].at) === JSON.stringify(TS) && JSON.stringify(first['q/' + ME].at) === JSON.stringify(TS), 'claim + q written in one multi-path update with server timestamps');
    await sleep(900);
    ok(qn(S) === 4 && getAt(S.data, split(BASE + '/e/' + ME + '/101')).k === 'boost', 'server accepted all four in order', 'q.n=' + qn(S));
    a.dn.close();
  }
  // 3. refused update: real reject + renumbered resend of the victims
  {
    const S = makeServer({ latency: 20 }); const a = mk(S, ME);
    const ev = { claim: [], reject: [], pop: [], use: [] };
    a.net.on('claim', e => ev.claim.push(e)); a.net.on('reject', e => ev.reject.push(e)); a.net.on('pop', e => ev.pop.push(e)); a.net.on('use', e => ev.use.push(e));
    await a.dn.ready(1500);
    S.rejectIf = (u) => !!u['c/12/' + ME];
    a.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    a.net.claim(11, 160, 90); a.net.claim(12, 160, 92); a.net.claim(13, 160, 94); a.net.pop(14, 160, 96); a.net.usePower(12, 'shield', 160, 96, 0, 1); a.net.usePower(13, 'bomb', 160, 96, 0, 1);
    await sleep(1000);
    ok(ev.reject.length === 1 && ev.reject[0].kind === 'claim' && ev.reject[0].id === 12, 'exactly one reject event, for the claim the rules refused', JSON.stringify(ev.reject));
    ok(ev.claim.map(e => e.id).sort().join() === '11,13', 'claims 11 and 13 delivered after their acks; 12 never', ev.claim.map(e => e.id).join());
    ok(ev.pop.length === 1 && ev.pop[0].id === 14, 'the pop behind the refused update was re-sent and accepted');
    ok(ev.use.length === 1 && ev.use[0].src === 13, 'use of 12 dropped (its claim was refused), use of 13 re-sent and accepted', JSON.stringify(ev.use.map(e => e.src)));
    ok(qn(S) === 4, 'server counter is gap-free after the recovery (4 accepted events)', 'q.n=' + qn(S));
    ok(getAt(S.data, split(BASE + '/c/12')) === undefined, 'refused claim not stored');
    const st = a.core.stats();
    ok(st.recoveries === 1 && st.resent === 3, 'one recovery, three victims re-sent', JSON.stringify(st));
    S.rejectIf = null; a.net.claim(15, 160, 99); await sleep(150);
    ok(qn(S) === 5, 'writes continue normally after a recovery');
    a.dn.close();
  }
  // 4. counter out of step (another tab / reload used some numbers): the root is retried, not dropped
  {
    const S = makeServer({ latency: 20 }); const a = mk(S, ME);
    const rej = []; a.net.on('reject', e => rej.push(e));
    await a.dn.ready(1500);
    setAt(S.data, split(BASE + '/q/' + ME), { n: 7, at: 1, k: 'c', i: 1 });   // someone else advanced it after we read it
    a.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    a.net.claim(31, 160, 90); a.net.claim(32, 160, 92);
    await sleep(700);
    ok(rej.length === 0 && getAt(S.data, split(BASE + '/c/31/' + ME)) && getAt(S.data, split(BASE + '/c/32/' + ME)) && qn(S) === 9, 'a wrong local counter is repaired from the server value; both claims land', 'q.n=' + qn(S) + ' rejects ' + rej.length);
    a.dn.close();
  }
  // 5. listener events -> adapter events; own events delivered on the ack
  {
    const S = makeServer({ latency: 60 }); const a = mk(S, ME), b = mk(S, OTHER);
    const got = { pose: [], claim: [], pop: [], use: [], leave: [], hash: [] };
    Object.keys(got).forEach(k => a.net.on(k, e => got[k].push(e)));
    await Promise.all([a.dn.ready(1500), b.dn.ready(1500)]);
    b.net.sendPose({ x: 200, y: 100, fx: 0.5, fy: 0.5, f: 17 });
    b.net.claim(500, 200, 110); b.net.pop(501, 201, 111); b.net.usePower(500, 'magnet', 200, 112, 1, 0);
    b.net.hash('abc123'); await sleep(40); b.net.leave(true);
    await sleep(400);
    const p = got.pose.find(e => e.uid === OTHER);
    ok(p && p.x === 200 && p.fy === 0.5 && p.f === 17 && typeof p.at === 'number', "'pose' event from p/<uid>", JSON.stringify(p));
    ok(got.claim.length === 1 && got.claim[0].uid === OTHER && got.claim[0].id === 500 && got.claim[0].x === 200 && typeof got.claim[0].at === 'number', "'claim' event from c/<id>/<uid> (child_added)", JSON.stringify(got.claim[0]));
    ok(got.pop.length === 1 && got.pop[0].id === 501, "'pop' event");
    ok(got.use.length === 1 && got.use[0].src === 500 && got.use[0].k === 'magnet' && got.use[0].fx === 1, "'use' event from e/<uid>/<src>", JSON.stringify(got.use[0]));
    ok(got.hash.length === 1 && got.hash[0].uid === OTHER && got.hash[0].h === 'abc123', "'hash' event");
    ok(got.leave.length === 1 && got.leave[0].uid === OTHER && got.leave[0].won === true, "'leave' event");
    // a later claimant on the same id arrives as child_changed
    a.net.sendPose({ x: 200, y: 100, fx: 0, fy: 1, f: 0 });
    const before = got.claim.length; a.net.claim(500, 201, 112);
    ok(got.claim.length === before, 'my own claim is NOT delivered before the server accepted it');
    await sleep(300);
    const mine = got.claim.filter(e => e.uid === ME);
    ok(mine.length === 1 && mine[0].id === 500 && typeof mine[0].at === 'number', 'my own claim on an id someone already claimed arrives (child_changed) once, on the ack', JSON.stringify(mine));
    // a clean second client sees both claimants on the id
    const c = mk(S, 'lateU'); const lateClaims = []; c.net.on('claim', e => lateClaims.push(e.uid)); await sleep(50);
    ok(lateClaims.sort().join() === [ME, OTHER].sort().join(), 'a client that attaches later replays both claimants of the id', lateClaims.join());
    a.dn.close(); b.dn.close(); c.dn.close();
  }
  // 6. my own events are deduplicated and an echo does not fire twice
  {
    const S = makeServer({ latency: 30 }); const a = mk(S, ME);
    const claims = []; a.net.on('claim', e => claims.push(e)); await a.dn.ready(1500);
    a.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 }); a.net.claim(7, 160, 90); a.net.claim(7, 160, 91);   // the game asked twice
    await sleep(300);
    ok(claims.length === 1 && qn(S) === 1 && S.issued.filter(w => w.updates['q/' + ME]).length === 1, 'asking twice for one id writes it once (write-once), one claim event', 'events ' + claims.length + ', q.n=' + qn(S) + ', issued ' + S.issued.filter(w => w.updates['q/' + ME]).length);
    a.dn.close();
  }
  // 7. offline: claims dropped with a reject, poses not queued; use still goes out
  {
    const S = makeServer({ latency: 20 }); const a = mk(S, ME);
    const rej = []; a.net.on('reject', e => rej.push(e)); await a.dn.ready(1500);
    S.clients.forEach(c => { c.offline = true; c.listeners.filter(L => L.path === '.info/connected').forEach(L => L.cb({ val: () => false })); });
    const n0 = S.issued.length;
    a.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 }); a.net.claim(9, 160, 90); a.net.pop(8, 160, 90);
    ok(S.issued.length === n0 && rej.length === 2 && rej.every(r => r.why === 'offline'), 'offline: no pose / claim / pop is queued; the game gets a reject for the claim and the pop', JSON.stringify(rej));
    ok(a.net.connected() === false, 'connected() follows .info/connected');
    a.dn.close();
  }
  // 8. pose keep-alive + window
  {
    const S = makeServer({ latency: 5 }); const a = mk(S, ME, { t0: undefined });
    a.dn.close();
    const C = S.client(ME), t0 = S.now() - D.LEAD_MS - 5000;
    const dn = DigNet.create({ db: C.db, ts: TS, roomCode: CODE, uid: ME, t0 });
    await dn.ready(1500);
    const nPose = () => S.issued.filter(w => w.updates['']).length;
    dn.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    await sleep(1500);
    ok(nPose() >= 2, 'pose keep-alive re-sends the last pose when nothing else was sent for 1 s', 'poses written ' + nPose());
    dn.close(); const n1 = nPose(); await sleep(1300);
    ok(nPose() === n1, 'close() stops the keep-alive');
    // outside the rules' pose window nothing is written
    const C2 = S.client('earlyU'), early = DigNet.create({ db: C2.db, ts: TS, roomCode: CODE, uid: 'earlyU', t0: S.now() - 500 });   // 0.5 s after t0: before t0 + 3 s
    await early.ready(1500); const n2 = S.issued.length; early.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    ok(S.issued.length === n2, 'no pose is written before t0 + 3 s (the rules would refuse it)');
    early.close();
  }
  // 9. counter cap: more events than the rules allow are dropped locally instead of breaking the sequence
  {
    const S = makeServer({ latency: 5 }); const C = S.client(ME), t0 = S.now() - D.LEAD_MS - 1000;
    const dn = DigNet.create({ db: C.db, ts: TS, roomCode: CODE, uid: ME, t0 });
    const rej = []; dn.net.on('reject', e => rej.push(e)); await dn.ready(1500);
    dn.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    for (let i = 0; i < 45; i++) dn.net.claim(1000 + i, 160, 90);   // cap = 30 + floor((now - t0)/200) ~ 30 + 35
    await sleep(60);
    const cap = D.Q_BURST + Math.floor((dn.clock() - t0) / D.Q_EVERY_MS);
    ok(S.issued.filter(w => w.updates['q/' + ME]).length === Math.min(45, cap), 'events beyond the counter cap are not sent', 'cap ' + cap + ', sent ' + S.issued.filter(w => w.updates['q/' + ME]).length);
    dn.close();
    // tight cap: t0 = now -> only the burst
    const C3 = S.client('capU'), d3 = DigNet.create({ db: C3.db, ts: TS, roomCode: CODE, uid: 'capU', t0: S.now() }); const rj = []; d3.net.on('reject', e => rj.push(e)); await d3.ready(1500);
    for (let i = 0; i < 40; i++) d3.net.claim(2000 + i, 160, 90);
    ok(S.issued.filter(w => w.uid === 'capU' && w.updates['q/capU']).length === 30 && rj.length === 10 && rj.every(r => r.why === 'cap'), 'burst of 40 at t0: 30 sent, 10 rejected locally with why=cap', rj.length + ' rejects');
    d3.close();
  }
  // 10. the host's start update
  {
    const u = DigNet.startUpdates(CODE, 12345, [{ uid: 'a', name: 'Ann' }, { uid: 'b', name: 'Bo' }, { uid: 'c', name: 'Cy' }], TS);
    const cfg = u['rooms/' + CODE + '/dig/cfg'];
    ok(Object.keys(u).length === 2 && u['rooms/' + CODE + '/games/current/status'] === 'active' && cfg.t0 === TS && cfg.n === 3 && cfg.players.c.i === 2 && cfg.ver === DigNet.VER && cfg.seed === 12345, 'startUpdates: cfg + status in one update, t0 = server timestamp, players with idx');
  }
  // 11. a write refused after the recovery already ended (it was in flight for longer than the 3 s recovery timer): re-sent, not parked in the held list forever
  {
    const S = makeServer({ latency: 20 }); const a = mk(S, ME);
    const rej = [], uses = []; a.net.on('reject', e => rej.push(e)); a.net.on('use', e => uses.push(e));
    await a.dn.ready(1500);
    a.net.sendPose({ x: 160, y: 80, fx: 0, fy: 1, f: 0 });
    a.net.claim(21, 160, 90); await sleep(150);   // accepted: the use below may go out
    let refuseUse = true;
    S.rejectIf = (u) => !!u['c/22/' + ME] || (refuseUse && !!u['e/' + ME + '/21'] && !(refuseUse = false));   // 22 is refused; the use only once, and only after the recovery
    S.latency = 4000; a.net.usePower(21, 'shield', 160, 96, 0, 1);   // slow: still in flight when the recovery timer (3 s) fires
    S.latency = 20; a.net.claim(22, 160, 92);   // refused quickly: starts the recovery
    await sleep(4600);
    const st = a.core.stats();
    ok(st.held === 0, 'a late refusal does not leave the write in the held list', JSON.stringify(st));
    ok(getAt(S.data, split(BASE + '/e/' + ME + '/21')) !== undefined && uses.some(e => e.src === 21), 'the late-refused write is re-sent and accepted', JSON.stringify(rej));
    ok(rej.length === 1 && rej[0].id === 22, 'only the claim the rules refused is rejected', JSON.stringify(rej));
    a.dn.close();
  }
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
