// Verifies the rooms/{code}/games/current rules (drawing mini-game) and the new
// rooms/{code}/kicked/{uid} node actually enforce what they claim. Same harness as
// test-room-video-filters.js: Admin SDK writes bypass rules by default, so every identity below
// gets its own named app with `databaseAuthVariableOverride` -- the documented way to act AS a uid
// with rules still applied. Nothing here touches production; it all runs on the local emulator.
//
// The property this exists to prove: a PLAYER can never write their own score, and NOBODY can
// write the winner/payout fields from a client. That's the same self-approval trap the room
// modApproved fix closed, applied to a node that hands out points.
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
process.env.GCLOUD_PROJECT = 'flasharena-f35b1';

const admin = require('firebase-admin');
const DB_URL = 'https://flasharena-f35b1-default-rtdb.europe-west1.firebasedatabase.app';

const rootApp = admin.initializeApp({ databaseURL: DB_URL, projectId: 'flasharena-f35b1' }, 'root');
const rootDb = rootApp.database();

// Real clients are Google/Twitch-signed-in, never anonymous -- several of these rules check
// sign_in_provider, so the override has to carry a matching token shape.
function asUid(uid, name, provider) {
  const app = admin.initializeApp(
    {
      databaseURL: DB_URL,
      projectId: 'flasharena-f35b1',
      databaseAuthVariableOverride: uid
        ? { uid, token: { firebase: { sign_in_provider: provider || 'google.com' } } }
        : null
    },
    name
  );
  return app.database();
}

let failures = 0;
function assert(cond, label) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + label);
  if (!cond) { failures++; process.exitCode = 1; }
}
async function tryWrite(fn) {
  try { await fn(); return true; } catch (e) { return false; }
}

const CODE = 'GM123';
const hostUid = 'gHost', p1 = 'gPlayer1', p2 = 'gPlayer2', outsider = 'gOutsider';
const BASE = 'rooms/' + CODE + '/games/current/';
const drawUrl = (n) => 'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/roomdrawings%2F' + n + '_' + CODE + '_1.png?alt=media';

const hostDb = asUid(hostUid, 'h');
const p1Db = asUid(p1, 'p1');
const p2Db = asUid(p2, 'p2');
const outDb = asUid(outsider, 'out');
const anonDb = asUid('gAnon', 'anon', 'anonymous');

async function seed() {
  await rootDb.ref('rooms/' + CODE).remove();
  await rootDb.ref('rooms/' + CODE + '/meta').set({ host: hostUid, hostName: 'Host', mission: 'test' });
  await rootDb.ref('rooms/' + CODE + '/members').set({
    [hostUid]: { name: 'Host', at: Date.now() },
    [p1]: { name: 'P1', at: Date.now() },
    [p2]: { name: 'P2', at: Date.now() }
  });
}

async function run() {
  await seed();

  // ── starting a game ────────────────────────────────────────────────
  assert(await tryWrite(() => hostDb.ref().update({
    [BASE + 'type']: 'draw',
    [BASE + 'topic']: 'a cat on a bike',
    [BASE + 'durationSec']: 60,
    [BASE + 'status']: 'inviting',
    [BASE + 'hostUid']: hostUid,
    [BASE + 'startedAt']: Date.now()
  })), 'host can start a game');

  assert(!(await tryWrite(() => p1Db.ref(BASE + 'status').set('active'))),
    'player REJECTED from driving game status');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'topic').set('something else'))),
    'player REJECTED from changing the topic');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'durationSec').set(9))),
    'durationSec below 10s REJECTED');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'durationSec').set(301))),
    'durationSec above 300s REJECTED');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'status').set('whatever'))),
    'unknown status value REJECTED');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'type').set('quiz'))),
    'unknown game type REJECTED');

  // ── joining ────────────────────────────────────────────────────────
  assert(await tryWrite(() => p1Db.ref(BASE + 'joined/' + p1).set({ name: 'P1', at: Date.now() })),
    'player can join themselves');
  assert(await tryWrite(() => p2Db.ref(BASE + 'joined/' + p2).set({ name: 'P2', at: Date.now() })),
    'second player can join themselves');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'joined/' + p2).set({ name: 'P2', at: Date.now() }))),
    'player REJECTED from joining on someone ELSE behalf');
  assert(await tryWrite(() => anonDb.ref(BASE + 'joined/gAnon').set({ name: 'A', at: Date.now() })),
    'anonymous/guest CAN join themselves (the app is guest-only)');
  assert(!(await tryWrite(() => anonDb.ref(BASE + 'joined/' + p1).set({ name: 'P1', at: Date.now() }))),
    'anonymous/guest REJECTED from joining on someone ELSE behalf');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'joined/' + p1).set({ name: 'P1', at: Date.now(), cheat: 1 }))),
    'extra field on a joined entry REJECTED');

  await rootDb.ref(BASE + 'status').set('active');
  await rootDb.ref(BASE + 'drawStartedAt').set(Date.now());

  // ── submitting a drawing ───────────────────────────────────────────
  assert(await tryWrite(() => p1Db.ref(BASE + 'drawings/' + p1).set({ url: drawUrl('p1'), at: Date.now() })),
    'player can submit their OWN drawing');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'drawings/' + p2).set({ url: drawUrl('fake'), at: Date.now() }))),
    'player REJECTED from submitting a drawing AS someone else');
  assert(await tryWrite(() => p2Db.ref(BASE + 'drawings/' + p2).set({ url: drawUrl('p2'), at: Date.now() })),
    'second player can submit their own drawing');

  // ── host moderation: removed-from-game ─────────────────────────────
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'removed/' + p2).set(true))),
    'player REJECTED from removing another player from the game');
  assert(await tryWrite(() => hostDb.ref(BASE + 'removed/' + outsider).set(true)),
    'host can remove a player from the game');
  assert(!(await tryWrite(() => outDb.ref(BASE + 'drawings/' + outsider).set({ url: drawUrl('o'), at: Date.now() }))),
    'a player removed from the game is REJECTED from submitting a drawing');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'removed/' + p1).set(false))),
    'removed flag must be true, false REJECTED');

  // ── scoring: THE core security property ────────────────────────────
  await rootDb.ref(BASE + 'status').set('scoring');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'scores/' + p1).set(10))),
    'player REJECTED from scoring THEMSELVES (self-approval trap)');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'scores/' + p2).set(1))),
    'player REJECTED from scoring anyone else either');
  assert(await tryWrite(() => hostDb.ref(BASE + 'scores/' + p1).set(8)),
    'host can score a player');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'scores/' + p2).set(11))),
    'score above 10 REJECTED');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'scores/' + p2).set(0))),
    'score below 1 REJECTED');
  assert(!(await tryWrite(() => hostDb.ref(BASE + 'scores/' + p2).set('10'))),
    'non-numeric score REJECTED');

  // ── the payout fields: server-written, client-clearable only ───────
  for (const f of ['winnerUid', 'winnerName', 'winnerUrl', 'winnerScore', 'pointsAwarded']) {
    const val = f === 'winnerScore' ? 10 : (f === 'pointsAwarded' ? true : p1);
    assert(!(await tryWrite(() => hostDb.ref(BASE + f).set(val))),
      'host REJECTED from SETTING ' + f + ' (only finishRoomGame may)');
    assert(!(await tryWrite(() => p1Db.ref(BASE + f).set(val))),
      'player REJECTED from setting ' + f);
  }
  // finishedAt is host-writable on purpose: the client writes status:'finished' + finishedAt together, then calls finishRoomGame.
  assert(await tryWrite(() => hostDb.ref(BASE + 'finishedAt').set(Date.now())),
    'host CAN set finishedAt (client marks the game finished before calling finishRoomGame)');
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'finishedAt').set(Date.now()))),
    'player REJECTED from setting finishedAt');
  // The server writes them; the host may only clear them when starting the next game.
  await rootDb.ref(BASE + 'winnerUid').set(p1);
  await rootDb.ref(BASE + 'pointsAwarded').set(true);
  assert(!(await tryWrite(() => p1Db.ref(BASE + 'winnerUid').remove())),
    'player REJECTED from clearing winnerUid');
  assert(await tryWrite(() => hostDb.ref(BASE + 'winnerUid').remove()),
    'host CAN clear winnerUid (starting the next game)');
  assert(await tryWrite(() => hostDb.ref(BASE + 'pointsAwarded').remove()),
    'host CAN clear pointsAwarded (starting the next game)');
  assert(!(await tryWrite(() => rootDb.ref(BASE + 'lastWinnerUrl').isEqual(null) || hostDb.ref('rooms/' + CODE + '/games/lastWinnerUrl').set('https://x/w.png'))),
    'host REJECTED from writing games/lastWinnerUrl');

  assert(!(await tryWrite(() => hostDb.ref(BASE + 'somethingElse').set(1))),
    'unknown field under games/current REJECTED');

  // ── kicked (remove from room, NOT a ban) ───────────────────────────
  assert(!(await tryWrite(() => p1Db.ref('rooms/' + CODE + '/kicked/' + p2).set(Date.now()))),
    'player REJECTED from kicking another player out of the room');
  assert(await tryWrite(() => hostDb.ref('rooms/' + CODE + '/kicked/' + p1).set(Date.now())),
    'host can remove a player from the room');
  assert(!(await tryWrite(() => hostDb.ref('rooms/' + CODE + '/kicked/' + p1).set('now'))),
    'non-numeric kicked value REJECTED');
  assert(!(await tryWrite(() => p2Db.ref('rooms/' + CODE + '/kicked/' + p1).remove())),
    'a DIFFERENT player REJECTED from clearing someone else kick flag');
  assert(await tryWrite(() => p1Db.ref('rooms/' + CODE + '/kicked/' + p1).remove()),
    'the kicked player CAN clear their own flag (that is how they rejoin)');

  // Being kicked (not banned) must still leave them able to walk back in -- the difference from
  // the ban path, and the whole reason this node exists separately from rooms/$code/banned.
  assert(await tryWrite(() => p1Db.ref('rooms/' + CODE + '/members/' + p1).set({ name: 'P1', at: Date.now() })),
    'a kicked (not banned) player can rejoin the room');
  await rootDb.ref('rooms/' + CODE + '/banned/' + p2).set(true);
  assert(!(await tryWrite(() => p2Db.ref('rooms/' + CODE + '/members/' + p2).set({ name: 'P2', at: Date.now() }))),
    'a BANNED player still cannot rejoin (regression on the existing ban path)');

  await rootDb.ref('rooms/' + CODE).remove();
  console.log(failures ? ('Done — ' + failures + ' FAILURE(S).') : 'Done — all passed.');
}

run().then(() => process.exit(process.exitCode || 0)).catch(e => { console.error(e); process.exit(1); });
