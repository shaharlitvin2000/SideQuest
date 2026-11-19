// Rules tests for room creation: rooms/$code (meta, members, read scope), roomNames, roomList, roomCreateAt, roomMemberCounts.
// RTDB EMULATOR ONLY. Same harness as firebase/rules-tests-dig/test-dig-rules.js: the Admin SDK with databaseAuthVariableOverride
// acts AS a uid with the security rules applied; the 'root' app bypasses rules and is only used to seed and wipe state.
//
// Run (Git Bash). The emulator needs JDK 21 (system Java 17 will not start it):
//   "/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -jar ~/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9161
//   node firebase/rules-tests-rooms/test-room-rules.js
// Env overrides: ROOM_RULES_EMU=127.0.0.1:<port> (default 127.0.0.1:9161), ROOM_RULES_FILE=<path> (default FIREBASE_RULES_PRODUCTION.json).
// The test uploads the rules file into its own namespace (demo-room-rules) with the emulator's 'owner' token, and refuses to run
// unless the database host is the local emulator. All users are synthetic and exist only in that emulator namespace.
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.ROOM_RULES_EMU || '127.0.0.1:9161';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(EMU)) throw new Error('refusing: not the local emulator');

const path = require('path');
const fs = require('fs');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));

const NS = 'demo-room-rules';
const PROJECT = 'demo-room-rules';                       // demo- prefix: never a real project
const DB_URL = 'https://' + NS + '.firebaseio.com';      // only its namespace is used; host is the emulator
const RULES_FILE = process.env.ROOM_RULES_FILE ? path.resolve(process.env.ROOM_RULES_FILE) : path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TS = admin.database.ServerValue.TIMESTAMP;

const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT }, 'root').database();
function asUid(uid) {
  return admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT,
    databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: 'anonymous' } } } }, 'u-' + uid).database();
}
const H = 'tHost', A = 'tAlice', O = 'tOutsider', Z = 'tBanned';
const db = { [H]: asUid(H), [A]: asUid(A), [O]: asUid(O), [Z]: asUid(Z) };

const rows = [];
async function attempt(fn) { try { await fn(); return true; } catch (e) { return false; } }
async function expect(section, label, shouldPass, fn) {
  const passed = await attempt(fn);
  const ok = passed === shouldPass;
  rows.push({ section, label, ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + ' | expect ' + (shouldPass ? 'allow' : 'deny') + ', got ' + (passed ? 'allow' : 'deny'));
}
function check(section, label, cond) {
  rows.push({ section, label, ok: !!cond });
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label);
}

// ── the client's create shape (the ONE multi-path update the builder must send) ──
// opts: { code, uid, name, ic, priv, key (claim key override), claimTo, list (false = no list entry, object = overrides),
//         meta (field overrides), noClaim, noThrottle, throttleUid, member (false = none) }
function createUpdate(o) {
  const uid = o.uid || H, code = o.code;
  const meta = Object.assign({ host: uid, hostName: 'Hosty', createdAt: TS, mission: '—', missionSeq: 1, name: o.name }, o.meta || {});
  if (o.ic !== undefined) meta.ic = o.ic;
  if (o.priv) meta.private = true;
  const u = { ['rooms/' + code + '/meta']: meta };
  if (o.member !== false) u['rooms/' + code + '/members/' + uid] = { name: 'Hosty', at: TS };
  if (!o.noClaim) u['roomNames/' + (o.key !== undefined ? o.key : String(o.name).toLowerCase())] = o.claimTo || code;
  if (o.list !== false && !(o.priv && o.list === undefined)) {
    const le = { n: o.name, h: 'Hosty', at: TS };
    if (o.ic !== undefined) le.ic = o.ic;
    u['roomList/' + code] = Object.assign(le, typeof o.list === 'object' ? o.list : {});
  }
  if (!o.noThrottle) u['roomCreateAt/' + (o.throttleUid || uid)] = TS;
  return u;
}
async function wipe() { await rootDb.ref().set(null); }
const create = (o) => db[o.uid || H].ref().update(createUpdate(o));
async function freshCreate(label, shouldPass, o, section) {
  await wipe();
  await expect(section || 'create', label, shouldPass, () => create(o));
}
// A room as the new client would have created it, seeded directly (bypassing rules) for update / read tests.
async function seedRoom(code, o) {
  o = o || {};
  const now = Date.now();
  const meta = { host: H, hostName: 'Hosty', createdAt: now, mission: '—', missionSeq: 1, name: o.name || 'Seeded Room' };
  if (o.ic) meta.ic = o.ic;
  if (o.priv) meta.private = true;
  const room = { meta, members: { [H]: { name: 'Hosty', at: now } } };
  if (o.noMembers) delete room.members;
  if (o.banned) room.banned = { [Z]: true };
  await rootDb.ref('rooms/' + code).set(room);
  await rootDb.ref('roomNames/' + meta.name.toLowerCase()).set(code);
  if (!o.priv) await rootDb.ref('roomList/' + code).set(Object.assign({ n: meta.name, h: 'Hosty', at: now, c: 1 }, o.ic ? { ic: o.ic } : {}));
  await rootDb.ref('roomMemberCounts/' + code).set(1);
}

async function loadRules() {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  const body = await res.text();
  if (!res.ok) throw new Error('emulator rejected the rules file: ' + body);
}

async function main() {
  console.log('rules file: ' + RULES_FILE);
  await loadRules();
  const P = 'PUB23', Q = 'PRV2345';   // a 5-char public code and a 7-char private code

  // ── read scope ──
  await wipe();
  await seedRoom(P, { name: 'Open Room' });
  await seedRoom(Q, { name: 'Secret Room', priv: true });
  await rootDb.ref('roomCreateAt/' + H).set(Date.now() - 60000);
  await expect('read', 'dump the whole rooms node', false, () => db[O].ref('rooms').once('value'));
  await expect('read', 'query rooms (orderByKey().limitToFirst)', false, () => db[O].ref('rooms').orderByKey().limitToFirst(5).once('value'));
  await expect('read', 'non-member reads rooms/<code>/meta by code', true, () => db[O].ref('rooms/' + P + '/meta').once('value'));
  await expect('read', 'non-member reads a private room by its code', true, () => db[O].ref('rooms/' + Q).once('value'));
  await expect('read', 'read roomMemberCounts (would list private codes)', false, () => db[O].ref('roomMemberCounts').once('value'));
  await expect('read', 'read roomMemberCounts/<code>', false, () => db[O].ref('roomMemberCounts/' + Q).once('value'));
  await expect('read', 'read roomNames (would map names to private codes)', false, () => db[O].ref('roomNames').once('value'));
  await expect('read', 'read roomNames/<key>', false, () => db[O].ref('roomNames/secret room').once('value'));
  await expect('read', 'read roomList', true, () => db[O].ref('roomList').once('value'));
  await expect('read', "read roomList orderByChild('at').limitToLast(50) (the landing listener)", true, () => db[O].ref('roomList').orderByChild('at').limitToLast(50).once('value'));
  let listed = {}; try { listed = (await db[O].ref('roomList').once('value')).val() || {}; } catch (e) { /* denied: counted above */ }
  check('read', 'roomList holds the public room and NOT the private one', !!listed[P] && !listed[Q]);
  await expect('read', 'read own roomCreateAt/<uid>', true, () => db[H].ref('roomCreateAt/' + H).once('value'));
  await expect('read', "read another user's roomCreateAt/<uid>", false, () => db[O].ref('roomCreateAt/' + H).once('value'));
  await expect('read', 'read roomCreateAt as a whole', false, () => db[O].ref('roomCreateAt').once('value'));
  await expect('read', 'unauthenticated read of roomList', false, () => admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT, databaseAuthVariableOverride: null }, 'anon-none').database().ref('roomList').once('value'));

  // ── create: the happy paths ──
  await freshCreate('public room in one multi-path update (meta + member + claim + list + throttle)', true, { code: P, name: 'Friday Quiz' });
  const st = (await rootDb.ref().once('value')).val() || {};
  check('create', 'stored: meta.name, claim -> code, list n/h/at, createdAt === list.at === throttle',
    st.rooms && st.rooms[P].meta.name === 'Friday Quiz' && st.roomNames['friday quiz'] === P && st.roomList[P].n === 'Friday Quiz' &&
    st.roomList[P].h === 'Hosty' && st.rooms[P].meta.createdAt === st.roomList[P].at && st.roomCreateAt[H] === st.roomList[P].at);
  await freshCreate('public room with a flag icon f:IL', true, { code: P, name: 'Flag Room', ic: 'f:IL' });
  await freshCreate('public room with a preset icon p:star', true, { code: P, name: 'Star Room', ic: 'p:star' });
  for (const id of ['crown', 'heart', 'fire', 'game', 'trophy', 'brain', 'music']) {
    await freshCreate('preset icon p:' + id, true, { code: P, name: 'Icon ' + id, ic: 'p:' + id });
  }
  await freshCreate('private room (7-char code, private:true, no list entry)', true, { code: Q, name: 'Hidden One', priv: true });
  await freshCreate('Hebrew name with spaces', true, { code: P, name: 'חדר של שחר' });
  await freshCreate('Hebrew + emoji + digits name', true, { code: P, name: 'משחקים 🎮 2026' });
  await freshCreate('mixed-case name: claim key is the lowercased name', true, { code: P, name: 'MiXeD Case' });
  await freshCreate('24-character name', true, { code: P, name: 'x'.repeat(24) });
  await freshCreate('1-character name', true, { code: P, name: 'a' });
  await freshCreate('public room with a 7-char code', true, { code: 'PUB2345', name: 'Long Code Public' });
  await freshCreate('create without a member record (memberless room must not exist)', false, { code: P, name: 'No Member Yet', member: false });
  await freshCreate('legit atomic create: meta + creator member record in one update', true, { code: P, name: 'Atomic Create' });
  await wipe();
  await expect('create', 'create whose member record is for someone else, not the creator', false, () => { const u = createUpdate({ code: P, name: 'Wrong Member', member: false }); u['rooms/' + P + '/members/' + A] = { name: 'Alice', at: TS }; return db[H].ref().update(u); });

  await freshCreate('public room without a list entry (unlisted; harmless)', true, { code: P, name: 'Unlisted', list: false });

  // ── create: name rules ──
  await wipe();
  await expect('create', 'old client: bare meta.set({host,hostName,createdAt,mission,missionSeq})', false, () => db[H].ref('rooms/' + P + '/meta').set({ host: H, hostName: 'H', createdAt: TS, mission: '—', missionSeq: 1 }));
  await freshCreate('missing claim', false, { code: P, name: 'No Claim', noClaim: true });
  await freshCreate('claim pointing at another code', false, { code: P, name: 'Wrong Claim', claimTo: 'OTHER' });
  await freshCreate('claim key not lowercased', false, { code: P, name: 'Upper Key', key: 'Upper Key' });
  await freshCreate('claim key for a different name', false, { code: P, name: 'Real Name', key: 'other name' });
  await wipe(); await seedRoom('TAKEN', { name: 'Taken Name' });
  await expect('create', 'name already taken (exact)', false, () => create({ code: P, name: 'Taken Name' }));
  await expect('create', 'name already taken (different case)', false, () => create({ code: P, name: 'TAKEN NAME' }));
  await rootDb.ref('roomNames/stale name').set('GONE1');   // a claim whose room no longer exists (cleanup frees it)
  await expect('create', 'name held by a stale claim (until cleanup frees it)', false, () => create({ code: P, name: 'Stale Name' }));
  await freshCreate('25-character name', false, { code: P, name: 'x'.repeat(25) });
  await freshCreate('empty name', false, { code: P, name: '', key: 'x' });
  await freshCreate('name of only spaces', false, { code: P, name: '   ' });
  await freshCreate('name with a leading space', false, { code: P, name: ' Lead' });
  await freshCreate('name with a trailing space', false, { code: P, name: 'Trail ' });
  await freshCreate('name with a double space inside', false, { code: P, name: 'Two  Spaces' });
  for (const ch of ['.', '#', '$', '/', '[', ']']) {
    await freshCreate("name containing '" + ch + "'", false, { code: P, name: 'Bad' + ch + 'Name' });
  }
  await freshCreate('name containing a newline (invalid claim key)', false, { code: P, name: 'New\nLine' });
  await freshCreate('name containing a tab (invalid claim key)', false, { code: P, name: 'Tab\tName' });
  await freshCreate('name as a number', false, { code: P, name: 12345, key: '12345' });
  await freshCreate('13 emoji (26 UTF-16 units > 24)', false, { code: P, name: '🎮'.repeat(13) });

  // ── create: icon, private, code, timestamps ──
  await freshCreate('unknown preset icon p:bolt', false, { code: P, name: 'Icon Bad', ic: 'p:bolt' });
  await freshCreate('preset icon with a suffix p:star2', false, { code: P, name: 'Icon Bad2', ic: 'p:star2' });
  await freshCreate('lowercase flag f:il', false, { code: P, name: 'Flag Bad', ic: 'f:il' });
  await freshCreate('3-letter flag f:ISR', false, { code: P, name: 'Flag Bad3', ic: 'f:ISR' });
  await freshCreate('icon as raw emoji', false, { code: P, name: 'Emoji Ic', ic: '🇮🇱' });
  await freshCreate('empty icon string', false, { code: P, name: 'Empty Ic', ic: '' });
  await freshCreate('private as a string', false, { code: Q, name: 'Priv Str', meta: { private: 'yes' }, list: false });
  await freshCreate('private room with a 5-char code', false, { code: P, name: 'Short Private', priv: true });
  await freshCreate('4-char code', false, { code: 'ABCD', name: 'Four' });
  await freshCreate('6-char code', false, { code: 'ABCDEF', name: 'Six' });
  await freshCreate('lowercase code', false, { code: 'abcde', name: 'Lower Code' });
  await freshCreate('8-char code', false, { code: 'ABCDEFGH', name: 'Eight' });
  await freshCreate('createdAt back-dated (not server now)', false, { code: P, name: 'Old Room', meta: { createdAt: Date.now() - 3600000 } });
  await freshCreate('meta.host is someone else', false, { code: P, name: 'Not Mine', meta: { host: A } });
  await freshCreate('unknown meta field', false, { code: P, name: 'Extra Field', meta: { promoted: true } });

  // ── create: roomList entry ──
  await freshCreate('list entry for a private room', false, { code: Q, name: 'Leaky Private', priv: true, list: {} });
  await freshCreate('list entry with a mismatched n', false, { code: P, name: 'Real', list: { n: 'Fake' } });
  await freshCreate('list entry with a mismatched h', false, { code: P, name: 'Real H', list: { h: 'Someone' } });
  await freshCreate('list entry with an ic the meta does not have', false, { code: P, name: 'Ic Mismatch', list: { ic: 'p:star' } });
  await wipe();
  await expect('create', 'list entry missing the ic the meta has', false, () => { const u = createUpdate({ code: P, name: 'Ic Missing', ic: 'p:star' }); delete u['roomList/' + P].ic; return db[H].ref().update(u); });
  await freshCreate('list entry with a forged member count c', false, { code: P, name: 'Forged C', list: { c: 50 } });
  await freshCreate('list entry with a forged game g', false, { code: P, name: 'Forged G', list: { g: 'dig' } });
  await freshCreate('list entry with an unknown field', false, { code: P, name: 'Extra List', list: { pin: true } });
  await freshCreate('list entry with a back-dated at', false, { code: P, name: 'Old List', list: { at: Date.now() - 3600000 } });

  // ── create: throttle ──
  await wipe();
  await expect('throttle', 'first create', true, () => create({ code: P, name: 'First One' }));
  await expect('throttle', 'second create within 15 s', false, () => create({ code: 'PUB24', name: 'Second One' }));
  await rootDb.ref('roomCreateAt/' + H).set(Date.now() - 16000);
  await expect('throttle', 'second create after 16 s', true, () => create({ code: 'PUB24', name: 'Second One' }));
  await wipe();
  await expect('throttle', 'create without the roomCreateAt write', false, () => create({ code: P, name: 'No Throttle', noThrottle: true }));
  await expect('throttle', "create writing another user's roomCreateAt", false, () => create({ code: P, name: 'Other Throttle', throttleUid: A }));
  await expect('throttle', 'roomCreateAt written with a client time', false, () => db[H].ref('roomCreateAt/' + H).set(Date.now() - 5000));   // -5 s: a same-machine emulator can see Date.now() === its own now
  await rootDb.ref('roomCreateAt/' + H).set(Date.now() - 60000);
  await expect('throttle', 'roomCreateAt deleted (to reset the throttle)', false, () => db[H].ref('roomCreateAt/' + H).remove());

  // ── claims (roomNames) outside a create ──
  await wipe(); await seedRoom(P, { name: 'Mine Already' });
  await expect('claim', 'host claims a second name for an existing room (squatting)', false, () => db[H].ref('roomNames/second name').set(P));
  await expect('claim', 'non-host claims a name for an existing room', false, () => db[A].ref('roomNames/hijack').set(P));
  await expect('claim', 'claim for a room that does not exist', false, () => db[A].ref('roomNames/ghost name').set('NOPE1'));
  await expect('claim', 'claim in an update whose meta host is someone else', false, () => db[A].ref().update(Object.assign(createUpdate({ code: 'PUB99', name: 'Their Name', uid: A }), { ['rooms/PUB99/meta']: { host: H, hostName: 'x', createdAt: TS, mission: '—', missionSeq: 1, name: 'Their Name' } })));
  await expect('claim', 'overwrite an existing claim', false, () => db[A].ref('roomNames/mine already').set('PUB99'));
  await expect('claim', 'delete an existing claim', false, () => db[H].ref('roomNames/mine already').remove());
  await expect('claim', 'claim value with a path separator', false, () => db[H].ref('roomNames/pathy').set('PUB23/meta'));

  // ── after creation: meta is locked ──
  await wipe(); await seedRoom(P, { name: 'Locked Name', ic: 'p:star' });
  await seedRoom(Q, { name: 'Locked Private', priv: true });
  const metaP = (await rootDb.ref('rooms/' + P + '/meta').once('value')).val();
  const metaQ = (await rootDb.ref('rooms/' + Q + '/meta').once('value')).val();
  await expect('locked', 'host changes meta/name directly', false, () => db[H].ref('rooms/' + P + '/meta/name').set('New Name'));
  await expect('locked', 'host deletes meta/name', false, () => db[H].ref('rooms/' + P + '/meta/name').remove());
  await expect('locked', 'host changes meta/ic', false, () => db[H].ref('rooms/' + P + '/meta/ic').set('p:fire'));
  await expect('locked', 'host deletes meta/ic', false, () => db[H].ref('rooms/' + P + '/meta/ic').remove());
  await expect('locked', 'host turns a public room private', false, () => db[H].ref('rooms/' + P + '/meta/private').set(true));
  await expect('locked', 'host turns a private room public (private:false)', false, () => db[H].ref('rooms/' + Q + '/meta/private').set(false));
  await expect('locked', 'host deletes meta/private', false, () => db[H].ref('rooms/' + Q + '/meta/private').remove());
  await expect('locked', 'host meta set() that drops private', false, () => { const m = Object.assign({}, metaQ); delete m.private; return db[H].ref('rooms/' + Q + '/meta').set(m); });
  await expect('locked', 'host meta update() renaming via a child key', false, () => db[H].ref('rooms/' + P + '/meta').update({ name: 'Sneaky' }));
  await expect('locked', 'host back-dates createdAt (TTL bypass)', false, () => db[H].ref('rooms/' + P + '/meta/createdAt').set(Date.now() + 86400000));
  await expect('locked', 'host deletes the whole meta', false, () => db[H].ref('rooms/' + P + '/meta').remove());
  await expect('locked', 'host meta set() identical apart from hostName (still allowed)', true, () => db[H].ref('rooms/' + P + '/meta').set(Object.assign({}, metaP, { hostName: 'Renamed Host' })));
  await expect('locked', 'non-host overwrites the meta of an existing room', false, () => db[A].ref('rooms/' + P + '/meta').set(Object.assign({}, metaP, { host: A })));
  await expect('locked', 'create over an existing room (code collision)', false, () => db[A].ref().update(createUpdate({ code: P, name: 'Collide', uid: A })));

  // ── roomList after creation ──
  await expect('list', 'host updates its own list entry n', false, () => db[H].ref('roomList/' + P + '/n').set('Changed'));
  await expect('list', 'client writes c on an existing entry', false, () => db[A].ref('roomList/' + P + '/c').set(99));
  await expect('list', 'client writes g on an existing entry', false, () => db[A].ref('roomList/' + P + '/g').set('dig'));
  await expect('list', 'host deletes its own list entry', false, () => db[H].ref('roomList/' + P).remove());
  await expect('list', 'outsider deletes a list entry', false, () => db[O].ref('roomList/' + P).remove());
  await expect('list', 'client deletes the whole roomList', false, () => db[O].ref('roomList').remove());
  await expect('list', 'host adds a list entry for its existing private room', false, () => db[H].ref('roomList/' + Q).set({ n: 'Locked Private', h: 'Hosty', at: TS }));
  await expect('list', 'list entry for a code with no room', false, () => db[O].ref('roomList/NOPE1').set({ n: 'Ghost', h: 'x', at: TS }));

  // ── room delete ──
  await wipe(); await seedRoom(P, { name: 'Empty Room', noMembers: true });
  await expect('delete', 'outsider deletes an empty room', false, () => db[O].ref('rooms/' + P).remove());
  await expect('delete', 'host deletes its own empty room', false, () => db[H].ref('rooms/' + P).remove());
  await seedRoom(P, { name: 'Full Room' });
  await expect('delete', 'host deletes a room with members', false, () => db[H].ref('rooms/' + P).remove());
  await expect('delete', 'client writes roomMemberCounts', false, () => db[H].ref('roomMemberCounts/' + P).set(99));

  // ── members ──
  await wipe(); await seedRoom(P, { name: 'Join Me', banned: true });
  await expect('members', 'join an existing room {name, at}', true, () => db[A].ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: TS }));
  await expect('members', 'member record for a room that does not exist', false, () => db[A].ref('rooms/NOPE1/members/' + A).set({ name: 'Alice', at: TS }));
  await expect('members', 'member record for a 7-char code that does not exist', false, () => db[A].ref('rooms/NOPE123/members/' + A).set({ name: 'Alice', at: TS }));
  await expect('members', "write another user's member record", false, () => db[A].ref('rooms/' + P + '/members/' + O).set({ name: 'O', at: TS }));
  await expect('members', 'banned user re-joins', false, () => db[Z].ref('rooms/' + P + '/members/' + Z).set({ name: 'Z', at: TS }));
  await expect('members', 'reconnect: update({alive:true}) on an existing record', true, () => db[A].ref('rooms/' + P + '/members/' + A).update({ alive: true }));
  await rootDb.ref('rooms/' + P + '/members/' + A).remove();   // what onDisconnect().remove() did
  await expect('members', 'reconnect: update({alive:true}) on a missing record (refused, as before)', false, () => db[A].ref('rooms/' + P + '/members/' + A).update({ alive: true }));
  await expect('members', 'reconnect: re-write {name, at:TS} after onDisconnect removed it', true, () => db[A].ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: TS }));
  await rootDb.ref('rooms/' + P + '/members/' + A).remove();
  await expect('members', 'reconnect: re-write {name, at, alive:true}', true, () => db[A].ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: TS, alive: true }));
  await expect('members', 'member leaves (removes own record)', true, () => db[A].ref('rooms/' + P + '/members/' + A).remove());
  await expect('members', 'host kicks a member (removes their record)', true, async () => { await rootDb.ref('rooms/' + P + '/members/' + A).set({ name: 'A', at: Date.now() }); await db[H].ref('rooms/' + P + '/members/' + A).remove(); });
  await rootDb.ref('rooms/' + P).remove();
  await expect('members', 'reconnect re-write after the room was deleted (refused)', false, () => db[A].ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: TS }));
  await rootDb.ref('rooms/' + P + '/meta/emptySince').set(Date.now());   // the hostless meta onRoomMemberLeft can leave on a deleted room
  await expect('members', 'member record into a hostless leftover meta (emptySince only)', false, () => db[A].ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: TS }));

  await memoryTests(P);
  await wipe();   // leave the emulator namespace clean
}

// ── room Memory game: games/current/memory is written only by the memoryMove callable (admin); a client (even the host) may
// only null it. memoryDecks/<code> (the hidden faces) has no client rule at all. Shapes mirror index.html roomMemoryStartConfirm.
function memoryStartUpdate(code, uid) {
  const b = 'rooms/' + code + '/games/current/', u = {};
  u[b + 'type'] = 'memory'; u[b + 'status'] = 'inviting'; u[b + 'hostUid'] = uid; u[b + 'startedAt'] = TS;
  u[b + 'topic'] = 'Memory'; u[b + 'durationSec'] = null; u[b + 'drawStartedAt'] = null; u[b + 'maxPlayers'] = null;
  for (const k of ['joined', 'removed', 'drawings', 'scores', 'winnerUid', 'winnerName', 'winnerUrl', 'winnerScore', 'finishedAt', 'pointsAwarded',
    'memory', 'wyr', 'nhie', 'ttal', 'rps']) u[b + k] = null;
  return u;
}
async function memoryTests(P) {
  const S = 'memory';
  const now = Date.now();
  const memNode = () => ({ v: 1, sa: now, n: 6, order: [H, A], names: { [H]: 'Hosty', [A]: 'Alice' }, turn: 0, turnAt: now, act: now,
    up: { 3: 2 }, got: { 0: 1, 5: 1 }, scores: { [H]: 0, [A]: 1 }, last: { a: 0, b: 5, fa: 1, fb: 1, hit: true, by: A, at: now } });
  const seedGame = async (extra) => {
    await wipe(); await seedRoom(P, { name: 'Memory Room' });
    await rootDb.ref('rooms/' + P + '/members/' + A).set({ name: 'Alice', at: now });
    await rootDb.ref('rooms/' + P + '/games/current').set(Object.assign({ type: 'memory', status: 'active', hostUid: H, startedAt: now, drawStartedAt: now,
      topic: 'Memory', joined: { [H]: { name: 'Hosty', at: now }, [A]: { name: 'Alice', at: now } }, memory: memNode() }, extra || {}));
    await rootDb.ref('memoryDecks/' + P).set({ sa: now, deck: [1, 0, 2, 2, 0, 1, 3, 3, 4, 4, 5, 5] });
  };
  const mem = (p) => db[H].ref('rooms/' + P + '/games/current/memory' + (p ? '/' + p : ''));
  const memOf = (u, p) => db[u].ref('rooms/' + P + '/games/current/memory' + (p ? '/' + p : ''));
  await seedGame();
  // host forging the public state (scores, turn, the board) -- every non-null write is refused
  await expect(S, 'host overwrites the whole memory node (forged scores/turn)', false, () => mem().set(Object.assign(memNode(), { scores: { [H]: 9, [A]: 0 }, turn: 0 })));
  await expect(S, 'host writes memory/scores/<self> = 9', false, () => mem('scores/' + H).set(9));
  await expect(S, 'host writes memory/turn = 1', false, () => mem('turn').set(1));
  await expect(S, 'host writes memory/turnAt back in time (to AFK-skip someone)', false, () => mem('turnAt').set(now - 60000));
  await expect(S, 'host writes memory/got (marks cards matched)', false, () => mem('got/1').set(0));
  await expect(S, 'host update() of several memory children', false, () => mem().update({ turn: 1, ['scores/' + H]: 5 }));
  await expect(S, 'host nulls ONE child (memory/scores/<rival>) -- the node still exists', false, () => mem('scores/' + A).remove());
  await expect(S, 'host nulls memory/up (hides the face-up card)', false, () => mem('up').remove());
  await expect(S, 'old client: host writes the old board shape', false, () => mem().set({ board: [1, 1, 2, 2], cols: 4, matched: {}, scores: { [H]: 0 }, turnOrder: [H, A], turnIdx: 0, phase: 'pick1' }));
  await expect(S, 'old client: player writes memory/pick', false, () => memOf(A, 'pick').set({ uid: A, idx: 1, at: now }));
  await expect(S, 'host start-style multi-path update that ALSO sets a forged memory node (atomic: all refused)', false, () => {
    const u = memoryStartUpdate(P, H); u['rooms/' + P + '/games/current/memory'] = memNode(); return db[H].ref().update(u); });
  // non-host member (an anonymous guest) and an outsider
  await expect(S, 'non-host member writes memory/scores/<self>', false, () => memOf(A, 'scores/' + A).set(9));
  await expect(S, 'non-host member writes memory/turn', false, () => memOf(A, 'turn').set(1));
  await expect(S, 'non-host member nulls memory', false, () => memOf(A).remove());
  await expect(S, 'outsider nulls memory', false, () => memOf(O).remove());
  await expect(S, 'outsider writes memory', false, () => memOf(O).set(memNode()));
  const still = (await rootDb.ref('rooms/' + P + '/games/current/memory').once('value')).val();
  check(S, 'memory node unchanged after all refused writes', still && still.scores && still.scores[A] === 1 && still.scores[H] === 0 && still.turn === 0 && still.v === 1);
  await expect(S, 'a member can read games/current/memory (public state)', true, () => memOf(A).once('value'));
  // the private deck: no client can read or write it, host included
  for (const [u, who] of [[H, 'host'], [A, 'member'], [O, 'outsider']]) {
    await expect(S, who + ' reads memoryDecks/<code>', false, () => db[u].ref('memoryDecks/' + P).once('value'));
    await expect(S, who + ' reads memoryDecks/<code>/deck/0', false, () => db[u].ref('memoryDecks/' + P + '/deck/0').once('value'));
    await expect(S, who + ' writes memoryDecks/<code>', false, () => db[u].ref('memoryDecks/' + P).set({ sa: now, deck: [0, 0] }));
    await expect(S, who + ' nulls memoryDecks/<code>', false, () => db[u].ref('memoryDecks/' + P).remove());
  }
  await expect(S, 'outsider reads the whole memoryDecks node', false, () => db[O].ref('memoryDecks').once('value'));
  await expect(S, 'host writes a memoryDecks entry for another room', false, () => db[H].ref('memoryDecks/OTHR1').set({ sa: 1, deck: [0, 0] }));
  // the host's legitimate writes still pass
  await expect(S, 'host nulls memory alone', true, () => mem().remove());
  await seedGame();
  await expect(S, 'host memory start / play-again multi-path update (nulls memory, sets type/status/startedAt...)', true, () => db[H].ref().update(memoryStartUpdate(P, H)));
  const st = (await rootDb.ref('rooms/' + P + '/games/current').once('value')).val() || {};
  check(S, 'after the start update: memory gone, status inviting, type memory, joined cleared', !st.memory && st.status === 'inviting' && st.type === 'memory' && !st.joined && typeof st.startedAt === 'number');
  await expect(S, 'host joins its own game (joined/<host>)', true, () => db[H].ref('rooms/' + P + '/games/current/joined/' + H).set({ name: 'Hosty', at: TS }));
  await expect(S, 'guest member joins the game (joined/<self>)', true, () => db[A].ref('rooms/' + P + '/games/current/joined/' + A).set({ name: 'Alice', at: TS }));
  await expect(S, 'host cancels on a start error (status cancelled)', true, () => db[H].ref('rooms/' + P + '/games/current/status').set('cancelled'));
  await expect(S, 'non-host member sets status', false, () => db[A].ref('rooms/' + P + '/games/current/status').set('finished'));
  await seedGame({ status: 'finished', finishedAt: now, pointsAwarded: true, winnerUid: A, winnerName: 'Alice', winnerScore: 1, joined: null });
  await expect(S, 'play again after a finished memory game (nulls winner*/pointsAwarded/memory)', true, () => db[H].ref().update(memoryStartUpdate(P, H)));
  await seedGame({ status: 'finished', finishedAt: now, pointsAwarded: true, joined: null });
  await expect(S, 'a Draw start after a memory game (its update nulls memory too)', true, () => {
    const u = memoryStartUpdate(P, H); u['rooms/' + P + '/games/current/type'] = 'draw'; u['rooms/' + P + '/games/current/durationSec'] = 60; return db[H].ref().update(u); });
  await seedGame();
  await expect(S, 'host "End game" mid-game (status cancelled)', true, () => db[H].ref('rooms/' + P + '/games/current/status').set('cancelled'));
  await seedGame({ status: 'inviting' });
  await expect(S, 'old client host: status active + drawStartedAt (its transition) still passes', true, () => db[H].ref().update({ ['rooms/' + P + '/games/current/status']: 'active', ['rooms/' + P + '/games/current/drawStartedAt']: TS }));
}

main().then(() => {
  const fails = rows.filter((r) => !r.ok);
  console.log('\n' + rows.length + ' cases, ' + (rows.length - fails.length) + ' passed, ' + fails.length + ' failed');
  process.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(2); });
