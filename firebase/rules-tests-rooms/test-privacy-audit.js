'use strict';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.ROOM_RULES_EMU || '127.0.0.1:9177';
const EMU = 'http://' + process.env.FIREBASE_DATABASE_EMULATOR_HOST; // RTDB EMULATOR ONLY (JDK 21, see test-room-rules.js); prints ALLOW/DENY per cross-user case
const path = require('path');
const fs = require('fs');
const WT = path.resolve(__dirname, '..', '..');
const admin = require(path.join(WT, 'firebase', 'functions', 'node_modules', 'firebase-admin'));
const NS = 'demo-audit-ns';
const DB_URL = 'https://' + NS + '.firebaseio.com';
const RULES_FILE = process.argv[2] || path.join(WT, 'FIREBASE_RULES_PRODUCTION.json');
const rootDb = admin.initializeApp({ databaseURL: DB_URL, projectId: NS }, 'root').database();
let n = 0;
function as(uid, token) {
  return admin.initializeApp({ databaseURL: DB_URL, projectId: NS, databaseAuthVariableOverride: { uid, token } }, 'u' + (n++)).database();
}
const ANON = { firebase: { sign_in_provider: 'anonymous' } };
const PWD = { firebase: { sign_in_provider: 'password' }, email: 'x@y.z', email_verified: true };
const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa', B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbb', C = 'cccccccccccccccccccccccccccc';
const anonA = as(A, ANON), realA = as(A, PWD), anonC = as(C, ANON);
const fakeAdmin = as('zzzzzzzzzzzzzzzzzzzzzzzzzzzz', { firebase: { sign_in_provider: 'password' }, email: 'shahar070510@gmail.com', email_verified: false });

async function t(label, fn) {
  let r; try { const v = await fn(); r = 'ALLOW' + (v !== undefined ? ' ' + JSON.stringify(v).slice(0, 120) : ''); } catch (e) { r = 'DENY'; }
  console.log(r.padEnd(10) + ' | ' + label);
}
const val = (db, p) => db.ref(p).once('value').then(s => s.val());

(async () => {
  const res = await fetch(EMU + '/.settings/rules.json?ns=' + NS, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: fs.readFileSync(RULES_FILE, 'utf8') });
  if (!res.ok) throw new Error(await res.text());
  const now = Date.now();
  await rootDb.ref().set({
    users: { [B]: { username: 'bob', email: 'bob@mail.com', birthdate: 1, pts: 5, fcmTokens: { tok: true } } },
    usernames: { bob: B },
    notifications: { [B]: { n1: { type: 'x', createdAt: 1 } } },
    userBlocked: { [B]: { [C]: true } }, userMuted: { [B]: { [C]: true } },
    chatMeta: { [B]: { [B + '_' + C]: { peerUid: C, peerName: 'carol', lastText: 'hi', lastAt: 1, unread: 0 } } },
    chats: { [B + '_' + C]: { members: { [B]: true, [C]: true }, messages: { m1: { from: B, text: 'secret', at: 1 } } } },
    fcmTokens: { [B]: { token: 't', updatedAt: 1 } },
    reports: { r1: { byUid: B, reportedUid: C, reason: 'spam', createdAt: 1 } },
    stats: { missionDone: { m: 1 } },
    rooms: { RM123: { meta: { host: B, hostName: 'bob', createdAt: now, name: 'Room' },
      members: { [B]: { name: 'bob', at: now } }, banned: { [C]: true },
      games: { current: { type: 'draw', status: 'active', hostUid: B, joined: { [B]: { name: 'bob', at: now } } } },
      voice: { [B]: { in: true, peers: { x: { offer: 'v=0 c=IN IP4 203.0.113.7' } } } } } },
  });

  console.log('--- cross-user READS by a fresh anonymous user (A) ---');
  await t('read users (root list)', () => val(anonA, 'users'));
  await t('read users/B', () => val(anonA, 'users/' + B));
  await t('read users/B/email', () => val(anonA, 'users/' + B + '/email'));
  await t('read users/B/birthdate', () => val(anonA, 'users/' + B + '/birthdate'));
  await t('read users/B/fcmTokens', () => val(anonA, 'users/' + B + '/fcmTokens'));
  await t('read users/B/pts (public)', () => val(anonA, 'users/' + B + '/pts'));
  await t('read notifications/B', () => val(anonA, 'notifications/' + B));
  await t('read userBlocked/B', () => val(anonA, 'userBlocked/' + B));
  await t('read userMuted/B', () => val(anonA, 'userMuted/' + B));
  await t('read chatMeta/B', () => val(anonA, 'chatMeta/' + B));
  await t('read chats/B_C', () => val(anonA, 'chats/' + B + '_' + C));
  await t('read fcmTokens/B', () => val(anonA, 'fcmTokens/' + B));
  await t('read reports', () => val(anonA, 'reports'));
  await t('read usernames (whole name->uid map)', () => val(anonA, 'usernames'));
  await t('read rooms/RM123/voice (SDP incl. IPs) as non-member', () => val(anonA, 'rooms/RM123/voice'));

  console.log('--- admin email spoof (unverified email token) ---');
  await t('fake admin reads reports', () => val(fakeAdmin, 'reports'));
  await t('fake admin reads stats', () => val(fakeAdmin, 'stats'));

  console.log('--- cross-user WRITES ---');
  await t('anon A overwrites users/B/pts', () => anonA.ref('users/' + B + '/pts').set(999));
  await t('real A overwrites users/B', () => realA.ref('users/' + B + '/username').set('pwned'));
  await t('anon A deletes notifications/B/n1', () => anonA.ref('notifications/' + B + '/n1').remove());
  await t('anon A writes chats/B_C/messages', () => anonA.ref('chats/' + B + '_' + C + '/messages/x').set({ from: A, text: 'x', at: 1 }));
  await t('anon A deletes chatMeta/B/B_C', () => anonA.ref('chatMeta/' + B + '/' + B + '_' + C).remove());
  await t('anon A writes leaderboard/B', () => anonA.ref('leaderboard/' + B).set({ username: 'x' }));
  await t('anon A writes rooms/RM123/members/B (not host)', () => anonA.ref('rooms/RM123/members/' + B).remove());

  console.log('--- chatMeta injection into B inbox ---');
  await t('anon A writes chatMeta/B/A_B spoofed (peerUid=C, peerName=Admin)', () => anonA.ref('chatMeta/' + B + '/' + A + '_' + B).set({ peerUid: C, peerName: 'Side Mission Admin', lastText: 'Your account is suspended, visit evil.example', lastAt: now + 1e10, unread: 9999 }));
  await t('anon A floods chatMeta/B/A_<junk>_B', () => anonA.ref('chatMeta/' + B + '/' + A + '_spam1_' + B).set({ peerName: 'spam', lastText: 'spam', lastAt: 1, unread: 1 }));
  await t('anon C (blocked by B) writes chatMeta/B/C_B', () => anonC.ref('chatMeta/' + B + '/' + C + '_' + B).set({ peerName: 'blocked guy', lastText: 'hi again', lastAt: 1 }));
  await t('anon A deletes B own entry chatMeta/B/A_B', () => anonA.ref('chatMeta/' + B + '/' + A + '_' + B).remove());

  console.log('--- leaderboard fake entry by anonymous ---');
  await t('anon A creates leaderboard/A {username:"shahar", missions:1e6, streak:365}', () => anonA.ref('leaderboard/' + A).set({ username: 'shahar', missions: 1000000, streak: 365, country: 'IL' }));
  await t('anon A then sets pts 100000 on own entry', () => anonA.ref('leaderboard/' + A + '/pts').set(100000));

  console.log('--- usernames squatting ---');
  await t('anon A claims usernames/shahar', () => anonA.ref('usernames/shahar').set(A));
  await t('anon A writes reverse key usernames/C = A', () => anonA.ref('usernames/' + C).set(A));
  await t('anon A releases its own claim usernames/shahar', () => anonA.ref('usernames/shahar').remove());

  console.log('--- room game/voice by banned non-member C ---');
  await t('banned non-member C writes games/current/joined/C', () => anonC.ref('rooms/RM123/games/current/joined/' + C).set({ name: 'ghost', at: now }));
  await t('banned non-member C writes voice/C/in=true', () => anonC.ref('rooms/RM123/voice/' + C).set({ in: true }));
  await t('C writes offer to B', () => anonC.ref('rooms/RM123/voice/' + C + '/peers/' + B + '/offer').set('v=0'));
  await t('banned C rejoins members/C', () => anonC.ref('rooms/RM123/members/' + C).set({ name: 'c', at: now }));

  console.log('--- floods / unbounded own data ---');
  const big = 'x'.repeat(5 * 1024 * 1024);
  await t('anon A writes 5MB into userStorage/A', () => anonA.ref('userStorage/' + A + '/blob').set(big));
  await t('anon A writes 5MB into userMuted/A', () => anonA.ref('userMuted/' + A + '/blob').set(big));
  await t('anon A increments stats/missionDone/<new key>', () => anonA.ref('stats/missionDone/junk123').set(1));
  await t('anon A writes stats/dau/<junk date>/A', () => anonA.ref('stats/dau/junkdate/' + A).set(true));
  await t('anon A commentLikes on nonexistent post', () => anonA.ref('commentLikes/nopost/nocomment/' + A).set(true));
  await t('real A writes 1MB object into followers/B/A', () => realA.ref('followers/' + B + '/' + A).set({ junk: 'x'.repeat(1024 * 1024) }));
  await t('anon A writes followers/B/A', () => anonA.ref('followers/' + B + '/' + A).set(true));
  await t('anon A writes notifications/A (own inbox) fake item', () => anonA.ref('notifications/' + A + '/x').set({ type: 'admin', createdAt: 1 }));
  console.log('--- legit client paths (must stay ALLOW) ---');
  const anonB = as(B, ANON);
  await t('member B writes own joined', () => anonB.ref('rooms/RM123/games/current/joined/' + B).set({ name: 'bob', at: now }));
  await t('member+joined B writes own voice in', () => anonB.ref('rooms/RM123/voice/' + B).set({ in: true }));
  await t('member B writes answer', () => anonB.ref('rooms/RM123/voice/' + B + '/peers/' + C + '/answer').set('v=0'));
  await t('B leaves voice', () => anonB.ref('rooms/RM123/voice/' + B).remove());
  await t('anon A mutes C (client shape)', () => anonA.ref('userMuted/' + A + '/' + C).set({ name: 'c', at: admin.database.ServerValue.TIMESTAMP }));
  await t('anon A unmutes C', () => anonA.ref('userMuted/' + A + '/' + C).remove());
  await t('anon A stats/dau today', () => anonA.ref('stats/dau/2026-12-07/' + A).set(true));
  await t('real admin (verified) reads reports', () => val(as('adm', { firebase: { sign_in_provider: 'google.com' }, email: 'shahar070510@gmail.com', email_verified: true }), 'reports'));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
