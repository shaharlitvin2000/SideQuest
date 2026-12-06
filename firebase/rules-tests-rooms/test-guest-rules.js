// Rules tests for the guest (anonymous) boundary: a guest can play (rooms, push token, mute, dau ping) but cannot create a
// profile, fake profile fields, follow, write debug logs, or create parent-less users/{uid}/privacy | fcmTokens nodes.
// RTDB EMULATOR ONLY. Same harness as test-room-rules.js: the Admin SDK with databaseAuthVariableOverride acts AS a uid with the
// security rules applied; the 'root' app bypasses rules and is only used to seed and wipe state.
//
// Run (Git Bash). The emulator needs JDK 21 (system Java 17 will not start it):
//   "/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -jar ~/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9161
//   node firebase/rules-tests-rooms/test-guest-rules.js
// Env overrides: ROOM_RULES_EMU=127.0.0.1:<port> (default 127.0.0.1:9161), ROOM_RULES_FILE=<path> (default FIREBASE_RULES_PRODUCTION.json).
// All users are synthetic and exist only in the emulator namespace demo-guest-rules, which is wiped at the end.
'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.ROOM_RULES_EMU || '127.0.0.1:9161';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(EMU)) throw new Error('refusing: not the local emulator');

const path = require('path');
const fs = require('fs');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));

const NS = 'demo-guest-rules';
const PROJECT = 'demo-guest-rules';                      // demo- prefix: never a real project
const DB_URL = 'https://' + NS + '.firebaseio.com';
const RULES_FILE = process.env.ROOM_RULES_FILE ? path.resolve(process.env.ROOM_RULES_FILE) : path.resolve(__dirname, '..', '..', 'FIREBASE_RULES_PRODUCTION.json');
const TS = admin.database.ServerValue.TIMESTAMP;

const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT }, 'root').database();
function asUid(uid, provider) {
  return admin.initializeApp({ databaseURL: DB_URL, projectId: PROJECT,
    databaseAuthVariableOverride: { uid, token: { firebase: { sign_in_provider: provider } } } }, 'u-' + uid).database();
}
const G = 'tGuest', G2 = 'tGuestOld', R = 'tReal', R2 = 'tReal2';
const db = { [G]: asUid(G, 'anonymous'), [G2]: asUid(G2, 'anonymous'), [R]: asUid(R, 'google.com'), [R2]: asUid(R2, 'password') };

const rows = [];
async function attempt(fn) { try { await fn(); return true; } catch (e) { return false; } }
async function expect(section, label, shouldPass, fn) {
  const passed = await attempt(fn);
  const ok = passed === shouldPass;
  rows.push({ section, label, ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + ' | expect ' + (shouldPass ? 'allow' : 'deny') + ', got ' + (passed ? 'allow' : 'deny'));
}

async function main() {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error('emulator rejected the rules: ' + await res.text());
  await rootDb.ref().set(null);
  // a guest whose users/ record already exists (e.g. created while the gate was relaxed) -- seeded by root
  await rootDb.ref('users/' + G2).set({ username: 'oldguest', pts: 0 });
  // a target room for the guest room-flow sanity checks
  await rootDb.ref('rooms/GSTR1').set({ meta: { host: R, hostName: 'Real', createdAt: Date.now(), mission: 'm', name: 'Guest Room' }, members: { [R]: { name: 'Real', at: Date.now() } } });

  // ── profile creation / fake profile fields ──
  const S = 'profile';
  await expect(S, 'guest cannot create users/{uid}', false, () => db[G].ref('users/' + G).set({ username: 'fakeguest' }));
  await expect(S, 'guest cannot update users/{uid} (pushEnabled) -- would create the node', false, () => db[G].ref('users/' + G).update({ pushEnabled: true }));
  await expect(S, 'guest cannot write users/{uid}/lastActive', false, () => db[G].ref('users/' + G + '/lastActive').set('2026-11-17'));
  for (const [f, v] of [['avatarURL', 'https://x.test/a.png'], ['avatarColor', '#ffffff'], ['title', 'Admin'], ['link', 'https://x.test'], ['age', 30], ['profileCountry', 'IL']]) {
    await expect(S, 'guest cannot write users/{uid}/' + f, false, () => db[G].ref('users/' + G + '/' + f).set(v));
    await expect(S, 'guest with an existing record still cannot write ' + f, false, () => db[G2].ref('users/' + G2 + '/' + f).set(v));
  }
  await expect(S, 'guest cannot create parent-less users/{uid}/privacy', false, () => db[G].ref('users/' + G + '/privacy/privateProfile').set(true));
  await expect(S, 'guest cannot create parent-less users/{uid}/fcmTokens', false, () => db[G].ref('users/' + G + '/fcmTokens/tok123').set(true));
  await expect(S, 'guest cannot set the whole privacy node parent-less', false, () => db[G].ref('users/' + G + '/privacy').set({ privateProfile: true }));
  await expect(S, 'no users/{guest} node was created by any of the above', true, async () => { if ((await rootDb.ref('users/' + G).once('value')).exists()) throw new Error('created'); });
  await expect(S, 'privacy on an EXISTING record is still writable by its owner', true, () => db[G2].ref('users/' + G2 + '/privacy/privateProfile').set(true));
  await expect(S, 'guest cannot write another uid\'s users node', false, () => db[G].ref('users/' + R + '/privacy/privateProfile').set(true));
  // a real (non-anonymous) account is unaffected
  await expect(S, 'real account can create users/{uid}', true, () => db[R].ref('users/' + R).set({ username: 'realuser' }));
  await expect(S, 'real account can write avatarURL', true, () => db[R].ref('users/' + R + '/avatarURL').set('https://x.test/r.png'));
  await expect(S, 'real account can write title', true, () => db[R].ref('users/' + R + '/title').set('Hi'));
  await expect(S, 'real account can write privacy', true, () => db[R].ref('users/' + R + '/privacy/privateProfile').set(true));
  await expect(S, 'real account can write users/{uid}/fcmTokens', true, () => db[R].ref('users/' + R + '/fcmTokens/tokR').set(true));
  await expect(S, 'real account without a record may still create it via privacy (granted by the users/{uid} rule itself)', true, () => db[R2].ref('users/' + R2 + '/privacy/privateProfile').set(true));

  // ── follows / followers ──
  const F = 'follows';
  await expect(F, 'guest cannot write follows/{guest}/{target}', false, () => db[G].ref('follows/' + G + '/' + R).set(true));
  await expect(F, 'guest cannot write followers/{target}/{guest}', false, () => db[G].ref('followers/' + R + '/' + G).set(true));
  await expect(F, 'real account writes follows directly (only the followUser function may)', false, () => db[R].ref('follows/' + R + '/' + R2).set(true));
  await expect(F, 'real account writes followers directly (only the followUser function may)', false, () => db[R].ref('followers/' + R2 + '/' + R).set(true));

  // ── debugLogs / userSaves / userBlocked ──
  const L = 'private lists';
  await expect(L, 'guest cannot write debugLogs/{guest}', false, () => db[G].ref('debugLogs/' + G).set({ updatedAt: 1, entries: 'x' }));
  await expect(L, 'real account can write debugLogs', true, () => db[R].ref('debugLogs/' + R).set({ updatedAt: 1, entries: 'x' }));
  await expect(L, 'guest cannot write userSaves directly', false, () => db[G].ref('userSaves/' + G + '/p1').set({ timestamp: 1 }));
  await expect(L, 'guest cannot write userBlocked directly (blockUser callable is the capped path)', false, () => db[G].ref('userBlocked/' + G + '/' + R).set({ name: 'x', timestamp: 1 }));
  await expect(L, 'real account can still write userBlocked directly (unchanged from HEAD)', true, () => db[R].ref('userBlocked/' + R + '/' + G).set({ name: 'x', timestamp: 1 }));

  // ── what a guest must still be able to do ──
  const P = 'guest play';
  await expect(P, 'guest can store its push token at fcmTokens/{guest}', true, () => db[G].ref('fcmTokens/' + G).set({ token: 'tok123', updatedAt: TS }));
  await expect(P, 'guest cannot store an oversized/odd-shaped token node', false, () => db[G].ref('fcmTokens/' + G).set({ token: 'tok', updatedAt: 1, extra: 1 }));
  await expect(P, 'guest can remove its push token', true, () => db[G].ref('fcmTokens/' + G).remove());
  await expect(P, 'guest cannot write another uid\'s fcmTokens', false, () => db[G].ref('fcmTokens/' + R).set({ token: 'x', updatedAt: 1 }));
  await expect(P, 'guest can mute (userMuted)', true, () => db[G].ref('userMuted/' + G + '/' + R).set({ name: 'Real', at: TS }));
  await expect(P, 'guest can send the dau ping', true, () => db[G].ref('stats/dau/2026-11-17/' + G).set(true));
  await expect(P, 'guest can read a room', true, () => db[G].ref('rooms/GSTR1/meta').once('value'));
  await expect(P, 'guest can join a room (members/{guest})', true, () => db[G].ref('rooms/GSTR1/members/' + G).set({ name: 'Guesty', at: TS }));
  await expect(P, 'guest cannot write room chat directly (sendRoomChat is the path)', false, () => db[G].ref('rooms/GSTR1/chat/m1').set({ uid: G, name: 'g', text: 'hi', at: 1 }));
  await expect(P, 'guest cannot write the server-only chat counter', false, () => db[G].ref('rooms/GSTR1/chatN').set(0));
  await expect(P, 'guest cannot push reports directly (reportUser is the path)', false, () => db[G].ref('reports').push({ byUid: G, reportedUid: R, reason: 'spam', createdAt: 1, status: 'pending' }));
  await expect(P, 'guest can leave the room', true, () => db[G].ref('rooms/GSTR1/members/' + G).remove());

  // ── room Memory game: the public state is server-written; a guest player cannot touch it or see the hidden deck ──
  const M = 'memory';
  const mnow = Date.now();
  await rootDb.ref('rooms/GSTR1/members/' + G).set({ name: 'Guesty', at: mnow });
  await rootDb.ref('rooms/GSTR1/games/current').set({ type: 'memory', status: 'active', hostUid: R, startedAt: mnow,
    memory: { v: 1, sa: mnow, n: 6, order: [G, R], names: { [G]: 'Guesty', [R]: 'Real' }, turn: 0, turnAt: mnow, act: mnow, scores: { [G]: 0, [R]: 0 } } });
  await rootDb.ref('memoryDecks/GSTR1').set({ sa: mnow, deck: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5] });
  await expect(M, 'guest player writes memory/scores/<self>', false, () => db[G].ref('rooms/GSTR1/games/current/memory/scores/' + G).set(6));
  await expect(M, 'guest player writes memory/turn', false, () => db[G].ref('rooms/GSTR1/games/current/memory/turn').set(0));
  await expect(M, 'guest player nulls memory', false, () => db[G].ref('rooms/GSTR1/games/current/memory').remove());
  await expect(M, 'guest player reads memoryDecks/<code>', false, () => db[G].ref('memoryDecks/GSTR1').once('value'));
  await expect(M, 'real-account host forges memory/scores', false, () => db[R].ref('rooms/GSTR1/games/current/memory/scores/' + R).set(6));
  await expect(M, 'real-account host reads memoryDecks/<code>', false, () => db[R].ref('memoryDecks/GSTR1').once('value'));
  await expect(M, 'real-account host nulls memory (game reset)', true, () => db[R].ref('rooms/GSTR1/games/current/memory').remove());

  // ── game pick (rooms/<code>/games/pick): host-only; rooms are guest-created, so an anonymous host must be able to pick ──
  const K = 'game pick';
  await rootDb.ref('rooms/GSTP1').set({ meta: { host: G, hostName: 'Guesty', createdAt: Date.now(), mission: 'm', name: 'Guest Hosted' }, members: { [G]: { name: 'Guesty', at: Date.now() }, [R]: { name: 'Real', at: Date.now() } } });
  await expect(K, 'guest host picks a game in its own room', true, () => db[G].ref('rooms/GSTP1/games/pick').set({ t: 'dig', by: G, at: TS }));
  await expect(K, 'guest host deletes its pick', true, () => db[G].ref('rooms/GSTP1/games/pick').remove());
  await expect(K, 'real-account non-host member picks in the guest-hosted room', false, () => db[R].ref('rooms/GSTP1/games/pick').set({ t: 'dig', by: R, at: TS }));
  await expect(K, 'guest non-host member picks in a real-account room', false, () => db[G].ref('rooms/GSTR1/games/pick').set({ t: 'draw', by: G, at: TS }));
  await expect(K, 'real-account host picks', true, () => db[R].ref('rooms/GSTR1/games/pick').set({ t: 'wyr', by: R, at: TS }));
  await expect(K, 'guest non-host member deletes the host pick', false, () => db[G].ref('rooms/GSTR1/games/pick').remove());
  await expect(K, 'guest member reads the host pick', true, () => db[G].ref('rooms/GSTR1/games/pick').once('value'));

  // ── pick invitations (inv: host-written, members only; acc: self-written, invited non-banned members only) ──
  const I = 'pick inv/acc';
  const pk = (code) => 'rooms/' + code + '/games/pick';
  await rootDb.ref(pk('GSTP1')).set({ t: 'dig', by: G, at: Date.now() });
  await expect(I, 'guest host invites a real-account member', true, () => db[G].ref(pk('GSTP1') + '/inv/' + R).set(true));
  await expect(I, 'guest host invites itself', true, () => db[G].ref(pk('GSTP1') + '/inv/' + G).set(true));
  await expect(I, 'guest host invites a non-member guest', false, () => db[G].ref(pk('GSTP1') + '/inv/' + G2).set(true));
  await expect(I, 'guest host invites a non-member real account', false, () => db[G].ref(pk('GSTP1') + '/inv/' + R2).set(true));
  await expect(I, 'real-account non-host member invites itself in the guest-hosted room', false, () => db[R].ref(pk('GSTP1') + '/inv/' + R).set(true));
  await expect(I, 'real-account invitee accepts', true, () => db[R].ref(pk('GSTP1') + '/acc/' + R).set(true));
  await expect(I, 'real-account invitee accepts for the guest host', false, () => db[R].ref(pk('GSTP1') + '/acc/' + G).set(true));
  await expect(I, 'guest host forges acc for the real-account member', false, async () => { await rootDb.ref(pk('GSTP1') + '/acc/' + R).remove(); await db[G].ref(pk('GSTP1') + '/acc/' + R).set(true); });
  await expect(I, 'guest outsider accepts (not a member, not invited)', false, () => db[G2].ref(pk('GSTP1') + '/acc/' + G2).set(true));
  await expect(I, 'real-account outsider accepts (not a member, not invited)', false, () => db[R2].ref(pk('GSTP1') + '/acc/' + R2).set(true));
  await expect(I, 'guest host accepts its own invite', true, () => db[G].ref(pk('GSTP1') + '/acc/' + G).set(true));
  await expect(I, 'real-account member deletes the guest host acc', false, () => db[R].ref(pk('GSTP1') + '/acc/' + G).remove());
  await expect(I, 'guest host clears acc', true, () => db[G].ref(pk('GSTP1') + '/acc').remove());
  await expect(I, 'guest host clears inv', true, () => db[G].ref(pk('GSTP1') + '/inv').remove());
  // real-account host, guest invitee (GSTR1 already has the host pick from above; G is a member)
  await expect(I, 'real-account host invites a guest member', true, () => db[R].ref(pk('GSTR1') + '/inv/' + G).set(true));
  await expect(I, 'guest invitee accepts', true, () => db[G].ref(pk('GSTR1') + '/acc/' + G).set(true));
  await expect(I, 'guest invitee accepts for the real-account host', false, () => db[G].ref(pk('GSTR1') + '/acc/' + R).set(true));
  await expect(I, 'guest invitee writes inv for itself', false, () => db[G].ref(pk('GSTR1') + '/inv/' + G).set(true));
  await expect(I, 'guest invitee withdraws its acceptance', true, () => db[G].ref(pk('GSTR1') + '/acc/' + G).remove());
  await rootDb.ref('rooms/GSTR1/members/' + G2).set({ name: 'Old', at: Date.now() });
  await rootDb.ref('rooms/GSTR1/banned/' + G2).set(true);
  await rootDb.ref(pk('GSTR1') + '/inv/' + G2).set(true);   // stale invite from before the ban
  await expect(I, 'banned guest with a stale invite and member record accepts', false, () => db[G2].ref(pk('GSTR1') + '/acc/' + G2).set(true));
  await expect(I, 'real-account host invites the banned guest', false, async () => { await rootDb.ref(pk('GSTR1') + '/inv/' + G2).remove(); await db[R].ref(pk('GSTR1') + '/inv/' + G2).set(true); });
  await expect(I, 'real-account host whole-pick overwrite clears inv/acc', true, () => db[R].ref(pk('GSTR1')).set({ t: 'dig', by: R, at: TS }));

  await rootDb.ref().set(null);
  const failed = rows.filter(r => !r.ok);
  console.log('\n' + rows.length + ' cases, ' + (rows.length - failed.length) + ' passed, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
