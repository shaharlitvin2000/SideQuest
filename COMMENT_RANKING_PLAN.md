# Comment Ranking Algorithm — Implementation Plan

Status: **planning only, nothing implemented yet**. Written after reading the existing comment
system end-to-end (client + Cloud Functions + RTDB rules) to make sure this integrates cleanly
instead of fighting what's already there.

## 0. Critical correction to the original spec: RTDB, not Firestore

The app is built on **Firebase Realtime Database**, confirmed directly from `firebaseConfig`'s
`databaseURL` and every `db.ref(...)` call in `index.html` / `firebase/functions/index.js` — there
is no Firestore SDK anywhere in this project. The original spec asked for "Firestore schema
changes." Everything below is designed for RTDB instead, which changes *how* two parts of the spec
get implemented (not *whether* they can be):

- RTDB can only `orderByChild()` on one static, indexed field per query — there's no server-side
  compound/composite sort the way Firestore allows. This app already works around that today (see
  §1) by fetching one indexed slice and re-sorting client-side. The ranking design below extends
  that exact pattern rather than introducing a new one.
- Per-viewer personalization (the social-graph boost) can't live inside a single shared RTDB query
  at all — no RTDB query result can differ per reader. It has to be applied as a post-fetch
  re-sort using the viewer's own follow-list, same as the pin-first override.

## 1. What exists today (read directly from the code, not assumed)

- **Path**: `comments/{postId}/{commentId}` (push ID). Fields actually written:
  `uid, username, text, at (ServerValue.TIMESTAMP), parentId?, edited?, likeCount?`.
  No `pinned`, no `replyCount` in practice — the RTDB rules *declare* validators for
  `createdAt`/`replyCount` but nothing ever writes them; they're dead fields.
- **Likes**: `commentLikes/{postId}/{commentId}/{uid} = true` for dedup; `likeCount` lives on the
  comment itself, maintained via `.transaction()` in `likeComment`/`unlikeComment`
  (functions/index.js:1790-1847).
- **Fetch**: one query, `comments/{postId}` `.orderByChild('at').limitToLast(200)`
  (index.html:10327), then a full client-side re-sort in `renderCommentList` (index.html:10402) —
  top-level comments oldest-first, replies grouped by `parentId` under their parent. This is the
  exact extension point the new ranking logic plugs into.
- **Indexes**: only `comments/$postId` → `.indexOn: ["at"]` is real/used. (There's also a
  vestigial, wrong-level `comments.indexOn` in the rules file that references fields that don't
  exist at that level — harmless dead config, not touching it, flagging separately below.)
- **Users**: no "verified creator" flag exists. The only real signals are `premium` (boolean,
  server-only-writable) and `followerCount` (number, kept correct by a trigger). `verified` is
  *email*-verified, not a trust/authority signal — using it for User_Authority would be
  semantically wrong.
- **Follows**: `follows/{uid}/{targetUid} = true` (plain boolean, not an object — the *server*
  callables for follow/unfollow write richer `{username, at}` objects, but they're dead code;
  what the client actually calls writes booleans). Already hydrated into an in-memory
  `_myFollowingSet` client-side, live-synced. **No schema change needed for the social-graph
  boost** — it can reuse this directly.
- **Cloud Function conventions** (matched below): callables for user-initiated writes, RTDB
  triggers only for derived side-effects, `.transaction()` for every counter/dedup write,
  `admin.database.ServerValue.TIMESTAMP` server-side, batched `db.ref().update({...})` for
  multi-path writes, shared abuse-score gate before any write.

## 2. Schema additions

On `comments/{postId}/{commentId}`, add:

| field | type | set by |
|---|---|---|
| `baseScore` | number | server, recomputed on every scoring event |
| `qualityPenalty` | number (0.3 or 1) | server, computed once at create/edit (text-dependent, not event-dependent) |
| `replyCount` | number | server, `.transaction()`, incremented when a reply is submitted |
| `creatorLiked` | boolean | server, set true if the post owner likes this comment |
| `creatorReplied` | boolean | server, set true if the post owner replies to this comment |
| `isPinned` | boolean | server, settable only by the post owner (see open question #5) |

**Why `baseScore` excludes Time_Decay.** Time_Decay is a function of elapsed time — it changes
every second, not just on events. Storing a fully-decayed number and only refreshing it on events
(as literally specified) means it silently goes stale between events. Splitting it avoids that
entirely:

```
baseScore = (Likes*1 + Replies*2.5 + User_Authority + Creator_Interaction) * Quality_Penalty
```

`Time_Decay` is computed **fresh at read time** from `at` (which never changes), never stored.
`baseScore` is exactly what the spec's "recompute on every event" already describes — this isn't
extra work, it's the same increment, just without the part that would rot.

No changes needed on `users/{uid}` — User_Authority reads the existing `premium` and
`followerCount` fields (exact mapping is an open question, §6.2).

## 3. Score computation — incremental, event-driven

A shared internal helper (not a callable — same pattern as the existing unexported
`checkAbuseScore`/`writeNotification` helpers):

```js
async function recomputeCommentBaseScore(postId, commentId) {
  const snap = await db.ref(`comments/${postId}/${commentId}`).once('value');
  const c = snap.val();
  if (!c) return;
  const authority = await getUserAuthorityBonus(c.uid);
  const creatorBonus = (c.creatorLiked ? 300 : 0) + (c.creatorReplied ? 500 : 0);
  const base = ((c.likeCount||0)*1 + (c.replyCount||0)*2.5 + authority + creatorBonus)
               * (c.qualityPenalty != null ? c.qualityPenalty : 1);
  await db.ref(`comments/${postId}/${commentId}/baseScore`).set(base);
}
```

Called from the existing event sites, each already doing the underlying counter change:

- **`submitComment`** (new comment): compute `qualityPenalty` from the text, write it +
  `baseScore` (0 likes/replies at birth, so just `authority * qualityPenalty`) in the same
  `.update()` that already creates the comment.
- **`submitComment`** (reply case, `parentId` present): after creating the reply, `.transaction()`
  the parent's `replyCount` up by 1, then `recomputeCommentBaseScore(postId, parentId)`. If the
  replier is the post owner, also set the parent's `creatorReplied=true` first.
- **`editComment`**: text can change → recompute `qualityPenalty`, then `baseScore` (only the
  penalty term can move; likes/replies/authority are unaffected by an edit).
- **`likeComment`/`unlikeComment`**: after their existing `likeCount` transaction, if the liker is
  the post owner, set `creatorLiked=true` (like path only — see open question #4 on whether
  unliking should ever clear it). Then `recomputeCommentBaseScore`.
- **`pinComment`/`unpinComment`** (new, needed — see §6.5): just flips `isPinned`; doesn't touch
  `baseScore` at all, since pinning is a query-time override, not a scoring input.

This is genuinely incremental — every write here already reads/writes that one comment (or its
one parent), no scan, no batch recompute job, no Cloud Scheduler needed.

## 4. Fetch + sort (replaces `loadCommentsFull` / `renderCommentList`'s sort step only)

**Fetch** (RTDB side, one query, same shape as today): switch `orderByChild('at')` to
`orderByChild('baseScore')`, keep `.limitToLast(200)`. Add `.indexOn: ["at", "baseScore"]` at
`comments/$postId` in the rules (additive — `"at"` stays, nothing that reads by it breaks).
This only matters for posts with 200+ comments — it decides *which* 200 get fetched, biased
toward the highest-potential ones before decay is even applied. Under 200 comments, every comment
is fetched regardless and this has no effect.

**Sort** (client-side, in `renderCommentList`, replacing the current oldest-first comparator):

```
1. isPinned first (pinned comments always on top; among multiple pinned, sort by displayScore)
2. then: viewer follows comment.uid  (_myFollowingSet.has(c.uid) — already in memory, no fetch)
3. then: displayScore = baseScore * (1 / (hoursSince(c.at) + 2)^1.5)   // Time_Decay, computed now
```

Replies keep their existing separate ascending-by-`at` ordering under their parent — the spec's
ranking is about top-level comment ordering, not reply ordering, and re-ranking replies chronologically
under an already-ranked parent avoids relitigating a UX decision that isn't part of this ask. Flag if
you actually want replies ranked too.

This is a **drop-in replacement for one function's sort comparator** — nothing about how comments
are rendered, paginated, or the sheet UI works needs to change.

## 5. What this does *not* touch

- `commentLikes` dedup structure, `deleteComment`, the 200-comment cap, reply nesting depth (still
  single-level) — all unchanged.
- The vestigial wrong-level `comments.indexOn` in the rules file — pre-existing dead config,
  unrelated to this feature, not touching it. Worth a separate cleanup pass sometime, not now.
- Abuse-rate-limiting gap on `likeComment`/`unlikeComment` (noticed during research: unlike
  `likePost`, comment likes never charge the shared abuse-score budget today, so nothing stops
  bulk like/unlike cycling). Once comment likes directly feed a public ranking score, that gap
  becomes a real gaming vector, not just a cosmetic one — flagging it, not fixing it here unless
  you want it folded in.

## 6. Open questions before implementation starts

1. **Confirmed**: building this on RTDB, not Firestore (§0) — say if that's not actually fine for
   some reason I'm not seeing (e.g. a planned migration to Firestore already in motion).
2. **User_Authority — no concrete numbers in the spec.** Proposing: a bonus for `premium===true`
   (say +50) plus a tiered bonus from `followerCount` (say +25 at 100+ followers, +75 at 1000+) —
   but these are made-up placeholder numbers. What should they actually be, and should `premium`
   count at all (it's "paid," not "notable"), or should this be purely follower-count-based?
3. **Quality_Penalty exact rule.** Proposing: text length < 4 chars, or text matches an
   emoji-only regex, → penalty 0.3, else 1. Anything else you want caught (repeated-character
   spam, URLs, all-caps)?
4. **Creator-interaction permanence.** If the creator likes a comment then later unlikes it, does
   the +300 stay (creator engagement happened, can't un-happen) or get revoked? Proposing it stays
   permanently once triggered — confirm.
5. **Pinning doesn't exist at all today** — no field, no button, no callable. The query needs
   `isPinned` to exist, so building `pinComment`/`unpinComment` (post-owner-only) is in scope by
   necessity. Do you also want the pin/unpin *button* in the comment sheet UI as part of this
   pass, or just the backend capability for now?
6. **Existing comments have no `baseScore` yet.** They'll sort as if `baseScore=0` (bottom of the
   ranking) until their next event (a new like/reply) recomputes them. Acceptable, or do you want
   a one-time backfill script that computes `baseScore` for every existing comment at deploy time?
