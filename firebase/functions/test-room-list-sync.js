// Emulator tests for the room-creation server side: roomList count/game sync triggers, the onRoomMetaCreated name
// backstop, the cleanupEmptyRooms roomList/roomNames orphan sweep, and setRoomName (callable, over HTTP).
// EMULATORS ONLY (project demo-room-fn: a demo- project can never reach a real one). Synthetic users exist only inside the
// emulators. Start them first (JDK 21: Android Studio's bundled jbr; the system Java 17 cannot run the database emulator),
// with a config whose emulators block uses database 9160 / functions 5167 (or set ROOM_FN_DB / ROOM_FN_FN):
//   JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" npx firebase emulators:start --only database,functions --project demo-room-fn --config <that config>
//   node firebase/functions/test-room-list-sync.js
// ROOM_RULES_FILE=<path> overrides the rules uploaded into the namespace (default FIREBASE_RULES_PRODUCTION.json).
'use strict';
const DB_HOST = process.env.ROOM_FN_DB || '127.0.0.1:9160';
const FN_HOST = process.env.ROOM_FN_FN || '127.0.0.1:5167';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
process.env.GCLOUD_PROJECT = 'demo-room-fn';
const PROJECT = 'demo-room-fn', NS = 'demo-room-fn';   // the Functions emulator's admin SDK uses this namespace for a demo project
const DB_URL = 'https://' + NS + '.firebaseio.com';
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: DB_URL, projectId: PROJECT });
const EMU_DB = 'http://' + DB_HOST, EMU_FN = 'http://' + FN_HOST + '/' + PROJECT + '/us-central1/';
for (const u of [EMU_DB, EMU_FN]) if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(u + '/')) throw new Error('refusing: not a local emulator');

const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');
const fns = require('./index.js');                       // in-process copy: only for cleanupEmptyRooms (a pubsub schedule cannot be fired here)
const db = admin.database();                             // root (bypasses rules): seeding and reading only
const TS = admin.database.ServerValue.TIMESTAMP;
const RULES_FILE = process.env.ROOM_RULES_FILE ? path.resolve(process.env.ROOM_RULES_FILE) : path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');

let fails = 0, passes = 0;
function ok(section, cond, label, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : ''));
  if (cond) passes++; else fails++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + (ms || 8000); let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(150); } return v; }
const val = async (p) => (await db.ref(p).once('value')).val();

// The Functions emulator does not verify ID-token signatures, so a synthetic unsigned token for a made-up uid is enough.
const tokens = {};
function b64u(o) { return Buffer.from(JSON.stringify(o)).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function user(name) {
  const uid = 'troom' + name, now = Math.floor(Date.now() / 1000);
  tokens[uid] = b64u({ alg: 'none', typ: 'JWT' }) + '.' + b64u({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
    firebase: { sign_in_provider: 'anonymous', identities: {} } }) + '.';
  return uid;
}
async function call(fn, uid, data) {
  const res = await fetch(EMU_FN + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens[uid] }, body: JSON.stringify({ data }) });
  const j = await res.json();
  if (j.error) return { error: j.error.status || j.error.message };
  return j.result;
}
const asDb = (uid) => admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT, databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: 'anonymous' } } } }, 'u-' + uid).database();

async function loadRules() {
  const res = await fetch(EMU_DB + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules: ' + await res.text());
}

// The client's create: ONE multi-path update (same shape as firebase/rules-tests-rooms/test-room-rules.js createUpdate)
function createUpdate(uid, code, name, opts) {
  opts = opts || {};
  const meta = { host: uid, hostName: 'Host ' + uid.slice(-3), createdAt: TS, mission: '—', missionSeq: 1, name };
  if (opts.ic) meta.ic = opts.ic;
  if (opts.priv) meta.private = true;
  const u = {
    ['rooms/' + code + '/meta']: meta,
    ['rooms/' + code + '/members/' + uid]: { name: meta.hostName, at: TS },
    ['roomNames/' + name.toLowerCase()]: code,
    ['roomCreateAt/' + uid]: TS
  };
  if (!opts.priv) u['roomList/' + code] = Object.assign({ n: name, h: meta.hostName, at: TS }, opts.ic ? { ic: opts.ic } : {});
  return u;
}

async function main() {
  console.log('rules file: ' + RULES_FILE);
  await loadRules();
  await db.ref().set(null);
  const H = user('Host'), A = user('Alice'), B = user('Bob'), H2 = user('Host2');
  const dbs = { [H]: asDb(H), [A]: asDb(A), [B]: asDb(B), [H2]: asDb(H2) };
  const P = 'PUBL1', Q = 'PRIVAT1';

  // ── count sync ──
  await dbs[H].ref().update(createUpdate(H, P, 'Sync Room'));
  ok('count', (await until(async () => (await val('roomList/' + P + '/c')) === 1)), 'creator member write -> c = 1', JSON.stringify(await val('roomList/' + P)));
  await dbs[A].ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: TS });
  await dbs[B].ref('rooms/' + P + '/members/' + B).set({ name: 'Bob', at: TS });
  ok('count', (await until(async () => (await val('roomList/' + P + '/c')) === 3)), 'two joins -> c = 3', await val('roomList/' + P + '/c'));
  await dbs[B].ref('rooms/' + P + '/members/' + B).remove();
  ok('count', (await until(async () => (await val('roomList/' + P + '/c')) === 2)), 'one leave -> c = 2', await val('roomList/' + P + '/c'));
  const entry = await val('roomList/' + P);
  ok('count', entry && entry.n === 'Sync Room' && typeof entry.at === 'number' && entry.h === 'Host ost', 'entry keeps n / h / at', JSON.stringify(entry));

  await rootRemoveListAndWait(P);
  await dbs[B].ref('rooms/' + P + '/members/' + B).set({ name: 'Bob', at: TS });
  await sleep(2500);
  ok('count', (await val('roomList/' + P)) === null, 'a join after the entry was deleted does NOT recreate it', JSON.stringify(await val('roomList/' + P)));
  await dbs[B].ref('rooms/' + P + '/members/' + B).remove();
  await sleep(2500);
  ok('count', (await val('roomList/' + P)) === null, 'a leave after the entry was deleted does NOT recreate it');

  // private room: never gets an entry
  await dbs[H2].ref().update(createUpdate(H2, Q, 'Private Sync', { priv: true }));
  await dbs[A].ref('rooms/' + Q + '/members/' + A).set({ name: 'Alice', at: TS });
  await dbs[H2].ref('rooms/' + Q + '/games/current').update({ type: 'draw', status: 'inviting', hostUid: H2, startedAt: TS });
  await sleep(3000);
  // poll, not a fixed wait: a join that lands while the only trigger worker is busy waits for a cold-started emulator worker (~4 s seen)
  const qCount = await until(async () => (await val('roomMemberCounts/' + Q)) === 2, 20000);
  ok('count', (await val('roomList/' + Q)) === null, 'private room: joins and a game start never create a list entry');
  ok('count', qCount, 'private room: the existing roomMemberCounts counter still works', await val('roomMemberCounts/' + Q));

  // ── game sync ──
  const G = 'GAME1';
  await db.ref('roomCreateAt/' + H).set(Date.now() - 60000);
  await dbs[H].ref().update(createUpdate(H, G, 'Game Room'));
  await until(async () => (await val('roomList/' + G + '/c')) === 1);
  const start = (type) => dbs[H].ref().update({ ['rooms/' + G + '/games/current/type']: type, ['rooms/' + G + '/games/current/status']: 'inviting', ['rooms/' + G + '/games/current/hostUid']: H, ['rooms/' + G + '/games/current/startedAt']: TS });
  await start('draw');
  ok('game', (await until(async () => (await val('roomList/' + G + '/g')) === 'draw')), "draw inviting -> g = 'draw'", await val('roomList/' + G + '/g'));
  await dbs[H].ref('rooms/' + G + '/games/current/status').set('active');
  await sleep(1500);
  ok('game', (await val('roomList/' + G + '/g')) === 'draw', "active -> g stays 'draw'");
  await dbs[H].ref('rooms/' + G + '/games/current/status').set('scoring');
  await sleep(1500);
  ok('game', (await val('roomList/' + G + '/g')) === 'draw', "scoring -> g stays 'draw'");
  await dbs[H].ref('rooms/' + G + '/games/current/status').set('finished');
  ok('game', (await until(async () => (await val('roomList/' + G + '/g')) === null)), 'finished -> g removed', await val('roomList/' + G + '/g'));
  await start('dig');
  ok('game', (await until(async () => (await val('roomList/' + G + '/g')) === 'dig')), "dig inviting -> g = 'dig'", await val('roomList/' + G + '/g'));
  await dbs[H].ref('rooms/' + G + '/games/current/status').set('cancelled');
  ok('game', (await until(async () => (await val('roomList/' + G + '/g')) === null)), 'cancelled -> g removed');
  const ge = await val('roomList/' + G);
  ok('game', ge && ge.n === 'Game Room' && ge.c === 1, 'game sync leaves n / c intact', JSON.stringify(ge));
  await rootRemoveListAndWait(G);
  await start('wyr');
  await sleep(2500);
  ok('game', (await val('roomList/' + G)) === null, 'a game start after the entry was deleted does NOT recreate it');

  // ── onRoomMetaCreated backstop ──
  const M1 = 'MODR1', M2 = 'MODR2', M3 = 'MODR3';
  await db.ref('roomCreateAt/' + H).set(Date.now() - 60000);
  await dbs[H].ref().update(createUpdate(H, M1, 'hitler fan club'));
  ok('moderation', (await until(async () => (await val('rooms/' + M1 + '/meta/name')) === 'Room ' + M1)), 'harmful name -> meta renamed to "Room <code>"', await val('rooms/' + M1 + '/meta/name'));
  ok('moderation', (await until(async () => (await val('roomList/' + M1 + '/n')) === 'Room ' + M1)), 'list entry n follows', await val('roomList/' + M1 + '/n'));
  ok('moderation', (await val('roomNames/hitler fan club')) === null, 'old name claim freed');
  ok('moderation', (await val('roomNames/room ' + M1.toLowerCase())) === M1, 'new name claimed');
  await db.ref('roomCreateAt/' + A).set(Date.now() - 60000);
  await dbs[A].ref().update(createUpdate(A, M2, 'Evil‮Name'));     // bidi override: passes the rules regex, caught here
  ok('moderation', (await until(async () => (await val('rooms/' + M2 + '/meta/name')) === 'Room ' + M2)), 'bidi-override name -> renamed', await val('rooms/' + M2 + '/meta/name'));
  ok('moderation', (await val('roomNames/evil‮name')) === null, 'its claim freed');
  await db.ref('roomCreateAt/' + B).set(Date.now() - 60000);
  await dbs[B].ref().update(createUpdate(B, M3, 'Totally Fine Room', { ic: 'p:music' }));
  await sleep(2500);
  ok('moderation', (await val('rooms/' + M3 + '/meta/name')) === 'Totally Fine Room' && (await val('roomNames/totally fine room')) === M3 && (await val('roomList/' + M3 + '/n')) === 'Totally Fine Room', 'a normal name is left alone');
  await db.ref('rooms/GHST1/meta/emptySince').set(Date.now());   // what onRoomMemberLeft writes after a room was deleted
  await sleep(1500);
  ok('moderation', (await val('rooms/GHST1/meta/name')) === null, 'a nameless meta (emptySince only) is ignored');

  // ── setRoomName ──
  const S = 'NAME1';
  await db.ref('roomCreateAt/' + H).set(Date.now() - 60000);
  await dbs[H].ref().update(createUpdate(H, S, 'Before Rename'));
  await until(async () => (await val('roomList/' + S + '/c')) === 1);
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S, name: '' })).error === 'INVALID_ARGUMENT', 'empty name rejected');
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S, name: '   ' })).error === 'INVALID_ARGUMENT', 'whitespace-only name rejected');
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S })).error === 'INVALID_ARGUMENT', 'missing name rejected');
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S, name: 'x'.repeat(25) })).error === 'INVALID_ARGUMENT', '25-character name rejected');
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S, name: 'a/b' })).error === 'INVALID_ARGUMENT', "name with '/' rejected");
  ok('setRoomName', (await call('setRoomName', A, { roomCode: S, name: 'Hijack' })).error === 'PERMISSION_DENIED', 'non-host rejected');
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S, name: 'Sync Room' })).error === 'ALREADY_EXISTS', 'name taken by another room rejected');
  ok('setRoomName', (await val('rooms/' + S + '/meta/name')) === 'Before Rename', 'rejections left the name alone');
  const r = await call('setRoomName', H, { roomCode: S, name: '  After   Rename  ' });
  ok('setRoomName', r && r.success && r.name === 'After Rename', 'valid rename (trimmed, spaces collapsed)', JSON.stringify(r));
  ok('setRoomName', (await val('rooms/' + S + '/meta/name')) === 'After Rename', 'meta.name updated');
  ok('setRoomName', (await val('roomList/' + S + '/n')) === 'After Rename', 'roomList n updated');
  ok('setRoomName', (await val('roomNames/after rename')) === S && (await val('roomNames/before rename')) === null, 'new claim set, old claim freed');
  ok('setRoomName', (await call('setRoomName', H, { roomCode: S, name: 'x'.repeat(24) })).success === true, '24-character name accepted');
  ok('setRoomName', (await call('setRoomName', H2, { roomCode: Q, name: 'Private Renamed' })).success === true && (await val('roomList/' + Q)) === null && (await val('rooms/' + Q + '/meta/name')) === 'Private Renamed', 'renaming a private room does not create a list entry');

  // ── cleanupEmptyRooms orphan sweep (in-process run of the scheduled function) ──
  await db.ref().set(null);
  const now = Date.now();
  const seedRoom = async (code, name, extra) => {
    const room = Object.assign({ meta: { host: H, hostName: 'H', createdAt: now, mission: '—', missionSeq: 1, name }, members: { [H]: { name: 'H', at: now } } }, extra || {});
    await db.ref('rooms/' + code).set(room);
  };
  await seedRoom('LIVE1', 'Live One'); await db.ref('roomNames/live one').set('LIVE1'); await db.ref('roomList/LIVE1').set({ n: 'Live One', h: 'H', at: now, c: 1 });
  await seedRoom('LIVE2', 'Shared Key'); await db.ref('roomNames/shared key').set('LIVE2');
  await db.ref('roomList/ORPH1').set({ n: 'Orphan', h: 'H', at: now, c: 1 });
  await db.ref('roomNames/ghost name').set('GONE1');
  await db.ref('roomNames/bad value').set('not/a code');
  await db.ref('rooms/EMPT1').set({ meta: { host: H, hostName: 'H', createdAt: now, mission: '—', missionSeq: 1, name: 'Empty One', emptySince: now - 6 * 60 * 1000 } });
  await db.ref('roomNames/empty one').set('EMPT1'); await db.ref('roomList/EMPT1').set({ n: 'Empty One', h: 'H', at: now, c: 0 });
  await db.ref('rooms/OLDR1').set({ meta: { host: H, hostName: 'H', createdAt: now - 25 * 3600 * 1000, mission: '—', missionSeq: 1, name: 'Shared Key' } });   // TTL room whose name key is held by LIVE2
  await db.ref('roomList/OLDR1').set({ n: 'Shared Key', h: 'H', at: now, c: 0 });
  await seedRoom('AWAY1', 'Away Host', { members: { [A]: { name: 'NewHost', at: now - 1000 } } });
  await db.ref('rooms/AWAY1/meta/hostAwaySince').set(now - 6 * 60 * 1000);
  await db.ref('roomNames/away host').set('AWAY1'); await db.ref('roomList/AWAY1').set({ n: 'Away Host', h: 'H', at: now, c: 1 });
  const res = await fns.cleanupEmptyRooms.run({}, {});
  ok('cleanup', res && res.deleted === 2, 'deleted the empty room and the TTL room', JSON.stringify(res));
  ok('cleanup', (await val('roomList/ORPH1')) === null, 'orphan list entry (no room) removed');
  ok('cleanup', (await val('roomNames/ghost name')) === null, 'orphan name claim (room gone) removed');
  ok('cleanup', (await val('roomNames/bad value')) === null, 'claim with a non-code value removed');
  ok('cleanup', (await val('rooms/EMPT1')) === null && (await val('roomList/EMPT1')) === null && (await val('roomNames/empty one')) === null, 'empty room: room, list entry, claim all removed');
  ok('cleanup', (await val('rooms/OLDR1')) === null && (await val('roomList/OLDR1')) === null, 'TTL room: room and list entry removed');
  ok('cleanup', (await val('roomNames/shared key')) === 'LIVE2', "TTL room's name key held by ANOTHER live room is not freed");
  ok('cleanup', (await val('roomNames/live one')) === 'LIVE1' && (await val('roomList/LIVE1/n')) === 'Live One', 'live room claim and entry kept');
  ok('cleanup', (await val('rooms/AWAY1/meta/host')) === A && (await val('roomList/AWAY1/h')) === 'NewHost', 'host handoff also updates the list entry h');
  ok('cleanup', (await val('roomList/LIVE2')) === null, 'cleanup never creates a list entry (LIVE2 had none)');
  ok('cleanup', res && res.orphans === 3, 'orphans counted: list ORPH1, claims ghost name + bad value', res && res.orphans);

  // ── cleanupEmptyRooms: memberless ghost rooms (no members, no emptySince) older than the grace period ──
  const ghostRoom = (code, name, ageMs) => db.ref('rooms/' + code).set({ meta: { host: H, hostName: 'H', createdAt: now - ageMs, mission: '—', missionSeq: 1, name } });
  await ghostRoom('GHOS1', 'Ghost One', 6 * 60 * 1000); await db.ref('roomNames/ghost one').set('GHOS1'); await db.ref('roomList/GHOS1').set({ n: 'Ghost One', h: 'H', at: now, c: 1 });
  await ghostRoom('YNG01', 'Young Ghost', 1 * 60 * 1000); await db.ref('roomNames/young ghost').set('YNG01'); await db.ref('roomList/YNG01').set({ n: 'Young Ghost', h: 'H', at: now, c: 1 });
  await seedRoom('MEMB1', 'Old Member', {}); await db.ref('rooms/MEMB1/meta/createdAt').set(now - 10 * 60 * 1000); await db.ref('roomNames/old member').set('MEMB1'); await db.ref('roomList/MEMB1').set({ n: 'Old Member', h: 'H', at: now, c: 1 });
  await seedRoom('LIVE3', 'Other Holder'); await db.ref('roomNames/ghost two').set('LIVE3');
  await ghostRoom('GHOS2', 'Ghost Two', 6 * 60 * 1000);
  await ghostRoom('GHOS3', 'Ghost Three', 6 * 60 * 1000);
  // mark-first: the first run only MARKS old memberless rooms (emptySince), it never deletes one in the same run
  const res2 = await fns.cleanupEmptyRooms.run({}, {});
  ok('ghost', res2 && res2.deleted === 0, 'first run deletes no memberless room (mark only)', JSON.stringify(res2));
  ok('ghost', typeof (await val('rooms/GHOS1/meta/emptySince')) === 'number' && typeof (await val('rooms/GHOS2/meta/emptySince')) === 'number' && typeof (await val('rooms/GHOS3/meta/emptySince')) === 'number', 'old memberless rooms are marked emptySince');
  ok('ghost', (await val('rooms/GHOS1/meta/name')) === 'Ghost One' && (await val('roomList/GHOS1/n')) === 'Ghost One' && (await val('roomNames/ghost one')) === 'GHOS1', 'marked room kept intact until a later run');
  ok('ghost', (await val('rooms/YNG01/meta/emptySince')) === null, 'memberless room younger than the grace period is not marked');
  ok('ghost', (await val('rooms/MEMB1/meta/emptySince')) === null, 'old room with members is not marked');
  // someone joins GHOS3 between runs (the onRoomMemberJoined trigger may also clear the mark; either way it must survive)
  await db.ref('rooms/GHOS3/members/' + A).set({ name: 'Back', at: Date.now() });
  // a later run, once the mark is older than the grace period
  for (const c of ['GHOS1', 'GHOS2', 'GHOS3']) { if ((await val('rooms/' + c + '/meta')) !== null) await db.ref('rooms/' + c + '/meta/emptySince').set(Date.now() - 6 * 60 * 1000); }
  const res3 = await fns.cleanupEmptyRooms.run({}, {});
  ok('ghost', res3 && res3.deleted === 2, 'later run deletes exactly the two still-memberless marked rooms', JSON.stringify(res3));
  ok('ghost', (await val('rooms/GHOS1')) === null && (await val('roomList/GHOS1')) === null && (await val('roomNames/ghost one')) === null, 'old memberless room: room, list entry, claim all removed');
  ok('ghost', (await val('rooms/YNG01/meta/name')) === 'Young Ghost' && (await val('roomList/YNG01/n')) === 'Young Ghost' && (await val('roomNames/young ghost')) === 'YNG01', 'memberless room younger than the grace period is kept (room, entry, claim)');
  ok('ghost', (await val('rooms/MEMB1/meta/name')) === 'Old Member' && (await val('roomList/MEMB1/n')) === 'Old Member' && (await val('roomNames/old member')) === 'MEMB1', 'old room that has members is kept');
  ok('ghost', (await val('rooms/GHOS2')) === null && (await val('roomNames/ghost two')) === 'LIVE3', 'memberless room removed, but its name claim owned by another room is kept');
  ok('ghost', (await val('rooms/GHOS3/meta/name')) === 'Ghost Three', 'marked room that got a member before the later run is kept');

  await sleep(1500);
  await db.ref().set(null);   // leave the emulator namespace clean
}
async function rootRemoveListAndWait(code) { await db.ref('roomList/' + code).remove(); await sleep(300); }

main().then(() => {
  console.log('\n' + (passes + fails) + ' checks, ' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(2); });
