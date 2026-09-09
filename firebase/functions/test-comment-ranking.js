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
function near(a, b, label, eps) {
  assert(Math.abs(a - b) < (eps || 1e-9), label + ' (got ' + a + ', expected ' + b + ')');
}

async function seed() {
  await db.ref('feed').set({
    postA: { uid: 'creator1', timestamp: Date.now(), caption: 'mission proof' }
  });
  await db.ref('users').set({
    creator1: { username: 'Creator1' },
    plain: { username: 'PlainUser' },
    someUser: { username: 'SomeUser' },
    someUser2: { username: 'SomeUser2' },
    premUser: { username: 'PremUser', premium: true },
    midFollower: { username: 'MidFollower', followerCount: 50000 },
    bigFollower: { username: 'BigFollower', followerCount: 200000 }
  });
  await db.ref('comments').remove();
  await db.ref('commentLikes').remove();
}

// admin.https.HttpsError-like context objects aren't needed since we call the xImpl functions
// directly (bypassing the onCall wrapper's context/data plumbing) -- same pattern this project
// already uses for rateVideoImpl.
async function run() {
  await seed();

  // ── Authority tiers ──────────────────────────────────────────────
  const c1 = await fns.submitCommentImpl('plain', 'postA', 'this is a normal length comment', null);
  let d1 = (await db.ref(`comments/postA/${c1.commentId}`).once('value')).val();
  near(d1.baseScore, 0, 'plain user, normal text: baseScore = 0 authority * 1 quality');

  const c2 = await fns.submitCommentImpl('premUser', 'postA', 'this is a normal length comment', null);
  let d2 = (await db.ref(`comments/postA/${c2.commentId}`).once('value')).val();
  near(d2.baseScore, 150, 'premium user: baseScore = 150');

  const c3 = await fns.submitCommentImpl('midFollower', 'postA', 'this is a normal length comment', null);
  let d3 = (await db.ref(`comments/postA/${c3.commentId}`).once('value')).val();
  near(d3.baseScore, 100, '50k followers: baseScore = 100 (10k-100k tier)');

  const c4 = await fns.submitCommentImpl('bigFollower', 'postA', 'this is a normal length comment', null);
  let d4 = (await db.ref(`comments/postA/${c4.commentId}`).once('value')).val();
  near(d4.baseScore, 250, '200k followers: baseScore = 250 (100k+ tier)');

  // premium + big-follower combo hits exactly the spec's stated cap (150+250=400)
  await db.ref('users/comboUser').set({ username: 'Combo', premium: true, followerCount: 500000 });
  const c5 = await fns.submitCommentImpl('comboUser', 'postA', 'this is a normal length comment', null);
  let d5 = (await db.ref(`comments/postA/${c5.commentId}`).once('value')).val();
  near(d5.baseScore, 400, 'premium + 100k+ followers: baseScore = 400 (capped)');

  // ── Quality penalty ──────────────────────────────────────────────
  const c6 = await fns.submitCommentImpl('plain', 'postA', 'ok', null);
  let d6 = (await db.ref(`comments/postA/${c6.commentId}`).once('value')).val();
  assert(d6.qualityPenalty === 0.3, 'short text ("ok"): qualityPenalty = 0.3');
  near(d6.baseScore, 0, 'short text, no authority: baseScore = 0 * 0.3 = 0');

  const c7 = await fns.submitCommentImpl('premUser', 'postA', '😂😂', null);
  let d7 = (await db.ref(`comments/postA/${c7.commentId}`).once('value')).val();
  assert(d7.qualityPenalty === 0.3, 'emoji-only text: qualityPenalty = 0.3');
  near(d7.baseScore, 45, 'premium + emoji-only: baseScore = 150 * 0.3 = 45');

  const c8 = await fns.submitCommentImpl('premUser', 'postA', 'lol 😂 nice', null);
  let d8 = (await db.ref(`comments/postA/${c8.commentId}`).once('value')).val();
  assert(d8.qualityPenalty === 1, 'text + emoji mixed (not emoji-only): qualityPenalty = 1');

  // ── Likes ─────────────────────────────────────────────────────────
  const cLike = await fns.submitCommentImpl('plain', 'postA', 'a comment to like', null);
  await fns.likeCommentImpl('someUser', 'postA', cLike.commentId);
  let dLike = (await db.ref(`comments/postA/${cLike.commentId}`).once('value')).val();
  assert(dLike.likeCount === 1, 'likeCommentImpl: likeCount = 1');
  near(dLike.baseScore, 1, 'one like, no authority: baseScore = 1*1 = 1');
  assert(!dLike.creatorLiked, 'non-creator like does not set creatorLiked');

  let dupErr = null;
  try { await fns.likeCommentImpl('someUser', 'postA', cLike.commentId); } catch (e) { dupErr = e; }
  assert(dupErr && dupErr.code === 'already-exists', 'liking twice -> already-exists');

  await fns.unlikeCommentImpl('someUser', 'postA', cLike.commentId);
  dLike = (await db.ref(`comments/postA/${cLike.commentId}`).once('value')).val();
  assert(dLike.likeCount === 0, 'unlikeCommentImpl: likeCount back to 0');
  near(dLike.baseScore, 0, 'unliked: baseScore back to 0');

  // Creator like -- permanent once triggered, even after the creator unlikes.
  const cCreatorLike = await fns.submitCommentImpl('plain', 'postA', 'creator will like this', null);
  await fns.likeCommentImpl('creator1', 'postA', cCreatorLike.commentId);
  let dCL = (await db.ref(`comments/postA/${cCreatorLike.commentId}`).once('value')).val();
  assert(dCL.creatorLiked === true, 'creator (post owner) liking sets creatorLiked=true');
  near(dCL.baseScore, 301, 'creator-liked: baseScore = 1 like + 300 creatorBonus = 301');

  await fns.unlikeCommentImpl('creator1', 'postA', cCreatorLike.commentId);
  dCL = (await db.ref(`comments/postA/${cCreatorLike.commentId}`).once('value')).val();
  assert(dCL.creatorLiked === true, 'creatorLiked stays true after the creator unlikes (permanent once triggered)');
  near(dCL.baseScore, 300, 'after creator unlikes: baseScore = 0 like + 300 creatorBonus = 300 (bonus persists)');

  // ── Replies ───────────────────────────────────────────────────────
  const cParent = await fns.submitCommentImpl('plain', 'postA', 'parent comment for replies', null);
  await fns.submitCommentImpl('someUser', 'postA', 'a reply', cParent.commentId);
  let dParent = (await db.ref(`comments/postA/${cParent.commentId}`).once('value')).val();
  assert(dParent.replyCount === 1, 'one reply: parent replyCount = 1');
  near(dParent.baseScore, 2.5, 'one reply, no authority: parent baseScore = 1*2.5 = 2.5');
  assert(!dParent.creatorReplied, 'reply from a non-creator does not set creatorReplied');

  await fns.submitCommentImpl('someUser2', 'postA', 'another reply', cParent.commentId);
  dParent = (await db.ref(`comments/postA/${cParent.commentId}`).once('value')).val();
  assert(dParent.replyCount === 2, 'two replies: parent replyCount = 2');

  // Creator replies -- flat +500, distinct from replyCount's own +2.5 per reply
  await fns.submitCommentImpl('creator1', 'postA', 'creator reply', cParent.commentId);
  dParent = (await db.ref(`comments/postA/${cParent.commentId}`).once('value')).val();
  assert(dParent.replyCount === 3, 'creator reply also counts toward replyCount (3)');
  assert(dParent.creatorReplied === true, 'creator (post owner) replying sets creatorReplied=true');
  near(dParent.baseScore, 507.5, 'creator replied: baseScore = 3*2.5 + 500 = 507.5');

  // ── Edit ──────────────────────────────────────────────────────────
  const cEdit = await fns.submitCommentImpl('premUser', 'postA', 'this is a normal length comment', null);
  await fns.editCommentImpl('premUser', 'postA', 'ok', cEdit.commentId);
  let dEdit = (await db.ref(`comments/postA/${cEdit.commentId}`).once('value')).val();
  assert(dEdit.qualityPenalty === 0.3, 'editing to short text drops qualityPenalty to 0.3');
  near(dEdit.baseScore, 45, 'edited to short text: baseScore = 150 * 0.3 = 45');

  await fns.editCommentImpl('premUser', 'postA', 'a normal length edited comment', cEdit.commentId);
  dEdit = (await db.ref(`comments/postA/${cEdit.commentId}`).once('value')).val();
  assert(dEdit.qualityPenalty === 1, 'editing back to normal length restores qualityPenalty to 1');
  near(dEdit.baseScore, 150, 'edited back to normal: baseScore = 150 * 1 = 150');

  let editOtherErr = null;
  try { await fns.editCommentImpl('plain', 'postA', 'hijack attempt', cEdit.commentId); } catch (e) { editOtherErr = e; }
  assert(editOtherErr && editOtherErr.code === 'permission-denied', "editing someone else's comment -> permission-denied");

  // ── Pin / unpin ───────────────────────────────────────────────────
  const cPin = await fns.submitCommentImpl('plain', 'postA', 'pin me', null);
  await fns.pinCommentImpl('creator1', 'postA', cPin.commentId, true);
  let dPin = (await db.ref(`comments/postA/${cPin.commentId}`).once('value')).val();
  assert(dPin.isPinned === true, 'post owner can pin a comment');

  let pinOtherErr = null;
  try { await fns.pinCommentImpl('plain', 'postA', cPin.commentId, true); } catch (e) { pinOtherErr = e; }
  assert(pinOtherErr && pinOtherErr.code === 'permission-denied', 'non-owner pinning -> permission-denied');

  await fns.pinCommentImpl('creator1', 'postA', cPin.commentId, false);
  dPin = (await db.ref(`comments/postA/${cPin.commentId}`).once('value')).val();
  assert(dPin.isPinned === false, 'post owner can unpin a comment');

  let pinMissingErr = null;
  try { await fns.pinCommentImpl('creator1', 'postA', 'doesNotExist', true); } catch (e) { pinMissingErr = e; }
  assert(pinMissingErr && pinMissingErr.code === 'not-found', 'pinning a nonexistent comment -> not-found');

  // ── Backfill (legacy data with no ranking fields at all) ───────────
  await db.ref('feed/postB').set({ uid: 'creator2', timestamp: Date.now(), caption: 'legacy post' });
  await db.ref('users/legacyUser').set({ username: 'Legacy', followerCount: 50000 });
  await db.ref('comments/postB').set({
    legacyTop: { uid: 'legacyUser', username: 'Legacy', text: 'a legacy top comment', at: Date.now(), likeCount: 2 },
    legacyReply: { uid: 'creator2', username: 'Creator2', text: 'legacy creator reply', at: Date.now(), parentId: 'legacyTop' }
  });
  await db.ref('commentLikes/postB/legacyTop/creator2').set(true); // legacy creator-like, derivable

  const dryResult = await fns.backfillCommentScoresImpl(true);
  assert(dryResult.dryRun === true, 'backfill dry run reports dryRun=true');
  let legacyAfterDry = (await db.ref('comments/postB/legacyTop').once('value')).val();
  assert(legacyAfterDry.baseScore === undefined, 'dry run does not actually write baseScore');

  const commitResult = await fns.backfillCommentScoresImpl(false);
  assert(commitResult.dryRun === false, 'backfill commit reports dryRun=false');
  let legacyTop = (await db.ref('comments/postB/legacyTop').once('value')).val();
  assert(legacyTop.replyCount === 1, 'backfill derived replyCount=1 from parentId links');
  assert(legacyTop.creatorReplied === true, 'backfill derived creatorReplied=true (creator2 replied)');
  assert(legacyTop.creatorLiked === true, 'backfill derived creatorLiked=true from commentLikes');
  assert(legacyTop.qualityPenalty === 1, 'backfill computed qualityPenalty from existing text');
  // 2 likes*1 + 1 reply*2.5 + 100 authority (50k followers) + 300 (creatorLiked) + 500 (creatorReplied) = 904.5
  near(legacyTop.baseScore, 904.5, 'backfill computed correct composite baseScore for legacy comment');

  console.log('\nDone.');
  process.exit(process.exitCode || 0);
}

run().catch(e => { console.error(e); process.exit(1); });
