/* Side Quest — NetCore: game-agnostic realtime sync for room mini-games over Firebase Realtime Database.
 *
 * Knows nothing about any one game (no world, no scoring, no field names). A game gives it a CONFIG that says which nodes under
 * rooms/<code>/<subtree> it uses and what to write; NetCore supplies the plumbing every such game needs:
 *   - the server clock           net.clock() = Date.now() + .info/serverTimeOffset (live; updates on reconnect)
 *   - "latest" slots             one node per player, last value wins (a pose): plain set, dropped while offline, 1 Hz keep-alive, optional time window
 *   - "once" slots               one write-once node per player (a leave record, a world hash)
 *   - counted events             write-once events keyed by id; each rides in ONE multi-path update together with the player's counter node
 *                                (n = last n + 1) so the rules can cap and order them. Writes are issued back to back in a strict order and NEVER wait for
 *                                an ack. If the server refuses one, every later queued update fails too (the counter no longer matches): the first failure
 *                                is the real reject, the rest are re-numbered from the server's counter and re-sent once (stale ones dropped).
 *   - listener fan-out           child_added + child_changed listeners turned into game events; my own events are delivered when the server has accepted
 *                                them (the echo is the ack), everybody else's as they arrive
 *   - 'reject' events            my counted event was refused / dropped: { kind: <event name>, id }
 *
 * CONFIG (net = NetCore.create(config)):
 *   db            firebase.database() (compat) or an Admin database          ts   firebase.database.ServerValue.TIMESTAMP
 *   base          'rooms/<code>/<subtree>'                                   uid  my uid
 *   t0            server ms the match started (only used for the counter cap)
 *   counter       { key:'q', burst, everyMs }  or null: node q/<uid> = { n, at, k:<event tag>, i:<event id> }, cap n <= burst + (now - t0)/everyMs
 *   latest        { <name>: { key, body(args, ts), toEvent(uid, v), keepAliveMs?, window?(serverMs)->bool } }          node <key>/<uid>
 *   once          { <name>: { key, body(args, ts), toEvent(uid, v), final? } }    node <key>/<uid>; final = after it no more writes are sent
 *   events        { <name>: { tag, id(args), path(args, uid), body(args, ts), order:['id','uid'], idKey, toEvent(ks, v, uid),
 *                             listenKey, maxAgeMs?, offline?:'drop'|'send', needs?:<event name with the same id> } }
 *       path        where the node lives, relative to base; listenKey/order say how to listen: base/<listenKey>/<order[0]>/<order[1]>
 *       idKey       which of order[] names the id (the other is the uid)
 *       needs       this event is dropped if my earlier event of that name with the same id was rejected
 * API: net.latest(name, args)  net.once(name, args) -> Promise  net.event(name, args) -> bool (queued)  net.on(name, cb) -> off()  net.clock()  net.connected()
 *      net.ready(ms) -> Promise  net.close()  net.stats()
 * Exposed as window.NetCore, module.exports under node.
 */
(function (root) {
'use strict';

function create(cfg) {
  var db = cfg.db, TS = cfg.ts, uid = cfg.uid, base = String(cfg.base).replace(/\/+$/, ''), t0 = cfg.t0 || 0;
  var counter = cfg.counter || null, LAT = cfg.latest || {}, ONC = cfg.once || {}, EVT = cfg.events || {};
  var offset = 0, gotOffset = false, isConn = true, closed = false, left = false;
  var offs = [], timers = [], subs = {}, groups = {};
  var st = { sent: 0, acked: 0, failed: 0, rejected: 0, resent: 0, dropped: 0, recoveries: 0, poses: 0, poseFailed: 0 };

  function ref(p) { return db.ref(p ? base + '/' + p : base); }
  function now() { return Date.now() + offset; }
  function warn() { try { if (typeof console !== 'undefined') console.warn.apply(console, ['[NetCore]'].concat([].slice.call(arguments))); } catch (e) {} }

  // ── server clock and connection state ──
  var offReady = null, readyP = null;
  try {
    var offRef = db.ref('.info/serverTimeOffset'), offCb = function (s) { var v = s.val(); if (typeof v === 'number') { offset = v; if (!gotOffset) { gotOffset = true; if (offReady) offReady(); } } };
    offRef.on('value', offCb); offs.push(function () { offRef.off('value', offCb); });
    var cnRef = db.ref('.info/connected'), cnCb = function (s) { isConn = s.val() !== false; };
    cnRef.on('value', cnCb); offs.push(function () { cnRef.off('value', cnCb); });
  } catch (e) { warn('info listeners', e); }

  // ── the counted-event queue ──
  var nLocal = 0, seq = 0, epoch = 0, recovering = false, rootItem = null, recoverTimer = 0, qReady = !counter, held = [], inflight = {}, status = {}, own = {};
  function nInflight(oldOnly) { var k, c = 0; for (k in inflight) if (!oldOnly || inflight[k].epoch < epoch) c++; return c; }
  function readQ() {   // the server's counter for me (0 when none yet); null if it could not be read in time
    return new Promise(function (resolve) {
      var done = false, tm = setTimeout(function () { if (!done) { done = true; resolve(null); } }, 3000);
      timers.push(tm);
      try {
        ref(counter.key + '/' + uid + '/n').once('value').then(function (s) { if (done) return; done = true; clearTimeout(tm); var v = s.val(); resolve(typeof v === 'number' ? v : 0); }, function () { if (done) return; done = true; clearTimeout(tm); resolve(null); });
      } catch (e) { done = true; resolve(null); }
    });
  }
  if (counter) readQ().then(function (n) { if (closed) return; if (n !== null && n > nLocal) nLocal = n; qReady = true; flushHeld(); });

  function pkey(name, id) { return name + ':' + id; }
  function emit(name, ev) {
    var a = subs[name]; if (!a) return;
    a.slice().forEach(function (cb) { try { cb(ev); } catch (e) { warn('handler ' + name, e); } });
  }
  function dropItem(it, why, silent) {   // never sent / given up on: the game takes it back
    var E = EVT[it.name], k = pkey(it.name, it.id);
    st.dropped++; delete own[k]; status[k] = 'rejected'; it.state = 'dropped';
    if (!silent && E.reject !== false && !closed) { st.rejected++; emit('reject', { kind: it.name, id: it.id, why: why }); }
  }
  function send(it) {
    var E = EVT[it.name], k = pkey(it.name, it.id), up = {};
    if (counter) {
      if (nLocal + 1 > counter.burst + Math.floor((now() - t0) / counter.everyMs)) { dropItem(it, 'cap'); return; }   // the rules would refuse it and break the sequence behind it
      it.n = ++nLocal;
    }
    it.epoch = epoch; it.tries++; it.state = 'sent'; inflight[it.seq] = it; (own[k] || (own[k] = { val: null, args: it.args, emitted: false })).state = 'sent';
    up[E.path(it.args, uid)] = E.body(it.args, TS);
    if (counter) up[counter.key + '/' + uid] = { n: it.n, at: TS, k: E.tag, i: it.id };
    st.sent++;
    ref('').update(up).then(function () { onAck(it); }, function (err) { onFail(it, err); });
  }
  function onAck(it) {
    var k = pkey(it.name, it.id), o = own[k];
    delete inflight[it.seq]; st.acked++; it.state = 'acked'; status[k] = 'acked';
    if (o) { o.state = 'acked'; deliverOwn(it.name, it.id); }
    if (recovering) maybeRecover();
  }
  function onFail(it, err) {
    delete inflight[it.seq]; st.failed++; it.state = 'failed';
    if (closed) return;
    if (!recovering && it.epoch === epoch) {   // the first refusal in this sequence: the real reject (unless our counter was simply wrong; checked in recover())
      recovering = true; rootItem = it; epoch++;
      clearTimeout(recoverTimer); recoverTimer = setTimeout(recover, 3000); timers.push(recoverTimer);
    } else held.push(it);   // refused only because an update before it was: re-send after the counter is re-read
    if (recovering) maybeRecover();
    else flushHeld();   // no recovery is running (it ended while this write was still in flight): re-send or drop it now, nothing else would
  }
  function maybeRecover() { if (recovering && !nInflight(true)) recover(); }
  var recoverBusy = false;
  function recover() {
    if (!recovering || recoverBusy || closed) return;
    recoverBusy = true; clearTimeout(recoverTimer); st.recoveries++;
    readQ().then(function (sn) {
      recoverBusy = false; if (closed) return;
      var root = rootItem; rootItem = null; recovering = false;
      if (sn !== null) nLocal = sn;
      if (root) {
        // genuine refusal when the server's counter is exactly one behind the number this update carried; otherwise our counter was out of step: try once more
        if (sn !== null && counter && sn + 1 !== root.n && root.tries < 2) { st.resent++; held.push(root); }
        else dropItem(root, 'refused');
      }
      flushHeld();
    });
  }
  function flushHeld() {
    if (closed || !qReady || recovering) return;
    var list = held; held = [];
    list.sort(function (a, b) { return a.seq - b.seq; });
    list.forEach(function (it) {
      var E = EVT[it.name];
      if (E.needs && status[pkey(E.needs, it.id)] === 'rejected') { dropItem(it, 'needs', true); return; }
      if (it.tries >= 2) { dropItem(it, 'tries'); return; }
      if (E.maxAgeMs && now() - it.born > E.maxAgeMs) { dropItem(it, 'stale'); return; }
      if (it.tries) st.resent++;
      send(it);
    });
  }
  function event(name, args) {
    var E = EVT[name]; if (!E || closed || left) return false;
    var it = { seq: ++seq, name: name, id: E.id(args), args: args, born: now(), epoch: 0, tries: 0, n: 0, state: 'new' };
    if (own[pkey(name, it.id)]) return false;   // already queued, sent or accepted: these events are write-once
    if (E.needs && status[pkey(E.needs, it.id)] === 'rejected') { dropItem(it, 'needs', true); return false; }
    delete status[pkey(name, it.id)];   // a fresh attempt on the same id (the game withdrew the earlier one)
    if (!isConn && E.offline !== 'send') { dropItem(it, 'offline'); return false; }
    own[pkey(name, it.id)] = { state: 'sent', val: null, args: args, emitted: false };   // listener echoes of my own write wait for the server's answer
    if (!qReady || recovering) { held.push(it); return true; }
    send(it); return true;
  }

  // ── latest slots (poses) and once slots (leave, hash) ──
  var lat = {};
  Object.keys(LAT).forEach(function (n) { lat[n] = { last: null, sentAt: -1e9, pending: 0 }; });
  function putLatest(n, args, keep) {
    var S = LAT[n], R = lat[n], tnow = now(); if (!S || closed || left) return;
    if (!keep) R.last = args;
    if (!isConn || R.pending >= 12 || (S.window && !S.window(tnow))) return;   // offline: the SDK would replay a burst of old poses later; a stalled link: do not pile up
    R.sentAt = tnow; R.pending++; st.poses++;
    var done = function () { R.pending--; }, bad = function () { R.pending--; st.poseFailed++; };
    try { ref(S.key + '/' + uid).set(S.body(args, TS)).then(done, bad); } catch (e) { R.pending--; }
  }
  var keepAlive = Object.keys(LAT).filter(function (n) { return LAT[n].keepAliveMs; });
  if (keepAlive.length) {
    var kt = setInterval(function () {
      var tnow = now();
      keepAlive.forEach(function (n) { var R = lat[n]; if (R.last && tnow - R.sentAt >= LAT[n].keepAliveMs) putLatest(n, R.last, true); });
    }, 250);
    timers.push(kt);
  }
  function putOnce(n, args) {
    var S = ONC[n]; if (!S || closed) return Promise.resolve(false);
    if (S.final) { if (left) return Promise.resolve(false); left = true; }
    try { return ref(S.key + '/' + uid).set(S.body(args, TS)).then(function () { return true; }, function () { return false; }); } catch (e) { return Promise.resolve(false); }
  }

  // ── listeners -> events ──
  function listenSpec(name) {
    var S;
    if ((S = LAT[name])) return { kind: 'latest', key: S.key, S: S };
    if ((S = ONC[name])) return { kind: 'once', key: S.key, S: S };
    if ((S = EVT[name])) return { kind: 'event', key: S.listenKey, S: S, E: S };
    return null;
  }
  function deliverOwn(name, id) {   // my event, accepted by the server: hand it to the game (once)
    var E = EVT[name], o = own[pkey(name, id)]; if (!o || o.emitted) return;
    o.emitted = true;
    var v = o.val || E.body(o.args, now()), ks = {};   // the listener's copy carries the server's timestamp; without it the local estimate stands in
    ks[E.idKey] = String(id); ks[E.order[0] === E.idKey ? E.order[1] : E.order[0]] = uid;
    emit(name, E.toEvent(ks, v, uid));
  }
  function attach(name) {
    var sp = listenSpec(name); if (!sp || groups[name]) return;
    var r = ref(sp.key), seen = {}, fns = [];
    function handlerLatest(s) { var v = s.val(); if (v && typeof v === 'object') emit(name, sp.S.toEvent(s.key, v)); }
    function handlerOnce(s) { if (seen[s.key]) return; seen[s.key] = 1; var v = s.val(); if (v !== null && v !== undefined) emit(name, sp.S.toEvent(s.key, v)); }
    function handlerEvent(outer) {
      var E = sp.E, o = outer.val(); if (!o || typeof o !== 'object') return;
      Object.keys(o).forEach(function (inner) {
        var v = o[inner]; if (!v || typeof v !== 'object') return;
        var ks = {}; ks[E.order[0]] = outer.key; ks[E.order[1]] = inner;
        var u = ks.uid, id = ks[E.idKey], dk = outer.key + '/' + inner;
        if (u === uid) {
          var k = pkey(name, id), ow = own[k];
          if (ow) { ow.val = v; if (ow.state === 'sent') return; if (ow.emitted) return; }   // mine, not accepted yet: held until the ack
        }
        if (seen[dk]) return; seen[dk] = 1;
        emit(name, E.toEvent(ks, v, u));
      });
    }
    var cancel = function (e) { warn('listener ' + name + ' cancelled', e && e.message); };
    if (sp.kind === 'latest') { fns.push(['child_added', handlerLatest], ['child_changed', handlerLatest]); }
    else if (sp.kind === 'once') { fns.push(['child_added', handlerOnce], ['child_changed', handlerOnce]); }
    else { fns.push(['child_added', handlerEvent], ['child_changed', handlerEvent]); }
    fns.forEach(function (f) { r.on(f[0], f[1], cancel); });
    groups[name] = { off: function () { fns.forEach(function (f) { try { r.off(f[0], f[1]); } catch (e) {} }); } };
  }
  function on(name, cb) {
    (subs[name] || (subs[name] = [])).push(cb);
    if (name !== 'reject') attach(name);
    var off = function () {
      var a = subs[name]; if (!a) return; var i = a.indexOf(cb); if (i >= 0) a.splice(i, 1);
      if (!a.length && groups[name]) { groups[name].off(); delete groups[name]; }
    };
    return off;
  }
  function close() {
    if (closed) return; closed = true;
    timers.forEach(function (t) { clearTimeout(t); clearInterval(t); }); timers = [];
    Object.keys(groups).forEach(function (n) { groups[n].off(); }); groups = {};
    offs.forEach(function (f) { try { f(); } catch (e) {} }); offs = []; subs = {};
  }
  function ready(ms) {   // the clock offset and my counter are known (or `ms` has passed)
    if (readyP) return readyP;
    readyP = new Promise(function (resolve) {
      var tm = setTimeout(function () { resolve(false); }, ms || 3000); timers.push(tm);
      var a = !counter ? Promise.resolve() : new Promise(function (res) { var i = setInterval(function () { if (qReady) { clearInterval(i); res(); } }, 25); timers.push(i); });
      var b = new Promise(function (res) { if (gotOffset) res(); else offReady = res; });
      Promise.all([a, b]).then(function () { clearTimeout(tm); resolve(true); });
    });
    return readyP;
  }

  return {
    clock: now, connected: function () { return isConn; }, ready: ready, close: close, on: on,
    latest: function (n, a) { putLatest(n, a, false); }, once: putOnce, event: event,
    stats: function () { return Object.assign({ nLocal: nLocal, inflight: nInflight(false), held: held.length, epoch: epoch, offset: offset }, st); }
  };
}

var NetCore = { create: create };
if (typeof module !== 'undefined' && module.exports) module.exports = NetCore;
root.NetCore = NetCore;
})(typeof window !== 'undefined' ? window : globalThis);
