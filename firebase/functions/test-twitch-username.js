process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
process.env.GCLOUD_PROJECT = 'flasharena-f35b1';
process.env.FIREBASE_CONFIG = JSON.stringify({
  databaseURL: 'https://flasharena-f35b1-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'flasharena-f35b1'
});
process.env.ADMIN_EMAILS = 'admin@test.com';

const fns = require('./index.js');
const admin = require('firebase-admin');
const db = admin.database();

function assert(cond, label) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + label);
  if (!cond) process.exitCode = 1;
}

async function seed() {
  await db.ref('users').set({
    existing1: { username: 'TakenName' },
    'twitch:999': { username: 'twitch_999' } // pretend a previous Twitch user already got the placeholder shape
  });
}

async function run() {
  await seed();

  // _isUsernameTaken: free name -> false
  assert((await fns._isUsernameTaken('FreeName', 'twitch:1')) === false, 'free username reports not taken');

  // _isUsernameTaken: taken name by someone else -> true
  assert((await fns._isUsernameTaken('TakenName', 'twitch:1')) === true, 'taken username reports taken');

  // _isUsernameTaken: excludes the uid itself (a user checking their own existing name isn't "taken")
  assert((await fns._isUsernameTaken('TakenName', 'existing1')) === false, 'own username excluded from taken check');

  // _resolveTwitchPlaceholder: base free -> returned as-is
  const p1 = await fns._resolveTwitchPlaceholder('twitch_123', 'twitch:123');
  assert(p1 === 'twitch_123', 'placeholder unchanged when free (got ' + p1 + ')');

  // _resolveTwitchPlaceholder: base taken -> falls back to suffixed form
  const p2 = await fns._resolveTwitchPlaceholder('twitch_999', 'twitch:999b');
  assert(p2 === 'twitch_999_999b', 'placeholder falls back to suffix when taken (got ' + p2 + ')');

  // needsUsernameChoice is no longer computed via auto-suffix on the desired name -- confirm
  // the desired-name collision path is what test above exercises via _isUsernameTaken directly
  // (the network-dependent parts of twitchAuthImpl -- token exchange, Helix -- aren't testable
  // against the emulator without a live Twitch app, so they're out of scope for this script).

  console.log('Done.');
}

run().then(() => process.exit(process.exitCode || 0)).catch(e => { console.error(e); process.exit(1); });
