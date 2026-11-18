// Guest-safe moderation callables: sendRoomChat, roomDeleteChatMessage, reportUser, blockUser, unblockUser.
// Guests sign in anonymously (the app is guest-only), so these must work for an anonymous uid -- but still require a signed-in
// uid (and room membership for chat), and stay rate limited, validated, and bounded in storage.
// The callables run IN-PROCESS (handler.run(data, context)) against the RTDB emulator: the Functions emulator's admin proxy has
// no admin.database.ServerValue (firebase-tools 15.19.1 quirk), which these handlers use; the in-process admin SDK has it.
// EMULATOR ONLY (project demo-guest-fn: a demo- project can never reach a real one). Start the database emulator first
// (JDK 21: Android Studio's bundled jbr), e.g.
//   "/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -jar ~/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9161
//   GUEST_FN_DB=127.0.0.1:9161 node firebase/functions/test-guest-safety.js
// All users are synthetic, exist only in the emulator, and the namespace is wiped at the end.
'use strict';
const DB_HOST = process.env.GUEST_FN_DB || '127.0.0.1:9161';
if (!/^127\.0\.0\.1:\d+$/.test(DB_HOST)) throw new Error('refusing: not a local emulator');
process.env.FIREBASE_DATABASE_EMULATOR_HOST = DB_HOST;
const PROJECT = process.env.GUEST_FN_PROJECT || 'demo-guest-fn';
if (!/^demo-/.test(PROJECT)) throw new Error('refusing: not a demo- project');
process.env.GCLOUD_PROJECT = PROJECT;
const DB_URL = 'https://' + PROJECT + '.firebaseio.com';
process.env.FIREBASE_CONFIG = JSON.stringify({ databaseURL: DB_URL, projectId: PROJECT, storageBucket: PROJECT + '.appspot.com' });
// The payout guard (realAccountUids) asks Auth whether a winner is a real account, so an Auth emulator is needed too, e.g.
//   firebase emulators:start --only auth --project demo-guest-fn   (then GUEST_FN_AUTH=127.0.0.1:<its port>)
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.GUEST_FN_AUTH || '127.0.0.1:9099';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('refusing: auth is not a local emulator');

const admin = require('firebase-admin');
// Storage deletes are stubbed (recorded, never sent anywhere) so the drawing-cleanup tests can see what the server tried to delete.
const storageDeleted = [];
const { File } = require(require.resolve('@google-cloud/storage', { paths: [require.resolve('firebase-admin')] }));
File.prototype.delete = async function () { storageDeleted.push(this.name); return [{}]; };
const fns = require('./index.js');
const db = admin.database();   // root: seeding and reading only

let fails = 0, passes = 0;
function ok(section, cond, label, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + section + ' | ' + label + (extra !== undefined ? ' | ' + extra : ''));
  if (cond) passes++; else fails++;
}
const val = async (p) => (await db.ref(p).once('value')).val();
const ctx = (uid, provider) => uid ? { auth: { uid, token: { firebase: { sign_in_provider: provider || 'anonymous' } } } } : {};
async function run(fn, data, uid, provider) {
  try { return { result: await fns[fn].run(data, ctx(uid, provider)) }; }
  catch (e) { return { error: e.code || e.message }; }
}

const ROOM = 'GSAF1';
const G = 'tgsGuest', G2 = 'tgsGuest2', H = 'tgsHost', OUT = 'tgsOutsider', BAN = 'tgsBanned', REAL = 'tgsReal', T = 'tgsTarget';

async function chatTests() {
  const S = 'chat';
  const now = Date.now();
  await db.ref('rooms/' + ROOM).set({
    meta: { host: H, hostName: 'Hosty', createdAt: now, mission: 'm', name: 'Guest Safety' },
    members: { [H]: { name: 'Hosty', at: now }, [G]: { name: 'Guesty', at: now }, [G2]: { name: 'Guest2', at: now }, [BAN]: { name: 'Ban', at: now } },
    banned: { [BAN]: true }
  });
  let r = await run('sendRoomChat', { roomCode: ROOM, text: 'hi' }, null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);
  r = await run('sendRoomChat', { roomCode: ROOM, text: 'hello from a guest' }, G);
  ok(S, r.result && r.result.success, 'anonymous member can send', r.error);
  const msgs = Object.values((await val('rooms/' + ROOM + '/chat')) || {});
  ok(S, msgs.length === 1 && msgs[0].uid === G && msgs[0].name === 'Guesty' && msgs[0].text === 'hello from a guest' && typeof msgs[0].at === 'number', 'stored with the member-record name, own uid, server time', JSON.stringify(msgs[0]));
  ok(S, (await val('users/' + G)) === null, 'sending chat creates no users/{guest} record');
  r = await run('sendRoomChat', { roomCode: ROOM, text: 'let me in' }, OUT);
  ok(S, r.error === 'permission-denied', 'non-member guest is rejected', r.error);
  r = await run('sendRoomChat', { roomCode: ROOM, text: 'still here' }, BAN);
  ok(S, r.error === 'permission-denied', 'banned member is rejected', r.error);
  r = await run('sendRoomChat', { roomCode: 'BAD/../X', text: 'x' }, G);
  ok(S, r.error === 'invalid-argument', 'malformed room code rejected', r.error);
  r = await run('sendRoomChat', { roomCode: ROOM, text: { evil: 1 } }, G);
  ok(S, r.error === 'invalid-argument', 'non-string text rejected', r.error);
  r = await run('sendRoomChat', { roomCode: ROOM, text: '    ' }, G);
  ok(S, r.error === 'invalid-argument', 'blank text rejected', r.error);
  r = await run('sendRoomChat', { roomCode: ROOM, text: 'swastika' }, G);
  ok(S, r.error === 'invalid-argument', 'harmful content rejected', r.error);
  r = await run('sendRoomChat', { roomCode: ROOM, text: 'y'.repeat(900) }, G);
  const longest = Math.max.apply(null, Object.values((await val('rooms/' + ROOM + '/chat')) || {}).map(m => m.text.length));
  ok(S, r.result && longest === 300, 'over-long text is truncated to 300', longest);
  // rate limit: 10 per minute per uid (the calls above already counted toward it)
  let limited = null, sent = 0;
  for (let i = 0; i < 12; i++) { r = await run('sendRoomChat', { roomCode: ROOM, text: 'spam ' + i }, G2); if (r.error) { limited = r.error; break; } sent++; }
  ok(S, sent === 10 && limited === 'resource-exhausted', 'the 11th message within a minute is rate limited', sent + ' sent, then ' + limited);
  // storage cap: seed a long history and a counter one short of a prune point, then send
  const hist = {};
  for (let i = 0; i < 260; i++) hist['-0old' + String(i).padStart(5, '0')] = { uid: H, name: 'Hosty', text: 'old ' + i, at: now - 100000 + i };
  await db.ref('rooms/' + ROOM + '/chat').set(hist);
  await db.ref('rooms/' + ROOM + '/chatN').set(224);
  r = await run('sendRoomChat', { roomCode: ROOM, text: 'newest' }, H);
  const after = (await val('rooms/' + ROOM + '/chat')) || {};
  const keys = Object.keys(after).sort();
  ok(S, r.result && keys.length === 200, 'history is pruned to the newest 200 messages', keys.length);
  ok(S, Object.values(after).some(m => m.text === 'newest') && !after['-0old00000'], 'the newest message is kept and the oldest removed');
  // moderation delete: host (a guest) can delete, a plain member cannot
  const victim = Object.keys(after).find(k => after[k].text === 'newest');
  r = await run('roomDeleteChatMessage', { roomCode: ROOM, messageId: victim }, G);
  ok(S, r.error === 'permission-denied' && (await val('rooms/' + ROOM + '/chat/' + victim)) !== null, 'a plain member cannot delete a message', r.error);
  r = await run('roomDeleteChatMessage', { roomCode: ROOM, messageId: victim }, H);
  ok(S, r.result && r.result.success && (await val('rooms/' + ROOM + '/chat/' + victim)) === null, 'the (anonymous) host can delete a message', r.error);
  r = await run('roomDeleteChatMessage', { roomCode: ROOM, messageId: 'a/b' }, H);
  ok(S, r.error === 'invalid-argument', 'malformed message id rejected', r.error);
  r = await run('roomDeleteChatMessage', { roomCode: ROOM, messageId: victim }, null);
  ok(S, r.error === 'unauthenticated', 'delete without auth -> unauthenticated', r.error);
}

async function reportTests() {
  const S = 'report';
  let r = await run('reportUser', { reportedUid: T, reason: 'harassment', roomCode: ROOM }, null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);
  r = await run('reportUser', { reportedUid: T, reason: 'harassment', roomCode: ROOM }, G);
  ok(S, r.result && r.result.success && r.result.reportId, 'anonymous caller can report', r.error);
  const rep = r.result ? await val('reports/' + r.result.reportId) : null;
  ok(S, rep && rep.byUid === G && rep.reportedUid === T && rep.byAnon === true && rep.roomCode === ROOM && rep.status === 'pending', 'report stored with byAnon + roomCode for manual review', JSON.stringify(rep));
  r = await run('reportUser', { reportedUid: T, reason: 'spam' }, G);
  const count = Object.keys((await val('reports')) || {}).length;
  ok(S, r.result && r.result.duplicate === true && count === 1, 'a second report of the same target the same day is deduplicated (no new record)', count);
  for (const [label, data] of [['path-like reportedUid', { reportedUid: 'x/blocked', reason: 'spam' }], ['missing reportedUid', { reason: 'spam' }],
    ['unknown reason', { reportedUid: T, reason: 'other' }], ['path-like postId', { reportedUid: 'tgsT2', reason: 'spam', postId: 'p/../q' }],
    ['HTML in details', { reportedUid: 'tgsT3', reason: 'spam', details: '<script>' }]]) {
    r = await run('reportUser', data, G);
    ok(S, r.error === 'invalid-argument', label + ' rejected', r.error);
  }
  r = await run('reportUser', { reportedUid: G, reason: 'spam' }, G);
  ok(S, r.error === 'invalid-argument', 'self-report rejected', r.error);
  // per-hour cap (5) still applies, then the daily cap (20) on a fresh reporter
  let n = 0, last = null;
  for (let i = 0; i < 7; i++) { r = await run('reportUser', { reportedUid: 'tgsHr' + i, reason: 'spam' }, 'tgsReporter'); if (r.error) { last = r.error; break; } n++; }
  ok(S, n === 5 && last === 'resource-exhausted', 'more than 5 reports in an hour is refused', n + ' then ' + last);
  await db.ref('rateLimits/reports/tgsDaily').set({ day: new Date().toISOString().slice(0, 10), count: 20, targets: {} });
  r = await run('reportUser', { reportedUid: 'tgsAny', reason: 'spam' }, 'tgsDaily');
  ok(S, r.error === 'resource-exhausted', 'daily cap (20) refuses the next report', r.error);
  // anonymous reports never drive automatic escalation (sybil-safe); real-account reports still do
  const now = Date.now(), seed = {};
  for (let i = 0; i < 12; i++) seed['-anon' + i] = { byUid: 'tgsSybil' + i, reportedUid: 'tgsVictim', reason: 'spam', createdAt: now, status: 'pending', byAnon: true };
  await db.ref('reports').update(seed);
  r = await run('reportUser', { reportedUid: 'tgsVictim', reason: 'spam' }, 'tgsSybilLast');
  ok(S, r.result && r.result.success && (await val('users/tgsVictim')) === null, '12 anonymous reports trigger no strike / block and create no users/ record');
  const realSeed = {};
  for (let i = 0; i < 10; i++) realSeed['-real' + i] = { byUid: 'tgsRealRep' + i, reportedUid: 'tgsBad', reason: 'spam', createdAt: now, status: 'pending' };
  await db.ref('reports').update(realSeed);
  await db.ref('users/tgsBad').set({ username: 'bad', pts: 0 });
  r = await run('reportUser', { reportedUid: 'tgsBad', reason: 'spam' }, REAL, 'google.com');
  ok(S, r.result && (await val('users/tgsBad/moderationStrikes')) === 1, 'real-account reports still escalate (strike 1 at 10+ reports)', r.error);
}

async function blockTests() {
  const S = 'block';
  let r = await run('blockUser', { blockedUid: T }, null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);
  r = await run('blockUser', { blockedUid: T, blockedUsername: { x: 1 } }, G);
  const e = await val('userBlocked/' + G + '/' + T);
  ok(S, r.result && r.result.success && e && e.name === 'Player' && typeof e.timestamp === 'number', 'anonymous caller can block; non-string name stored as Player', JSON.stringify(e));
  r = await run('blockUser', { blockedUid: 'tgsLong', blockedUsername: 'n'.repeat(80) }, G);
  ok(S, (await val('userBlocked/' + G + '/tgsLong/name')).length === 30, 'blocked name truncated to 30');
  r = await run('blockUser', { blockedUid: 'a/b' }, G);
  ok(S, r.error === 'invalid-argument', 'path-like blockedUid rejected', r.error);
  r = await run('blockUser', { blockedUid: G }, G);
  ok(S, r.error === 'invalid-argument', 'self-block rejected', r.error);
  r = await run('unblockUser', { blockedUid: T }, G);
  ok(S, r.result && r.result.success && (await val('userBlocked/' + G + '/' + T)) === null, 'anonymous caller can unblock');
  r = await run('unblockUser', { blockedUid: '../x' }, G);
  ok(S, r.error === 'invalid-argument', 'unblock with path-like uid rejected', r.error);
  r = await run('unblockUser', { blockedUid: T }, null);
  ok(S, r.error === 'unauthenticated', 'unblock without auth -> unauthenticated', r.error);
  // list cap: 500 entries
  const full = {};
  for (let i = 0; i < 500; i++) full['tgsB' + i] = { name: 'b', timestamp: 1 };
  await db.ref('userBlocked/tgsFull').set(full);
  r = await run('blockUser', { blockedUid: 'tgsOneMore' }, 'tgsFull');
  ok(S, r.error === 'resource-exhausted' && (await val('userBlocked/tgsFull/tgsOneMore')) === null, 'a full block list (500) refuses a new entry', r.error);
  r = await run('blockUser', { blockedUid: 'tgsB7' }, 'tgsFull');
  ok(S, r.result && r.result.success, 're-blocking someone already on a full list still works');
  // rate limit: 20 blocks per minute
  let n = 0, last = null;
  for (let i = 0; i < 22; i++) { r = await run('blockUser', { blockedUid: 'tgsR' + i }, 'tgsRater'); if (r.error) { last = r.error; break; } n++; }
  ok(S, n === 20 && last === 'resource-exhausted', 'the 21st block within a minute is rate limited', n + ' then ' + last);
}

// Profile-creating callables: a guest must not get a users/ profile, a usernames/ entry or a leaderboard/ row.
async function accountTests() {
  const S = 'account';
  const A = 'tgsAnonAcct', R = 'tgsRealAcct';
  let r = await run('ensureUser', {}, A);
  ok(S, r.error === 'unauthenticated', 'ensureUser rejects an anonymous caller', r.error);
  ok(S, (await val('users/' + A)) === null && (await val('usernames/' + A)) === null && (await val('leaderboard/' + A)) === null,
    'ensureUser created no users/ usernames/ leaderboard/ record for the guest');
  r = await run('updateLanguage', { lang: 'he' }, A);
  ok(S, r.error === 'unauthenticated' && (await val('users/' + A)) === null, 'updateLanguage rejects an anonymous caller and creates no users/{guest}/lang stub', r.error);
  await db.ref('users/' + A).set({ username: 'stubguest', pts: 0 });   // even a pre-existing stub must not reach the leaderboard
  r = await run('syncLeaderboard', { country: 'IL' }, A);
  ok(S, r.error === 'unauthenticated' && (await val('leaderboard/' + A)) === null, 'syncLeaderboard rejects an anonymous caller (no leaderboard row)', r.error);
  await db.ref('users/' + A).set(null);
  r = await run('ensureUser', {}, R, 'google.com');
  const u = await val('users/' + R);
  ok(S, r.result && r.result.created === true && u && u.pts === 0 && (await val('usernames/' + R)) && (await val('leaderboard/' + R)),
    'ensureUser still creates the profile for a real account', r.error);
  r = await run('updateLanguage', { lang: 'he' }, R, 'google.com');
  ok(S, r.result && (await val('users/' + R + '/lang')) === 'he', 'updateLanguage still works for a real account', r.error);
  r = await run('syncLeaderboard', { country: 'IL' }, R, 'google.com');
  const lb = await val('leaderboard/' + R);
  ok(S, r.result && r.result.success && lb && lb.country === 'IL', 'syncLeaderboard still works for a real account', r.error);
}

// finishRoomGame / processMemoryPick payouts: only real Auth accounts are ever paid; guest hosts can end (non-memory) games.
async function authUser(uid, real) {
  try { await admin.auth().deleteUser(uid); } catch (e) { /* none yet */ }
  if (real) await admin.auth().createUser({ uid, email: uid.toLowerCase() + '@example.test', password: 'pw-' + uid });
  else await admin.auth().createUser({ uid });   // anonymous-style account: no linked provider
}
async function payoutTests() {
  const S = 'payout';
  const RH = 'tgsRealHost', GH = 'tgsGuestHost', RW = 'tgsRealWin', GW = 'tgsGuestWin', GM = 'tgsGuestMember', GO = 'tgsGuestOut';
  await authUser(RH, true); await authUser(RW, true); await authUser(GH, false); await authUser(GW, false);
  const now = Date.now();
  const pts = async (u) => ((await val('users/' + u)) || {}).pts;
  const seedUsers = () => db.ref('users').update({ [RW]: { username: 'realwin', pts: 0, seasonPts: 0 }, [GW]: { username: 'stubguest', pts: 0, seasonPts: 0 } });
  const room = (code, host, game) => db.ref('rooms/' + code).set({
    meta: { host, hostName: 'H', createdAt: now, mission: 'm', name: 'Pay' },
    members: { [host]: { name: 'H', at: now }, [RW]: { name: 'RW', at: now }, [GW]: { name: 'GW', at: now }, [GM]: { name: 'GM', at: now } },
    games: { current: game }
  });
  const draw = (winner) => ({ type: 'draw', status: 'scoring', topic: 't', startedAt: now,
    joined: { [winner]: { name: 'Win', at: now } }, drawings: { [winner]: { url: 'https://x/' + winner + '.png', at: now } }, scores: { [winner]: 9 } });
  await seedUsers();

  let r = await run('finishRoomGame', { roomCode: 'PAYU1' }, null);
  ok(S, r.error === 'unauthenticated', 'no auth -> unauthenticated', r.error);

  // real host: a stub-profile guest winner is NOT paid; a real winner still is
  await room('PAYR1', RH, draw(GW));
  r = await run('finishRoomGame', { roomCode: 'PAYR1' }, RH, 'google.com');
  let g = await val('rooms/PAYR1/games/current');
  ok(S, r.result && g.status === 'finished' && g.pointsAwarded === true && g.winnerUid === GW, 'real host finishes draw with a guest winner (room resolved)', r.error);
  ok(S, (await pts(GW)) === 0 && (await val('leaderboard/' + GW)) === null, 'guest winner with a stub users/ record is NOT paid by finishRoomGame', await pts(GW));
  await room('PAYR2', RH, draw(RW));
  r = await run('finishRoomGame', { roomCode: 'PAYR2' }, RH, 'google.com');
  ok(S, r.result && (await pts(RW)) === 100 && ((await val('leaderboard/' + RW)) || {}).pts === 100, 'real host + real winner: still paid 100 and mirrored to leaderboard', await pts(RW));
  await room('PAYR3', RH, { type: 'rps', status: 'finished', startedAt: now, rps: { champion: RW }, joined: { [RW]: { name: 'RW', at: now } } });
  r = await run('finishRoomGame', { roomCode: 'PAYR3' }, RH, 'google.com');
  ok(S, r.result && (await pts(RW)) === 200, 'real host RPS champion (real account) still paid', await pts(RW));
  await room('PAYR4', RH, { type: 'rps', status: 'finished', startedAt: now, rps: { champion: GW } });
  r = await run('finishRoomGame', { roomCode: 'PAYR4' }, RH, 'google.com');
  ok(S, r.result && (await pts(GW)) === 0, 'real host RPS with a stub-profile guest champion: not paid', await pts(GW));

  // guest host: Draw, TTAL, RPS all resolve, nobody is paid (even a real-account winner / a forged champion)
  await room('PAYG1', GH, draw(RW));
  r = await run('finishRoomGame', { roomCode: 'PAYG1' }, GH);
  g = await val('rooms/PAYG1/games/current');
  ok(S, r.result && r.result.success && g.status === 'finished' && g.pointsAwarded === true && g.winnerUid === RW && g.winnerName === 'Win' && g.winnerUrl && typeof g.finishedAt === 'number' && !g.drawings && !g.scores,
    'guest host finishes Draw: room resolved with the server-picked winner (popup fields set)', r.error || JSON.stringify(g));
  ok(S, (await pts(RW)) === 200, 'guest-hosted Draw pays nobody, not even a real-account winner', await pts(RW));
  await room('PAYG2', GH, { type: 'ttal', status: 'finished', startedAt: now, finishedAt: now, ttal: { phase: 'reveal', round: 1 } });
  r = await run('finishRoomGame', { roomCode: 'PAYG2' }, GH);
  g = await val('rooms/PAYG2/games/current');
  ok(S, r.result && g.status === 'finished' && g.pointsAwarded === true && !g.ttal && !g.winnerUid, 'guest host finishes TTAL: room resolved, no winner', r.error);
  await room('PAYG3', GH, { type: 'rps', status: 'finished', startedAt: now, rps: { champion: RW }, joined: { [RW]: { name: 'RW', at: now } } });
  r = await run('finishRoomGame', { roomCode: 'PAYG3' }, GH);
  g = await val('rooms/PAYG3/games/current');
  ok(S, r.result && g.status === 'finished' && g.pointsAwarded === true && g.winnerUid === RW && g.winnerName === 'RW' && !g.rps, 'guest host finishes RPS: room resolved, champion shown', r.error);
  ok(S, (await pts(RW)) === 200, 'a forged RPS champion (real account) set by a guest host is NOT paid', await pts(RW));
  await room('PAYG4', GH, { type: 'rps', status: 'finished', startedAt: now, rps: { champion: GW } });
  r = await run('finishRoomGame', { roomCode: 'PAYG4' }, GH);
  ok(S, r.result && (await pts(GW)) === 0 && (await val('leaderboard/' + GW)) === null, 'a forged RPS champion (stub-profile guest) is NOT paid', await pts(GW));
  r = await run('finishRoomGame', { roomCode: 'PAYG4' }, GH);
  ok(S, r.result && r.result.alreadyFinished === true, 'a repeat call is a no-op (alreadyFinished)', r.error);

  // who may finish: still only the host; a guest host must also be a room member; memory stays guest-blocked
  await room('PAYG5', GH, draw(RW));
  r = await run('finishRoomGame', { roomCode: 'PAYG5' }, GM);
  ok(S, r.error === 'permission-denied' && (await val('rooms/PAYG5/games/current/status')) === 'scoring', 'a non-host guest member is refused', r.error);
  r = await run('finishRoomGame', { roomCode: 'PAYG5' }, GO);
  ok(S, r.error === 'permission-denied', 'a non-member guest is refused', r.error);
  await db.ref('rooms/PAYG5/members/' + GH).set(null);
  r = await run('finishRoomGame', { roomCode: 'PAYG5' }, GH);
  ok(S, r.error === 'permission-denied' && (await val('rooms/PAYG5/games/current/pointsAwarded')) === null, 'a guest host who is not a room member is refused', r.error);
  await room('PAYG6', GH, { type: 'draw', status: 'active', startedAt: now });
  r = await run('finishRoomGame', { roomCode: 'PAYG6' }, GH);
  ok(S, r.error === 'failed-precondition', 'guest host: phase check still applies (draw not in scoring)', r.error);
  await room('PAYG7', GH, { type: 'memory', status: 'finished', startedAt: now, memory: { scores: { [RW]: 3 }, turnOrder: [RW] }, joined: { [RW]: { name: 'RW', at: now } } });
  r = await run('finishRoomGame', { roomCode: 'PAYG7' }, GH);
  ok(S, r.error === 'unauthenticated' && (await val('rooms/PAYG7/games/current/pointsAwarded')) === null && (await pts(RW)) === 200, 'memory stays guest-blocked in finishRoomGame', r.error);
  r = await run('processMemoryPick', { roomCode: 'PAYG7', idx: 0 }, GH);
  ok(S, r.error === 'unauthenticated', 'processMemoryPick still rejects a guest caller', r.error);

  // rate limit: 10 finish calls per minute per guest uid
  await room('PAYG8', 'tgsRateHost', { type: 'rps', status: 'finished', pointsAwarded: true });
  let n = 0, last = null;
  for (let i = 0; i < 12; i++) { r = await run('finishRoomGame', { roomCode: 'PAYG8' }, 'tgsRateHost'); if (r.error) { last = r.error; break; } n++; }
  ok(S, n === 10 && last === 'resource-exhausted', 'the 11th guest finish call within a minute is rate limited', n + ' then ' + last);

  // processMemoryPick (real caller completes the board): a stub-profile guest top scorer is not paid; a real one is
  const mem = (lead) => ({ type: 'memory', status: 'active', startedAt: now, joined: { [lead]: { name: 'L', at: now } },
    memory: { board: ['a', 'a'], phase: 'pick2', flip1: 0, turnIdx: 0, turnOrder: ['tgsMemCaller'], scores: { [lead]: 5 } } });
  await room('PAYM1', RH, mem(GW));
  r = await run('processMemoryPick', { roomCode: 'PAYM1', idx: 1 }, 'tgsMemCaller', 'google.com');
  g = await val('rooms/PAYM1/games/current');
  ok(S, r.result && r.result.phase === 'done' && g.pointsAwarded === true && g.winnerUid === GW, 'memory finished with a guest top scorer (room resolved)', r.error);
  ok(S, (await pts(GW)) === 0 && (await val('leaderboard/' + GW)) === null, 'guest winner with a stub users/ record is NOT paid by processMemoryPick', await pts(GW));
  await room('PAYM2', RH, mem(RW));
  r = await run('processMemoryPick', { roomCode: 'PAYM2', idx: 1 }, 'tgsMemCaller', 'google.com');
  ok(S, r.result && (await pts(RW)) === 300, 'processMemoryPick still pays a real-account winner', await pts(RW));

  for (const u of [RH, RW, GH, GW]) { try { await admin.auth().deleteUser(u); } catch (e) { /* gone */ } }
}

// Drawing cleanup: drawing URLs are client-writable, so finishRoomGame / cleanupEmptyRooms may only delete Storage files of
// THAT room (roomdrawings/<uid>_<roomCode>_<ts>.png, uid = the drawings/ key), never an arbitrary object named by a forged URL.
async function storageTests() {
  const S = 'storage';
  const GH = 'tgsStorGuestHost', RH = 'tgsStorRealHost', W = 'tgsStorWin', L = 'tgsStorLose';
  await authUser(RH, true);
  const su = (p) => 'https://firebasestorage.googleapis.com/v0/b/' + PROJECT + '.appspot.com/o/' + encodeURIComponent(p) + '?alt=media&token=t';
  const raw = (enc) => 'https://firebasestorage.googleapis.com/v0/b/' + PROJECT + '.appspot.com/o/' + enc + '?alt=media';
  const FOREIGN = { fv: su('uservideos/someoneElse_video.mp4'), fa: su('avatars/someoneElse.jpg'), fc: su('chatimages/x_y.jpg'),
    fo: su('roomdrawings/fo_OTHR1_1.png'), fk: su('roomdrawings/' + L + '_STOA1_2.png'), ft: raw('roomdrawings%2F..%2Favatars%2Fx.png'),
    fx: su('roomdrawings/fx_STOA1_3.png.mp4'), fm: raw('roomdrawings%2Ffm_STOA1_4%ZZ.png') };
  const now = Date.now();
  await db.ref('rooms').set(null);
  const game = (code, extra) => Object.assign({ type: 'draw', status: 'scoring', topic: 't', startedAt: now,
    joined: { [W]: { name: 'W', at: now }, [L]: { name: 'L', at: now } }, scores: { [W]: 9, [L]: 2 },
    drawings: Object.assign({ [W]: { url: su('roomdrawings/' + W + '_' + code + '_10.png'), at: now }, [L]: { url: su('roomdrawings/' + L + '_' + code + '_11.png'), at: now + 1 } },
      ...Object.keys(FOREIGN).map(k => ({ [k]: { url: FOREIGN[k].replace(/STOA1/g, code), at: now } }))) }, extra || {});
  const room = (code, host, g, lastWinnerUrl) => db.ref('rooms/' + code).set({
    meta: { host, hostName: 'H', createdAt: now, mission: 'm', name: code }, members: { [host]: { name: 'H', at: now } },
    games: { current: g, lastWinnerUrl: lastWinnerUrl || null } });
  const take = () => storageDeleted.splice(0).sort();

  for (const [code, host, prov, label] of [['STOA1', GH, undefined, 'guest host'], ['STOB1', RH, 'google.com', 'real host']]) {
    take();
    await room(code, host, game(code), FOREIGN.fa);
    let r = await run('finishRoomGame', { roomCode: code }, host, prov);
    let d = take();
    ok(S, r.result && r.result.winnerUid === W && JSON.stringify(d) === JSON.stringify(['roomdrawings/' + L + '_' + code + '_11.png']),
      label + ': finishRoomGame deletes only the losing drawing of this room (no forged/foreign/other-room/wrong-uid URL, no forged lastWinnerUrl)', JSON.stringify(d) + ' ' + (r.error || ''));
    ok(S, (await val('rooms/' + code + '/games/lastWinnerUrl')) === su('roomdrawings/' + W + '_' + code + '_10.png'), label + ': winner drawing kept as lastWinnerUrl');
    // next game: the previous (legit) winner file goes now; a forged-only game deletes nothing else
    await db.ref('rooms/' + code + '/games/current').set(game(code, { drawings: Object.assign({}, ...Object.keys(FOREIGN).map(k => ({ [k]: { url: FOREIGN[k].replace(/STOA1/g, code), at: now } }))) }));
    r = await run('finishRoomGame', { roomCode: code }, host, prov);
    d = take();
    ok(S, r.result && JSON.stringify(d) === JSON.stringify(['roomdrawings/' + W + '_' + code + '_10.png']),
      label + ': next finish deletes the previous winner file and none of the forged URLs', JSON.stringify(d) + ' ' + (r.error || ''));
  }

  // cleanupEmptyRooms: an empty room past its grace period and a room past the absolute TTL
  await db.ref('rooms').set(null);
  take();
  await room('STOC1', GH, game('STOC1'), su('roomdrawings/' + W + '_STOC1_12.png'));
  await db.ref('rooms/STOC1/members').set(null);
  await db.ref('rooms/STOC1/meta/emptySince').set(now - 24 * 3600 * 1000);
  await room('STOD1', GH, game('STOD1'), FOREIGN.fv);
  await db.ref('rooms/STOD1/meta/createdAt').set(now - 25 * 3600 * 1000);
  await room('STOE1', GH, game('STOE1', { drawings: {} }), FOREIGN.fc);   // empty room whose only URL is a forged lastWinnerUrl
  await db.ref('rooms/STOE1/members').set(null);
  await db.ref('rooms/STOE1/meta/emptySince').set(now - 24 * 3600 * 1000);
  try { await fns.cleanupEmptyRooms.run({}); } catch (e) { console.log('cleanup error', e.message); }
  const d = take();
  const want = ['roomdrawings/' + L + '_STOC1_11.png', 'roomdrawings/' + L + '_STOD1_11.png', 'roomdrawings/' + W + '_STOC1_10.png', 'roomdrawings/' + W + '_STOC1_12.png', 'roomdrawings/' + W + '_STOD1_10.png'].sort();
  ok(S, JSON.stringify(d) === JSON.stringify(want), 'cleanupEmptyRooms deletes the dead rooms\' own drawings (incl. a legit lastWinnerUrl) and no forged URL', JSON.stringify(d));
  ok(S, (await val('rooms/STOC1')) === null && (await val('rooms/STOD1')) === null && (await val('rooms/STOE1')) === null, 'all three dead rooms were removed');
  await db.ref('rooms').set(null);
  try { await admin.auth().deleteUser(RH); } catch (e) { /* gone */ }
}

async function main() {
  await db.ref().set(null);
  await chatTests();
  await reportTests();
  await blockTests();
  await accountTests();
  await payoutTests();
  await storageTests();
  await db.ref().set(null);   // leave the emulator namespace clean
  console.log('\n' + passes + ' passed, ' + fails + ' failed');
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
