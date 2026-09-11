// Verifies the new rooms/{code}/posts/{pid} rules for `duration` and `modApproved` actually
// enforce what they're supposed to -- unlike the other test-*.js scripts here, this isn't testing
// Cloud Function logic (there's none new -- roomToggleApprove is a direct client RTDB write, same
// pattern as the existing roomDeleteVideo), it's testing the security RULES themselves. Admin SDK
// writes bypass rules entirely by default, so each identity below uses its own named app with
// `databaseAuthVariableOverride` -- the documented way to make the Admin SDK act AS a specific
// uid, with rules still enforced, instead of as a trusted server.
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
process.env.GCLOUD_PROJECT = 'flasharena-f35b1';

const admin = require('firebase-admin');
const DB_URL = 'https://flasharena-f35b1-default-rtdb.europe-west1.firebasedatabase.app';

const rootApp = admin.initializeApp({ databaseURL: DB_URL, projectId: 'flasharena-f35b1' }, 'root');
const rootDb = rootApp.database();

function asUid(uid, name) {
  const app = admin.initializeApp(
    { databaseURL: DB_URL, projectId: 'flasharena-f35b1', databaseAuthVariableOverride: uid ? { uid } : null },
    name
  );
  return app.database();
}

function assert(cond, label) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + label);
  if (!cond) process.exitCode = 1;
}

const CODE = 'RM123';
const hostUid = 'host1', modUid = 'mod1', memberUid = 'member1', uploaderUid = 'uploader1';

async function seed() {
  await rootDb.ref('rooms/' + CODE).remove();
  await rootDb.ref('rooms/' + CODE + '/meta').set({ host: hostUid, hostName: 'Host', mission: 'test mission' });
  await rootDb.ref('rooms/' + CODE + '/mods/' + modUid).set(true);
  await rootDb.ref('rooms/' + CODE + '/posts/pidA').set({ uid: uploaderUid, name: 'Uploader', mediaURL: 'https://x/a.mp4', mediaType: 'video', at: Date.now() });
}

async function tryWrite(fn) {
  try { await fn(); return true; } catch (e) { return false; }
}

async function run() {
  await seed();
  const path = 'rooms/' + CODE + '/posts/pidA/modApproved';

  // Host can approve.
  const hostDb = asUid(hostUid, 'asHost');
  assert(await tryWrite(() => hostDb.ref(path).set(true)), 'host can set modApproved=true');
  assert((await rootDb.ref(path).once('value')).val() === true, 'modApproved actually persisted true');

  // Reset, then an appointed mod (not host) can also approve.
  await rootDb.ref(path).remove();
  const modDb = asUid(modUid, 'asMod');
  assert(await tryWrite(() => modDb.ref(path).set(true)), 'appointed mod can set modApproved=true');

  // Mod can also unapprove (set false).
  assert(await tryWrite(() => modDb.ref(path).set(false)), 'mod can set modApproved=false');

  // A regular room member (not host, not mod) is rejected.
  await rootDb.ref(path).remove();
  const memberDb = asUid(memberUid, 'asMember');
  assert(!(await tryWrite(() => memberDb.ref(path).set(true))), 'regular member REJECTED from setting modApproved');
  assert(!(await rootDb.ref(path).once('value')).exists(), 'modApproved still unset after rejected member write');

  // The video's OWN uploader, if not also a mod, is rejected too -- can't self-approve.
  const uploaderDb = asUid(uploaderUid, 'asUploader');
  assert(!(await tryWrite(() => uploaderDb.ref(path).set(true))), 'video owner (non-mod) REJECTED from self-approving');

  // Closes the cascading-write gotcha: the owner's blanket full-node write on their OWN post
  // must not be able to sneak modApproved:true in via a full overwrite either.
  assert(!(await tryWrite(() => uploaderDb.ref('rooms/' + CODE + '/posts/pidA').set({
    uid: uploaderUid, name: 'Uploader', mediaURL: 'https://x/a.mp4', mediaType: 'video', at: Date.now(), modApproved: true
  }))), 'video owner REJECTED from sneaking modApproved via full-post overwrite');
  assert(!(await rootDb.ref(path).once('value')).exists(), 'modApproved still unset after the sneak attempt');

  // A logged-out (no uid) client is rejected outright.
  const anonDb = asUid(null, 'asAnon');
  assert(!(await tryWrite(() => anonDb.ref(path).set(true))), 'unauthenticated client REJECTED from setting modApproved');

  // duration: any number is a valid value on a post the owner can already write (existing owner
  // write branch, unchanged) -- just confirms the new field doesn't break that existing path.
  assert(await tryWrite(() => uploaderDb.ref('rooms/' + CODE + '/posts/pidA/duration').set(42.5)),
    'owner can set duration (number) on their own post');
  assert(!(await tryWrite(() => uploaderDb.ref('rooms/' + CODE + '/posts/pidA/duration').set('42.5'))),
    'duration REJECTED when not a number');

  // Regression: existing delete-by-owner and delete-by-mod behavior (unrelated to these new
  // fields, but sharing the same $pid write rule) still works.
  await rootDb.ref('rooms/' + CODE + '/posts/pidB').set({ uid: uploaderUid, name: 'Uploader', mediaURL: 'https://x/b.mp4', mediaType: 'video', at: Date.now() });
  assert(await tryWrite(() => uploaderDb.ref('rooms/' + CODE + '/posts/pidB').remove()), 'owner can still delete their own post (regression)');

  await rootDb.ref('rooms/' + CODE + '/posts/pidC').set({ uid: uploaderUid, name: 'Uploader', mediaURL: 'https://x/c.mp4', mediaType: 'video', at: Date.now() });
  assert(await tryWrite(() => modDb.ref('rooms/' + CODE + '/posts/pidC').remove()), 'mod can still delete someone else\'s post (regression)');

  await rootDb.ref('rooms/' + CODE + '/posts/pidD').set({ uid: uploaderUid, name: 'Uploader', mediaURL: 'https://x/d.mp4', mediaType: 'video', at: Date.now() });
  assert(!(await tryWrite(() => memberDb.ref('rooms/' + CODE + '/posts/pidD').remove())), 'regular member still REJECTED from deleting someone else\'s post (regression)');

  console.log('Done.');
}

run().then(() => process.exit(process.exitCode || 0)).catch(e => { console.error(e); process.exit(1); });
