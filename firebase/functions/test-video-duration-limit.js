// Pure function, no DB/network/Bunny dependency -- runs instantly, no emulator needed. Tests the
// EXACT function createFeedPost/updatePostMedia call after checkVideoSafety resolves a real
// duration (see _enforceVideoDurationLimit's own comment in index.js for why it's a standalone
// function). The full pipeline that FEEDS this (checkVideoSafety actually returning a correct
// mediaCheck.duration) was already verified separately against real Bunny uploads -- this test
// covers the new threshold logic itself, including the exact boundary and the slack margin.
// No real DB/network calls happen in this test, but requiring index.js does initialize the admin
// app at module load time -- same minimal env as the other test-*.js scripts here.
process.env.GCLOUD_PROJECT = 'flasharena-f35b1';
process.env.FIREBASE_CONFIG = JSON.stringify({
  databaseURL: 'https://flasharena-f35b1-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'flasharena-f35b1'
});
const fns = require('./index.js');

function assert(cond, label) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + label);
  if (!cond) process.exitCode = 1;
}
function throws(fn) {
  try { fn(); return null; } catch (e) { return e; }
}

// Well under the limit -- fine.
assert(throws(() => fns._enforceVideoDurationLimit('video', 45)) === null, '45s video passes');

// Right at the client's own advertised limit (120s) -- fine, this is exactly what an in-app
// recording at the max preset with zero overshoot looks like.
assert(throws(() => fns._enforceVideoDurationLimit('video', 120)) === null, '120s video passes (client limit, no overshoot)');

// The slack zone (120-125s) -- covers the in-app recorder's own stop-timer/encoder overshoot.
assert(throws(() => fns._enforceVideoDurationLimit('video', 123)) === null, '123s video passes (within recorder overshoot slack)');

// Exactly at the server's own boundary -- not over it, so still fine (strict >, not >=).
assert(throws(() => fns._enforceVideoDurationLimit('video', 125)) === null, '125s video passes (exact boundary, not over)');

// One second past the real boundary -- rejected.
const e126 = throws(() => fns._enforceVideoDurationLimit('video', 126));
assert(e126 !== null, '126s video REJECTED');
assert(e126 && e126.code === 'out-of-range', '126s rejection uses out-of-range code (got ' + (e126 && e126.code) + ')');

// Clearly too long (e.g. a real 3-minute upload) -- rejected.
const e180 = throws(() => fns._enforceVideoDurationLimit('video', 180));
assert(e180 !== null, '180s video REJECTED');
assert(e180 && e180.code === 'out-of-range', '180s rejection uses out-of-range code');

// Images are never subject to this at all, regardless of any (meaningless) duration value.
assert(throws(() => fns._enforceVideoDurationLimit('image', 999)) === null, 'image ignored regardless of duration');

// Unknown duration (checkVideoSafety's checkFailed fallback path never got a real duration) --
// must NOT block; same "fail open on infra uncertainty" reasoning already used elsewhere in this
// file (checkImageSafety/checkVideoSafety's own catch blocks).
assert(throws(() => fns._enforceVideoDurationLimit('video', undefined)) === null, 'unknown duration (undefined) does not block');
assert(throws(() => fns._enforceVideoDurationLimit('video', null)) === null, 'unknown duration (null) does not block');

console.log('Done.');
process.exit(process.exitCode || 0);
