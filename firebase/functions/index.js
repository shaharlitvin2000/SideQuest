const functions = require('firebase-functions');
const admin = require('firebase-admin');

admin.initializeApp();
const db = admin.database();
// The room callables run in europe-west1 too, next to the database (europe-west1): from us-central1 every database
// read/write inside them crossed the Atlantic (~100 ms each, 5-8 of them per chat message or memory flip), and the
// players (Israel) are nearer Europe too. us-central1 stays for app copies still calling it; the site calls europe-west1.
const ROOM_FN_REGIONS = ['us-central1', 'europe-west1'];
const roomFns = functions.region(...ROOM_FN_REGIONS);

// Best-effort delete of a Firebase-Storage-hosted file given its public download URL. Silently
// no-ops for non-Storage URLs so it's safe to call unconditionally on any post's mediaURL/thumbnailURL.
async function deleteFirebaseStorageUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const m = url.match(/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/);
  if (!m) return false;
  try {
    await admin.storage().bucket().file(decodeURIComponent(m[1])).delete();
    return true;
  } catch (e) {
    if (e.code !== 404) console.error('[Storage] delete error', url, e.message);
    return false;
  }
}

// Room mini-game drawing URLs come from client-writable RTDB (games/current/drawings/$uid/url), so the server
// only deletes one if it names a file of THIS room: roomdrawings/<uid>_<roomCode>_<ts>.png, the name
// roomDrawSubmit uploads under. uid is the drawings/ key where known; null (lastWinnerUrl) allows any uid.
function isRoomDrawingUrl(url, roomCode, uid) {
  if (typeof url !== 'string' || !isValidRoomCode(roomCode)) return false;
  const u = uid === null ? '[A-Za-z0-9_-]+' : uid;
  if (typeof u !== 'string' || (uid !== null && !/^[A-Za-z0-9_-]+$/.test(uid))) return false;
  const m = url.match(/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/);
  if (!m) return false;
  let p;
  try { p = decodeURIComponent(m[1]); } catch (e) { return false; }
  return new RegExp('^roomdrawings/' + u + '_' + roomCode + '_\\d+\\.png$').test(p);
}

// Room codes (_roomGenCode() client-side) are 5 uppercase letters/digits, but roomCode is taken
// as free-form client input and interpolated straight into `rooms/${roomCode}/...` RTDB paths
// via the Admin SDK, which bypasses security rules entirely -- a `/` (or `.`, `#`, `$`, `[`, `]`)
// in roomCode would redirect the read/write to an unintended location. Alphanumeric-only blocks
// all of those while still accepting every code the app actually generates.
function isValidRoomCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9]{1,20}$/.test(code);
}

// Same gap as isValidRoomCode above, for postId/commentId/messageId -- these are RTDB push keys
// (alphabet -0-9A-Za-z_) but were trusted as free-form client input and interpolated straight into
// Admin-SDK paths like `feed/${postId}` or `comments/${postId}/${commentId}`, which bypass
// security rules entirely. A '/' (or '.', '#', '$', '[', ']') in that string redirects the write
// to an unintended path -- e.g. postId = "<real-id>/mediaURL" makes `feed/${postId}` resolve to
// `feed/<real-id>/mediaURL`, letting a like/save/rate transaction overwrite that real post's field
// directly, for a post the caller doesn't own. Real push keys are always this shape.
function isValidDbKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(key);
}

// Text placed on a video in the video-text editor (index.html's openVideoTextEditor). Stored as
// plain data and rendered live wherever the video plays -- never baked into the video itself -- so
// this is the only server-side validation the content ever gets. Caps: 5 overlays, 60 chars each,
// x/y/size clamped to the same ranges the editor itself already enforces client-side.
const VTE_FONTS = ['assistant', 'heebo', 'suez', 'secular'];
const VTE_BGS = ['none', 'solid', 'outline'];
const VTE_ALIGNS = ['left', 'center', 'right'];
function sanitizeTextOverlays(arr) {
  if (!Array.isArray(arr)) return null;
  const out = arr.slice(0, 5).map(o => {
    if (!o || typeof o !== 'object') return null;
    // Strip control chars except newline, then cap at 6 lines (the editor wraps long single
    // lines on its own -- this only guards against someone pasting a huge stack of blank lines).
    const rawContent = String(o.content || '').replace(/[\x00-\x09\x0B\x0C\x0E-\x1F]/g, '');
    const content = rawContent.split('\n').slice(0, 6).join('\n').trim().slice(0, 140);
    if (!content) return null;
    const x = Number(o.x), y = Number(o.y), size = Number(o.size), rot = Number(o.rot || 0);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(size) || !Number.isFinite(rot)) return null;
    const color = /^#[0-9a-fA-F]{6}$/.test(o.color) ? o.color : '#ffffff';
    let normRot = ((rot % 360) + 360) % 360; // wrap to [0, 360)
    if (normRot > 180) normRot -= 360; // then to (-180, 180] to match the client's own range
    return {
      content,
      x: Math.max(0, Math.min(100, x)),
      y: Math.max(0, Math.min(100, y)),
      size: Math.max(4, Math.min(40, size)),
      rot: normRot,
      color,
      font: VTE_FONTS.includes(o.font) ? o.font : 'assistant',
      bg: VTE_BGS.includes(o.bg) ? o.bg : 'none',
      align: VTE_ALIGNS.includes(o.align) ? o.align : 'center'
    };
  }).filter(Boolean);
  return out.length ? out : null;
}

// Guest browsing signs guests in via Anonymous Auth so `context.auth`/`auth != null` DB rules
// keep working unmodified -- but that also means a guest's context.auth.uid is real and passes
// every plain "!uid" check below. Interactive actions (like, follow, rate, comment, post, room
// actions, watch ads) are meant to prompt sign-up instead, and the client already does that --
// this is the server-side half, since a client-side redirect alone isn't real enforcement.
function isAnonymousCaller(context) {
  return context.auth?.token?.firebase?.sign_in_provider === 'anonymous';
}

// ══════════════════════════════════════════════════════════════════
// RATE LIMITING & ABUSE DETECTION
// ══════════════════════════════════════════════════════════════════

const BLOCKED_USERNAMES = new Set([
  'admin', 'moderator', 'support', 'flash', 'arena', 'system',
  'bot', 'test', 'root', 'admin123', 'null', 'undefined',
  'delete', 'drop', 'hack', 'exploit', 'cheat', 'spam'
]);

const ABUSE_THRESHOLDS = {
  likesPerMinute: 15,
  commentsPerMinute: 10,
  accountsPerIP: 5,
  missionsPerMinute: 3,
  followsPerMinute: 20
};

// Shared across every Cloud Function instance via RTDB (a server-only path -- the root rule
// defaults to no client read/write, and nothing grants one for `rateLimits/`) instead of the
// in-process Maps this used to be. Cloud Functions autoscale horizontally; instances don't share
// memory, so per-uid/IP thresholds were bypassable simply by request volume/timing landing on
// different instances. RTDB is already this project's datastore, so this needed no new service.
// addAbuseScore uses .transaction() specifically to avoid a lost-update race between two
// concurrent invocations for the same uid landing on different instances -- the exact scenario
// this item exists to close -- same reasoning as the atomic view/watch-time counters elsewhere.

// RTDB keys can't contain '.', '#', '$', '[', ']', or '/' -- IPv4 addresses are full of dots.
function sanitizeIPKey(ip) {
  return String(ip || 'unknown').replace(/[.#$\[\]/]/g, '_');
}

// Track IP-based signup attempts
async function trackIPSignup(ip) {
  const ref = db.ref(`rateLimits/ipSignups/${sanitizeIPKey(ip)}`);
  const result = await ref.transaction(cur => {
    if (!cur || Date.now() - cur.timestamp > 3600000) {
      return { count: 1, timestamp: Date.now() };
    }
    return { count: cur.count + 1, timestamp: cur.timestamp };
  });
  return result.committed ? result.snapshot.val().count : 1;
}

async function addAbuseScore(uid, points, reason) {
  const ref = db.ref(`rateLimits/abuseScores/${uid}`);
  const result = await ref.transaction(cur => {
    if (!cur || Date.now() - cur.timestamp > 3600000) {
      return { score: points, timestamp: Date.now(), reasons: [reason] };
    }
    // Cap stored reasons at 20 -- only ever used for a diagnostic log line, an unbounded array
    // for a runaway/bot account would just be wasted storage.
    const reasons = (cur.reasons || []).slice(-19);
    reasons.push(reason);
    return { score: cur.score + points, timestamp: cur.timestamp, reasons };
  });
  return result.committed ? result.snapshot.val().score : points;
}

// recordView gets its own dedicated limiter instead of sharing the abuseScores budget above:
// that budget is spent by likes/comments/follows too, and a user rapidly skimming/skipping videos
// (a normal, common scrolling pattern) would burn through it and get incorrectly throttled out of
// unrelated actions like liking or commenting. 120 views/minute is far above any real swipe rate
// (2/sec sustained for a full minute) but still catches a script hammering the endpoint directly.
async function checkViewRateLimit(uid) {
  const ref = db.ref(`rateLimits/viewCounts/${uid}`);
  const result = await ref.transaction(cur => {
    if (!cur || Date.now() - cur.windowStart > 60000) {
      return { count: 1, windowStart: Date.now() };
    }
    return { count: cur.count + 1, windowStart: cur.windowStart };
  });
  return result.committed && result.snapshot.val().count > 120;
}

// Returns { blocked, score, reasons } instead of a bare boolean so the two call sites that log
// the score/reasons on block don't need a second read to get data this call already fetched.
async function checkAbuseScore(uid) {
  const ref = db.ref(`rateLimits/abuseScores/${uid}`);
  const snap = await ref.once('value');
  const abuse = snap.val();
  if (!abuse) return { blocked: false };

  if (Date.now() - abuse.timestamp > 3600000) {
    ref.remove().catch(() => {});
    return { blocked: false };
  }

  // shared hourly budget; raised from 50 so engaged users who like/comment a lot aren't falsely
  // blocked (bots doing hundreds still trip it)
  return { blocked: abuse.score > 100, score: abuse.score, reasons: abuse.reasons };
}

async function checkActionRateLimit(uid, action, maxPerMinute) {
  const ref = db.ref(`rateLimits/actions/${uid}/${action}`);
  const result = await ref.transaction(cur => {
    if (!cur || Date.now() - cur.windowStart > 60000) {
      return { count: 1, windowStart: Date.now() };
    }
    return { count: cur.count + 1, windowStart: cur.windowStart };
  });
  return result.committed && result.snapshot.val().count > maxPerMinute;
}

async function isUserBlocked(uid) {
  const snap = await db.ref(`users/${uid}`).once('value');
  const u = snap.val();
  if (!u || u.blocked !== true) return false;
  if (u.blockedUntil && u.blockedUntil > 0 && Date.now() > u.blockedUntil) {
    await db.ref(`users/${uid}`).update({ blocked: null, blockedUntil: null });
    return false;
  }
  return true;
}

// ══════════════════════════════════════════════════════════════════
// MISSIONS & CONTENT MODERATION SETUP
// ══════════════════════════════════════════════════════════════════

const MISSIONS = [
  { pts: 150, title: 'Ask a stranger one question', category: 'social' },
  { pts: 250, title: 'Stand completely still for 60 seconds', category: 'dare' },
  { pts: 400, title: 'Find a place you\'ve never been to', category: 'explore' }
];

// ══════════ CONTENT MODERATION ══════════
// Keyword blocklist + light, conservative normalization. Goal: catch only CLEAR offensive content
// (explicit threats, blunt slurs, explicit sexual/violent terms) while never blocking innocent words.
// Matching is anchored to word boundaries (with Hebrew/Arabic affixes) so a keyword sitting inside a
// longer innocent word does not trigger (e.g. Arabic "قتل" inside another word, English "meth" in
// "something"). Borderline cases are intentionally let through — the manual report flow covers them.
// ⚠️ KEEP THIS WHOLE MODERATION BLOCK IDENTICAL in index.html and firebase/functions/index.js —
//    there is no shared module between the single-file client and the Cloud Functions. Edit both.
// TODO(ai-moderation): for the uncertain middle band (looks suspicious but no keyword hit), add an
//    AI moderation pass (Perspective API / OpenAI Moderation) called ONLY on that ambiguous slice so
//    cost stays near-zero. This free keyword gate stays as the fast first layer.
const HARMFUL_KEYWORDS = {
  hateful: [
    'nazi','nazism','swastika','heil','hitler','fuhrer','auschwitz','whitepride','whitesupremacy','goebbels','himmler',
    'נאצי','נאציזם','היטלר','גזען','גזענות',
    'מוות לערבים','מוות ליהודים',
    'نازي','هتلر','عنصري','عنصرية','ابادة',
    'الموت للعرب','الموت لليهود'
  ],
  danger: [
    'murder','massacre','beheading','torture','bloodbath','manslaughter',
    'רצח','לרצוח','רוצח','לשחוט','שחיטה','דקירה','פיגוע','מחבל','לחסל',
    'قتل','اقتل','ذبح','تفجير','مفجر','طعن','ارهاب','ارهابي'
  ],
  dangerousActs: [
    'trainsurfing','subwaysurf','carsurf','cliffjump','balconyjump','chokinggame','blackoutchallenge','firechallenge','tidepod','drinkbleach','skullbreaker','benadrylchallenge',
    'אתגר חנק','מסילת רכבת','לשתות אקונומיקה',
    'تحدي الاختناق'
  ],
  sexual: [
    'porn','porno','nude','nudity','nsfw','onlyfans','rape','molestation','childporn','pedophile','pedophilia',
    'פורנו','עירום','אונס','לאנוס','זונה','שרמוטה','זיון','לזיין','זנות','פדופיל','פדופיליה',
    'اباحي','بورنو','اغتصاب','اغتصب','مغتصب','عاهرة','شرموطة','قحبة','دعارة','تحرش','بيدوفيل'
  ],
  selfharm: [
    'selfharm','suicide','selfinjury',
    'התאבדות','להתאבד','אובדנות','אובדני',
    'انتحار','ينتحر'
  ],
  drugs: [
    'cocaine','heroin','methamphetamine','fentanyl',
    'קוקאין','הרואין',
    'كوكايين','هيروين'
  ],
  harassment: [
    'killyourself','kys',
    'תמות','שתמות','לך תמות','אני אהרוג אותך',
    'ساقتلك','سادمرك'
  ]
};
// Long, unambiguous terms no innocent word contains — safe to match even in the fully "squeezed"
// text (all separators removed), which is what defeats spaced-out evasion like  n a z i .
const EVASION_PRONE = [
  'nazi','hitler','auschwitz','whitesupremacy','whitepride','blackoutchallenge','benadrylchallenge','skullbreaker','molestation','onlyfans','childporn','pedophile','pedophilia','fentanyl','methamphetamine','crystalmeth','killyourself',
  'נאצי','היטלר','התאבדות','פדופיליה','פדופיל','גזענות',
  'نازي','هتلر','اغتصاب','انتحار','عنصرية','ارهابي','بيدوفيل'
];
// Innocent tokens to never flag (safety net; token matching already clears these). Extend if needed.
// 'x' and 'k' explicitly included: found live that the (now-removed) bare 'xxx'/'kkk' keywords
// collapsed to single characters under the repeat-squeeze normalization below (meant to defeat
// evasion like "nooooo"/"hittttler"), so a caption that was just "x" -- or "k thanks", "miss you x",
// "Netflix x Marvel" -- was flagging as sexual/hateful content. Keeping both here as a safety net
// even after removing those two keywords, in case anything else ever collapses the same way.
const MOD_ALLOWLIST = new Set(['grape','therapist','methodology','skill','skilled','assassinate','shiitake','scunthorpe','x','k']);
const _MOD_SEP = /[^a-z\p{Script=Hebrew}\p{Script=Arabic}]+/gu;
const _MOD_STRIP = /[^a-z\p{Script=Hebrew}\p{Script=Arabic}]/gu;
// Light normalization: lowercase, drop hidden/bidi chars, strip diacritics (Latin+Hebrew+Arabic),
// unify Arabic letter shapes and Hebrew final letters, undo digit-leetspeak, collapse 3+ repeats.
function _modNorm(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .replace(/\p{Cf}/gu, '')
    .normalize('NFKD')
    .replace(/[\p{M}ـ]/gu, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/ך/g, 'כ').replace(/ם/g, 'מ').replace(/ן/g, 'נ').replace(/ף/g, 'פ').replace(/ץ/g, 'צ')
    .replace(/[0-9]/g, m => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' }[m] || m))
    .replace(/(.)\1{2,}/g, '$1');
}
// keyword normalized to letters only (single word) or letters+single spaces (phrase)
function _modKw(kw) { return _modNorm(kw).replace(_MOD_SEP, ' ').trim(); }
// Does one token equal the keyword once known Hebrew/Arabic/English affixes are allowed?
function _modAffixHit(token, kw) {
  if (token.indexOf(kw) < 0) return false;
  let pfx, sfx;
  if (/\p{Script=Hebrew}/u.test(kw)) {
    pfx = ['', 'ו', 'ה', 'ב', 'כ', 'ל', 'מ', 'ש', 'וה', 'שה', 'לה', 'מה', 'וב', 'ול', 'כש', 'לכ'];
    sfx = ['', 'ים', 'ות', 'ה', 'י', 'נו', 'תי', 'תם', 'כם', 'יה', 'ם', 'נ'];
  } else if (/\p{Script=Arabic}/u.test(kw)) {
    pfx = ['', 'ال', 'لل', 'بال', 'كال', 'وال', 'فال', 'و', 'ف', 'ب', 'ك', 'ل', 'س'];
    sfx = ['', 'ون', 'ين', 'ه', 'ها', 'هم', 'هن', 'وا', 'ي', 'نا', 'كم', 'ات', 'هما'];
  } else {
    pfx = [''];
    sfx = ['', 's', 'es', 'ed', 'ing', 'er', 'ers'];
  }
  for (let i = 0; i < pfx.length; i++) for (let j = 0; j < sfx.length; j++) {
    if (token === pfx[i] + kw + sfx[j]) return true;
  }
  return false;
}
function hasHarmfulContent(text) {
  const base = _modNorm(text);
  if (!base) return false;
  const squeezed = base.replace(_MOD_STRIP, '');
  if (!squeezed) return false;
  const spaced = ' ' + base.replace(_MOD_SEP, ' ').trim() + ' ';
  const tokens = spaced.split(' ');
  for (const category in HARMFUL_KEYWORDS) {
    for (const raw of HARMFUL_KEYWORDS[category]) {
      const kw = _modKw(raw);
      if (!kw) continue;
      if (kw.indexOf(' ') >= 0) {
        if (spaced.indexOf(kw) >= 0) return true;
      } else {
        for (let t = 0; t < tokens.length; t++) {
          const tok = tokens[t];
          if (tok && !MOD_ALLOWLIST.has(tok) && _modAffixHit(tok, kw)) return true;
        }
      }
    }
  }
  for (let e = 0; e < EVASION_PRONE.length; e++) {
    const ek = _modKw(EVASION_PRONE[e]).replace(/ /g, '');
    if (ek && squeezed.indexOf(ek) >= 0) return true;
  }
  return false;
}
// ══════════ PROFANITY (mission-title specific) ══════════
// Distinct from HARMFUL_KEYWORDS above: general vulgar/curse words aren't necessarily hateful,
// dangerous, or sexual-content in the sense those categories mean, but a mission title is a public,
// prominent, always-visible field (unlike e.g. a comment) that שחר wants hard-blocked from profanity
// specifically -- e.g. "זין". Reuses the exact same normalize/tokenize/affix-match machinery as
// hasHarmfulContent above. Deliberately excludes common Hebrew words that are ALSO ordinary vocabulary
// (כוס="cup", זבל="garbage", כלבה="female dog", דפוק="broken") -- as bare keywords those would
// false-positive block plausible dare-mission phrasing ("drink a cup of water", "the wifi is broken");
// the compound-phrase form below still catches the actual curse use of one of them without that risk.
// ⚠️ KEEP THIS BLOCK IDENTICAL in index.html and firebase/functions/index.js -- same reason as above.
const PROFANITY_KEYWORDS = [
  'fuck','fucking','fucker','motherfucker','shit','bullshit','asshole','dick','dickhead','pussy','cunt','douchebag','twat','wanker','bastard','slut','whore',
  'זין','חרא','מניאק',
  'كس','زب'
];
const PROFANITY_PHRASES = ['כוס אמק','كس امك'];
function hasProfanity(text) {
  const base = _modNorm(text);
  if (!base) return false;
  const spaced = ' ' + base.replace(_MOD_SEP, ' ').trim() + ' ';
  const tokens = spaced.split(' ');
  for (const raw of PROFANITY_KEYWORDS) {
    const kw = _modKw(raw);
    if (!kw) continue;
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok && !MOD_ALLOWLIST.has(tok) && _modAffixHit(tok, kw)) return true;
    }
  }
  for (const raw of PROFANITY_PHRASES) {
    const kw = _modKw(raw);
    if (kw && spaced.indexOf(kw) >= 0) return true;
  }
  return false;
}

// ══════════ MEDIA SAFETY (pixel-content moderation) ══════════
// hasHarmfulContent above only ever sees TEXT (caption/username/mission) -- explicit nudity in a
// caption-free upload sailed straight through it, since nothing was actually looking at the pixels.
// This is that check: Google Cloud Vision SafeSearch on the uploaded image itself, or on 5 frames
// sampled at 0/25/50/75/100% of an uploaded video's duration (Vision only analyzes still images, so
// a video needs frames pulled from it first). Hard-blocks the upload on a positive detection, per
// שחר's explicit requirement -- this is not a post-hoc/report-driven check like the rest of
// moderation; nothing gets created if this flags it.
//
// Fails OPEN on genuine infrastructure trouble (Vision API error, network blip) --
// only fails CLOSED on an actual positive detection. A feature that takes the entire upload
// pipeline down the moment Vision hiccups would be a worse outcome than occasionally missing
// Helper: Check email verification for user actions
function validateEmailVerified(context) {
  if (!context.auth || !context.auth.token || !context.auth.token.email_verified) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Please verify your email first (check your inbox)'
    );
  }
}

function getIsraelDate() {
  // Intl with the IANA zone is DST-exact (Node 20 ships full ICU) — no manual offset math.
  // en-CA formats as YYYY-MM-DD, matching the client's ilDayStr().
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}





// ══════════════════════════════════════════════════════════════════
// MISSION COMPLETION - ATOMIC, IDEMPOTENT, SERVER-SIDE VERIFICATION
// ══════════════════════════════════════════════════════════════════

exports.completeMission = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const missionId = data.missionId;
  const missionTitle = data.missionTitle || '';

  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  if (missionId < 0 || missionId >= MISSIONS.length) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid mission ID');
  }

  // Note: missionTitle may be translated, so we don't validate it strictly
  // The missionId is the authoritative source of which mission this is

  // ===== SECURITY CHECKS =====
  // Email verification is NOT required: the client never enforced it, so gating
  // here would lock out existing unverified users. Anti-abuse still applies below
  // (abuse scoring, blocked check, atomic daily-limit) which is the real protection.

  const abuseCheck1 = await checkAbuseScore(uid);
  if (abuseCheck1.blocked) {
    console.log(`[Abuse] User ${uid} blocked - score: ${abuseCheck1.score}, reasons:`, abuseCheck1.reasons);
    throw new functions.https.HttpsError(
      'permission-denied',
      'Suspicious activity detected. Please try again later.'
    );
  }

  const userSnap = await db.ref(`users/${uid}`).once('value');
  const userData = userSnap.val();

  if (!userData) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  if (await isUserBlocked(uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Account blocked');
  }

  const today = getIsraelDate();
  const completedKey = `completedMissionsToday/${missionId}`;

  // ATOMIC TRANSACTION
  // Note: RTDB transactions may first run with null even when data exists —
  // we must return the value unchanged (not throw) so Firebase retries with real data.
  let txnAbortReason = null;
  const result = await db.ref(`users/${uid}`).transaction(existing => {
    if (existing === null) {
      return existing;
    }

    txnAbortReason = null;

    // A new day resets the daily missions FIRST (everything else persists),
    // otherwise yesterday's completions would block today's missions
    if (existing.missionsDate !== today) {
      existing.missionsDate = today;
      existing.completedMissionsToday = {};
      existing.adsWatched = 0;
    }

    if (existing.completedMissionsToday && existing.completedMissionsToday[missionId]) {
      txnAbortReason = 'ALREADY_COMPLETED';
      return; // abort transaction
    }

    const completedCount = existing.completedMissionsToday ?
        Object.keys(existing.completedMissionsToday).length : 0;
    if (completedCount >= 3) {
      txnAbortReason = 'DAILY_LIMIT_REACHED';
      return; // abort transaction
    }

    const earned = MISSIONS[missionId].pts;
    existing.pts = (existing.pts || 0) + earned;
    existing.seasonPts = (existing.seasonPts || 0) + earned;  // monthly season score (reset by rolloverSeason)
    existing.totalMissionsDone = (existing.totalMissionsDone || 0) + 1;

    if (!existing.completedMissionsToday) {
      existing.completedMissionsToday = {};
    }
    existing.completedMissionsToday[missionId] = Date.now();
    existing.updatedAt = Date.now();

    return existing;
  });

  if (!result.committed) {
    if (txnAbortReason === 'ALREADY_COMPLETED') {
      throw new functions.https.HttpsError('already-exists', 'Mission already completed today');
    }
    if (txnAbortReason === 'DAILY_LIMIT_REACHED') {
      throw new functions.https.HttpsError('resource-exhausted', 'Daily mission limit (3) reached');
    }
    throw new functions.https.HttpsError('internal', 'Transaction failed');
  }

  if (!result.snapshot.exists()) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const newUserData = result.snapshot.val();

  // Abuse tracking - check again after transaction to prevent race conditions
  await addAbuseScore(uid, 5, 'mission_completion');
  const abuseCheck2 = await checkAbuseScore(uid);
  if (abuseCheck2.blocked) {
    console.log(`[Abuse] User ${uid} flagged after mission - score: ${abuseCheck2.score}`);
    // Note: Mission is already completed, but user is now on abuse watch list
  }

  // Update public leaderboard entry (only non-sensitive fields)
  await db.ref(`leaderboard/${uid}`).update({
    username: newUserData.username || 'Player',
    pts: newUserData.pts || 0,
    missions: newUserData.totalMissionsDone || 0,
    streak: newUserData.streak || 0,
    seasonPts: newUserData.seasonPts || 0
  });

  // Create post in feed
  const postRef = db.ref('feed').push();
  const post = {
    uid: uid,
    username: newUserData.username || 'Player',
    missionTitle: missionTitle,
    missionId: missionId,
    pts: MISSIONS[missionId].pts,
    timestamp: admin.database.ServerValue.TIMESTAMP,
    status: 'verified',
    views: 0,
    likes: 0,
    mediaURL: null,
    mediaType: null
  };

  // Verify content
  const checkText = missionTitle + (newUserData.username || '');
  if (hasHarmfulContent(checkText)) {
    post.status = 'rejected';
    post.rejectionReason = 'Harmful content detected';

    await db.ref(`users/${uid}/badUploads`).transaction(cur => (cur || 0) + 1);

    const badSnap = await db.ref(`users/${uid}/badUploads`).once('value');
    const badCount = badSnap.val() || 0;
    if (badCount >= 2) {
      await db.ref(`users/${uid}/blocked`).set(true);
    }
  }

  await postRef.set(post);

  // Notify followers that this user completed a mission (verified posts only, capped to avoid spam)
  if (post.status === 'verified') {
    try {
      const followersSnap = await db.ref(`followers/${uid}`).limitToFirst(30).once('value');
      const sends = [];
      followersSnap.forEach(c => {
        sends.push(sendPushNotification(
          c.key,
          '🎯 ' + (newUserData.username || 'A friend') + ' completed a mission',
          missionTitle,
          { type: 'friend_mission', byUid: uid, postId: postRef.key }
        ).catch(() => {}));
      });
      await Promise.all(sends);
    } catch (e) { console.error('[Friend Mission Notify]', e); }
  }

  return {
    success: true,
    earned: MISSIONS[missionId].pts,
    newPoints: newUserData.pts,
    totalMissionsDone: newUserData.totalMissionsDone,
    postId: postRef.key
  };
});

// ══════════════════════════════════════════════════════════════════
// FOLLOW USER - ATOMIC DUAL-WRITE WITH ABUSE TRACKING
// ══════════════════════════════════════════════════════════════════

exports.followUser = functions.https.onCall(async (data, context) => {
  validateEmailVerified(context);

  const uid = context.auth?.uid;
  const targetUid = data.targetUid;
  const targetUsername = data.targetUsername || 'Player';

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(targetUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid target user');
  }

  if (uid === targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'Cannot follow yourself');
  }

  // Check abuse
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many follows. Please wait a moment.'
    );
  }

  const [targetSnap, blockedByTargetSnap, blockedByMeSnap] = await Promise.all([
    db.ref(`users/${targetUid}`).once('value'),
    db.ref(`userBlocked/${targetUid}/${uid}`).once('value'),
    db.ref(`userBlocked/${uid}/${targetUid}`).once('value')
  ]);
  if (!targetSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }
  if (blockedByTargetSnap.exists() || blockedByMeSnap.exists()) {
    throw new functions.https.HttpsError('permission-denied', 'Cannot follow this user');
  }

  const userSnap = await db.ref(`users/${uid}`).once('value');
  const userName = userSnap.val()?.username || 'Player';

  const timestamp = admin.database.ServerValue.TIMESTAMP;

  // Track abuse
  await addAbuseScore(uid, 1, 'follow');

  // Atomic dual-write
  await db.ref().update({
    [`follows/${uid}/${targetUid}`]: { username: targetUsername, at: timestamp },
    [`followers/${targetUid}/${uid}`]: { username: userName, at: timestamp }
  });

  // In-app inbox entry only — the push itself is sent by notifyNewFollower, which triggers off
  // the followers/{targetUid}/{uid} write just above. Sending it here too used to mean every
  // follow pushed the target twice with different wording for the same event.
  await writeNotification(targetUid, 'follow', uid, userName);

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// UNFOLLOW USER - ATOMIC DUAL-DELETE
// ══════════════════════════════════════════════════════════════════

exports.unfollowUser = functions.https.onCall(async (data, context) => {
  validateEmailVerified(context);

  const uid = context.auth?.uid;
  const targetUid = data.targetUid;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(targetUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid target user');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many requests. Please wait a moment.'
    );
  }
  await addAbuseScore(uid, 1, 'unfollow');

  await db.ref().update({
    [`follows/${uid}/${targetUid}`]: null,
    [`followers/${targetUid}/${uid}`]: null
  });

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// REPORT USER - WITH SAFETY CHECKS
// ══════════════════════════════════════════════════════════════════

// Guests (anonymous accounts) can report -- required for UGC moderation in a guest-only app. Anonymous sign-in is free and
// unlimited, so an anonymous report is stored for manual review only: it never counts toward the automatic post auto-hide
// or the strike / auto-block escalation below (otherwise anyone could mint accounts and get a real user banned).
// Per-uid caps: REPORT_DAILY_CAP reports per UTC day, one report per target per day (plus the older 5-per-hour check).
const REPORT_DAILY_CAP = 20;
exports.reportUser = functions.https.onCall(async (data, context) => {
  data = data || {};
  const uid = context.auth?.uid;
  const reportedUid = data.reportedUid;
  const reason = data.reason;  // 'harassment', 'spam', 'abuse', 'inappropriate'
  const details = (typeof data.details === 'string' ? data.details : '').trim().substring(0, 500);
  const postId = data.postId ? String(data.postId).slice(0, 60) : null;
  const roomCode = (typeof data.roomCode === 'string' && isValidRoomCode(data.roomCode)) ? data.roomCode : null;
  const anon = isAnonymousCaller(context);

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(reportedUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid user');
  }
  if (postId !== null && !isValidDbKey(postId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid post');
  }

  if (uid === reportedUid) {
    throw new functions.https.HttpsError('invalid-argument', 'Cannot report yourself');
  }

  const validReasons = ['harassment', 'spam', 'abuse', 'inappropriate', 'hate_speech', 'scam', 'nudity', 'violence'];
  if (!validReasons.includes(reason)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid reason');
  }

  // Validate details field (plain text only, no HTML/scripts)
  if (details && (details.includes('<') || details.includes('>') || details.includes('javascript:'))) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Report details cannot contain HTML or scripts'
    );
  }

  // Check if already reported recently
  const recentReports = await db.ref('reports')
    .orderByChild('byUid')
    .equalTo(uid)
    .once('value');

  const reportsArray = [];
  recentReports.forEach(child => {
    const report = child.val();
    if (Date.now() - report.createdAt < 3600000) {  // 1 hour
      reportsArray.push(report);
    }
  });

  if (reportsArray.length >= 5) {
    throw new functions.https.HttpsError(
      'resource-exhausted',
      'Too many reports. Please wait before reporting again.'
    );
  }

  // Daily per-uid cap + one report per target per day. Stored under rateLimits/ (server-only); the record resets each
  // UTC day, so it never holds more than REPORT_DAILY_CAP targets.
  const day = new Date().toISOString().slice(0, 10);
  let dupTarget = false;
  const quota = await db.ref(`rateLimits/reports/${uid}`).transaction(cur => {
    const c = (cur && cur.day === day) ? cur : { day, count: 0, targets: {} };
    const targets = c.targets || {};
    if (targets[reportedUid]) { dupTarget = true; return; }   // abort: already reported this target today
    dupTarget = false;
    if ((c.count || 0) >= REPORT_DAILY_CAP) return;           // abort: daily cap reached
    targets[reportedUid] = true;
    return { day, count: (c.count || 0) + 1, targets };
  });
  if (!quota.committed) {
    if (dupTarget) return { success: true, duplicate: true };
    throw new functions.https.HttpsError('resource-exhausted', 'Too many reports today. Please try again tomorrow.');
  }

  // Create report
  const reportRef = db.ref('reports').push();
  const reportData = {
    byUid: uid,
    reportedUid: reportedUid,
    reason: reason,
    details: details,
    createdAt: admin.database.ServerValue.TIMESTAMP,
    status: 'pending'
  };
  if (postId) reportData.postId = postId;
  if (roomCode) reportData.roomCode = roomCode;
  if (anon) reportData.byAnon = true;
  await reportRef.set(reportData);

  if (anon) {
    console.log(`[Report] guest ${uid} reported ${reportedUid} for ${reason}${roomCode ? ' (room: ' + roomCode + ')' : ''} -- manual review only`);
    return { success: true, reportId: reportRef.key };
  }

  // Auto-hide post after 3 unique reports
  if (postId) {
    const postReports = await db.ref('reports').orderByChild('postId').equalTo(postId).once('value');
    const uniqueReporters = new Set();
    postReports.forEach(c => { if (!c.val().byAnon) uniqueReporters.add(c.val().byUid); });
    if (uniqueReporters.size >= 3) {
      await db.ref(`feed/${postId}/moderationFlaggedAt`).set(admin.database.ServerValue.TIMESTAMP);
    }
  }

  // Escalation: count total reports against user in last 30 days
  const userReports = await db.ref('reports').orderByChild('reportedUid').equalTo(reportedUid).once('value');
  let recentCount = 0;
  const thirtyDaysAgo = Date.now() - 30 * 86400000;
  userReports.forEach(c => { if (!c.val().byAnon && (c.val().createdAt || 0) > thirtyDaysAgo) recentCount++; });

  const userSnap = await db.ref(`users/${reportedUid}`).once('value');
  const userData = userSnap.val() || {};
  const strikes = userData.moderationStrikes || 0;

  if (recentCount >= 10 && strikes < 1) {
    await db.ref(`users/${reportedUid}`).update({ moderationStrikes: 1, moderationWarningAt: admin.database.ServerValue.TIMESTAMP });
    await writeNotification(reportedUid, 'moderation_warning', null, null, {});
  } else if (recentCount >= 20 && strikes < 2) {
    await db.ref(`users/${reportedUid}`).update({ moderationStrikes: 2, blocked: true, blockedUntil: Date.now() + 7 * 86400000 });
  } else if (recentCount >= 30 && strikes < 3) {
    await db.ref(`users/${reportedUid}`).update({ moderationStrikes: 3, blocked: true, blockedUntil: 0 });
  }

  console.log(`[Report] ${uid} reported ${reportedUid} for ${reason}${postId ? ' (post: ' + postId + ')' : ''}`);
  return { success: true, reportId: reportRef.key };
});

// ══════════════════════════════════════════════════════════════════
// BLOCK USER
// ══════════════════════════════════════════════════════════════════

const BLOCK_LIST_CAP = 500;
exports.blockUser = functions.https.onCall(async (data, context) => {
  data = data || {};
  const uid = context.auth?.uid;
  const blockedUid = data.blockedUid;
  const blockedUsername = (data.blockedUsername && typeof data.blockedUsername === 'string') ? data.blockedUsername.slice(0, 30) : 'Player';

  // Guests may block (UGC requirement). The list is the caller's own; it is capped at BLOCK_LIST_CAP entries.
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(blockedUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid user');
  }

  if (uid === blockedUid) {
    throw new functions.https.HttpsError('invalid-argument', 'Cannot block yourself');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many requests. Please wait a moment.'
    );
  }
  if (await checkActionRateLimit(uid, 'block', 20)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  }
  await addAbuseScore(uid, 1, 'block');

  const listSnap = await db.ref(`userBlocked/${uid}`).once('value');
  if (!listSnap.child(blockedUid).exists() && listSnap.numChildren() >= BLOCK_LIST_CAP) {
    throw new functions.https.HttpsError('resource-exhausted', 'Block list is full. Unblock someone first.');
  }

  // Add to blocked list (name kept alongside timestamp so the client's blocked-list UI can show
  // who this is without a separate lookup)
  await db.ref(`userBlocked/${uid}/${blockedUid}`).set({
    name: blockedUsername,
    timestamp: admin.database.ServerValue.TIMESTAMP
  });

  // Also unfollow if following
  await db.ref(`follows/${uid}/${blockedUid}`).remove();
  await db.ref(`followers/${blockedUid}/${uid}`).remove();

  console.log(`[Block] ${uid} blocked ${blockedUid}`);
  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// UNBLOCK USER
// ══════════════════════════════════════════════════════════════════

exports.unblockUser = functions.https.onCall(async (data, context) => {
  data = data || {};
  const uid = context.auth?.uid;
  const blockedUid = data.blockedUid;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(blockedUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid user');
  }

  await db.ref(`userBlocked/${uid}/${blockedUid}`).remove();
  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// MUTE USER - Hide their posts from feed
// ══════════════════════════════════════════════════════════════════

exports.muteUser = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const mutedUid = data.mutedUid;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(mutedUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid user');
  }

  if (uid === mutedUid) {
    throw new functions.https.HttpsError('invalid-argument', 'Cannot mute yourself');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many requests. Please wait a moment.'
    );
  }
  await addAbuseScore(uid, 1, 'mute');

  await db.ref(`userMuted/${uid}/${mutedUid}`).set({
    timestamp: admin.database.ServerValue.TIMESTAMP
  });

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// UNMUTE USER
// ══════════════════════════════════════════════════════════════════

exports.unmuteUser = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const mutedUid = data.mutedUid;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(mutedUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid user');
  }

  await db.ref(`userMuted/${uid}/${mutedUid}`).remove();
  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// REDEMPTION OPTIONS (Server-side definition)
// ══════════════════════════════════════════════════════════════════

const REDEMPTION_OPTIONS = {
  'coffee_2': { pts: 200, name: '$2 Coffee', reward_type: 'gift_card', value: 2 },
  'amazon_10': { pts: 1000, name: '$10 Amazon', reward_type: 'gift_card', value: 10 },
  'amazon_25': { pts: 2500, name: '$25 Amazon', reward_type: 'gift_card', value: 25 },
  'amazon_50': { pts: 5000, name: '$50 Amazon', reward_type: 'gift_card', value: 50 },
  'amazon_100': { pts: 10000, name: '$100 Amazon', reward_type: 'gift_card', value: 100 },
  'paypal_5': { pts: 500, name: '$5 PayPal', reward_type: 'paypal', value: 5 },
  'paypal_10': { pts: 1000, name: '$10 PayPal', reward_type: 'paypal', value: 10 },
  'paypal_25': { pts: 2500, name: '$25 PayPal', reward_type: 'paypal', value: 25 },
  'spotify_10': { pts: 1000, name: '$10 Spotify', reward_type: 'gift_card', value: 10 },
  'googleplay_15': { pts: 1500, name: '$15 Google Play', reward_type: 'gift_card', value: 15 },
  'steam_20': { pts: 2000, name: '$20 Steam', reward_type: 'gift_card', value: 20 }
};

// ══════════════════════════════════════════════════════════════════
// REDEEM POINTS
// ══════════════════════════════════════════════════════════════════

exports.redeemPoints = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const redeemId = data.redeemId;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const option = REDEMPTION_OPTIONS[redeemId];
  if (!option) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid redemption option');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many requests. Please wait a moment.'
    );
  }
  await addAbuseScore(uid, 3, 'redeem');

  // Generate unique code
  const code = 'FLASH-' + Math.random().toString(36).substr(2, 9).toUpperCase();

  // Duplicate-check and point deduction happen in the SAME atomic transaction (both keyed off
  // users/{uid}/redeemedRecently), so two near-simultaneous requests for the same reward can no
  // longer both pass the duplicate check before either's deduction lands — only one can win.
  const now = Date.now();
  let txnAbortReason = null;
  const txn = await db.ref(`users/${uid}`).transaction(user => {
    // RTDB may first run with null even when data exists — return unchanged so Firebase retries with real data
    if (user === null) {
      return user;
    }

    txnAbortReason = null;

    const lastRedeemedAt = user.redeemedRecently && user.redeemedRecently[redeemId];
    if (lastRedeemedAt && (now - lastRedeemedAt) < 86400000) {  // 24 hours
      txnAbortReason = 'DUPLICATE';
      return;  // abort
    }

    const currentPts = user.pts || 0;
    if (currentPts < option.pts) {
      txnAbortReason = 'INSUFFICIENT';
      return;  // abort - not enough points
    }

    // Deduct points
    user.pts = currentPts - option.pts;
    if (!user.redeemedRecently) user.redeemedRecently = {};
    user.redeemedRecently[redeemId] = now;
    return user;
  });

  if (!txn.committed || !txn.snapshot.exists()) {
    if (txnAbortReason === 'DUPLICATE') {
      throw new functions.https.HttpsError(
        'already-exists',
        'You can only redeem this reward once per 24 hours'
      );
    }
    if (txnAbortReason === 'INSUFFICIENT') {
      const currentPts = txn.snapshot.exists() ? (txn.snapshot.val().pts || 0) : 0;
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Need ${option.pts} points, you have ${currentPts}`
      );
    }
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  // The points ARE deducted now (the transaction committed). From here, ANY failure must refund them —
  // otherwise the user pays real-money-worth of points for nothing.
  const newPts = txn.snapshot.val().pts || 0;

  // Create the redemption record. If this write fails, roll the deduction back and tell the user
  // clearly that they were NOT charged.
  const redemptionRef = db.ref('redemptions').push();
  try {
    await redemptionRef.set({
      byUid: uid,
      redeemId: redeemId,
      rewardType: option.reward_type,
      value: option.value,
      code: code,
      status: 'pending',
      createdAt: admin.database.ServerValue.TIMESTAMP
    });
  } catch (recErr) {
    console.error(`[Redeem] record write failed for ${uid} (${redeemId}) — refunding ${option.pts} pts`, recErr);
    let restored = newPts + option.pts;
    try {
      const rf = await db.ref(`users/${uid}`).transaction(u => {
        if (u) {
          u.pts = (u.pts || 0) + option.pts;
          // Undo the duplicate-guard marker too — a refunded redemption must not block a retry for 24h.
          if (u.redeemedRecently) delete u.redeemedRecently[redeemId];
        }
        return u;
      });
      if (rf.committed && rf.snapshot.exists()) restored = rf.snapshot.val().pts || restored;
    } catch (e) {
      console.error(`[Redeem] REFUND FAILED for ${uid} — ${option.pts} pts owed, needs manual fix`, e);
    }
    await db.ref(`leaderboard/${uid}/pts`).set(restored).catch(() => {});
    await redemptionRef.remove().catch(() => {});   // clear any partial write
    // 'aborted' (not 'unavailable'/'internal') so the client's isFnUnavailable() Blaze-check doesn't
    // hijack it — the client maps this code to a clear "you were not charged" message.
    throw new functions.https.HttpsError('aborted', 'Redemption failed — your points were NOT charged. Please try again.');
  }

  // Record created → the redemption is real. Sync the leaderboard best-effort: a stale value here is
  // only cosmetic and must NOT fail a redemption that already succeeded (that would wrongly error the
  // user for a reward they DID get).
  await db.ref(`leaderboard/${uid}/pts`).set(newPts).catch(() => {});

  console.log(`[Redeem] ${uid} redeemed ${redeemId} for ${option.pts} pts - Code: ${code}`);

  return {
    success: true,
    redemptionId: redemptionRef.key,
    code: code,
    message: `Redeem code: ${code}`
  };
});

// ══════════════════════════════════════════════════════════════════
// GET REDEMPTION HISTORY
// ══════════════════════════════════════════════════════════════════

exports.getRedemptionHistory = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const redemptionsSnap = await db.ref('redemptions')
    .orderByChild('byUid')
    .equalTo(uid)
    .limitToLast(10)
    .once('value');

  const redemptions = [];
  redemptionsSnap.forEach(child => {
    redemptions.push({
      id: child.key,
      ...child.val()
    });
  });

  return {
    success: true,
    redemptions: redemptions.reverse()
  };
});

// Write an entry to a user's in-app notifications inbox (best-effort).
async function writeNotification(targetUid, type, fromUid, fromUsername, extra) {
  if (!targetUid || targetUid === fromUid) return;
  try {
    await db.ref(`notifications/${targetUid}`).push(Object.assign({
      type: type,
      byUid: fromUid || null,
      byUsername: fromUsername || 'Someone',
      createdAt: admin.database.ServerValue.TIMESTAMP,
      read: false
    }, extra || {}));
  } catch (e) { console.error('[writeNotification]', e); }
}

// Keep each user's inbox bounded: on every new notification, trim to the 100 newest.
// Central cap so notifications never grow unbounded (cost + endless list), regardless of source.
const MAX_NOTIFICATIONS = 100;
exports.trimNotifications = functions.database
  .ref('/notifications/{uid}/{nid}')
  .onCreate(async (snap, context) => {
    const uid = context.params.uid;
    const ref = db.ref(`notifications/${uid}`);
    const all = await ref.orderByChild('createdAt').once('value');
    const keys = [];
    all.forEach(c => { keys.push(c.key); });
    if (keys.length <= MAX_NOTIFICATIONS) return null;
    const updates = {};
    keys.slice(0, keys.length - MAX_NOTIFICATIONS).forEach(k => { updates[k] = null; });
    return ref.update(updates).catch(e => console.error('[trimNotifications]', e));
  });

// ══════════════════════════════════════════════════════════════════
// SEND PUSH NOTIFICATION
// ══════════════════════════════════════════════════════════════════

async function sendPushNotification(targetUid, title, body, data) {
  try {
    // Respect the user's push preference — skip if they turned notifications off.
    const prefSnap = await db.ref(`users/${targetUid}/pushEnabled`).once('value');
    if (prefSnap.val() === false) {
      console.log(`[Push] Skipped — ${targetUid} disabled notifications`);
      return;
    }
    // Get user's FCM tokens
    const tokensSnap = await db.ref(`users/${targetUid}/fcmTokens`).once('value');
    const tokens = tokensSnap.val() || {};

    if (Object.keys(tokens).length === 0) {
      console.log(`[Push] No FCM tokens for ${targetUid}`);
      return;
    }

    const messages = Object.entries(tokens).map(([token, tokenData]) => ({
      notification: {
        title: title,
        body: body,
        icon: 'https://flasharena-f35b1.web.app/icon-192.png'
      },
      data: {
        type: data.type || 'general',
        byUid: data.byUid || '',
        // comment/comment_reply pass inPost/inComment (the in-app inbox's own field names, see
        // writeNotification call sites) -- without this fallback the push payload silently sent
        // postId:'' for both, so tapping a comment push had no post to deep-link to at all.
        postId: data.postId || data.inPost || '',
        commentId: data.commentId || data.inComment || ''
      },
      token: token,
      webpush: {
        fcm_options: { link: 'https://flasharena-f35b1.web.app/' },
        notification: {
          title: title,
          body: body,
          tag: data.type || 'notification',
          icon: 'https://flasharena-f35b1.web.app/icon-192.png'
        }
      }
    }));

    if (messages.length > 0) {
      const response = await admin.messaging().sendAll(messages);
      console.log(`[Push] Sent ${response.successCount}/${messages.length} notifications to ${targetUid}`);
    }
  } catch (error) {
    console.error(`[Push] Error sending notifications:`, error);
  }
}

// ══════════════════════════════════════════════════════════════════
// SAVE POST - IDEMPOTENT WITH DEDUPLICATION
// ══════════════════════════════════════════════════════════════════

exports.savePost = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const postId = data.postId;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(postId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid postId');
  }

  const userSaveRef = db.ref(`userSaves/${uid}/${postId}`);
  const saveSnap = await userSaveRef.once('value');

  if (saveSnap.exists()) {
    throw new functions.https.HttpsError('already-exists', 'Already saved');
  }

  await userSaveRef.set({
    timestamp: admin.database.ServerValue.TIMESTAMP
  });

  // Increment saved count
  await db.ref(`feed/${postId}/savedCount`).transaction(cur => (cur || 0) + 1);

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// UNSAVE POST
// ══════════════════════════════════════════════════════════════════

exports.unsavePost = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const postId = data.postId;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(postId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid postId');
  }

  const userSaveRef = db.ref(`userSaves/${uid}/${postId}`);
  const saveSnap = await userSaveRef.once('value');

  if (!saveSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'Not saved');
  }

  await userSaveRef.remove();
  await db.ref(`feed/${postId}/savedCount`).transaction(cur => Math.max(0, (cur || 1) - 1));

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// FOR YOU — rolling window of each user's last 20 content interactions.
// v1, deliberately simple: a fixed-size FIFO log per user (userInteractions/{uid}), fed by
// likePost (strong positive) and recordView (fast skip = negative, near-full watch =
// positive). feedCalculateEngagementScore (index.html) reads this back to nudge ranking
// toward categories/vibes/media types the user has recently responded well to. Hashtags are
// NOT used yet — they only exist as a reverse index (hashtags/{tag}/{postId}), there's no
// forward field on the post itself to know a given post's tags without an extra lookup per
// post, which didn't fit "simplest first pass."
// ══════════════════════════════════════════════════════════════════

const MAX_INTERACTIONS = 20;

function getPostContentSignals(post) {
  const category = (post.missionId != null && MISSIONS[post.missionId]) ? MISSIONS[post.missionId].category : null;
  return {
    category: category || null,
    vibe: post.music || null,
    mediaType: post.mediaType || null
  };
}

async function logInteraction(uid, postId, type, signals) {
  const ref = db.ref(`userInteractions/${uid}`);
  const entry = {
    postId: postId,
    type: type,
    category: signals.category,
    vibe: signals.vibe,
    mediaType: signals.mediaType,
    at: admin.database.ServerValue.TIMESTAMP
  };
  if (signals.stars != null) entry.stars = signals.stars;
  await ref.push(entry);
  // Trim to the last MAX_INTERACTIONS — a plain FIFO, not exact under rare concurrent
  // writes, but self-corrects on the next call. Good enough for a v1 preference signal.
  const snap = await ref.orderByKey().limitToLast(MAX_INTERACTIONS + 1).once('value');
  if (snap.numChildren() > MAX_INTERACTIONS) {
    const oldestKey = Object.keys(snap.val())[0];
    await ref.child(oldestKey).remove();
  }
}

// ══════════════════════════════════════════════════════════════════
// LIKE POST - IDEMPOTENT WITH DEDUPLICATION & ABUSE TRACKING
// ══════════════════════════════════════════════════════════════════

exports.likePost = functions.https.onCall(async (data, context) => {
  // Email verification intentionally NOT required (consistent with completeMission) —
  // otherwise non-verified users couldn't like. Inflation is prevented by the userLikes
  // dedup below + the RTDB rules (feed likes/views are write:false for clients).
  const uid = context.auth?.uid;
  const postId = data.postId;

  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(postId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid postId');
  }

  // Check abuse
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many likes. Please wait a moment.'
    );
  }

  const userLikeRef = db.ref(`userLikes/${uid}/${postId}`);
  const postRef = db.ref(`feed/${postId}`);

  const likeSnap = await userLikeRef.once('value');
  if (likeSnap.exists()) {
    throw new functions.https.HttpsError('already-exists', 'Already liked');
  }

  // Verify post exists
  const postSnap = await postRef.once('value');
  const post = postSnap.val();

  if (!post) {
    throw new functions.https.HttpsError('not-found', 'Post not found');
  }

  const userSnap = await db.ref(`users/${uid}`).once('value');
  const user = userSnap.val();

  // Track abuse
  await addAbuseScore(uid, 1, 'like');

  await userLikeRef.set(true);
  await postRef.child('likes').transaction(cur => (cur || 0) + 1);

  // For You: a like is the strongest positive signal we have.
  await logInteraction(uid, postId, 'like', getPostContentSignals(post)).catch(() => {});

  // Send notification to post author
  if (post && post.uid && post.uid !== uid) {
    await writeNotification(post.uid, 'like', uid, user?.username, { postId: postId });
    await sendPushNotification(
      post.uid,
      '❤️ ' + (user?.username || 'Someone') + ' liked your video',
      post.missionTitle || 'Your post',
      {
        type: 'like',
        byUid: uid,
        postId: postId
      }
    ).catch(err => console.error('[Like Notify]', err));
  }

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// UNLIKE POST - IDEMPOTENT
// ══════════════════════════════════════════════════════════════════

exports.unlikePost = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const postId = data.postId;

  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(postId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid postId');
  }

  const userLikeRef = db.ref(`userLikes/${uid}/${postId}`);
  const likeSnap = await userLikeRef.once('value');
  if (!likeSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'Not liked');
  }

  await userLikeRef.remove();
  await db.ref(`feed/${postId}/likes`).transaction(cur => Math.max(0, (cur || 1) - 1));

  // Remove the "liked your video" notification so unlike (and like→unlike→like) doesn't leave
  // stale/spammy entries. Best-effort: find the post author's like-notif from this user for this post.
  try {
    const authorSnap = await db.ref(`feed/${postId}/uid`).once('value');
    const authorUid = authorSnap.val();
    if (authorUid && authorUid !== uid) {
      const notifsSnap = await db.ref(`notifications/${authorUid}`)
        .orderByChild('byUid').equalTo(uid).once('value');
      const updates = {};
      notifsSnap.forEach(c => {
        const n = c.val();
        if (n && n.type === 'like' && n.postId === postId) updates[c.key] = null;
      });
      if (Object.keys(updates).length) await db.ref(`notifications/${authorUid}`).update(updates);
    }
  } catch (e) { console.error('[unlikePost notif cleanup]', e); }

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// RATE VIDEO - 5-STAR QUALITY/COMPLETION RATING
// Pure ranking signal, no pts awarded. Upserts the rater's own star (userRatings/{uid}/{postId})
// and keeps a running ratingSum/ratingCount/ratingAvg on the post, feeding both the For You
// preference profile (via logInteraction) and feedCalculateEngagementScore's post-popularity
// term on the client. A pile-up of 1-star ratings auto-files into the existing `reports` queue
// for manual review — same queue and admin panel as user-submitted reports.
// ══════════════════════════════════════════════════════════════════

const RATING_FLAG_MIN_COUNT = 5;
const RATING_FLAG_MAX_AVG = 1.5;

async function rateVideoImpl(uid, postId, stars) {
  if (!isValidDbKey(postId) || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid rating');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many ratings. Please wait a moment.'
    );
  }

  const postRef = db.ref(`feed/${postId}`);
  const postSnap = await postRef.once('value');
  const post = postSnap.val();

  if (!post) {
    throw new functions.https.HttpsError('not-found', 'Post not found');
  }
  if (post.uid === uid) {
    throw new functions.https.HttpsError('invalid-argument', 'Cannot rate your own video');
  }

  await addAbuseScore(uid, 2, 'rate');

  const userRatingRef = db.ref(`userRatings/${uid}/${postId}`);
  const priorSnap = await userRatingRef.once('value');
  const prior = priorSnap.val();
  const delta = prior ? (stars - prior.stars) : stars;

  await userRatingRef.set({ stars: stars, ratedAt: admin.database.ServerValue.TIMESTAMP });

  const sumTx = await postRef.child('ratingSum').transaction(cur => (cur || 0) + delta);
  if (!prior) {
    await postRef.child('ratingCount').transaction(cur => (cur || 0) + 1);
  }
  const countSnap = await postRef.child('ratingCount').once('value');
  const newSum = sumTx.snapshot.val() || 0;
  const newCount = countSnap.val() || 0;
  const newAvg = newCount > 0 ? newSum / newCount : 0;
  await postRef.child('ratingAvg').set(newAvg);

  // For You: nudge the rater's preference profile toward/away from this content's category/vibe.
  await logInteraction(uid, postId, 'rate', Object.assign(getPostContentSignals(post), { stars: stars })).catch(() => {});

  // Notify the post author. Rating is an upsert (one per rater per post), so a rater changing
  // their mind updates the SAME notification in place instead of spamming a new one each time --
  // mirrors the like/unlike notif-cleanup pattern just above. (post.uid === uid was already
  // rejected above, so the author here is always someone other than the rater.)
  const raterSnap = await db.ref(`users/${uid}`).once('value');
  const rater = raterSnap.val();
  try {
    const notifsSnap = await db.ref(`notifications/${post.uid}`)
      .orderByChild('byUid').equalTo(uid).once('value');
    let existingKey = null;
    notifsSnap.forEach(c => { if (c.val() && c.val().type === 'rate' && c.val().postId === postId) existingKey = c.key; });
    if (existingKey) {
      await db.ref(`notifications/${post.uid}/${existingKey}`).update({
        stars: stars,
        read: false,
        createdAt: admin.database.ServerValue.TIMESTAMP
      });
    } else {
      await writeNotification(post.uid, 'rate', uid, rater?.username, { postId: postId, stars: stars });
    }
  } catch (e) { console.error('[rateVideo notify]', e); }
  await sendPushNotification(
    post.uid,
    '⭐ ' + (rater?.username || 'Someone') + ' rated your video ' + stars + '/5',
    post.missionTitle || 'Your post',
    { type: 'rate', byUid: uid, postId: postId }
  ).catch(err => console.error('[Rate Notify]', err));

  // Quality/abuse net: enough consistent 1-2-star ratings queues the video for manual review,
  // same `reports` collection + admin panel as user-submitted reports. Fires once per post.
  if (newCount >= RATING_FLAG_MIN_COUNT && newAvg <= RATING_FLAG_MAX_AVG && !post.moderationFlaggedAt) {
    const reportRef = db.ref('reports').push();
    await reportRef.set({
      byUid: 'system',
      reportedUid: post.uid,
      postId: postId,
      reason: 'auto_low_rating',
      status: 'pending',
      createdAt: admin.database.ServerValue.TIMESTAMP
    });
    await postRef.child('moderationFlaggedAt').set(admin.database.ServerValue.TIMESTAMP);
  }

  return { success: true, ratingCount: newCount, ratingAvg: newAvg };
}

exports.rateVideo = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  return rateVideoImpl(uid, data.postId, Number(data.stars));
});
exports.rateVideoImpl = rateVideoImpl; // exposed only for the test script, not a real deployable trigger

// ══════════════════════════════════════════════════════════════════
// COMMENT RANKING
// Score = (likes*1 + replies*2.5 + authority + creatorBonus) * qualityPenalty, then decayed by
// time. baseScore intentionally EXCLUDES time-decay: decay is a pure function of `at` (which
// never changes), so it's cheap to compute fresh at read time instead of being stored and going
// stale between the events that actually change the other terms. See COMMENT_RANKING_PLAN.md.
// ══════════════════════════════════════════════════════════════════

// Matches a string made up of nothing but whitespace and emoji/symbol codepoints -- "😂😂" or
// "👍" is emoji-only; "lol 😂" is not (the letters fail the match).
const EMOJI_ONLY_RE = /^[\s\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{2190}-\u{21FF}\u{2300}-\u{23FF}]+$/u;

function computeQualityPenalty(text) {
  const t = (text || '').trim();
  if (t.length < 4) return 0.3;
  if (EMOJI_ONLY_RE.test(t)) return 0.3;
  return 1;
}

// +150 for a verified/premium account, plus a follower-count tier -- 0 under 10k, +100 at
// 10k-100k, +250 at 100k+ -- capped at +400 total (spec: "נוסחה משוקללת, מקסימום +400").
function authorityBonusFromUser(u) {
  if (!u) return 0;
  let bonus = u.premium === true ? 150 : 0;
  const followers = u.followerCount || 0;
  if (followers >= 100000) bonus += 250;
  else if (followers >= 10000) bonus += 100;
  return Math.min(400, bonus);
}

async function getUserAuthorityBonus(uid) {
  const snap = await db.ref(`users/${uid}`).once('value');
  return authorityBonusFromUser(snap.val());
}

// Recomputes and stores baseScore from a comment's current stored fields. Called after every
// event that changes one of those inputs (new reply, like/unlike, edit, creator like/reply) --
// incremental by construction: always one read + one write on the single affected comment, never
// a scan.
async function recomputeCommentBaseScore(postId, commentId) {
  const snap = await db.ref(`comments/${postId}/${commentId}`).once('value');
  const c = snap.val();
  if (!c) return;
  const authority = await getUserAuthorityBonus(c.uid);
  const creatorBonus = (c.creatorLiked ? 300 : 0) + (c.creatorReplied ? 500 : 0);
  const quality = c.qualityPenalty != null ? c.qualityPenalty : 1;
  const base = ((c.likeCount || 0) * 1 + (c.replyCount || 0) * 2.5 + authority + creatorBonus) * quality;
  await db.ref(`comments/${postId}/${commentId}/baseScore`).set(base);
}

exports.computeQualityPenalty = computeQualityPenalty; // exposed for the test script and the backfill script
exports.authorityBonusFromUser = authorityBonusFromUser; // exposed for the test script and the backfill script
exports.recomputeCommentBaseScore = recomputeCommentBaseScore; // exposed for the test script

// ══════════════════════════════════════════════════════════════════
// SUBMIT COMMENT - WITH CONTENT VERIFICATION & RATE LIMITING
// ══════════════════════════════════════════════════════════════════

async function submitCommentImpl(uid, postId, rawText, parentId) {
  const text = (rawText || '').trim();

  if (!isValidDbKey(postId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Post ID required');
  }
  if (parentId && !isValidDbKey(parentId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid parent comment');
  }

  if (!text || text.length === 0) {
    throw new functions.https.HttpsError('invalid-argument', 'Comment cannot be empty');
  }

  if (text.length > 500) {
    throw new functions.https.HttpsError('invalid-argument', 'Comment too long (max 500 chars)');
  }

  // Disable @mentions to prevent harassment/spam notifications (feature disabled for safety)
  if (text.includes('@')) {
    throw new functions.https.HttpsError('invalid-argument', '@mentions are not yet supported');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Too many comments. Please wait a moment.'
    );
  }
  if (await checkActionRateLimit(uid, 'comment', 10)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Slow down — max 10 comments per minute.');
  }

  if (hasHarmfulContent(text)) {
    throw new functions.https.HttpsError('permission-denied', 'Comment contains prohibited content');
  }

  // Track abuse
  await addAbuseScore(uid, 2, 'comment');

  const [userSnap, postSnap] = await Promise.all([
    db.ref(`users/${uid}`).once('value'),
    db.ref(`feed/${postId}`).once('value')
  ]);
  const userData = userSnap.val();

  if (!userData) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }

  const post = postSnap.val();
  if (!post) {
    throw new functions.https.HttpsError('not-found', 'Post not found');
  }
  if (post.uid !== uid) {
    const blockSnap = await db.ref(`userBlocked/${post.uid}/${uid}`).once('value');
    if (blockSnap.exists()) {
      throw new functions.https.HttpsError('permission-denied', 'Cannot comment on this post');
    }
  }

  const commentRef = db.ref(`comments/${postId}`).push();
  const commentId = commentRef.key;

  // Client schema: the app renders/orders comments by `at` and links replies by `parentId`.
  const commentData = {
    uid: uid,
    username: userData.username || 'Player',
    text: text,
    at: admin.database.ServerValue.TIMESTAMP
  };
  if (parentId) commentData.parentId = parentId;

  // Initial ranking fields, computed inline from userData (already fetched above) rather than a
  // second users/{uid} read -- see recomputeCommentBaseScore for the same formula used on every
  // later event. A brand-new comment has 0 likes/replies/creatorBonus, so baseScore here is just
  // authority * qualityPenalty.
  commentData.qualityPenalty = computeQualityPenalty(text);
  commentData.baseScore = authorityBonusFromUser(userData) * commentData.qualityPenalty;

  await commentRef.set(commentData);

  // If this is a reply, notify the parent comment's author
  if (parentId) {
    const parentRef = db.ref(`comments/${postId}/${parentId}`);
    await parentRef.child('replyCount').transaction(cur => (cur || 0) + 1);
    if (post.uid === uid) {
      // The post owner replied to this comment -- one-time flat bonus, matches creatorLiked's
      // "permanent once triggered" semantics (see likeComment).
      await parentRef.child('creatorReplied').set(true);
    }
    await recomputeCommentBaseScore(postId, parentId);

    const parentSnap = await parentRef.once('value');
    const parentData = parentSnap.val();
    if (parentData && parentData.uid && parentData.uid !== uid) {
      // Single inbox entry (was duplicated before). inPost/inComment let the client deep-link.
      await writeNotification(parentData.uid, 'comment_reply', uid, userData.username, { inPost: postId, inComment: commentId });
      await sendPushNotification(
        parentData.uid,
        '💬 ' + (userData.username || 'Someone') + ' replied to you',
        text.slice(0, 80),
        { type: 'comment_reply', inPost: postId }
      ).catch(err => console.error('[Reply Notify]', err));
    }
  } else {
    // Top-level comment — notify the post author
    if (post.uid && post.uid !== uid) {
      await writeNotification(post.uid, 'comment', uid, userData.username, { inPost: postId });
      await sendPushNotification(
        post.uid,
        '💬 ' + (userData.username || 'Someone') + ' commented on your video',
        text.slice(0, 80),
        { type: 'comment', inPost: postId }
      ).catch(err => console.error('[Comment Notify]', err));
    }
  }

  return { success: true, commentId: commentId };
}

exports.submitComment = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  return submitCommentImpl(uid, data.postId, data.text, data.parentId || null);
});
exports.submitCommentImpl = submitCommentImpl; // exposed only for the test script, not a real deployable trigger

// ══════════════════════════════════════════════════════════════════
// LIKE COMMENT - WITH DEDUPLICATION
// ══════════════════════════════════════════════════════════════════

async function likeCommentImpl(uid, postId, commentId) {
  if (!isValidDbKey(postId) || !isValidDbKey(commentId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
  }
  // Same budget as likePost -- every other engagement action here is rate-limited, this one
  // wasn't, and comment-likes feed straight into recomputeCommentBaseScore's ranking.
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many likes. Please wait a moment.');
  }

  // Atomically add like (will only add if doesn't exist). Real bug found and fixed while testing
  // this (not pre-existing to this feature's changes, but discovered here): the RTDB SDK can
  // invoke a transaction's update function more than once internally (an optimistic local guess
  // first, then again with the server-confirmed value if that guess was wrong) -- a callback-
  // scoped flag set inside the function latches `true` on that first speculative call and never
  // resets on the correcting retry, so it doesn't reliably reflect whether the transaction
  // actually committed. txn.committed is the real, correct signal -- confirmed live against the
  // emulator that the flag-based version let a second like through when it should have aborted.
  const likeRef = db.ref(`commentLikes/${postId}/${commentId}/${uid}`);

  const txn = await likeRef.transaction(cur => {
    if (cur !== null) {
      return;  // abort - already liked
    }
    return true;
  });

  if (!txn.committed) {
    throw new functions.https.HttpsError('already-exists', 'Already liked this comment');
  }
  await addAbuseScore(uid, 1, 'comment_like');

  // Increment like count
  await db.ref(`comments/${postId}/${commentId}/likeCount`)
    .transaction(cur => (cur || 0) + 1);

  // Creator-interaction bonus: only the POST owner liking counts, not just any liker. Permanent
  // once triggered (an unlike afterward doesn't revert it -- the engagement genuinely happened).
  const postSnap = await db.ref(`feed/${postId}`).once('value');
  const post = postSnap.val();
  if (post && post.uid === uid) {
    await db.ref(`comments/${postId}/${commentId}/creatorLiked`).set(true);
  }
  await recomputeCommentBaseScore(postId, commentId);

  return { success: true };
}

exports.likeComment = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
  }
  return likeCommentImpl(uid, data.postId, data.commentId);
});
exports.likeCommentImpl = likeCommentImpl; // exposed only for the test script, not a real deployable trigger

// ══════════════════════════════════════════════════════════════════
// UNLIKE COMMENT
// ══════════════════════════════════════════════════════════════════

async function unlikeCommentImpl(uid, postId, commentId) {
  if (!isValidDbKey(postId) || !isValidDbKey(commentId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
  }

  const likeRef = db.ref(`commentLikes/${postId}/${commentId}/${uid}`);
  const likeSnap = await likeRef.once('value');

  if (!likeSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'Not liked');
  }

  await likeRef.remove();
  await db.ref(`comments/${postId}/${commentId}/likeCount`)
    .transaction(cur => Math.max(0, (cur || 1) - 1));

  await recomputeCommentBaseScore(postId, commentId);

  return { success: true };
}

exports.unlikeComment = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
  }
  return unlikeCommentImpl(uid, data.postId, data.commentId);
});
exports.unlikeCommentImpl = unlikeCommentImpl; // exposed only for the test script, not a real deployable trigger

// ══════════════════════════════════════════════════════════════════
// UPDATE POST MEDIA
// ══════════════════════════════════════════════════════════════════

exports.updatePostMedia = functions
  .runWith({ timeoutSeconds: 120, memory: '1GB' })
  .https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  const postId = typeof data.postId === 'string' ? data.postId : '';
  const mediaUrl = data.mediaUrl ? String(data.mediaUrl).slice(0, 600) : null;
  const mediaType = (data.mediaType === 'image' || data.mediaType === 'video') ? data.mediaType : null;

  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if (!isValidDbKey(postId) || !mediaUrl || !mediaType) {
    throw new functions.https.HttpsError('invalid-argument', 'Media is required');
  }

  const postSnap = await db.ref(`feed/${postId}`).once('value');
  const post = postSnap.val();

  if (!post || post.uid !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Cannot update this post');
  }

  const updates = {
    mediaURL: mediaUrl,
    mediaType: mediaType,
    isUserVideo: true,
    approved: false,
    status: 'pending'
  };
  await db.ref(`feed/${postId}`).update(updates);

  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// BATCH VERIFY POSTS - SCHEDULED NIGHTLY
// ══════════════════════════════════════════════════════════════════

exports.batchVerifyPosts = functions
  .pubsub.schedule('every 24 hours').onRun(async (context) => {
  const snap = await db.ref('feed').once('value');
  let verified = 0, rejected = 0;

  const updates = {};
  const storageUrls = [];

  snap.forEach(child => {
    const post = child.val();
    if (!post) return;

    const checkText = (post.caption || '') + (post.username || '') + (post.missionTitle || '');
    if (hasHarmfulContent(checkText)) {
      updates[`feed/${child.key}`] = null;
      if (post.mediaURL) storageUrls.push(post.mediaURL);
      if (post.thumbnailURL) storageUrls.push(post.thumbnailURL);
      rejected++;

      const uid = post.uid;
      db.ref(`users/${uid}/badUploads`).transaction(cur => {
        const newCount = (cur || 0) + 1;
        if (newCount >= 2) {
          db.ref(`users/${uid}/blocked`).set(true);
        }
        return newCount;
      });
    } else {
      if (post.status !== 'verified') updates[`feed/${child.key}/status`] = 'verified';
      verified++;
    }
  });

  if (Object.keys(updates).length > 0) {
    await db.ref().update(updates);
    if (storageUrls.length) {
      await Promise.allSettled(storageUrls.map(u => deleteFirebaseStorageUrl(u)));
    }
  }

  console.log(`[Batch Verify] Verified: ${verified}, Rejected: ${rejected}`);
  return { verified, rejected };
});

// ══════════════════════════════════════════════════════════════════
// CLEANUP OLD POSTS - SCHEDULED WEEKLY
// ══════════════════════════════════════════════════════════════════

exports.cleanupOldPosts = functions
  .pubsub.schedule('0 3 * * 0').timeZone('Asia/Jerusalem').onRun(async (context) => {
  // Disabled 2026-08-01 per explicit request: posts/videos are no longer auto-deleted after
  // 30 days. Left the weekly trigger in place (harmless no-op) rather than removing the
  // function, in case a different retention policy replaces this later.
  const deleted = 0;
  console.log('[Cleanup] Disabled — no posts deleted (auto-deletion turned off).');
  return { deleted };
});

// ══════════════════════════════════════════════════════════════════
// FOR YOU FRESHNESS DECAY - SCHEDULED DAILY
//
// This is a separate layer from the per-user "For You" personalization (userInteractions/
// logInteraction above) -- it decides which posts are even IN the For You candidate pool,
// regardless of who's looking. It never deletes or hides a post anywhere else (profile grid,
// saved, direct links, Following feed all still show it) -- it only sets feed/{postId}/
// forYouEligible, which loadFeed() on the client filters on for the For You tab specifically.
//
// Rule: once a post turns ~28 days old, and every ~30 days after that (so a 1-year-old post
// has been re-checked roughly a dozen times by then), count how many distinct viewers watched
// it in the last 7 days (postViews/{postId}/*/lastAt). Below FRESHNESS_MIN_RECENT_VIEWS ->
// dropped from For You. At/above it -> (re)included, so a post that goes viral again a year
// later can come back. There is no real production traffic yet to calibrate the threshold
// against, so treat the number below as a starting point, not gospel.
// ══════════════════════════════════════════════════════════════════
const FRESHNESS_MIN_AGE_MS = 28 * 24 * 60 * 60 * 1000;  // first check once a post turns ~28 days old
const FRESHNESS_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;  // then re-check every ~30 days, indefinitely
const FRESHNESS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;    // "recent" = last 7 days
const FRESHNESS_MIN_RECENT_VIEWS = 5;                    // tune once there's real traffic data
const FRESHNESS_BATCH_LIMIT = 500;                       // cap per run so one invocation can't run long/expensive

// Exported so it can be unit-tested directly against the RTDB emulator without needing the
// scheduler or a live Cloud Functions environment (see firebase/functions/test-freshness.js).
async function runForYouFreshnessCheck(now) {
  now = now || Date.now();
  const feedSnap = await db.ref('feed').orderByChild('timestamp')
    .endAt(now - FRESHNESS_MIN_AGE_MS).limitToFirst(FRESHNESS_BATCH_LIMIT).once('value');

  const updates = {};
  let checked = 0, madeEligible = 0, madeIneligible = 0;
  const tasks = [];

  feedSnap.forEach(child => {
    const post = child.val();
    const postId = child.key;
    const lastChecked = post.freshnessCheckedAt || 0;
    if (now - lastChecked < FRESHNESS_RECHECK_MS) return; // not due for a (re)check yet

    tasks.push((async () => {
      const viewsSnap = await db.ref(`postViews/${postId}`).once('value');
      let recentViews = 0;
      viewsSnap.forEach(v => {
        const rec = v.val();
        if (rec && rec.lastAt && (now - rec.lastAt) <= FRESHNESS_WINDOW_MS) recentViews++;
      });
      const eligible = recentViews >= FRESHNESS_MIN_RECENT_VIEWS;
      updates[`feed/${postId}/forYouEligible`] = eligible;
      updates[`feed/${postId}/freshnessCheckedAt`] = now;
      checked++;
      if (eligible) madeEligible++; else madeIneligible++;
    })());
  });

  await Promise.all(tasks);
  if (Object.keys(updates).length) await db.ref().update(updates);
  return { checked, madeEligible, madeIneligible };
}

exports.refreshForYouFreshness = functions
  .pubsub.schedule('0 4 * * *').timeZone('Asia/Jerusalem').onRun(async (context) => {
  const result = await runForYouFreshnessCheck();
  console.log(`[Freshness] Checked ${result.checked} posts — ${result.madeEligible} eligible, ${result.madeIneligible} ineligible`);
  return result;
});
exports.runForYouFreshnessCheck = runForYouFreshnessCheck; // exposed for the emulator test script only

// ══════════════════════════════════════════════════════════════════
// SYNC FOLLOW CREATED
// ══════════════════════════════════════════════════════════════════

exports.syncFollowCreated = functions.database
  .ref('follows/{uid}/{targetUid}')
  .onCreate(async (snapshot, context) => {
    const { uid, targetUid } = context.params;
    const followData = snapshot.val();

    if (!followData) return;

    // Increment follower count
    await db.ref(`users/${targetUid}/followerCount`).transaction(cur => (cur || 0) + 1);
    await db.ref(`users/${uid}/followingCount`).transaction(cur => (cur || 0) + 1);
  });

// ══════════════════════════════════════════════════════════════════
// SYNC FOLLOW DELETED
// ══════════════════════════════════════════════════════════════════

exports.syncFollowDeleted = functions.database
  .ref('follows/{uid}/{targetUid}')
  .onDelete(async (snapshot, context) => {
    const { uid, targetUid } = context.params;

    await db.ref(`users/${targetUid}/followerCount`).transaction(cur => Math.max(0, (cur || 1) - 1));
    await db.ref(`users/${uid}/followingCount`).transaction(cur => Math.max(0, (cur || 1) - 1));
  });

// ══════════════════════════════════════════════════════════════════
// PROCESS MENTIONS IN COMMENTS (@username)
// ══════════════════════════════════════════════════════════════════

exports.processMentionsInComment = functions.database
  .ref('comments/{postId}/{commentId}')
  .onCreate(async (snapshot, context) => {
    const comment = snapshot.val();
    const { postId, commentId } = context.params;

    if (!comment || !comment.text) return;

    // Extract mentions from text
    const MENTION_REGEX = /@([a-zA-Z0-9_-]{3,30})/g;
    const mentions = new Set();
    let match;
    while ((match = MENTION_REGEX.exec(comment.text)) !== null) {
      mentions.add(match[1].toLowerCase());
    }

    if (mentions.size === 0) return;

    // Find users with those usernames and notify them
    const updates = {};
    const notifyPromises = [];

    for (const mentionedUsername of mentions) {
      // Find user by username in usernames index
      const userSnap = await db.ref('usernames')
        .orderByValue()
        .equalTo(mentionedUsername)
        .once('value');

      userSnap.forEach(child => {
        const mentionedUid = child.key;

        // Create notification for mentioned user (push-ID key, not Date.now(), to avoid collisions)
        const nkey = db.ref(`notifications/${mentionedUid}`).push().key;
        updates[`notifications/${mentionedUid}/${nkey}`] = {
          type: 'mentioned',
          byUid: comment.uid,
          byUsername: comment.username || 'Player',
          inPost: postId,
          inComment: commentId,
          createdAt: admin.database.ServerValue.TIMESTAMP,
          read: false
        };
      });
    }

    if (Object.keys(updates).length > 0) {
      await db.ref().update(updates);
      console.log(`[Mentions] Processed ${mentions.size} mentions in comment ${commentId}`);
    }
  });

// ══════════════════════════════════════════════════════════════════
// PARSE AND CREATE HASHTAGS FROM POSTS
// ══════════════════════════════════════════════════════════════════

exports.parseAndCreateHashtags = functions.database
  .ref('feed/{postId}')
  .onCreate(async (snapshot, context) => {
    const post = snapshot.val();
    const postId = context.params.postId;

    if (!post) return;

    // Extract hashtags from caption and mission title
    const text = ((post.caption || '') + ' ' + (post.missionTitle || '')).toLowerCase();
    const hashtagRegex = /#([a-zA-Z0-9_]{1,30})/g;

    const hashtags = new Set();
    let match;
    while ((match = hashtagRegex.exec(text)) !== null) {
      hashtags.add(match[1].toLowerCase());
    }

    if (hashtags.size === 0) return;

    // Create hashtag entries for discovery
    const updates = {};
    const now = admin.database.ServerValue.TIMESTAMP;

    hashtags.forEach(tag => {
      updates[`hashtags/${tag}/${postId}`] = {
        uid: post.uid,
        timestamp: now,
        likes: 0,
        username: post.username || 'Player'
      };

      // Also increment hashtag popularity counter
      updates[`hashtagStats/${tag}/postCount`] = admin.database.ServerValue.increment(1);
      updates[`hashtagStats/${tag}/lastUpdated`] = now;
    });

    if (Object.keys(updates).length > 0) {
      await db.ref().update(updates);
      console.log(`[Hashtags] Created ${hashtags.size} hashtags for post ${postId}`);
    }
  });

// Update hashtag stats when a post is deleted
exports.removePostHashtags = functions.database
  .ref('feed/{postId}')
  .onDelete(async (snapshot, context) => {
    const post = snapshot.val();
    const postId = context.params.postId;

    if (!post) return;

    const text = ((post.caption || '') + ' ' + (post.missionTitle || '')).toLowerCase();
    const hashtagRegex = /#([a-zA-Z0-9_]{1,30})/g;

    const hashtags = new Set();
    let match;
    while ((match = hashtagRegex.exec(text)) !== null) {
      hashtags.add(match[1].toLowerCase());
    }

    if (hashtags.size === 0) return;

    const updates = {};
    hashtags.forEach(tag => {
      updates[`hashtags/${tag}/${postId}`] = null;
      updates[`hashtagStats/${tag}/postCount`] = admin.database.ServerValue.increment(-1);
    });

    await db.ref().update(updates);
    console.log(`[Hashtags] Removed ${hashtags.size} hashtags from deleted post ${postId}`);
  });

// ══════════════════════════════════════════════════════════════════
// CALCULATE CREATOR ANALYTICS - Scheduled Daily
// ══════════════════════════════════════════════════════════════════

exports.calculateCreatorAnalytics = functions.pubsub
  .schedule('every 6 hours')
  .onRun(async (context) => {
    try {
      // Recalculating for every user ever registered, every 6 hours forever, doesn't scale --
      // most of that cost buys nothing for an account that hasn't opened the app in months.
      // `lastActive` ('YYYY-MM-DD', already written on every session -- see finishLoad() client-
      // side) sorts correctly as a plain string, so a 30-day cutoff bounds the read directly
      // instead of downloading every user and filtering in memory. An account with no lastActive
      // at all (pre-dates that field, or never opened the app since) sorts before any cutoff and
      // is correctly excluded -- it's exactly as stale as this filter intends to skip.
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const usersSnap = await db.ref('users').orderByChild('lastActive').startAt(cutoff).once('value');
      const users = usersSnap.val() || {};

      let processed = 0;
      let failed = 0;

      for (const uid in users) {
        try {
          // Get all posts by this user
          const postsSnap = await db.ref('feed')
            .orderByChild('uid')
            .equalTo(uid)
            .once('value');

          const posts = postsSnap.val() || {};
          let totalViews = 0;
          let totalLikes = 0;
          let totalComments = 0;
          let totalWatchTime = 0;
          let postCount = 0;
          let avgWatchPercent = 0;

          for (const postId in posts) {
            const post = posts[postId];
            totalViews += post.views || 0;
            totalLikes += post.likes || 0;
            postCount++;

            // Get comments count
            const commentsSnap = await db.ref(`comments/${postId}`)
              .once('value');
            totalComments += (commentsSnap.val() ? Object.keys(commentsSnap.val()).length : 0);

            // Watch time tracking
            totalWatchTime += post.avgWatchTime || 0;
          }

          if (postCount > 0) {
            avgWatchPercent = Math.round((totalWatchTime / postCount) * 100);
          }

          // Calculate engagement rate
          const engagementRate = postCount > 0
            ? Math.round(((totalLikes + totalComments) / (totalViews || 1)) * 100)
            : 0;

          // Update user analytics
          await db.ref(`users/${uid}/stats`).update({
            totalViews: totalViews,
            totalLikes: totalLikes,
            totalComments: totalComments,
            totalPosts: postCount,
            avgWatchPercent: avgWatchPercent,
            engagementRate: engagementRate,
            avgLikesPerPost: postCount > 0 ? Math.round(totalLikes / postCount) : 0,
            avgViewsPerPost: postCount > 0 ? Math.round(totalViews / postCount) : 0,
            calculatedAt: admin.database.ServerValue.TIMESTAMP
          });

          processed++;

        } catch (userError) {
          console.error(`[Analytics] Error for user ${uid}:`, userError);
          failed++;
        }
      }

      console.log(`[Analytics] Calculated for ${processed} users, ${failed} failed`);
      return { processed, failed };

    } catch (error) {
      console.error('[Analytics] Fatal error:', error);
      throw error;
    }
  });

// Track post views when post is loaded/viewed
exports.trackPostView = functions.database
  .ref('feed/{postId}')
  .onWrite(async (change, context) => {
    const postId = context.params.postId;
    const post = change.after.val();

    if (!post) return;

    // Initialize view count if the field is genuinely missing (legacy posts created before
    // `views` existed). Checking `post.views === undefined` instead of the previous `!post.views`
    // matters: `views` is 0 (falsy) for every post from the moment it's created, so `!post.views`
    // stayed true after the "initializing" write too -- that write is itself a write to this
    // trigger's own path, re-firing onWrite, which saw `views:0` as falsy again and rewrote it
    // again, on every single future write to the post (likes, comments, anything), forever.
    if (post.views === undefined) {
      await change.after.ref.update({ views: 0 });
    }
  });

// Maintained counters for adminGetDashboard -- RTDB has no server-side count aggregation, so an
// exact totalUsers/totalPosts figure otherwise meant downloading the entire users/feed subtree on
// every dashboard load just to call .numChildren() on it (the data itself was thrown away right
// after). Keeping a running total via transaction() (atomic under concurrent creates/deletes) on
// every create/delete costs one small write per event instead, and the dashboard read becomes a
// single O(1) path lookup regardless of how large either collection grows. Backfilled once via
// admin CLI to the actual counts at the time this was introduced -- these triggers only maintain
// the running total from here on, they don't (and don't need to) reconstruct history.
exports.onUserCreatedCounter = functions.database.ref('users/{uid}').onCreate(async () => {
  await db.ref('stats/totalUsers').transaction(v => (v || 0) + 1);
});
exports.onUserDeletedCounter = functions.database.ref('users/{uid}').onDelete(async () => {
  await db.ref('stats/totalUsers').transaction(v => Math.max(0, (v || 0) - 1));
});
exports.onPostCreatedCounter = functions.database.ref('feed/{postId}').onCreate(async () => {
  await db.ref('stats/totalPosts').transaction(v => (v || 0) + 1);
});
exports.onPostDeletedCounter = functions.database.ref('feed/{postId}').onDelete(async () => {
  await db.ref('stats/totalPosts').transaction(v => Math.max(0, (v || 0) - 1));
});

// ══════════════════════════════════════════════════════════════════
// RECORD VIEW — unique views, repeat views, and watch time.
// Called from the client when a viewer finishes watching a post.
// ══════════════════════════════════════════════════════════════════
exports.recordView = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const postId = String(data.postId || '');
  let watchMs = parseInt(data.watchMs || 0);
  let completionRate = parseInt(data.completionRate || 0);
  if (!isValidDbKey(postId)) throw new functions.https.HttpsError('invalid-argument', 'Missing postId');
  if (!(watchMs >= 0) || watchMs > 600000) watchMs = 0; // cap at 10 min to reject bad values
  if (!(completionRate >= 0) || completionRate > 100) completionRate = 0;

  if (await checkViewRateLimit(uid)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many view events.');
  }

  // Per-viewer record decides unique vs repeat
  let wasFirst = false;
  await db.ref(`postViews/${postId}/${uid}`).transaction(v => {
    if (v === null) {
      wasFirst = true;
      return { firstAt: Date.now(), lastAt: Date.now(), count: 1, watchMs: watchMs };
    }
    v.count = (v.count || 0) + 1;
    v.lastAt = Date.now();
    v.watchMs = (v.watchMs || 0) + watchMs;
    return v;
  });

  // Aggregate counters on the post itself (don't count the author's own views as unique). Each
  // field uses its own transaction rather than a read-then-.update() on a separately-fetched
  // snapshot -- concurrent viewers of the same popular post would otherwise race and lose
  // increments, same bug class already fixed for redeemPoints.
  const postSnap = await db.ref(`feed/${postId}`).once('value');
  const post = postSnap.val();
  if (!post) return { success: true };
  const isOwn = post.uid === uid;
  const postRef = db.ref(`feed/${postId}`);

  if (wasFirst && !isOwn) {
    await postRef.child('views').transaction(cur => (cur || 0) + 1);
  } else if (!wasFirst) {
    await postRef.child('repeatViews').transaction(cur => (cur || 0) + 1);
  }
  if (watchMs > 0) {
    await postRef.child('watchMs').transaction(cur => (cur || 0) + watchMs);
  }

  // For You: only log the clear cases (fast skip / near-full watch) — skip the ambiguous
  // middle so the signal stays clean. Don't log the author's own views of their own post.
  if (!isOwn) {
    let type = null;
    if (completionRate >= 75) type = 'complete';
    else if (completionRate < 20) type = 'skip';
    if (type) {
      await logInteraction(uid, postId, type, getPostContentSignals(post)).catch(() => {});
    }
  }

  return { success: true, unique: wasFirst };
});

// ══════════════════════════════════════════════════════════════════
// TRENDING CALCULATION - Scheduled every 6 hours
// ══════════════════════════════════════════════════════════════════

exports.calculateTrending = functions.pubsub
  .schedule('every 6 hours')
  .onRun(async (context) => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const week = 7 * day;

    // Only ever considers posts <7 days old, but used to fetch the entire feed (every post ever
    // created) to filter that down in memory -- a full download that only grows as post history
    // grows, even though the result never needed anything older than a week. `feed` is already
    // indexed on `timestamp`, so bound the read itself to the same 7-day window instead.
    const feedSnap = await db.ref('feed').orderByChild('timestamp').startAt(now - week).once('value');
    const posts = [];

    feedSnap.forEach(child => {
      const post = child.val();
      const age = now - (post.timestamp || 0);

      if (post.status === 'verified') {
        const likes = post.likes || 0;
        const views = post.views || 0;
        const engagement = views > 0 ? (likes / views) : 0;

        // Trending score: engagement + recency boost
        const recencyBoost = Math.max(0.5, 1 - (age / week));
        const trendingScore = engagement * 100 + (likes * 0.5) + (recencyBoost * 10);

        posts.push({
          id: child.key,
          ...post,
          trendingScore: trendingScore
        });
      }
    });

    // Sort by trending score
    posts.sort((a, b) => b.trendingScore - a.trendingScore);

    // Save top 100 trending posts
    const trendingUpdate = {};
    posts.slice(0, 100).forEach((post, idx) => {
      trendingUpdate[`trending/${idx}/${post.id}`] = {
        trendingScore: post.trendingScore,
        timestamp: now
      };
    });

    await db.ref().update(trendingUpdate);
    console.log(`[Trending] Updated top ${Math.min(100, posts.length)} posts`);

    return { count: Math.min(100, posts.length) };
  });

// ══════════════════════════════════════════════════════════════════
// GET TRENDING POSTS
// ══════════════════════════════════════════════════════════════════

exports.getTrendingPosts = functions.https.onCall(async (data, context) => {
  const trendingSnap = await db.ref('trending').once('value');
  const trendingIds = [];

  trendingSnap.forEach(child => {
    trendingIds.push(...Object.keys(child.val() || {}));
  });

  if (trendingIds.length === 0) {
    return { success: true, posts: [] };
  }

  // Fetch full post data
  const posts = [];
  for (const postId of trendingIds.slice(0, 50)) {
    const postSnap = await db.ref(`feed/${postId}`).once('value');
    const post = postSnap.val();
    if (post) {
      posts.push({
        id: postId,
        ...post
      });
    }
  }

  return { success: true, posts: posts };
});

// ══════════════════════════════════════════════════════════════════
// SEARCH SYSTEM - Indexes for discovery
// ══════════════════════════════════════════════════════════════════

exports.searchUsers = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many searches. Please wait a moment.');
  }
  await addAbuseScore(uid, 1, 'search');

  const query = (data.query || '').trim().toLowerCase().substring(0, 50);

  if (!query || query.length < 2) {
    throw new functions.https.HttpsError('invalid-argument', 'Query too short');
  }

  // Scan users (capped to prevent unbounded downloads at scale)
  const usersSnap = await db.ref('users')
    .limitToFirst(500)
    .once('value');

  const results = [];
  if (usersSnap.exists()) {
    usersSnap.forEach(child => {
      const user = child.val();
      const username = (user.username || '').toLowerCase();
      if (username.includes(query)) {
        results.push({
          uid: child.key,
          username: user.username,
          pts: user.pts || 0,
          followers: user.followerCount || 0
        });
      }
    });
  }

  results.sort((a, b) => b.followers - a.followers);

  return {
    success: true,
    results: results.slice(0, 20)
  };
});

exports.searchVideos = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many searches. Please wait a moment.');
  }
  await addAbuseScore(uid, 1, 'search');

  const query = (data.query || '').trim().toLowerCase().substring(0, 50);

  if (!query || query.length < 2) {
    throw new functions.https.HttpsError('invalid-argument', 'Query too short');
  }

  // Search recent feed (capped to avoid full-table scan)
  const feedSnap = await db.ref('feed').limitToLast(500).once('value');
  const results = [];

  feedSnap.forEach(child => {
    const post = child.val();
    const missionTitle = (post.missionTitle || '').toLowerCase();
    const caption = (post.caption || '').toLowerCase();

    if (missionTitle.includes(query) || caption.includes(query)) {
      results.push({
        id: child.key,
        ...post
      });
    }
  });

  // Sort by likes (most popular first)
  results.sort((a, b) => (b.likes || 0) - (a.likes || 0));

  return {
    success: true,
    results: results.slice(0, 30)
  };
});

exports.searchHashtags = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many searches. Please wait a moment.');
  }
  await addAbuseScore(uid, 1, 'search');

  const query = (data.query || '').trim().toLowerCase().substring(0, 50);

  if (!query || query.length < 1) {
    throw new functions.https.HttpsError('invalid-argument', 'Query too short');
  }

  // Search hashtags by name
  const hashtagsSnap = await db.ref('hashtagStats').orderByChild('postCount').limitToLast(500).once('value');
  const results = [];

  hashtagsSnap.forEach(child => {
    const tag = child.key;
    const stats = child.val();

    if (tag.includes(query)) {
      results.push({
        tag: tag,
        postCount: stats.postCount || 0
      });
    }
  });

  // Sort by popularity
  results.sort((a, b) => b.postCount - a.postCount);

  return {
    success: true,
    results: results.slice(0, 20)
  };
});

// ══════════════════════════════════════════════════════════════════
// DELETE ACCOUNT - SERVER-SIDE ONLY
// ══════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════
// PUSH NOTIFICATIONS
// ══════════════════════════════════════════════════════════════════

async function sendPushTo(uid, title, body, data) {
  try {
    // Respect the user's push preference — skip if they turned notifications off.
    const prefSnap = await db.ref(`users/${uid}/pushEnabled`).once('value');
    if (prefSnap.val() === false) return false;
    const snap = await db.ref(`fcmTokens/${uid}/token`).once('value');
    const token = snap.val();
    if (!token) return false;

    await admin.messaging().send({
      token: token,
      notification: { title: title, body: body },
      data: data || {},
      webpush: {
        notification: { icon: 'https://flasharena-f35b1.web.app/icon-192.png' },
        fcmOptions: { link: 'https://flasharena-f35b1.web.app/' }
      }
    });
    return true;
  } catch (err) {
    // Remove dead tokens so we stop trying them
    if (err.code === 'messaging/registration-token-not-registered') {
      await db.ref(`fcmTokens/${uid}`).remove().catch(() => {});
    }
    console.warn(`[Push] send to ${uid} failed:`, err.message);
    return false;
  }
}

// New chat message → notify the recipient
exports.notifyNewMessage = functions.database
  .ref('chats/{chatId}/messages/{msgId}')
  .onCreate(async (snapshot, context) => {
    const msg = snapshot.val();
    if (!msg || !msg.from) return;

    const chatId = context.params.chatId;
    const recipient = chatId.split('_').find(u => u !== msg.from);
    if (!recipient) return;

    const senderSnap = await db.ref(`users/${msg.from}/username`).once('value');
    const senderName = senderSnap.val() || 'Someone';
    const preview = String(msg.text || '').slice(0, 80);

    await sendPushTo(recipient, `💬 ${senderName}`, preview, { type: 'message', chatId: chatId });
  });

// New follower → notify the followed user
exports.notifyNewFollower = functions.database
  .ref('followers/{uid}/{followerUid}')
  .onCreate(async (snapshot, context) => {
    const uid = context.params.uid;
    const followerUid = context.params.followerUid;
    if (uid === followerUid) return;

    const nameSnap = await db.ref(`users/${followerUid}/username`).once('value');
    const name = nameSnap.val() || 'Someone';

    await Promise.all([
      writeNotification(uid, 'follow', followerUid, name),
      sendPushTo(uid, '👥 New follower!', `${name} started following you`, { type: 'follower', byUid: followerUid, byUsername: name })
    ]);
  });

// Localized reminder copy. The app ships 7 languages (users/{uid}/lang); anything else falls back to
// English. What keeps a streak alive is claiming the free DAILY REWARD (claimDailyReward ->
// dailyClaimStreak), NOT completing a mission -- so the wording points at the daily reward/prize.
// (The old "Today's 3 missions are waiting. Complete them before midnight!" was doubly wrong: it
// implied you must do all three, and it pointed at missions rather than the reward that holds the
// streak.)
const PUSH_LANGS = ['en', 'he', 'es', 'ru', 'ar', 'fr', 'pt'];
const DAILY_PUSH = {
  en: { title: '⚡ Your daily reward is ready!', body: 'Claim your free daily reward to keep your streak alive 🔥' },
  he: { title: '⚡ הפרס היומי שלך מחכה!', body: 'קח את הפרס היומי החינמי כדי לשמור על הרצף שלך 🔥' },
  es: { title: '⚡ ¡Tu recompensa diaria está lista!', body: 'Reclama tu recompensa diaria gratis para mantener tu racha 🔥' },
  ru: { title: '⚡ Ваша ежедневная награда готова!', body: 'Заберите бесплатную ежедневную награду, чтобы сохранить серию 🔥' },
  ar: { title: '⚡ مكافأتك اليومية جاهزة!', body: 'احصل على مكافأتك اليومية المجانية للحفاظ على سلسلتك 🔥' },
  fr: { title: '⚡ Ta récompense quotidienne est prête !', body: 'Récupère ta récompense quotidienne gratuite pour garder ta série 🔥' },
  pt: { title: '⚡ A tua recompensa diária está pronta!', body: 'Resgata a tua recompensa diária gratuita para manter a tua sequência 🔥' }
};
const STREAK_PUSH = {
  en: { title: '🔥 Your streak is in danger!', body: "Claim today's free daily reward to keep your {n}-day streak alive" },
  he: { title: '🔥 הרצף שלך בסכנה!', body: 'קח את הפרס היומי החינמי היום כדי לשמור על רצף {n} הימים שלך' },
  es: { title: '🔥 ¡Tu racha está en peligro!', body: 'Reclama la recompensa diaria gratis de hoy para mantener tu racha de {n} días' },
  ru: { title: '🔥 Ваша серия под угрозой!', body: 'Заберите сегодняшнюю бесплатную ежедневную награду, чтобы сохранить серию из {n} дней' },
  ar: { title: '🔥 سلسلتك في خطر!', body: 'احصل على مكافأتك اليومية المجانية اليوم للحفاظ على سلسلتك المكوّنة من {n} يوم' },
  fr: { title: '🔥 Ta série est en danger !', body: "Récupère la récompense quotidienne gratuite d'aujourd'hui pour garder ta série de {n} jours" },
  pt: { title: '🔥 A tua sequência está em perigo!', body: 'Resgata a recompensa diária gratuita de hoje para manter a tua sequência de {n} dias' }
};
function pushLang(userLang) {
  const l = String(userLang || '').toLowerCase();
  return PUSH_LANGS.includes(l) ? l : 'en';
}

// Daily missions reset → morning reminder to everyone with a token
exports.dailyMissionsPush = functions.pubsub
  .schedule('0 8 * * *')
  .timeZone('Asia/Jerusalem')
  .onRun(async () => {
    const [snap, usersSnap] = await Promise.all([
      db.ref('fcmTokens').once('value'),
      db.ref('users').once('value')
    ]);
    // The same physical device's token can end up stored under more than one uid — e.g. a
    // guest session's uid plus the real account it later signed into, or any uid whose
    // fcmTokens/{uid} entry never got cleaned up. Dedup by token so that device gets one push,
    // not one per stale uid still pointing at it.
    const seenTokens = new Set();
    const sends = [];
    snap.forEach(child => {
      const token = child.val() && child.val().token;
      if (!token || seenTokens.has(token)) return;
      seenTokens.add(token);
      const lang = pushLang((usersSnap.child(child.key).val() || {}).lang);
      const copy = DAILY_PUSH[lang];
      sends.push(sendPushTo(child.key, copy.title, copy.body, { type: 'daily' }));
    });
    await Promise.all(sends);
    console.log(`[Push] Daily reminder sent to ${sends.length} users`);
  });

// Evening reminder — only for users whose DAILY-REWARD streak is alive (claimed yesterday) but who
// haven't claimed today's reward yet. Keyed on the daily-reward claim (lastDailyClaim/
// dailyClaimStreak), NOT on mission completion, because claiming the reward is what holds the streak.
exports.streakReminderPush = functions.pubsub
  .schedule('0 18 * * *')
  .timeZone('Asia/Jerusalem')
  .onRun(async () => {
    const today = getIsraelDate();
    // Yesterday's Israel date, day-accurate — same derivation claimDailyReward uses.
    const yParts = today.split('-').map(Number);
    const yDate = new Date(Date.UTC(yParts[0], yParts[1] - 1, yParts[2]) - 86400000);
    const yStr = yDate.toISOString().slice(0, 10);
    const [tokensSnap, usersSnap] = await Promise.all([
      db.ref('fcmTokens').once('value'),
      db.ref('users').once('value')
    ]);

    // Same dedup as dailyMissionsPush — a stale/orphaned uid can share a device's token with
    // the account actually signed in there, which would otherwise send that one device the
    // reminder once per uid pointing at it.
    const seenTokens = new Set();
    const sends = [];
    tokensSnap.forEach(child => {
      const uid = child.key;
      const token = child.val() && child.val().token;
      if (!token || seenTokens.has(token)) return;
      const user = usersSnap.child(uid).val() || {};
      // Streak is alive (they claimed yesterday) and today's reward is still unclaimed -> at risk.
      // If they'd already claimed today, lastDailyClaim would be `today`, not `yStr`.
      const streakAtRisk = user.lastDailyClaim === yStr && (user.dailyClaimStreak || 0) > 0;
      if (streakAtRisk) {
        seenTokens.add(token);
        const copy = STREAK_PUSH[pushLang(user.lang)];
        sends.push(sendPushTo(uid, copy.title, copy.body.replace('{n}', user.dailyClaimStreak), { type: 'streak' }));
      }
    });
    await Promise.all(sends);
    console.log(`[Push] Streak reminders sent to ${sends.length} users`);
  });

// ══════════════════════════════════════════════════════════════════
// DIRECT MESSAGES (CHAT)
// ══════════════════════════════════════════════════════════════════

function chatIdFor(a, b) {
  return [a, b].sort().join('_');
}

exports.sendMessage = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const toUid = String(data.toUid || '');
  const text = String(data.text || '').trim().slice(0, 500);
  const img = String(data.img || '').trim();
  const isImg = !text && !!img;   // image message (no text) — routed here so direct writes can be locked

  if (!toUid || toUid === uid || !isValidDbKey(toUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid recipient');
  }
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many messages. Please wait a moment.');
  }
  if (await checkActionRateLimit(uid, 'dm', 10)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Slow down — max 10 messages per minute.');
  }
  if (isImg) {
    if (img.length >= 600) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid image');
    }
  } else {
    if (!text) {
      throw new functions.https.HttpsError('invalid-argument', 'Message is empty');
    }
    if (hasHarmfulContent(text)) {
      throw new functions.https.HttpsError('invalid-argument', 'Message contains inappropriate content');
    }
  }
  await addAbuseScore(uid, 2, 'chat_message');

  // Recipient must exist and must not have blocked the sender. "DMs from people I follow
  // only" was previously enforced only in the client's openChatWith() gate — that's a UX
  // convenience, not a security boundary, so it's re-checked here too.
  const [targetSnap, senderSnap, blockSnap, dmRestrictedSnap, targetFollowsSenderSnap] = await Promise.all([
    db.ref(`users/${toUid}/username`).once('value'),
    db.ref(`users/${uid}`).once('value'),
    db.ref(`userBlocked/${toUid}/${uid}`).once('value'),
    db.ref(`users/${toUid}/privacy/dmFollowersOnly`).once('value'),
    db.ref(`follows/${toUid}/${uid}`).once('value')
  ]);
  if (!targetSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }
  if (blockSnap.exists()) {
    throw new functions.https.HttpsError('permission-denied', 'Cannot message this user');
  }
  if (dmRestrictedSnap.val() === true && !targetFollowsSenderSnap.exists()) {
    throw new functions.https.HttpsError('permission-denied', 'This user only accepts messages from people they follow');
  }
  const sender = senderSnap.val() || {};
  if (sender.blocked === true) {
    throw new functions.https.HttpsError('permission-denied', 'Account blocked');
  }

  const chatId = chatIdFor(uid, toUid);
  const msgRef = db.ref(`chats/${chatId}/messages`).push();
  const now = Date.now();
  const msg = isImg ? { from: uid, img: img, at: now } : { from: uid, text: text, at: now };
  const preview = isImg ? '📷' : text;

  const updates = {};
  updates[`chats/${chatId}/members/${uid}`] = true;
  updates[`chats/${chatId}/members/${toUid}`] = true;
  updates[`chats/${chatId}/messages/${msgRef.key}`] = msg;
  updates[`chatMeta/${uid}/${chatId}`] = {
    peerUid: toUid, peerName: targetSnap.val(), lastText: preview, lastAt: now, unread: 0
  };
  updates[`chatMeta/${toUid}/${chatId}/peerUid`] = uid;
  updates[`chatMeta/${toUid}/${chatId}/peerName`] = sender.username || 'Player';
  updates[`chatMeta/${toUid}/${chatId}/lastText`] = preview;
  updates[`chatMeta/${toUid}/${chatId}/lastAt`] = now;
  updates[`chatMeta/${toUid}/${chatId}/unread`] = admin.database.ServerValue.increment(1);

  await db.ref().update(updates);

  return { success: true, chatId: chatId, messageId: msgRef.key };
});

exports.markChatRead = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const chatId = String(data.chatId || '');
  // chatId is "uidA_uidB" — caller must be one of the two participants
  if (!chatId.split('_').includes(uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Not your chat');
  }
  await db.ref(`chatMeta/${uid}/${chatId}/unread`).set(0);
  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// STEP 2 (cont.) — server-side moderation for the remaining direct-write
// paths: general feed uploads, room posts, room chat, room mission text.
// Same shape as submitComment/sendMessage above: client uploads media
// first (Storage, already secured), then calls one of these to
// write the DB record so hasHarmfulContent() runs server-side and can't
// be bypassed. RTDB rules for feed/$postId, rooms/.../chat/$mid and
// rooms/.../posts/$pid now require data.exists() (or .write:false for
// chat), so clients can no longer create these directly.
// ══════════════════════════════════════════════════════════════════

exports.createFeedPost = functions
  .runWith({ timeoutSeconds: 120, memory: '1GB' })
  .https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const caption = String(data.caption || '').trim().slice(0, 200);
  const mediaURL = data.mediaURL ? String(data.mediaURL).slice(0, 600) : null;
  const mediaType = (data.mediaType === 'image' || data.mediaType === 'video') ? data.mediaType : null;
  const VALID_MUSIC = ['chill', 'happy', 'dreamy', 'hype'];
  const music = data.music && VALID_MUSIC.includes(String(data.music)) ? String(data.music) : null;
  const textOverlays = mediaType === 'video' ? sanitizeTextOverlays(data.textOverlays) : null;
  const roomCodeRaw = data.roomCode ? String(data.roomCode).trim() : null;
  const roomCode = (roomCodeRaw && isValidRoomCode(roomCodeRaw)) ? roomCodeRaw : null;
  const postToFeed = !roomCode || data.postToFeed !== false;

  if (!mediaURL || !mediaType) {
    throw new functions.https.HttpsError('invalid-argument', 'Media is required');
  }

  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many uploads. Please wait a moment.');
  }
  if (await checkActionRateLimit(uid, 'feed_post', 5)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Slow down — max 5 uploads per minute.');
  }

  if (hasHarmfulContent(caption)) {
    throw new functions.https.HttpsError('permission-denied', 'Caption contains prohibited content');
  }


  await addAbuseScore(uid, 3, 'feed_post');

  const userSnap = await db.ref(`users/${uid}`).once('value');
  const userData = userSnap.val();
  if (!userData) {
    throw new functions.https.HttpsError('not-found', 'User not found');
  }
  if (userData.blocked === true) {
    throw new functions.https.HttpsError('permission-denied', 'Account blocked');
  }

  let postRef = null;
  if (postToFeed) {
    postRef = db.ref('feed').push();
    await postRef.set({
      uid: uid,
      username: userData.username || 'Player',
      caption: caption,
      mediaURL: mediaURL,
      mediaType: mediaType,
      timestamp: admin.database.ServerValue.TIMESTAMP,
      views: 0,
      likes: 0,
      status: 'pending',
      isUserVideo: true,
      approved: false,
      music: music,
      textOverlays: textOverlays
    });
  }

  if (roomCode) {
    const postToRoom = async () => {
      const [bannedSnap, seqSnap] = await Promise.all([
        db.ref(`rooms/${roomCode}/banned/${uid}`).once('value'),
        db.ref(`rooms/${roomCode}/meta/missionSeq`).once('value')
      ]);
      if (bannedSnap.val() !== true) {
        const roomPost = {
          uid: uid,
          name: userData.username || 'Player',
          caption: caption,
          mediaURL: mediaURL,
          mediaType: mediaType,
          at: admin.database.ServerValue.TIMESTAMP
        };
        if (typeof seqSnap.val() === 'number') roomPost.missionSeq = seqSnap.val();
        if (textOverlays) roomPost.textOverlays = textOverlays;
        if (postRef) roomPost.feedPostId = postRef.key;
        const roomPostRef = await db.ref(`rooms/${roomCode}/posts`).push(roomPost);
        if (postRef) {
          await postRef.child('roomCrossPost').set({ roomCode: roomCode, roomPostId: roomPostRef.key });
        }
      }
    };
    if (postToFeed) {
      try { await postToRoom(); } catch (e) { console.error('[createFeedPost] room cross-post failed', e); }
    } else {
      await postToRoom();
    }
  }

  return { success: true, postId: postRef ? postRef.key : null };
});

// Guests (anonymous accounts) can chat: the app is guest-only. Still requires a signed-in uid AND a live member record
// in the room, a per-uid rate limit, the shared abuse budget, the content filter, and a room-level cap on stored messages.
const ROOM_CHAT_KEEP = 200;        // newest messages kept per room
const ROOM_CHAT_PRUNE_EVERY = 25;  // prune check runs every N messages (one read of the newest KEEP, then a bounded delete)
const ROOM_QUICK_CHAT = ['\u{1F44D}', '\u{1F44F}', '\u{1F602}', '\u{1F525}', '\u{1F62E}', '\u{1F389}', '\u2764\uFE0F', 'GG'];
exports.sendRoomChat = roomFns.https.onCall(async (data, context) => {
  // Text chat is turned off (Dec 14 2026, v273). Last version with chat: commit 4f47685.
  throw new functions.https.HttpsError('failed-precondition', 'Chat is turned off');
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const roomCode = String((data && data.roomCode) || '').trim();
  const rawText = (data && typeof data.text === 'string') ? data.text : '';
  const text = rawText.trim().slice(0, 300);

  if (!roomCode || !isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Room code required');
  }
  if (!text) {
    throw new functions.https.HttpsError('invalid-argument', 'Message is empty');
  }
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many messages. Please wait a moment.');
  }
  if (await checkActionRateLimit(uid, 'room_chat', 10)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Slow down — max 10 messages per minute.');
  }
  if (hasHarmfulContent(text)) {
    throw new functions.https.HttpsError('invalid-argument', 'Message contains prohibited content');
  }
  await addAbuseScore(uid, 2, 'room_chat');

  const [bannedSnap, memberSnap, userSnap] = await Promise.all([
    db.ref(`rooms/${roomCode}/banned/${uid}`).once('value'),
    db.ref(`rooms/${roomCode}/members/${uid}`).once('value'),
    db.ref(`users/${uid}`).once('value')
  ]);
  if (bannedSnap.val() === true) {
    throw new functions.https.HttpsError('permission-denied', 'You are banned from this room');
  }
  if (!memberSnap.exists()) {
    throw new functions.https.HttpsError('permission-denied', 'Not a member of this room');
  }
  // Public (listed) rooms: strangers can walk in, so only the fixed quick reactions are allowed there;
  // free text works only in private rooms (joined with the code). Same list as ROOM_QUICK_CHAT in index.html.
  const privSnap = await db.ref(`rooms/${roomCode}/meta/private`).once('value');
  if (privSnap.val() !== true && ROOM_QUICK_CHAT.indexOf(text) < 0) {
    throw new functions.https.HttpsError('permission-denied', 'Public rooms allow quick reactions only');
  }
  const userData = userSnap.val();   // guests have no users/ record; a real account's record may carry an admin block
  if (userData && userData.blocked === true && await isUserBlocked(uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Account blocked');
  }
  const memberName = (memberSnap.val() || {}).name;
  const name = String((userData && userData.username) || memberName || 'Player').slice(0, 40);

  await db.ref(`rooms/${roomCode}/chat`).push({
    uid: uid,
    name: name,
    text: text,
    at: admin.database.ServerValue.TIMESTAMP
  });

  // Bound the room's stored chat: rooms/{code}/chatN counts sends (server-only, no client write grant); every
  // ROOM_CHAT_PRUNE_EVERY sends, everything older than the newest ROOM_CHAT_KEEP is removed. Best-effort.
  try {
    const n = await db.ref(`rooms/${roomCode}/chatN`).transaction(v => (Number(v) || 0) + 1);
    const count = n.committed ? Number(n.snapshot.val()) : 0;
    if (count > ROOM_CHAT_KEEP && count % ROOM_CHAT_PRUNE_EVERY === 0) {
      const keep = await db.ref(`rooms/${roomCode}/chat`).orderByKey().limitToLast(ROOM_CHAT_KEEP).once('value');
      let oldestKept = null;
      keep.forEach(c => { if (oldestKept === null) oldestKept = c.key; });
      if (oldestKept !== null && keep.numChildren() >= ROOM_CHAT_KEEP) {
        const old = await db.ref(`rooms/${roomCode}/chat`).orderByKey().endBefore(oldestKept).limitToFirst(500).once('value');
        const del = {};
        old.forEach(c => { del[c.key] = null; });
        if (Object.keys(del).length) await db.ref(`rooms/${roomCode}/chat`).update(del);
      }
    }
  } catch (e) {
    console.warn('[sendRoomChat] prune', roomCode, e.message);
  }

  return { success: true };
});

// rooms/{code}/chat/$mid has .write:false in the RTDB rules -- sendRoomChat above is the only
// write path, via the Admin SDK, same as every other room-chat mutation. Removing a single bad
// message needed the same server-side path rather than a rules change opening chat up to direct
// client deletes. Host+mods only, same gate roomDeleteVideo's own rule uses for posts.
exports.roomDeleteChatMessage = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const roomCode = String(data.roomCode || '').trim();
  const messageId = String(data.messageId || '').trim();
  if (!isValidRoomCode(roomCode) || !isValidDbKey(messageId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Room code and message id required');
  }

  const [hostSnap, modSnap] = await Promise.all([
    db.ref(`rooms/${roomCode}/meta/host`).once('value'),
    db.ref(`rooms/${roomCode}/mods/${uid}`).once('value')
  ]);
  if (hostSnap.val() !== uid && modSnap.val() !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Only the host or a moderator can delete a message');
  }

  await db.ref(`rooms/${roomCode}/chat/${messageId}`).remove();
  return { success: true };
});

exports.setRoomMission = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const roomCode = String(data.roomCode || '').trim();
  if (!roomCode || !isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Room code required');
  }

  if (await checkActionRateLimit(uid, 'room_mission', 5)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Slow down — max 5 mission changes per minute.');
  }

  const metaSnap = await db.ref(`rooms/${roomCode}/meta`).once('value');
  const meta = metaSnap.val();
  if (!meta) throw new functions.https.HttpsError('not-found', 'Room not found');
  if (meta.host !== uid) throw new functions.https.HttpsError('permission-denied', 'Only the host can change the mission');

  const roomRef = db.ref(`rooms/${roomCode}`);
  const announce = async (text) => {
    if (!text || hasHarmfulContent(text)) return;
    const userData = (await db.ref(`users/${uid}`).once('value')).val() || {};
    await roomRef.child('chat').push({ uid, name: userData.username || 'Player', text: String(text).slice(0, 300), at: admin.database.ServerValue.TIMESTAMP });
  };

  // ── Delete mission ──
  if (data.deleteMission === true) {
    const targetSeq = Number(data.targetSeq);
    if (!Number.isInteger(targetSeq)) throw new functions.https.HttpsError('invalid-argument', 'targetSeq required');
    const missionsSnap = await roomRef.child('missions').once('value');
    const missions = missionsSnap.val() || {};
    if (!missions[targetSeq]) throw new functions.https.HttpsError('not-found', 'Mission not found');
    if (Object.keys(missions).length <= 1) throw new functions.https.HttpsError('failed-precondition', 'Cannot delete the last mission');
    await roomRef.child(`missions/${targetSeq}`).remove();
    if (meta.missionSeq === targetSeq) {
      const remaining = Object.keys(missions).map(Number).filter(s => s !== targetSeq).sort((a, b) => b - a);
      const newActive = remaining[0];
      await roomRef.child('meta').update({ missionSeq: newActive, mission: missions[newActive].text });
    }
    return { success: true };
  }

  // ── Switch active mission ──
  if (data.switchMission === true) {
    const targetSeq = Number(data.targetSeq);
    if (!Number.isInteger(targetSeq)) throw new functions.https.HttpsError('invalid-argument', 'targetSeq required');
    const mSnap = await roomRef.child(`missions/${targetSeq}`).once('value');
    const m = mSnap.val();
    if (!m) throw new functions.https.HttpsError('not-found', 'Mission not found');
    await roomRef.child('meta').update({ missionSeq: targetSeq, mission: m.text });
    await announce(data.announceText);
    return { success: true };
  }

  // ── Add / Edit mission (requires mission text) ──
  const mission = String(data.mission || '').trim().slice(0, 140);
  if (!mission) throw new functions.https.HttpsError('invalid-argument', 'Mission text required');
  if (hasHarmfulContent(mission) || hasProfanity(mission)) {
    throw new functions.https.HttpsError('invalid-argument', 'Mission text contains prohibited content');
  }

  // ── Edit existing mission ──
  if (data.editMission === true) {
    const targetSeq = Number(data.targetSeq);
    if (!Number.isInteger(targetSeq)) throw new functions.https.HttpsError('invalid-argument', 'targetSeq required');
    const exists = (await roomRef.child(`missions/${targetSeq}`).once('value')).exists();
    if (!exists && meta.missionSeq === targetSeq) {
      await roomRef.child('meta/mission').set(mission);
    } else if (!exists) {
      throw new functions.https.HttpsError('not-found', 'Mission not found');
    } else {
      await roomRef.child(`missions/${targetSeq}/text`).set(mission);
      if (meta.missionSeq === targetSeq) await roomRef.child('meta/mission').set(mission);
    }
    await announce(data.announceText);
    return { success: true, changed: true };
  }

  // ── Add new mission ──
  if (data.addMission === true) {
    const missionsSnap = await roomRef.child('missions').once('value');
    const missions = missionsSnap.val() || {};
    const keys = Object.keys(missions).map(Number);
    if (keys.length === 0 && meta.mission && meta.missionSeq) {
      await roomRef.child(`missions/${meta.missionSeq}`).set({ text: meta.mission, at: admin.database.ServerValue.TIMESTAMP });
      keys.push(meta.missionSeq);
    }
    if (keys.length >= 10) throw new functions.https.HttpsError('resource-exhausted', 'Maximum 10 missions per room');
    const maxKey = keys.length > 0 ? Math.max(...keys) : (typeof meta.missionSeq === 'number' ? meta.missionSeq : 0);
    const newSeq = maxKey + 1;
    await roomRef.child(`missions/${newSeq}`).set({ text: mission, at: admin.database.ServerValue.TIMESTAMP });
    await roomRef.child('meta').update({ mission: mission, missionSeq: newSeq });
    await announce(data.announceText);
    return { success: true, seq: newSeq };
  }

  // ── Legacy fallback: newMission true/false ──
  const changed = mission !== meta.mission;
  await roomRef.child('meta/mission').set(mission);
  if (data.newMission === true) {
    const missionsSnap = await roomRef.child('missions').once('value');
    const missions = missionsSnap.val() || {};
    const legacyKeys = Object.keys(missions).map(Number);
    if (legacyKeys.length === 0 && meta.mission && meta.missionSeq) {
      await roomRef.child(`missions/${meta.missionSeq}`).set({ text: meta.mission, at: admin.database.ServerValue.TIMESTAMP });
      legacyKeys.push(meta.missionSeq);
    }
    const legacyMax = legacyKeys.length > 0 ? Math.max(...legacyKeys) : (typeof meta.missionSeq === 'number' ? meta.missionSeq : 0);
    const newSeq = legacyMax + 1;
    await roomRef.child('meta/missionSeq').set(newSeq);
    await roomRef.child(`missions/${newSeq}`).set({ text: mission, at: admin.database.ServerValue.TIMESTAMP });
  }
  if (changed) await announce(data.announceText);
  return { success: true, changed };
});

// Powers the "Popular rooms" quick-join list on the Missions tab. roomMemberCounts/{code} is a
// maintained counter (see onRoomMemberJoined/onRoomMemberLeft below), not a full scan of rooms/ --
// that used to read every room's entire chat history and post list server-side just to rank 3 rows
// by member count, which gets more expensive with every room that exists, independent of how big
// any single one is. Not writable or readable by clients at all (no rule for it -- root is
// deny-by-default, only the Admin SDK touches it), so no rule changes needed to add it.
exports.getTopRooms = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  // Rooms are fully off-limits to guests now -- including just browsing which ones are active.
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  // Up to 20 highest-population rooms; the client shows the first 5 and expands to the rest.
  const countsSnap = await db.ref('roomMemberCounts').orderByValue().limitToLast(20).once('value');
  const codes = [];
  countsSnap.forEach(child => { if ((child.val() || 0) > 0) codes.push(child.key); });
  codes.reverse();   // orderByValue()/limitToLast ascends -- highest count first

  const metas = await Promise.all(codes.map(code => db.ref(`rooms/${code}/meta`).once('value')));
  const list = codes.map((code, i) => {
    const meta = metas[i].val() || {};
    return {
      code: code,
      name: String(meta.name || '').slice(0, 40),
      mission: String(meta.mission || '').slice(0, 140),
      hostName: String(meta.hostName || '').slice(0, 40),
      memberCount: countsSnap.child(code).val() || 0,
      private: !!meta.private
    };
  }).filter(r => (r.name || r.mission || r.hostName) && !r.private);   // meta gone (room deleted) but counter hadn't caught up yet

  return { rooms: list };
});

// ── roomList/{code}: the public landing list (written once by the creating client, see the roomList rules) ──
// The server owns c (member count) and g (current game type) on it. Every write here is a transaction that
// only touches an entry that already exists: a missing entry (private room, deleted room) stays missing.
// Returning null when cur is null is deliberate: the first run of a transaction can see an uncached null, and
// returning undefined there would abort without ever asking the server; null re-runs with the real value.
async function roomListPatch(roomCode, patch) {
  if (!isValidRoomCode(roomCode)) return;
  await db.ref(`roomList/${roomCode}`).transaction(cur => {
    if (cur === null || typeof cur !== 'object') return cur;
    const next = Object.assign({}, cur);
    Object.keys(patch).forEach(k => { if (patch[k] === null || patch[k] === undefined) delete next[k]; else next[k] = patch[k]; });
    return next;
  });
}
async function roomListSyncCount(roomCode, count) {
  if (count === undefined) count = (await db.ref(`rooms/${roomCode}/members`).once('value')).numChildren();
  await roomListPatch(roomCode, { c: count });
}

// Room names. Same character rule as rooms/$code/meta/name in FIREBASE_RULES_PRODUCTION.json (1-24 UTF-16 units,
// none of . # $ / [ ], no leading/trailing/double space), plus what the rules regex cannot express: no control or
// invisible format characters (bidi overrides, zero-width), and whitespace already collapsed. The client must send
// roomNameNormalize(name) so a legitimate name never differs from its normalized form.
const ROOM_NAME_MAX = 24;
function roomNameNormalize(s) {
  return String(s == null ? '' : s).replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
}
function roomNameProblem(name) {
  if (typeof name !== 'string' || !name) return 'empty';
  if (name.length > ROOM_NAME_MAX) return 'too-long';
  if (/[.#$/\[\]]/.test(name)) return 'bad-chars';
  if (roomNameNormalize(name) !== name) return 'bad-spacing';
  return null;
}

// roomMemberCounts/{code} is the maintained index getTopRooms reads instead of scanning rooms/ --
// see its own comment. Kept in sync by these two triggers rather than derived from
// rooms/{code}/members' own child count at read time, for the same reason totalPosts/totalUsers
// elsewhere in this file are counters and not live counts: paying the small write-time cost here
// beats paying a full scan on every read.
exports.onRoomMemberJoined = functions.database
  .ref('rooms/{roomCode}/members/{uid}')
  .onCreate(async (snap, context) => {
    const roomCode = context.params.roomCode;
    const joinedUid = context.params.uid;
    await db.ref(`roomMemberCounts/${roomCode}`).transaction(v => (v || 0) + 1);
    // Cancel any pending empty-room cleanup (see onRoomMemberLeft/cleanupEmptyRooms) -- someone
    // is here now, whether that's a genuine new member or the same person reconnecting after a
    // brief drop.
    await db.ref(`rooms/${roomCode}/meta/emptySince`).remove().catch(() => {});
    // If the host is who just (re)joined, cancel any pending handoff too (see onRoomMemberLeft/
    // cleanupEmptyRooms) -- they're back, so no reason to hand their room off to someone else.
    const hostSnap = await db.ref(`rooms/${roomCode}/meta/host`).once('value');
    if (hostSnap.val() === joinedUid) {
      await db.ref(`rooms/${roomCode}/meta/hostAwaySince`).remove().catch(() => {});
    }
    // The landing list's member count: set to the real count (not +1), since the creator's member record is
    // written in the same update as the list entry.
    await roomListSyncCount(roomCode).catch(e => console.error('[onRoomMemberJoined] roomList count', roomCode, e.message));
  });

// A member leaving without a clean roomClose() call -- the app killed, crashed, network dropped,
// battery died -- is normal, everyday mobile behavior, not a rare edge case, and gets more likely
// the more people are in a room. onDisconnect() (registered client-side in roomOpen()) is what
// actually removes them when that happens, since no client code runs after the connection is
// gone -- this reacts to that removal (or an ordinary graceful leave/kick, same trigger either
// way): keeps host handoff and empty-room cleanup working even when nobody's own client is around
// to run it. Centralizing this server-side (rather than only in the leaving client's own
// roomClose(), which is what this replaces) closes the real gap: an abrupt host disconnect used
// to never reassign at all, permanently stranding the room with a phantom host -- no one could
// ever set the mission or gain mod again.
exports.onRoomMemberLeft = functions.database
  .ref('rooms/{roomCode}/members/{uid}')
  .onDelete(async (snap, context) => {
    const roomCode = context.params.roomCode;
    const leftUid = context.params.uid;

    const countRef = db.ref(`roomMemberCounts/${roomCode}`);
    const countTxn = await countRef.transaction(v => Math.max(0, (v || 0) - 1));
    const remaining = countTxn.committed ? (countTxn.snapshot.val() || 0) : null;

    const membersSnap = await db.ref(`rooms/${roomCode}/members`).once('value');
    await roomListSyncCount(roomCode, membersSnap.numChildren()).catch(e => console.error('[onRoomMemberLeft] roomList count', roomCode, e.message));
    if (!membersSnap.exists() || membersSnap.numChildren() === 0) {
      // Used to delete the room right here -- but this fires from the SAME onDisconnect() that
      // fires from a briefly backgrounded app (confirmed live: Android can drop a backgrounded
      // WebView's RTDB connection within ~10s, well before anyone would call themselves "gone"),
      // not just a deliberate leave. That wiped a solo host's entire room -- meta, every video in
      // it -- the moment they switched apps for a few seconds. Mark it instead; cleanupEmptyRooms
      // below does the actual delete, and only once it's stayed empty for a real grace period.
      // onRoomMemberJoined clears this the instant anyone (including the same person reconnecting)
      // shows back up.
      await db.ref(`rooms/${roomCode}/meta/emptySince`).set(admin.database.ServerValue.TIMESTAMP).catch(() => {});
      return;
    }
    // Defensive resync -- the counter should already match membersSnap's real count, but if it
    // ever drifted (a missed trigger, a transaction that lost its race), correct it here rather
    // than let a wrong number linger and skew the popular-rooms ranking indefinitely.
    if (remaining !== null && remaining !== membersSnap.numChildren()) {
      await countRef.set(membersSnap.numChildren()).catch(() => {});
    }

    const metaSnap = await db.ref(`rooms/${roomCode}/meta`).once('value');
    const meta = metaSnap.val();
    if (!meta || meta.host !== leftUid) return;   // not the host leaving -- nothing else to do

    // Used to hand the room off to another member right here, immediately -- but this fires from
    // the same onDisconnect() a briefly backgrounded app triggers within seconds (see above), not
    // just a deliberate leave. Confirmed live with two accounts: switching apps for a few seconds
    // as host instantly and permanently demoted them and promoted someone else, crown and all,
    // with no way back even the moment they returned. Mark it instead; cleanupEmptyRooms below
    // does the actual handoff, and only once it's stayed marked for a real grace period.
    // onRoomMemberJoined clears this the instant the same host reconnects.
    await db.ref(`rooms/${roomCode}/meta/hostAwaySince`).set(admin.database.ServerValue.TIMESTAMP).catch(() => {});
  });

// The landing list's "now playing" label: g = games/current/type while a game is inviting/active/scoring, absent
// otherwise. Reads status and type fresh (not change.after) so out-of-order invocations still settle on the latest
// state. Covers every room game (the start flow writes type and status in one update) without touching game code.
const ROOM_LIST_LIVE_STATUSES = ['inviting', 'active', 'scoring'];
exports.onRoomGameStatus = functions.database
  .ref('rooms/{roomCode}/games/current/status')
  .onWrite(async (change, context) => {
    const roomCode = context.params.roomCode;
    const status = (await db.ref(`rooms/${roomCode}/games/current/status`).once('value')).val();
    let g = null;
    if (ROOM_LIST_LIVE_STATUSES.includes(status)) {
      const type = (await db.ref(`rooms/${roomCode}/games/current/type`).once('value')).val();
      if (typeof type === 'string' && /^[a-z]{1,12}$/.test(type)) g = type;
    }
    await roomListPatch(roomCode, { g });
  });

// Backstop for what the rules cannot check on a room name: harmful content, control / invisible characters,
// unnormalized spacing. The room is renamed to "Room <code>" (claimed if that name is free), its list entry
// follows, and the old name's claim is freed. A legitimate client never trips this; the room may show the
// original name for the second or two before it runs.
exports.onRoomMetaCreated = functions.database
  .ref('rooms/{roomCode}/meta')
  .onCreate(async (snap, context) => {
    const roomCode = context.params.roomCode;
    const name = (snap.val() || {}).name;
    if (typeof name !== 'string' || !isValidRoomCode(roomCode)) return null;   // e.g. a meta/emptySince write on a deleted room
    if (!roomNameProblem(name) && !hasHarmfulContent(name)) return null;
    const newName = 'Room ' + roomCode;
    const newKey = newName.toLowerCase();
    await db.ref(`roomNames/${newKey}`).transaction(cur => (cur === null || cur === roomCode) ? roomCode : undefined).catch(() => null);
    const oldKey = name.toLowerCase();
    let oldClaim = null;
    try { oldClaim = (await db.ref('roomNames').child(oldKey).once('value')).val(); } catch (e) { /* not a valid key: nothing was claimed */ }
    const updates = { [`rooms/${roomCode}/meta/name`]: newName };
    if (oldClaim === roomCode && oldKey !== newKey) updates[`roomNames/${oldKey}`] = null;
    await db.ref().update(updates);
    await roomListPatch(roomCode, { n: newName });
    console.log(`[onRoomMetaCreated] renamed room ${roomCode}`);
    return null;
  });

// ══════════════════════════════════════════════════════════════════
// ROOM CLEANUP -- SCHEDULED. Does the two things onRoomMemberLeft only marks for: deletes a room
// that's stayed empty past the grace period, and hands off a room whose host has stayed away past
// it -- both re-checked fresh against current members here rather than trusting the original mark,
// since that's what actually destroys data or takes someone's host status.
// ══════════════════════════════════════════════════════════════════
// Grace period between "marked" and "actually eligible" -- long enough to outlast a briefly
// backgrounded app or a transient reconnect, short enough that a genuinely abandoned room (or an
// actually-gone host) doesn't linger for long. onRoomMemberJoined clears both markers the moment
// the relevant person rejoins, which is what actually protects a room/host someone is still using
// -- this sweep only ever acts on ones that stayed marked the whole time.
const ROOM_EMPTY_GRACE_MS = 5 * 60 * 1000;
const ROOM_ABSOLUTE_TTL_MS = 24 * 60 * 60 * 1000;
// Wizard Duel (games/wiz.js, no server judge): the latest round end, and the standings the host would have written (same order as WizNet.resolve)
function wizLastActivity(wz) {
  let t = (wz && wz.cfg && typeof wz.cfg.t0 === 'number') ? wz.cfg.t0 : 0;
  const e = (wz && wz.e) || {};
  Object.keys(e).forEach(n => { if (e[n] && typeof e[n].at === 'number' && e[n].at > t) t = e[n].at; });
  return t;
}
function wizStandings(wz) {
  const P = (wz && wz.cfg && wz.cfg.players) || {}, E = (wz && wz.e) || {}, D = (wz && wz.d) || {}, L = (wz && wz.l) || {}, rows = {};
  Object.keys(P).forEach(u => { rows[u] = { uid: u, i: P[u].i || 0, name: String(P[u].name || '').slice(0, 40), wins: 0, kills: 0, deaths: 0, left: !!L[u] }; });
  if (!Object.keys(rows).length) return null;
  Object.keys(E).forEach(n => { const w = E[n] && E[n].w; if (w && rows[w]) rows[w].wins++; });
  Object.keys(D).forEach(v => { if (!rows[v]) return; Object.keys(D[v] || {}).forEach(n => { const x = D[v][n]; if (!x) return; rows[v].deaths++; if (x.by && x.by !== v && rows[x.by]) rows[x.by].kills++; }); });
  const list = Object.keys(rows).map(u => rows[u]).sort((a, b) => (b.wins - a.wins) || (b.kills - a.kills) || (a.deaths - b.deaths) || (a.i - b.i));
  let rank = 0, prev = null;
  list.forEach((x, k) => { if (!prev || x.wins !== prev.wins || x.kills !== prev.kills) rank = k + 1; x.rank = rank; prev = x; });
  const winners = list[0].wins > 0 ? list.filter(x => x.rank === 1).map(x => x.uid) : [];
  return { ranking: list.map(x => ({ uid: x.uid, name: x.name, score: x.wins, kills: x.kills, deaths: x.deaths, left: x.left, rank: x.rank })), winners, rounds: Object.keys(E).length, endedEarly: true };
}
exports.cleanupEmptyRooms = functions.pubsub.schedule('every 5 minutes').onRun(async (context) => {
  // roomNames / roomList are read BEFORE rooms: a client creates claim + list entry + meta in one atomic update,
  // so every claim or entry in these snapshots has its meta in the later rooms snapshot unless it is really orphaned.
  const [namesSnap, listSnap] = await Promise.all([db.ref('roomNames').once('value'), db.ref('roomList').once('value')]);
  const roomNamesVal = namesSnap.val() || {};
  const roomsSnap = await db.ref('rooms').once('value');
  const now = Date.now();
  let deleted = 0, handedOff = 0;
  const updates = {};
  // Mini-game drawings are Storage files, so nulling the room's RTDB node doesn't remove them --
  // collect them here and delete the actual files alongside it. finishRoomGame already clears the
  // losers and the previous winner as each game ends; this catches whatever a room still holds
  // when it dies (the current winner, or a game abandoned mid-round).
  const orphanedDrawings = [];

  roomsSnap.forEach(roomChild => {
    const room = roomChild.val() || {};
    const meta = room.meta || {};
    const members = room.members || {};
    const memberCount = Object.keys(members).length;
    const hasMembers = memberCount > 0;

    const age = meta.createdAt ? (now - meta.createdAt) : 0;
    if (age >= ROOM_ABSOLUTE_TTL_MS) {
      updates[`rooms/${roomChild.key}`] = null;
      updates[`roomMemberCounts/${roomChild.key}`] = null;
      updates[`roomList/${roomChild.key}`] = null;
      if (meta.name && roomNamesVal[String(meta.name).toLowerCase()] === roomChild.key) updates[`roomNames/${String(meta.name).toLowerCase()}`] = null;
      const games = room.games || {};
      const drawings = (games.current && games.current.drawings) || {};
      Object.keys(drawings).forEach(k => { if (drawings[k] && isRoomDrawingUrl(drawings[k].url, roomChild.key, k)) orphanedDrawings.push(drawings[k].url); });
      if (isRoomDrawingUrl(games.lastWinnerUrl, roomChild.key, null)) orphanedDrawings.push(games.lastWinnerUrl);
      updates[`memoryDecks/${roomChild.key}`] = null;
      deleted++;
      return;
    }

    // A room with no members and no emptySince marker is a ghost (no member-leave trigger ever ran for it, e.g. one created
    // before the rules required the creator member record) -- or a room whose last member left a moment ago and whose
    // onRoomMemberLeft has not written emptySince yet. Mark it (never delete it in the same run): the delete below happens on a
    // later run, once the mark is ROOM_EMPTY_GRACE_MS old and the room is still memberless. A join in between clears the mark.
    if (!hasMembers && !meta.emptySince && typeof meta.createdAt === 'number' && (now - meta.createdAt) >= ROOM_EMPTY_GRACE_MS) {
      updates[`rooms/${roomChild.key}/meta/emptySince`] = now;
      return;
    }
    if (!hasMembers && meta.emptySince && (now - meta.emptySince) >= ROOM_EMPTY_GRACE_MS) {
      updates[`rooms/${roomChild.key}`] = null;
      updates[`roomMemberCounts/${roomChild.key}`] = null;
      updates[`roomList/${roomChild.key}`] = null;
      // Free the unique-name reservation so a deleted room's name becomes available again.
      if (meta.name && roomNamesVal[String(meta.name).toLowerCase()] === roomChild.key) updates[`roomNames/${String(meta.name).toLowerCase()}`] = null;
      const games = room.games || {};
      const drawings = (games.current && games.current.drawings) || {};
      Object.keys(drawings).forEach(k => { if (drawings[k] && isRoomDrawingUrl(drawings[k].url, roomChild.key, k)) orphanedDrawings.push(drawings[k].url); });
      if (isRoomDrawingUrl(games.lastWinnerUrl, roomChild.key, null)) orphanedDrawings.push(games.lastWinnerUrl);
      updates[`memoryDecks/${roomChild.key}`] = null;
      deleted++;
      return;   // room is gone -- no point also considering it for handoff below
    }

    if (meta.hostAwaySince && (now - meta.hostAwaySince) >= ROOM_EMPTY_GRACE_MS) {
      if (members[meta.host]) {
        // The host is actually back (its onRoomMemberJoined write and this sweep raced) --
        // nothing to do, just drop the stale marker.
        updates[`rooms/${roomChild.key}/meta/hostAwaySince`] = null;
        return;
      }
      let best = null;
      Object.keys(members).forEach(uid => {
        const v = members[uid] || {};
        const at = v.at || 0;
        if (!best || at < best.at) best = { uid, name: v.name || '?', at };
      });
      if (best) {
        updates[`rooms/${roomChild.key}/meta/host`] = best.uid;
        updates[`rooms/${roomChild.key}/meta/hostName`] = best.name;
        if (listSnap.child(roomChild.key).exists()) updates[`roomList/${roomChild.key}/h`] = best.name;   // only cleanup deletes list entries, so this cannot recreate one
      }
      updates[`rooms/${roomChild.key}/meta/hostAwaySince`] = null;
      handedOff++;
    }
  });

  // Orphan sweep: list entries and name claims whose room is gone (or is being deleted in this run).
  const roomGoneOrDying = (code) => !isValidRoomCode(code) || !roomsSnap.child(code).child('meta').exists() || updates[`rooms/${code}`] === null;
  let orphans = 0;
  listSnap.forEach(entry => {
    if (roomGoneOrDying(entry.key) && updates[`roomList/${entry.key}`] !== null) { updates[`roomList/${entry.key}`] = null; orphans++; }
  });
  Object.keys(roomNamesVal).forEach(key => {
    const code = roomNamesVal[key];
    if ((typeof code !== 'string' || roomGoneOrDying(code)) && updates[`roomNames/${key}`] !== null) { updates[`roomNames/${key}`] = null; orphans++; }
  });

  // Auto-finish stuck games: if a game has been 'active' or 'inviting' for over 5 minutes,
  // force it to 'finished' so the room doesn't stay stuck when the host disconnects mid-game.
  let stuckGames = 0;
  const GAME_TIMEOUT_MS = 5 * 60 * 1000;
  // Server-judged room matches (Dig) nobody finished (every phone died): judge and pay them exactly as finishDigGame would.
  // Rooms being deleted above are skipped; a room handled here is left out of the generic timeout below.
  const digRooms = {};
  roomsSnap.forEach(roomChild => {
    if (updates[`rooms/${roomChild.key}`] === null) return;
    const room = roomChild.val() || {};
    if (ROOM_MATCH_GAMES.some(G => roomMatchSweepAction(G, room, now))) digRooms[roomChild.key] = room;
  });
  let digFinished = 0;
  for (const G of ROOM_MATCH_GAMES) digFinished += await sweepRoomMatches(G, digRooms, now);
  roomsSnap.forEach(roomChild => {
    if (updates[`rooms/${roomChild.key}`] === null) return;
    if (digRooms[roomChild.key]) return;
    const room = roomChild.val() || {};
    const game = room.games && room.games.current;
    if (!game) return;
    if (game.status !== 'active' && game.status !== 'inviting') return;
    // A memory game's last real flip (memory.act) is its activity clock: it runs far longer than 5 minutes in total.
    let startedAt = (game.type === 'memory' && game.memory && game.memory.act) || game.drawStartedAt || game.startedAt || 0;
    // Wizard Duel has endless rounds: its clock is the last round's end (e/<n>.at), so only a match where no round ended for 5 minutes is stuck
    if (game.type === 'wiz' && game.status === 'active') startedAt = Math.max(startedAt, wizLastActivity(room.wiz));
    if (startedAt && (now - startedAt) >= GAME_TIMEOUT_MS) {
      updates[`rooms/${roomChild.key}/games/current/status`] = 'finished';
      updates[`rooms/${roomChild.key}/games/current/finishedAt`] = admin.database.ServerValue.TIMESTAMP;
      if (game.type === 'wiz' && game.status === 'active') { const wr = wizStandings(room.wiz); if (wr) updates[`rooms/${roomChild.key}/games/current/wizResult`] = wr; }
      if (game.type === 'carlly') updates[`carllyWords/${roomChild.key}`] = null;
      if (game.type === 'memory') updates[`memoryDecks/${roomChild.key}`] = null;
      stuckGames++;
    }
  });

  if (Object.keys(updates).length > 0) await db.ref().update(updates);
  if (orphanedDrawings.length) {
    await Promise.allSettled(orphanedDrawings.map(u => deleteFirebaseStorageUrl(u)));
  }
  console.log(`[cleanupEmptyRooms] Deleted ${deleted} room(s), handed off ${handedOff} host(s), removed ${orphanedDrawings.length} drawing file(s), timed out ${stuckGames} game(s), finished ${digFinished} dig match(es), swept ${orphans} orphaned list entr(ies)/name claim(s)`);
  return { deleted, handedOff, stuckGames, digFinished, orphans };
});

// ══════════════════════════════════════════════════════════════════
// ROOM MINI-GAME — finish + award (drawing game)
// ══════════════════════════════════════════════════════════════════
// The one place a room game is allowed to end. The host's client asks for it, but every decision
// that matters is made here from the stored data: who won, what they scored, and whether points
// were already handed out. Deliberately NOT "client tells us the winner, we pay them" -- the host
// is an ordinary user, and scores/ is the only thing they're trusted to write (1..10, and never
// for themselves-as-scorer -- see the games rules in FIREBASE_RULES_PRODUCTION.json). Recomputing
// the winner here means a tampered host client can't nominate an arbitrary uid, and pointsAwarded
// (which has no client write grant at all) means it can't pay the same winner twice by retrying.
const ROOM_GAME_WIN_POINTS = 100;

// Highest score wins. A tie goes to whoever submitted their drawing first -- deterministic, and it
// rewards the faster of two equally-rated drawings rather than picking by uid order.
function pickRoomGameWinner(game) {
  const joined = game.joined || {};
  const removed = game.removed || {};
  const drawings = game.drawings || {};
  const scores = game.scores || {};
  let best = null;
  Object.keys(joined).forEach(uid => {
    if (removed[uid]) return;                       // pulled from the game by the host
    const drawing = drawings[uid];
    if (!drawing || !drawing.url) return;           // never submitted -- can't win
    const score = Number(scores[uid]);
    if (!Number.isFinite(score) || score < 1) return; // host never scored this one
    const at = Number(drawing.at) || 0;
    if (!best || score > best.score || (score === best.score && at < best.at)) {
      best = { uid, score, at, url: drawing.url, name: (joined[uid] && joined[uid].name) || '' };
    }
  });
  return best;
}
exports.pickRoomGameWinner = pickRoomGameWinner; // exposed only for the test script, not a callable

// ══════════════════════════════════════════════════════════════════
// ROOM MEMORY GAME -- server-authoritative (one callable, memoryMove: start / flip / skip)
// ══════════════════════════════════════════════════════════════════
// The deck (which face is under which card) lives at memoryDecks/<code>, a root path no client rule grants, so
// it is unreadable to every client; a card's face only becomes public when the server flips it into
// rooms/<code>/games/current/memory.up / .got. All the game rules are in the pure function memoryApply (unit-tested
// without an emulator, see test-memory-core.js); memoryMove is only validation, rate limits, reads, the
// transaction and the post-commit cleanup. Memory pays NO points to anybody (finishRoomGame never pays it either).
const crypto = require('crypto');
const MEMORY_PAIR_CHOICES = [6, 8, 10, 12];
const MEMORY_MAX_PLAYERS = 4;
const MEMORY_REVEAL_MS = 800;          // after any action, the next first-flip waits so everyone sees the previous reveal
const MEMORY_TURN_MS = 20000;          // idle limit of the player whose turn it is
const MEMORY_ABSENT_TURN_MS = 5000;    // idle limit when the player whose turn it is has left / was removed

// Fisher-Yates; rng(n) returns an integer in [0, n) (injectable for tests, crypto by default).
function memoryShuffle(arr, rng) {
  const r = rng || ((n) => crypto.randomInt(n));
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = r(i + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

// RTDB hands back an object with dense integer keys (0,1,2...) as an ARRAY; read every map-like field through this.
function memoryMap(x) {
  const o = {};
  if (x && typeof x === 'object') Object.keys(x).forEach(k => { if (x[k] !== null && x[k] !== undefined) o[k] = x[k]; });
  return o;
}

// players = [{uid, name}] (2..4), n = pairs, sa = games/current/startedAt. Returns the public memory node and the private deck.
function memoryNewGame(players, n, sa, now, rng) {
  const faces = [];
  for (let i = 0; i < n; i++) faces.push(i, i);
  const order = memoryShuffle(players.map(p => p.uid), rng);
  const names = {}, scores = {};
  players.forEach(p => { names[p.uid] = String(p.name || '').slice(0, 40); scores[p.uid] = 0; });
  return {
    memory: { v: 1, sa, n, order, names, turn: 0, turnAt: now, act: now, up: null, scores, last: null },
    deck: { sa, deck: memoryShuffle(faces, rng) }
  };
}

// Winner(s) from the public node: highest score, first top scorer in turn order is winnerUid, ties share the win
// (names joined with ' & ', max 40 chars). Players who left still count. Nobody scored -> null (no winner).
function memoryWinner(memory) {
  if (!memory) return null;
  const order = Array.isArray(memory.order) ? memory.order : [];
  const scores = memoryMap(memory.scores), names = memoryMap(memory.names);
  let top = 0;
  order.forEach(u => { top = Math.max(top, Number(scores[u]) || 0); });
  if (top < 1) return null;
  const uids = order.filter(u => (Number(scores[u]) || 0) === top);
  return { uid: uids[0], uids, score: top, name: uids.map(u => names[u] || '?').join(' & ').slice(0, 40) };
}

function memoryFinish(s, now) {
  s.memory.up = null;
  const w = memoryWinner(s.memory);
  s.status = 'finished';
  s.finishedAt = now;
  s.pointsAwarded = true;
  if (w) { s.winnerUid = w.uid; s.winnerName = w.name; s.winnerScore = w.score; }
  delete s.joined; delete s.scores; delete s.removed;   // same consumption as finishRoomGame; games/current/memory is kept for the final scoreboard
}

// state = games/current (incl. memory), deck = memoryDecks/<code>, op = {op:'flip', idx} | {op:'skip', turnAt},
// present = map of the room's current member uids (a player is "present" if a member and not in state.removed).
// Pure: never mutates its inputs. Returns {ok:true, state, face?, finished} or {ok:false, error:{code, message}}.
function memoryApply(state, deck, op, uid, now, present) {
  const fail = (code, message) => ({ ok: false, error: { code, message } });
  if (!state || state.type !== 'memory') return fail('failed-precondition', 'Not a memory game');
  if (state.status !== 'active') return fail('failed-precondition', 'Game is not active');
  const m0 = state.memory;
  if (!m0 || typeof m0 !== 'object' || m0.sa !== state.startedAt || !Number.isInteger(m0.n) || m0.n < 1
      || typeof m0.turnAt !== 'number' || !Array.isArray(m0.order) || m0.order.length < 2
      || !Number.isInteger(m0.turn) || m0.turn < 0 || m0.turn >= m0.order.length) {
    return fail('failed-precondition', 'Game state mismatch');
  }
  if (!deck || deck.sa !== m0.sa || !Array.isArray(deck.deck) || deck.deck.length !== 2 * m0.n) {
    return fail('failed-precondition', 'Deck mismatch');
  }
  if (!op || typeof op !== 'object') return fail('invalid-argument', 'Bad op');
  const removed = state.removed || {};
  const isPresent = (u) => !!(present && present[u]) && !removed[u];
  if (!isPresent(uid)) return fail('permission-denied', 'Not an active member of this room');
  if (m0.order.indexOf(uid) < 0) return fail('permission-denied', 'Not a player in this game');

  const s = JSON.parse(JSON.stringify(state));
  const m = s.memory;
  const up = memoryMap(m.up), got = memoryMap(m.got);
  m.scores = memoryMap(m.scores);
  const order = m.order;
  const total = 2 * m.n;
  const nextPresent = (from) => {
    for (let k = 1; k <= order.length; k++) { const i = (from + k) % order.length; if (isPresent(order[i])) return i; }
    return from;
  };
  const curUid = order[m.turn];

  if (op.op === 'flip') {
    const idx = op.idx;
    if (!Number.isInteger(idx) || idx < 0 || idx >= total) return fail('invalid-argument', 'Bad card index');
    if (uid !== curUid) return fail('failed-precondition', 'Not your turn');
    if (got[idx] !== undefined) return fail('failed-precondition', 'Card already matched');
    if (up[idx] !== undefined) return fail('failed-precondition', 'Card already face up');
    const upKeys = Object.keys(up);
    if (upKeys.length === 0 && now < m.turnAt + MEMORY_REVEAL_MS) return fail('failed-precondition', 'Too soon');
    if (upKeys.length > 1) return fail('failed-precondition', 'Game state mismatch');
    const face = deck.deck[idx];
    m.turnAt = now;
    m.act = now;
    let finished = false;
    if (upKeys.length === 0) {
      up[idx] = face;
      m.up = up;
    } else {
      const a = Number(upKeys[0]), fa = up[upKeys[0]];
      const hit = fa === face;
      m.last = { a, b: idx, fa, fb: face, hit, by: uid, at: now };
      m.up = null;
      if (hit) {
        got[a] = fa; got[idx] = face;
        m.scores[uid] = (Number(m.scores[uid]) || 0) + 1;
      } else {
        m.turn = nextPresent(m.turn);
      }
      if (Object.keys(got).length >= total) finished = true;
    }
    m.got = got;
    if (finished) memoryFinish(s, now);
    return { ok: true, state: s, face, finished };
  }

  if (op.op === 'skip') {
    if (typeof op.turnAt !== 'number' || op.turnAt !== m.turnAt) return fail('failed-precondition', 'Stale turn');
    const limit = isPresent(curUid) ? MEMORY_TURN_MS : MEMORY_ABSENT_TURN_MS;
    if (now - m.turnAt < limit) return fail('failed-precondition', 'Too early');
    m.got = got;
    if (order.filter(isPresent).length < 2) {
      memoryFinish(s, now);
      return { ok: true, state: s, finished: true };
    }
    m.up = null;
    m.turn = nextPresent(m.turn);
    m.turnAt = now;                                   // act stays: only real flips count as activity for the stuck-game sweep
    return { ok: true, state: s, finished: false };
  }
  return fail('invalid-argument', 'Bad op');
}
exports.memoryApply = memoryApply;       // exposed only for the test script, not callables
exports.memoryWinner = memoryWinner;
exports.memoryNewGame = memoryNewGame;
exports.memoryShuffle = memoryShuffle;

// RPS picks are kept on the server until both are in (or time is up), so the other player can't read a pick from the
// database and answer it. op 'pick' (a player): stores the pick in rpsSecret/ (no client can read it) and puts the marker
// 'x' in match/p1c|p2c. op 'reveal' (the host): writes both real picks (or 'timeout') and moves the match to 'reveal'.
const RPS_PICKS = ['r', 'p', 's'];
function rpsSecretKey(game, m) {
  return `${game.startedAt}_${m.r || 0}_${m.i || 0}_${m.sub || 0}`;
}
async function rpsMoveImpl(data, uid, now) {
  data = data || {};
  const roomCode = String(data.roomCode || '').trim();
  if (!isValidRoomCode(roomCode)) throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  const op = data.op;
  if (op !== 'pick' && op !== 'reveal') throw new functions.https.HttpsError('invalid-argument', 'Invalid op');
  const base = `rooms/${roomCode}/games/current`;
  const [membersSnap, hostSnap, gameSnap] = await Promise.all([
    db.ref(`rooms/${roomCode}/members/${uid}`).once('value'),
    db.ref(`rooms/${roomCode}/meta/host`).once('value'),
    db.ref(base).once('value'),
  ]);
  if (!membersSnap.exists()) throw new functions.https.HttpsError('permission-denied', 'Not a member of this room');
  const game = gameSnap.val();
  const m = game && game.rps && game.rps.match;
  if (!game || game.type !== 'rps' || game.status !== 'active' || !m || m.status !== 'choose' || typeof game.startedAt !== 'number') {
    return { ok: false, reason: 'not-choosing' };
  }
  const secretRef = db.ref(`rpsSecret/${roomCode}/${rpsSecretKey(game, m)}`);

  if (op === 'pick') {
    const choice = data.choice;
    if (!RPS_PICKS.includes(choice)) throw new functions.https.HttpsError('invalid-argument', 'Invalid choice');
    const field = m.p1 === uid ? 'p1c' : (m.p2 === uid ? 'p2c' : null);
    if (!field) throw new functions.https.HttpsError('permission-denied', 'Not your match');
    // a pick can be changed until the reveal (the 5 seconds are over): the latest one counts
    await secretRef.child(field).set(choice);
    if (m[field]) return { ok: true };
    // the marker only into an empty slot of the same sub-round
    const tx = await db.ref(`${base}/rps/match`).transaction(cur => {
      if (cur === null) return null;   // first call runs on an empty local cache; the real value comes on the retry
      if (cur.status !== 'choose' || (cur.sub || 0) !== (m.sub || 0) || (cur.r || 0) !== (m.r || 0) || (cur.i || 0) !== (m.i || 0) || cur[field]) return undefined;
      cur[field] = 'x';
      return cur;
    });
    const after = tx.snapshot && tx.snapshot.val();
    return { ok: !!(tx.committed && after && after[field] === 'x') };
  }

  // reveal: the host only, once the 5 seconds are over (server clock, small allowance); picks can change until then
  if (hostSnap.val() !== uid) throw new functions.https.HttpsError('permission-denied', 'Only the host');
  if (!(typeof m.subStartedAt === 'number' && now - m.subStartedAt >= 4500)) return { ok: false, reason: 'too-early' };
  const secret = (await secretRef.once('value')).val() || {};
  const res = await db.ref(`${base}/rps/match`).transaction(cur => {
    if (cur === null) return null;   // empty local cache on the first call; retried with the real value
    if (cur.status !== 'choose' || (cur.sub || 0) !== (m.sub || 0) || (cur.r || 0) !== (m.r || 0) || (cur.i || 0) !== (m.i || 0)) return undefined;
    cur.p1c = RPS_PICKS.includes(secret.p1c) ? secret.p1c : 'timeout';
    cur.p2c = m.p2 ? (RPS_PICKS.includes(secret.p2c) ? secret.p2c : 'timeout') : null;
    cur.status = 'reveal';
    cur.revealedAt = now;
    return cur;
  });
  await secretRef.remove().catch(() => {});
  return { ok: res.committed && !!res.snapshot.val() && res.snapshot.val().status === 'reveal' };
}
exports.rpsMoveImpl = rpsMoveImpl; // exposed for the test script
exports.rpsMove = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;               // guests (anonymous auth) may play
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  if (await checkActionRateLimit(uid, 'rps_move', 60)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  }
  return rpsMoveImpl(data, uid, Date.now());
});

// ── Solo games leaderboard (Sky Hop / Dodge Run / Roof Run) ──
// The browser sends the whole run (seed + inputs by step). The server plays it again with the same game code
// (solo-sim.js, see solo-replay.js) and only the score IT gets can go on the board: soloBoard/{game}/{uid} = {n, s, t},
// written by this function only (rules: read for all, write for none). The client's own claim is never stored.
const { replaySoloRun } = require('./solo-replay');
const { unpackSoloRun, cleanSoloName, SOLO_GAMES } = require('./solo-validate');
// A run must use a seed the server handed out (soloStart) to this player for this game, once, and must have taken at
// least as long in real time as its steps say: no seed shopping, no runs made offline and sent in a batch.
// soloRuns/{uid}/{game}/{seed} = issued at (ms); no client access (root rules deny it).
const SOLO_TICKETS_KEEP = 4, SOLO_TICKET_MS = 12 * 3600 * 1000;
async function soloStartImpl(data, uid, now) {
  const g = data && data.g;
  if (!SOLO_GAMES[g]) throw new functions.https.HttpsError('invalid-argument', 'Bad game');
  const seed = crypto.randomBytes(4).readUInt32BE(0);
  const ref = db.ref(`soloRuns/${uid}/${g}`);
  const snap = await ref.once('value');
  const old = Object.entries(snap.val() || {}).sort((a, b) => b[1] - a[1]);
  const upd = { ['s' + seed]: now };   // 's' prefix: numeric keys could read back as an array
  old.forEach(([k, at], i) => { if (i >= SOLO_TICKETS_KEEP - 1 || now - at > SOLO_TICKET_MS) upd[k] = null; });
  await ref.update(upd);
  return { seed };
}
exports.soloStartImpl = soloStartImpl; // exposed for the test script
async function soloSubmitImpl(data, uid, now) {
  const u = unpackSoloRun(data);
  if (!u.ok) throw new functions.https.HttpsError('invalid-argument', 'Bad run: ' + u.error);
  const tref = db.ref(`soloRuns/${uid}/${u.rec.g}/s${u.rec.seed}`);
  const issuedAt = (await tref.once('value')).val();
  if (typeof issuedAt !== 'number' || now - issuedAt > SOLO_TICKET_MS) throw new functions.https.HttpsError('failed-precondition', 'Unknown run');
  // take the ticket: each seed counts once. (The first try runs on a local guess, often null; returning cur unchanged
  // then makes the server compare and retry with the real value, so `took` ends true only if WE removed it.)
  let took = false;
  await tref.transaction(cur => { took = cur === issuedAt; return took ? null : cur; });
  if (!took) throw new functions.https.HttpsError('failed-precondition', 'Unknown run');
  if (now - issuedAt < (u.end / 240) * 1000 - 5000) {   // faster than real time: not played by a person in this window
    console.warn('[soloSubmit] too fast', uid, u.rec.g, 'steps', u.end, 'ms', now - issuedAt);
    throw new functions.https.HttpsError('failed-precondition', 'Run too fast');
  }
  let res;
  try { res = replaySoloRun(u.rec, u.end, 15000); } catch (e) {
    console.warn('[soloSubmit] replay failed', uid, u.rec.g, e && e.message);
    throw new functions.https.HttpsError('invalid-argument', 'Run could not be replayed');
  }
  const s = res && Number.isInteger(res.s) && res.s >= 0 && res.s < 10000000 ? res.s : 0;
  const wal = await walletAward(uid, u.rec.g, s, now);   // coins for this run: from the score the SERVER got, once per seed
  if (typeof data.claim === 'number' && data.claim !== s) console.warn('[soloSubmit] score differs', uid, u.rec.g, 'claim', data.claim, 'server', s, 'steps', u.end, res && res.t);
  const ref = db.ref(`soloBoard/${u.rec.g}/${uid}`);
  let name = cleanSoloName(data.n);
  if (hasProfanity(name) || hasHarmfulContent(name)) name = 'Player';
  const tx = await ref.transaction(cur => {
    if (cur && typeof cur.s === 'number' && cur.s >= s) return;   // not better: leave it as it is
    if (s <= 0) return;
    return { n: name, s, t: now };
  });
  const v = tx.snapshot.val();
  return { s, best: v && typeof v.s === 'number' ? v.s : 0, saved: tx.committed, coins: wal.given, bal: wal.bal };
}
exports.soloSubmitImpl = soloSubmitImpl; // exposed for the test script
exports.soloStart = functions.region('europe-west1').https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  if (await checkActionRateLimit(uid, 'solo_start', 30)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  }
  return soloStartImpl(data, uid, Date.now());
});
exports.soloSubmit = functions.region('europe-west1').runWith({ timeoutSeconds: 30, memory: '1GB', maxInstances: 10 }).https.onCall(async (data, context) => {
  const uid = context.auth?.uid;               // guests (anonymous auth) may play
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  if (await checkActionRateLimit(uid, 'solo_submit', 10)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  }
  return soloSubmitImpl(data, uid, Date.now());
});

// ── Coins + cat skins ──
// The balance lives ONLY here: wallets/{uid} = {c: coins, o: {skinId: true}, d: {day, n: earned today}}. Clients cannot read or write
// it (root rules deny); they ask walletGet / walletBuy. Coins come only from soloSubmit, after the server replayed the run.
// Every movement is logged in walletLog/{uid}/{pushId} so coins made by a bug or a cheat can be found and taken back.
const SKIN_PRICES = { classic: 0, ninja: 150, pirate: 250, cool: 400, wizard: 600, king: 900 };
const COIN_RUN_CAP = 40, COIN_DAY_CAP = 250;
function coinsForScore(s) { return s > 0 ? Math.min(COIN_RUN_CAP, 1 + Math.floor(Math.sqrt(s))) : 0; }
function walletView(w) { return { c: (w && w.c) || 0, owned: ['classic'].concat(Object.keys((w && w.o) || {}).filter(k => SKIN_PRICES[k] > 0)) }; }
async function walletAward(uid, g, score, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  let given = 0;
  const tx = await db.ref(`wallets/${uid}`).transaction(cur => {
    cur = cur || { c: 0 };
    const today = cur.d && cur.d.day === day ? cur.d.n || 0 : 0;
    given = Math.max(0, Math.min(coinsForScore(score), COIN_DAY_CAP - today));
    if (!given) return cur;
    return Object.assign({}, cur, { c: (cur.c || 0) + given, d: { day, n: today + given } });
  });
  const bal = (tx.snapshot.val() || {}).c || 0;
  if (given > 0) await db.ref(`walletLog/${uid}`).push({ t: now, k: 'earn', g, s: score, a: given, b: bal }).catch(() => {});
  return { given, bal };
}
async function walletBuyImpl(data, uid, now) {
  const id = String(data && data.id || '');
  const price = SKIN_PRICES[id];
  if (!(price > 0)) throw new functions.https.HttpsError('invalid-argument', 'Bad skin');
  let result = 'none';
  const tx = await db.ref(`wallets/${uid}`).transaction(cur => {
    cur = cur || { c: 0 };
    if (cur.o && cur.o[id]) { result = 'owned'; return cur; }
    if ((cur.c || 0) < price) { result = 'poor'; return cur; }
    result = 'ok';
    return Object.assign({}, cur, { c: cur.c - price, o: Object.assign({}, cur.o, { [id]: true }) });
  });
  const w = tx.snapshot.val();
  if (result === 'ok') await db.ref(`walletLog/${uid}`).push({ t: now, k: 'buy', id, a: -price, b: w.c }).catch(() => {});
  return Object.assign({ result }, walletView(w));
}
exports.walletBuyImpl = walletBuyImpl; exports.walletAward = walletAward; // exposed for the test script
exports.walletGet = functions.region('europe-west1').https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  if (await checkActionRateLimit(uid, 'wallet_get', 30)) throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  return walletView((await db.ref(`wallets/${uid}`).once('value')).val());
});
exports.walletBuy = functions.region('europe-west1').https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  if (await checkActionRateLimit(uid, 'wallet_buy', 20)) throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  return walletBuyImpl(data, uid, Date.now());
});

exports.memoryMove = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;               // guests (anonymous auth) may play
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  data = data || {};
  const roomCode = String(data.roomCode || '').trim();
  if (!isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  }
  const op = data.op;
  // 'ping' only wakes this function's instance (the client sends it when a game opens and when a turn starts), so
  // the real flip does not pay a cold start: it reads and writes nothing and reveals nothing.
  if (op === 'ping') return { ok: true };
  if (op !== 'start' && op !== 'flip' && op !== 'skip') {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid op');
  }
  const base = `rooms/${roomCode}/games/current`;
  // The rate limit, the members and (for flip/skip) the private deck are read in parallel: each one is a database
  // round trip, and one after another they were most of the wait before a flipped card showed its face.
  const [limited, membersSnap, deckSnap] = await Promise.all([
    checkActionRateLimit(uid, op === 'start' ? 'mem_start' : 'mem_move', op === 'start' ? 10 : 60),
    db.ref(`rooms/${roomCode}/members`).once('value'),
    op === 'start' ? null : db.ref(`memoryDecks/${roomCode}`).once('value')
  ]);
  if (limited) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  }
  const members = membersSnap.val() || {};
  if (!members[uid]) {
    throw new functions.https.HttpsError('permission-denied', 'Not a member of this room');
  }

  if (op === 'start') {
    const [hostSnap, gameSnap] = await Promise.all([
      db.ref(`rooms/${roomCode}/meta/host`).once('value'),
      db.ref(base).once('value')
    ]);
    if (hostSnap.val() !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Only the room host can start the game');
    }
    const game = gameSnap.val();
    if (!game || game.type !== 'memory' || game.status !== 'inviting' || typeof game.startedAt !== 'number') {
      throw new functions.https.HttpsError('failed-precondition', 'No memory game is waiting to start');
    }
    const pairs = (data.pairs === undefined || data.pairs === null) ? 8 : data.pairs;
    if (!MEMORY_PAIR_CHOICES.includes(pairs)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid board size');
    }
    const joined = game.joined || {}, removed = game.removed || {};
    const players = Object.keys(joined)
      .filter(u => members[u] && !removed[u] && joined[u] && typeof joined[u] === 'object')
      .sort((a, b) => ((joined[a].at || 0) - (joined[b].at || 0)) || (a < b ? -1 : 1))
      .slice(0, MEMORY_MAX_PLAYERS)
      .map(u => ({ uid: u, name: joined[u].name }));
    if (players.length < 2) {
      throw new functions.https.HttpsError('failed-precondition', 'Need at least 2 players');
    }
    const now = Date.now();
    const built = memoryNewGame(players, pairs, game.startedAt, now);
    await db.ref().update({
      [`memoryDecks/${roomCode}`]: built.deck,
      [`${base}/memory`]: built.memory,
      [`${base}/status`]: 'active',
      [`${base}/drawStartedAt`]: now
    });
    return { ok: true, n: pairs, order: built.memory.order };
  }

  const deck = deckSnap.val();
  if (!deck) {
    throw new functions.https.HttpsError('failed-precondition', 'No memory game is running');
  }
  const opObj = op === 'flip' ? { op, idx: data.idx } : { op, turnAt: data.turnAt };
  let err = null, out = null;
  await db.ref(base).transaction(cur => {
    err = null; out = null;
    if (cur === null) return cur;               // let Firebase retry with real data
    const r = memoryApply(cur, deck, opObj, uid, Date.now(), members);
    if (!r.ok) { err = r.error; return; }       // abort
    out = r;
    return r.state;
  });
  if (err) throw new functions.https.HttpsError(err.code, err.message);
  if (!out) throw new functions.https.HttpsError('not-found', 'No game running');
  if (out.finished) {
    // Post-commit cleanup, mirrors finishRoomGame: the private deck and the room voice signalling go.
    await db.ref().update({ [`memoryDecks/${roomCode}`]: null, [`rooms/${roomCode}/voice`]: null })
      .catch(e => console.error('[memoryMove] cleanup failed:', e.message));
  }
  return op === 'flip' ? { ok: true, face: out.face, finished: !!out.finished } : { ok: true, finished: !!out.finished };
});

exports.finishRoomGame = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  // Guest (anonymous) hosts may end their own game so the room resolves, but a guest-hosted
  // finish pays NOBODY: anonymous accounts are free and unlimited, and RPS champion is client-writable.
  const anon = isAnonymousCaller(context);
  const roomCode = String(data.roomCode || '').trim();
  if (!isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  }
  if (anon && await checkActionRateLimit(uid, 'room_finish', 10)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests. Please wait a moment.');
  }

  const base = `rooms/${roomCode}/games/current`;
  const [hostSnap, gameSnap, memberSnap] = await Promise.all([
    db.ref(`rooms/${roomCode}/meta/host`).once('value'),
    db.ref(base).once('value'),
    db.ref(`rooms/${roomCode}/members/${uid}`).once('value')
  ]);
  if (hostSnap.val() !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Only the room host can end the game');
  }
  if (anon && !memberSnap.exists()) {
    throw new functions.https.HttpsError('permission-denied', 'Not a member of this room');
  }
  const game = gameSnap.val();
  if (!game) {
    throw new functions.https.HttpsError('not-found', 'No game running');
  }
  if (game.pointsAwarded) {
    return { success: true, alreadyFinished: true, winnerUid: game.winnerUid || null };
  }

  const isMemory = game.type === 'memory';
  const isWyr = game.type === 'wyr';
  const isNhie = game.type === 'nhie';
  const isTtal = game.type === 'ttal';
  const isRps = game.type === 'rps';
  const serverFinished = isMemory || isWyr || isNhie || isTtal || isRps;
  if (!serverFinished && game.status !== 'scoring') {
    throw new functions.https.HttpsError('failed-precondition', 'Game is not in scoring');
  }
  if (serverFinished && game.status !== 'finished') {
    throw new functions.https.HttpsError('failed-precondition', `${game.type} game is not finished`);
  }

  let winner = null;
  if (isMemory) {
    // From the server-written games/current/memory node (a host forcing status:'finished'); ties share the win. Memory never pays.
    const mw = memoryWinner(game.memory);
    if (mw) winner = { uid: mw.uid, name: mw.name, url: null, score: mw.score };
  } else if (isWyr || isNhie || isTtal) {
    // Party/poll games — no individual winner
  } else if (isRps) {
    const champion = game.rps && game.rps.champion;
    const joined = game.joined || {};
    if (champion) winner = { uid: champion, name: (joined[champion] && joined[champion].name) || '', url: null, score: null };
  } else {
    winner = pickRoomGameWinner(game);
  }

  const updates = {};
  updates[`${base}/status`] = 'finished';
  updates[`${base}/finishedAt`] = admin.database.ServerValue.TIMESTAMP;
  // Set even with no winner, so the "already paid out" guard above still closes the door on a
  // scoreless game -- otherwise a retry would keep re-entering this branch.
  updates[`${base}/pointsAwarded`] = true;
  if (winner) {
    updates[`${base}/winnerUid`] = winner.uid;
    updates[`${base}/winnerName`] = String(winner.name || '').slice(0, 40);
    updates[`${base}/winnerUrl`] = winner.url;
    updates[`${base}/winnerScore`] = winner.score;
  }
  // Consume the inputs the payout was computed from. This is what actually makes a second payout
  // impossible, and it's why the winner fields above can safely be host-clearable when the next
  // game starts: the host CAN write status and startedAt, so a tampered client could otherwise
  // flip a finished game back to 'scoring' and call this again to be paid twice for the same
  // drawings. With joined/drawings/scores gone, that replay computes no winner and pays nothing --
  // earning again takes real players actually joining and submitting. Everything still on screen
  // afterwards (name, score, image) is copied into the winner* fields above.
  updates[`${base}/joined`] = null;
  updates[`${base}/drawings`] = null;
  updates[`${base}/scores`] = null;
  updates[`${base}/removed`] = null;
  if (isMemory) updates[`memoryDecks/${roomCode}`] = null;   // games/current/memory stays: the final scoreboard reads it
  if (isWyr) updates[`${base}/wyr`] = null;
  if (isNhie) updates[`${base}/nhie`] = null;
  if (isTtal) updates[`${base}/ttal`] = null;
  if (isRps) updates[`${base}/rps`] = null;
  updates[`rooms/${roomCode}/voice`] = null;
  await db.ref().update(updates);

  let newPoints = null;
  // Guests (anonymous accounts) never earn points, even with a users/ record (same rule as awardRoomMatchWin; fails closed).
  // A guest-hosted finish pays nobody at all (see the top of this function). Memory pays nobody, ever.
  if (winner && !anon && !isMemory && (await realAccountUids([winner.uid])).has(winner.uid)) {
    // Same shape as claimDailyReward/watchAd: transaction on the user, then mirror to leaderboard.
    const result = await db.ref(`users/${winner.uid}`).transaction(u => {
      if (u === null) return u;                 // let Firebase retry with real data
      if (u.blocked === true) return;           // abort -- blocked accounts don't accrue points
      u.pts = (u.pts || 0) + ROOM_GAME_WIN_POINTS;
      u.seasonPts = (u.seasonPts || 0) + ROOM_GAME_WIN_POINTS;
      return u;
    });
    if (result.committed && result.snapshot.exists()) {
      const u = result.snapshot.val();
      newPoints = u.pts || 0;
      await db.ref(`leaderboard/${winner.uid}`)
        .update({ pts: u.pts || 0, seasonPts: u.seasonPts || 0 })
        .catch(() => {});
    }
  }

  // Storage cleanup. The losing drawings are never shown again, so they go now; the winner's stays
  // up for the reveal and is cleared by the NEXT game's finish (games/lastWinnerUrl), which is also
  // what stops a long-lived room from accumulating one orphaned PNG per game it has ever played.
  const drawings = game.drawings || {};
  const doomed = Object.keys(drawings)
    .filter(k => (!winner || k !== winner.uid) && drawings[k] && isRoomDrawingUrl(drawings[k].url, roomCode, k))
    .map(k => drawings[k].url);
  const prevWinnerSnap = await db.ref(`rooms/${roomCode}/games/lastWinnerUrl`).once('value');
  if (isRoomDrawingUrl(prevWinnerSnap.val(), roomCode, null)) doomed.push(prevWinnerSnap.val());
  await Promise.allSettled(doomed.map(u => deleteFirebaseStorageUrl(u)));
  await db.ref(`rooms/${roomCode}/games/lastWinnerUrl`)
    .set(winner ? winner.url : null).catch(() => {});

  return {
    success: true,
    winnerUid: winner ? winner.uid : null,
    winnerScore: winner ? winner.score : null,
    pointsAwarded: newPoints !== null ? ROOM_GAME_WIN_POINTS : 0,   // what was actually paid (0 for memory, guest hosts, guest winners)
    newPoints
  };
});

// ══════════════════════════════════════════════════════════════════
// SERVER-JUDGED ROOM MATCHES — finish + award (multi-winner). Generic skeleton + the Dig hooks.
// ══════════════════════════════════════════════════════════════════
// A "room match" keeps its live data in its own subtree rooms/$code/<subtree> with a cfg {t0, players, ...} and a write-once
// event log; games/current carries type / status / joined / pointsAwarded and receives the result. The skeleton below
// (finishRoomMatchCore, roomMatchSweepAction, sweepRoomMatches, judgeRoomMatch, awardRoomMatchWin) knows nothing about any one
// game. A game plugs in with a hooks object (see DIG_MATCH): its core module, how to read players / end time / world hash
// from cfg, how to build the resolver input, and the points per winner.
//
// Double-pay guards, in order:
//   1. pointsAwarded is taken with a TRANSACTION (finishRoomGame's read-then-write would let two concurrent calls both pay).
//   2. <subtree>/cfg is CONSUMED with a transaction that only commits for the exact match that was judged (hooks.sameMatch).
//      The host may clear pointsAwarded at any time (rules), so (1) alone could be reopened mid-finish; (2) cannot: only one
//      caller ever turns that cfg into null, the host cannot recreate it (cfg/t0 must equal server now), and only the
//      consumer pays.
//   3. The result is written and the subtree wiped BEFORE any payout, so a crash can only under-pay, never pay twice.
const MATCH_TS = { '.sv': 'timestamp' };             // = ServerValue.TIMESTAMP (the emulator's admin proxy has no admin.database.ServerValue)
const MATCH_RECOVER_AFTER_MS = 2 * 60 * 1000;        // the sweep takes over a finish whose lock holder died this long ago
// Everyone left: a match whose every cfg player has an explicit leave record (<subtree>/l/<uid>, written with the server time) is final at once:
// the rules refuse every input, pose and hash of a player after its own leave record, so nothing can change any more and the match is judged
// right away instead of at the clock's end. Such an early-ended match pays NOBODY when the last leave came less than this long after
// the match clock's 0:00 (G.playStartAt): two accounts could otherwise farm "won alone" every few seconds instead of once per full match.
const MATCH_EARLY_MIN_PAY_MS = 60 * 1000;

function matchErr(code, msg) { return new functions.https.HttpsError(code, msg); }

// Pure: has every cfg player an explicit leave record? Returns the latest leave time (server ms), or null when somebody is still in.
function allLeftAt(G, cfg, l) {
  const players = G.players(cfg);
  if (!players.length) return null;
  let last = -Infinity;
  for (const { uid } of players) {
    const r = l && l[uid];
    if (!r || !Number.isFinite(r.at)) return null;
    if (r.at > last) last = r.at;
  }
  return last;
}

// Pure: subtree snapshot -> { ranking, winners, outsiderEvents, expectedHash } (no I/O). Hash check, the game's resolver, audit counts.
function judgeRoomMatch(G, sub) {
  const cfg = sub.cfg;
  const players = G.players(cfg);
  const expected = G.expectedHash(cfg);
  const h = sub.h || {}, hashMismatch = {}, hashState = {};
  players.forEach(({ uid }) => {
    if (typeof h[uid] !== 'string') hashState[uid] = 'missing';         // missing is not a mismatch: a failed hash write must not cost an honest win
    else if (h[uid] !== expected) { hashState[uid] = 'mismatch'; hashMismatch[uid] = true; }
    else hashState[uid] = 'ok';
  });
  const res = G.resolve(sub, players, hashMismatch);
  // audit counts per player (claims by non-players, events after leave, floods...) -- the rejected list itself can be huge
  const audit = {}, outsiders = {};
  res.rejected.forEach(r => {
    if (typeof r.uid !== 'string' || !isValidDbKey(r.uid)) return;
    const inMatch = players.some(pl => pl.uid === r.uid);
    if (!inMatch) { outsiders[r.uid] = (outsiders[r.uid] || 0) + 1; return; }
    const a = audit[r.uid] || (audit[r.uid] = {});
    const k = String(r.reason).replace(/[^a-z-]/g, '');
    a[k] = (a[k] || 0) + 1;
  });
  const ranking = res.ranking.map(r => {
    const row = { uid: r.uid, name: G.playerName(cfg, r.uid), idx: r.idx, score: r.score,
      left: r.left, wonAlone: r.wonAlone, hash: hashState[r.uid], rank: r.rank };
    if (r.lastWinAt !== null) row.lastWinAt = r.lastWinAt;
    if (r.leftAt !== null) row.leftAt = r.leftAt;
    if (audit[r.uid]) row.rejected = audit[r.uid];
    return row;
  });
  return { ranking, winners: res.winners.slice(), outsiderEvents: Object.keys(outsiders).length ? outsiders : null, expectedHash: expected };
}

// The subset of `uids` that are real (non-anonymous) Auth accounts. An anonymous account has no linked provider
// (providerData is empty). Fails CLOSED: a uid that is not found, or any lookup error, is treated as not real.
async function realAccountUids(uids) {
  const out = new Set();
  const list = (uids || []).filter(isValidDbKey).slice(0, 100);   // getUsers takes at most 100 identifiers
  if (!list.length) return out;
  try {
    const res = await admin.auth().getUsers(list.map(uid => ({ uid })));
    res.users.forEach(u => { if (Array.isArray(u.providerData) && u.providerData.length > 0) out.add(u.uid); });
  } catch (e) {
    console.error('[realAccountUids] auth lookup failed, paying nobody:', e.message);
  }
  return out;
}

async function awardRoomMatchWin(uid, points) {
  // Guests (anonymous accounts) never earn official points: anonymous sign-in is free and unlimited, so paying it would
  // let anyone farm the leaderboard. The match itself still finishes and shows its result; only the payout is skipped.
  if (!(await realAccountUids([uid])).has(uid)) return false;
  // Same shape as finishRoomGame's payout: a transaction on the user (real, non-blocked users only), mirrored to leaderboard.
  const result = await db.ref(`users/${uid}`).transaction(u => {
    if (u === null) return u;                 // let Firebase retry with real data (a uid with no user record is never paid)
    if (u.blocked === true) return;           // abort -- blocked accounts don't accrue points
    u.pts = (u.pts || 0) + points;
    u.seasonPts = (u.seasonPts || 0) + points;
    return u;
  });
  if (result.committed && result.snapshot.exists()) {
    const u = result.snapshot.val();
    await db.ref(`leaderboard/${uid}`).update({ pts: u.pts || 0, seasonPts: u.seasonPts || 0 }).catch(() => {});
    return true;
  }
  return false;
}

// callerUid: the calling user (membership is checked), or null for the sweep. opts.recover: the sweep taking over a finish
// whose lock (pointsAwarded) was taken but whose result was never written.
async function finishRoomMatchCore(G, roomCode, callerUid, opts) {
  opts = opts || {};
  const R = `rooms/${roomCode}`, base = `${R}/games/current`, SUB = `${R}/${G.subtree}`;
  const [gameSnap, cfgSnap, memberSnap, leaveSnap] = await Promise.all([
    db.ref(base).once('value'),
    db.ref(`${SUB}/cfg`).once('value'),
    callerUid ? db.ref(`${R}/members/${callerUid}`).once('value') : Promise.resolve(null),
    db.ref(`${SUB}/l`).once('value')
  ]);
  const game = gameSnap.val();
  if (!game) throw matchErr('not-found', 'No game running');
  if (game.type !== G.type) throw matchErr('failed-precondition', 'Not a ' + G.type + ' game');
  const cfg = cfgSnap.val();
  if (callerUid && !memberSnap.exists() && !(cfg && cfg.players && cfg.players[callerUid])) {
    throw matchErr('permission-denied', 'Not a member of this room');
  }
  if (game[G.resultField]) return { success: true, alreadyFinished: true, [G.resultField]: game[G.resultField] };
  if (!G.cfgValid(cfg)) {
    if (game.pointsAwarded) return { success: true, alreadyFinished: true, [G.resultField]: null };
    throw matchErr('failed-precondition', 'No ' + G.type + ' match to finish');
  }
  const early = Date.now() < G.endAt(cfg) + G.finishGraceMs;   // before the clock's end: only when every player has left
  if (early && allLeftAt(G, cfg, leaveSnap.val()) === null) throw matchErr('failed-precondition', 'The match is not over yet');
  if (game.status !== 'active' && game.status !== 'finished') throw matchErr('failed-precondition', G.type + ' game is not active');

  // (1) the payout lock
  if (opts.recover) {
    if (!game.pointsAwarded) return { success: false, skipped: 'not-locked' };
  } else {
    const lock = await db.ref(`${base}/pointsAwarded`).transaction(v => (v ? undefined : true));
    if (!lock.committed) {
      const r = (await db.ref(`${base}/${G.resultField}`).once('value')).val();
      return { success: true, alreadyFinished: true, [G.resultField]: r };
    }
  }

  // judge the match on a fresh read taken after the lock (writes closed at end + finishGraceMs)
  const sub = (await db.ref(SUB).once('value')).val() || {};
  if (!G.cfgValid(sub.cfg) || !G.sameMatch(sub.cfg, cfg)) {
    return { success: true, alreadyFinished: true, [G.resultField]: null };
  }
  // early: the leave records are write-once, so this read still has them all; pay nobody if the last one came too soon after 0:00
  const lastLeave = early ? allLeftAt(G, cfg, sub.l) : null;
  const noPay = early && (lastLeave === null || lastLeave - G.playStartAt(cfg) < MATCH_EARLY_MIN_PAY_MS);
  const standings = judgeRoomMatch(G, sub);

  // (2) consume this match's cfg; only the caller whose transaction removes it may write the result and pay
  let consumed = false;
  await db.ref(`${SUB}/cfg`).transaction(cur => {
    if (cur && G.sameMatch(cur, cfg)) { consumed = true; return null; }
    consumed = false;
    return cur === null ? null : undefined;
  });
  if (!consumed) return { success: true, alreadyFinished: true, [G.resultField]: null };

  // only match players who were in joined (both checked by the rules when cfg was written) can be paid.
  // An unranked game (points 0, e.g. Hoops) pays nobody: no users/ or leaderboard/ write at all, not even a +0.
  const joined = game.joined || {};
  const payable = G.points > 0 && !noPay ? standings.winners.filter(uid => cfg.players[uid] && joined[uid]) : [];
  const result = Object.assign({ ranking: standings.ranking, winners: standings.winners, points: noPay ? 0 : G.points, at: MATCH_TS }, G.resultExtra(cfg));
  if (early) result.endedEarly = true;
  if (standings.outsiderEvents) result.outsiderEvents = standings.outsiderEvents;
  if (G.points > 0 && !noPay && payable.length !== standings.winners.length) result.unpayable = standings.winners.filter(u => payable.indexOf(u) < 0);

  // (3) result first, then the payouts
  const updates = {};
  updates[`${base}/status`] = 'finished';
  updates[`${base}/finishedAt`] = MATCH_TS;
  updates[`${base}/pointsAwarded`] = true;
  updates[`${base}/${G.resultField}`] = result;
  updates[`${base}/joined`] = null;
  updates[`${base}/winnerUid`] = null;   // a room-match result is never a single winner field
  updates[`${base}/winnerName`] = null;
  updates[`${base}/winnerScore`] = null;
  updates[`${base}/winnerUrl`] = null;
  updates[SUB] = null;
  await db.ref().update(updates);

  const paid = {};
  for (const uid of payable) {
    if (await awardRoomMatchWin(uid, G.points)) paid[uid] = G.points;
  }
  if (Object.keys(paid).length) await db.ref(`${base}/${G.resultField}/paid`).set(paid).catch(() => {});
  const written = (await db.ref(`${base}/${G.resultField}`).once('value')).val();
  return { success: true, [G.resultField]: written, paid };
}

// The sweep's part: does this room's match need a finish (or a recovery of a died finish)? Pure, for the test.
function roomMatchSweepAction(G, room, now) {
  const game = room && room.games && room.games.current;
  const cfg = room && room[G.subtree] && room[G.subtree].cfg;
  if (!game || game.type !== G.type || game[G.resultField] || !G.cfgValid(cfg)) return null;
  if (game.status !== 'active' && game.status !== 'finished') return null;
  const endAt = G.endAt(cfg);
  if (!game.pointsAwarded) return now >= endAt + G.finishGraceMs || allLeftAt(G, cfg, room[G.subtree].l) !== null ? 'finish' : null;
  return now >= endAt + G.finishGraceMs + MATCH_RECOVER_AFTER_MS ? 'recover' : null;
}
async function sweepRoomMatches(G, roomsVal, now) {
  let finished = 0;
  for (const code of Object.keys(roomsVal || {})) {
    if (!isValidRoomCode(code)) continue;
    const action = roomMatchSweepAction(G, roomsVal[code], now);
    if (!action) continue;
    try {
      const r = await finishRoomMatchCore(G, code, null, { recover: action === 'recover' });
      if (r && r[G.resultField] && !r.alreadyFinished) finished++;
    } catch (e) {
      console.error('[sweepRoomMatches]', G.type, code, e.message);
    }
  }
  return finished;
}

// ── DIG hooks ──────────────────────────────────────────────────────────────────────────────────────────────────────
// The match is judged by DigCore.resolveMatch, the SAME pure resolver the clients run. ./dig-core.js is a verbatim copy of
// games/dig-core.js made by sync-dig-core.js (run it before every functions deploy; test-dig-resolver.js fails on drift).
// Nothing the clients write is trusted as a result: scores, winners, 'left' and 'won alone' are all recomputed from the
// stored claims / pops / power uses / leave records / pose times, judged on server timestamps.
const DigCore = require('./dig-core.js');
const DIG_WIN_POINTS = ROOM_GAME_WIN_POINTS;          // each winner, ties included, gets the full amount

// The players that count: cfg.players entries with an integer index 0..n-1, one per index (lowest uid by code unit wins a
// duplicated index -- the rules cannot stop a host from writing one).
function digPlayersFromCfg(cfg) {
  const byIdx = {};
  Object.keys(cfg.players || {}).forEach(uid => {
    const p = cfg.players[uid];
    if (!isValidDbKey(uid) || !p || !Number.isInteger(p.i) || p.i < 0 || p.i >= cfg.n) return;
    if (byIdx[p.i] === undefined || uid < byIdx[p.i]) byIdx[p.i] = uid;
  });
  return Object.keys(byIdx).map(i => ({ uid: byIdx[i], idx: Number(i) }));
}
// Must equal VER in games/dig-net.js (the rules pin cfg.ver to it too: firebase/rules-tests-dig/dig-rules-gen.js checks all three agree).
// A cfg of any other version was not built by this world generator / rule set, so it is not judged and nobody is paid.
const DIG_VER = 2;
function digCfgValid(cfg) {
  return !!cfg && cfg.ver === DIG_VER && Number.isFinite(cfg.seed) && Number.isFinite(cfg.t0) && Number.isInteger(cfg.n) && cfg.n >= 2 && cfg.n <= 8 &&
    !!cfg.players && typeof cfg.players === 'object';
}
const DIG_MATCH = {
  type: 'dig', subtree: 'dig', resultField: 'digResult', points: DIG_WIN_POINTS,
  finishGraceMs: DigCore.END_GRACE_MS,
  cfgValid: digCfgValid,
  sameMatch: (a, b) => a.t0 === b.t0 && a.seed === b.seed,
  endAt: (cfg) => cfg.t0 + DigCore.LEAD_MS + DigCore.MATCH_SEC * 1000,
  playStartAt: (cfg) => cfg.t0 + DigCore.LEAD_MS,
  players: digPlayersFromCfg,
  playerName: (cfg, uid) => String((cfg.players[uid] && cfg.players[uid].name) || '').slice(0, 40),
  expectedHash: (cfg) => DigCore.matchHash(DigCore.genWorld(cfg.seed), cfg.seed, cfg.n),
  resolve: (dig, players, hashMismatch) => {
    const cfg = dig.cfg, p = {};
    Object.keys(dig.p || {}).forEach(uid => { const v = dig.p[uid]; if (v && Number.isFinite(v.at)) p[uid] = { at: v.at }; });
    return DigCore.resolveMatch({ seed: cfg.seed, n: cfg.n, t0: cfg.t0, leadMs: DigCore.LEAD_MS, players,
      c: dig.c || {}, o: dig.o || {}, e: dig.e || {}, l: dig.l || {}, p, hashMismatch });
  },
  resultExtra: (cfg) => ({ seed: cfg.seed, t0: cfg.t0 })
};
// ── HOOPS (bball) hooks ────────────────────────────────────────────────────────────────────────────────────────────
// The match is REPLAYED by BballCore.resolveMatch: the same deterministic simulation every phone runs, from cfg (seed, t0, n, seats) and the
// stored launch inputs bball/in/<uid>/<s> plus the leave records bball/l. ./bball-core.js is a verbatim copy of games/bball-core.js made by
// sync-bball-core.js (run it before every functions deploy; test-bball-core.js and test-bball-finish.js fail on drift).
// Nothing a client writes is trusted as a result: every input is re-accepted by BballCore.acceptInputs (own records only: tick range, pull,
// server-time slack, 1 s gap, after-leave), and scores / winners come out of the replay. The fh hashes are telemetry and never disqualify.
// UNRANKED for now: points 0, so the shared skeleton pays nobody (no users/, leaderboard/ or stats write). To rank it later, set points.
const BballCore = require('./bball-core.js');
// Must equal VER in games/bball-net.js (the rules pin cfg.ver to it too: firebase/rules-tests-bball/bball-rules-gen.js checks both agree).
const BBALL_VER = 3;
// The finish is allowed once the last simulated tick (END_TICK, buzzer included: match clock 123 s) has passed in server time. Launch
// writes close at match clock 121 s (k <= MATCH_TICKS, rules window [now - 1 s, now + 1.5 s]), and a leave written after 120 s changes nothing
// (left = leave before 0:00), so the stored data is final 2 s before this point: no extra grace is needed for clock skew.
const BBALL_FINISH_GRACE_MS = 0;
function bballCfgValid(cfg) {
  return !!cfg && cfg.ver === BBALL_VER && Number.isFinite(cfg.seed) && Number.isFinite(cfg.t0) && Number.isInteger(cfg.n) && cfg.n >= 2 && cfg.n <= 4 &&
    !!cfg.players && typeof cfg.players === 'object';
}
const BBALL_MATCH = {
  type: 'bball', subtree: 'bball', resultField: 'bballResult', points: 0,
  finishGraceMs: BBALL_FINISH_GRACE_MS,
  cfgValid: bballCfgValid,
  sameMatch: (a, b) => a.t0 === b.t0 && a.seed === b.seed,
  endAt: (cfg) => cfg.t0 + BballCore.LEAD_MS + BballCore.END_TICK * BballCore.STEP_MS,
  playStartAt: (cfg) => cfg.t0 + BballCore.LEAD_MS,
  players: (cfg) => BballCore.normPlayers(cfg.players, cfg.n).filter(p => isValidDbKey(p.uid)),
  playerName: (cfg, uid) => String((cfg.players[uid] && cfg.players[uid].name) || '').slice(0, 40),
  expectedHash: () => null,                          // Hoops writes no world hash (`h`); every row's hash state is 'missing' and nobody is excluded
  resolve: (sub, players, hashMismatch) => {
    const cfg = sub.cfg;
    return BballCore.resolveMatch({ seed: cfg.seed, t0: cfg.t0, n: cfg.n, players, in: sub.in || {}, l: sub.l || {}, hashMismatch });
  },
  resultExtra: (cfg) => ({ seed: cfg.seed, t0: cfg.t0, unranked: true })
};
const ROOM_MATCH_GAMES = [DIG_MATCH, BBALL_MATCH];   // every server-judged room match the sweep must look after

function digStandings(dig) { return judgeRoomMatch(DIG_MATCH, dig); }
function finishDigGameCore(roomCode, callerUid, opts) { return finishRoomMatchCore(DIG_MATCH, roomCode, callerUid, opts); }
function digSweepAction(room, now) { return roomMatchSweepAction(DIG_MATCH, room, now); }
function sweepDigGames(roomsVal, now) { return sweepRoomMatches(DIG_MATCH, roomsVal, now); }
exports.digStandings = digStandings;           // exposed for the test scripts only, not a callable
exports.finishDigGameCore = finishDigGameCore; // exposed for the test scripts only, not a callable

// Any player (or room member) calls this once the match clock passes 181.5 s; the first call does the work, the rest get
// the same result. The 5-minute sweep (cleanupEmptyRooms) is the fallback when every phone died.
// Guests (anonymous) may call it: the caller only triggers the judging (membership + server-time gate in finishRoomMatchCore);
// who gets paid never depends on the caller, and awardRoomMatchWin pays real (non-anonymous) accounts only.
exports.finishDigGame = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const roomCode = String((data && data.roomCode) || '').trim();
  if (!isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  }
  return finishDigGameCore(roomCode, uid);
});
exports.digSweepAction = digSweepAction; // exposed for the test scripts only
exports.sweepDigGames = sweepDigGames;   // exposed for the test scripts only

// Hoops: any room member or match player calls this once the server clock passes the last simulated tick (match clock 123 s); the first
// call replays and writes games/current/bballResult, the rest get the same result. The 5-minute sweep is the fallback. Guests may call it;
// it pays nobody (unranked).
function finishBballGameCore(roomCode, callerUid, opts) { return finishRoomMatchCore(BBALL_MATCH, roomCode, callerUid, opts); }
exports.finishBballGameCore = finishBballGameCore;                                            // exposed for the test scripts only
exports.bballSweepAction = (room, now) => roomMatchSweepAction(BBALL_MATCH, room, now);       // exposed for the test scripts only
exports.sweepBballGames = (roomsVal, now) => sweepRoomMatches(BBALL_MATCH, roomsVal, now);    // exposed for the test scripts only
exports.finishBballGame = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const roomCode = String((data && data.roomCode) || '').trim();
  if (!isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  }
  return finishBballGameCore(roomCode, uid);
});

exports.editFeedCaption = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const postId = String(data.postId || '').trim();
  const caption = String(data.caption || '').trim().slice(0, 200);

  if (!isValidDbKey(postId) || !caption) {
    throw new functions.https.HttpsError('invalid-argument', 'Post ID and caption required');
  }
  if (hasHarmfulContent(caption)) {
    throw new functions.https.HttpsError('permission-denied', 'Caption contains prohibited content');
  }

  const postSnap = await db.ref(`feed/${postId}`).once('value');
  const post = postSnap.val();
  if (!post) {
    throw new functions.https.HttpsError('not-found', 'Post not found');
  }
  if (post.uid !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Not your post');
  }

  await db.ref(`feed/${postId}/caption`).set(caption);
  return { success: true };
});

async function editCommentImpl(uid, postId, rawText, commentId) {
  const text = String(rawText || '').trim().slice(0, 500);

  if (!isValidDbKey(postId) || !isValidDbKey(commentId) || !text) {
    throw new functions.https.HttpsError('invalid-argument', 'Post ID, comment ID and text required');
  }
  if (hasHarmfulContent(text)) {
    throw new functions.https.HttpsError('permission-denied', 'Comment contains prohibited content');
  }

  const commentSnap = await db.ref(`comments/${postId}/${commentId}`).once('value');
  const comment = commentSnap.val();
  if (!comment) {
    throw new functions.https.HttpsError('not-found', 'Comment not found');
  }
  if (comment.uid !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Not your comment');
  }

  // qualityPenalty is text-dependent, so an edit can change it -- likes/replies/authority/
  // creatorBonus are unaffected by an edit, but recomputeCommentBaseScore re-reads all of them
  // anyway rather than special-casing "only the penalty changed".
  await db.ref(`comments/${postId}/${commentId}`).update({ text: text, edited: true, qualityPenalty: computeQualityPenalty(text) });
  await recomputeCommentBaseScore(postId, commentId);
  return { success: true };
}

exports.editComment = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  return editCommentImpl(uid, String(data.postId || '').trim(), data.text, String(data.commentId || '').trim());
});
exports.editCommentImpl = editCommentImpl; // exposed only for the test script, not a real deployable trigger

// ══════════════════════════════════════════════════════════════════
// PIN / UNPIN COMMENT
// Server-side only for now (no UI yet) -- a pinned comment always sorts first in
// renderCommentList, ahead of both social-graph priority and score. Post-owner-gated the same
// way ownership is checked everywhere else in this file (post.uid === auth uid).
// ══════════════════════════════════════════════════════════════════

async function pinCommentImpl(uid, postId, commentId, pinned) {
  if (!isValidDbKey(postId) || !isValidDbKey(commentId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Post ID and comment ID required');
  }

  const postSnap = await db.ref(`feed/${postId}`).once('value');
  const post = postSnap.val();
  if (!post || post.uid !== uid) {
    throw new functions.https.HttpsError('permission-denied', `Only the post owner can ${pinned ? 'pin' : 'unpin'} comments`);
  }

  if (pinned) {
    const commentSnap = await db.ref(`comments/${postId}/${commentId}`).once('value');
    if (!commentSnap.exists()) {
      throw new functions.https.HttpsError('not-found', 'Comment not found');
    }
  }

  await db.ref(`comments/${postId}/${commentId}/isPinned`).set(pinned);
  return { success: true };
}

exports.pinComment = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  return pinCommentImpl(uid, String(data.postId || '').trim(), String(data.commentId || '').trim(), true);
});
exports.unpinComment = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  return pinCommentImpl(uid, String(data.postId || '').trim(), String(data.commentId || '').trim(), false);
});
exports.pinCommentImpl = pinCommentImpl; // exposed only for the test script, not a real deployable trigger

// ══════════════════════════════════════════════════════════════════
// BACKFILL COMMENT SCORES (one-time migration, admin-only)
// Existing comments predate baseScore/qualityPenalty/replyCount/creatorLiked/creatorReplied --
// this computes all of them from data that already exists (likeCount, parentId links,
// commentLikes) so old comments rank correctly from day one instead of sitting at baseScore=0
// until their next event. dryRun defaults to true: call once to review `sample`/counts, call
// again with {dryRun:false} to actually commit.
// ══════════════════════════════════════════════════════════════════

async function runInBatches(items, batchSize, fn) {
  for (let i = 0; i < items.length; i += batchSize) {
    await Promise.all(items.slice(i, i + batchSize).map(fn));
  }
}

async function backfillCommentScoresImpl(dryRun) {
    const [feedSnap, commentsSnap] = await Promise.all([
      db.ref('feed').once('value'),
      db.ref('comments').once('value')
    ]);

    const authorityCache = new Map();
    async function authorityFor(uid) {
      if (authorityCache.has(uid)) return authorityCache.get(uid);
      const bonus = await getUserAuthorityBonus(uid);
      authorityCache.set(uid, bonus);
      return bonus;
    }

    let postsScanned = 0, commentsScanned = 0;
    const updates = {};
    const jobs = [];

    commentsSnap.forEach(postChild => {
      const postId = postChild.key;
      postsScanned++;
      const postOwnerUid = feedSnap.child(postId).child('uid').val() || null;

      // Pass 1: group replies by parentId -- gives replyCount and, if the replier is the post
      // owner, creatorReplied -- both derivable from data that already exists.
      const replyCounts = {};
      const creatorRepliedParents = new Set();
      postChild.forEach(c => {
        const val = c.val();
        if (val.parentId) {
          replyCounts[val.parentId] = (replyCounts[val.parentId] || 0) + 1;
          if (postOwnerUid && val.uid === postOwnerUid) creatorRepliedParents.add(val.parentId);
        }
      });

      postChild.forEach(c => {
        const cid = c.key;
        const val = c.val();
        commentsScanned++;
        jobs.push(async () => {
          const qualityPenalty = computeQualityPenalty(val.text);
          const replyCount = replyCounts[cid] || 0;
          const creatorReplied = creatorRepliedParents.has(cid);
          // creatorLiked is also derivable -- did the post owner ever like this specific comment.
          let creatorLiked = false;
          if (postOwnerUid) {
            const likeSnap = await db.ref(`commentLikes/${postId}/${cid}/${postOwnerUid}`).once('value');
            creatorLiked = likeSnap.val() === true;
          }
          const authority = await authorityFor(val.uid);
          const creatorBonus = (creatorLiked ? 300 : 0) + (creatorReplied ? 500 : 0);
          const base = ((val.likeCount || 0) * 1 + replyCount * 2.5 + authority + creatorBonus) * qualityPenalty;

          updates[`comments/${postId}/${cid}/qualityPenalty`] = qualityPenalty;
          updates[`comments/${postId}/${cid}/replyCount`] = replyCount;
          if (creatorLiked) updates[`comments/${postId}/${cid}/creatorLiked`] = true;
          if (creatorReplied) updates[`comments/${postId}/${cid}/creatorReplied`] = true;
          updates[`comments/${postId}/${cid}/baseScore`] = base;
        });
      });
    });

    await runInBatches(jobs, 25, fn => fn());

    if (!dryRun) {
      // Chunked so one giant multi-path update never risks the RTDB per-request payload limit.
      const paths = Object.keys(updates);
      const CHUNK = 500;
      for (let i = 0; i < paths.length; i += CHUNK) {
        const slice = {};
        paths.slice(i, i + CHUNK).forEach(p => { slice[p] = updates[p]; });
        await db.ref().update(slice);
      }
    }

    return {
      dryRun,
      postsScanned,
      commentsScanned,
      fieldsToWrite: Object.keys(updates).length,
      sample: Object.fromEntries(Object.entries(updates).slice(0, 10))
    };
}

exports.backfillCommentScores = functions
  .runWith({ timeoutSeconds: 540, memory: '512MB' })
  .https.onCall(async (data, context) => {
    requireAdmin(context);
    return backfillCommentScoresImpl(data.dryRun !== false);
  });
exports.backfillCommentScoresImpl = backfillCommentScoresImpl; // exposed only for the test script, not a real deployable trigger

exports.changeUsername = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const username = String(data.username || '').trim();
  if (username.length < 3 || username.length > 30) {
    throw new functions.https.HttpsError('invalid-argument', 'Username must be 3-30 characters');
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
    throw new functions.https.HttpsError('invalid-argument', 'Username can only contain letters, numbers, _ and -');
  }
  if (hasHarmfulContent(username)) {
    throw new functions.https.HttpsError('permission-denied', 'Username contains prohibited content');
  }

  const dupSnap = await db.ref('users').orderByChild('username').equalTo(username).once('value');
  let taken = false;
  dupSnap.forEach(c => { if (c.key !== uid) taken = true; });
  if (taken) {
    throw new functions.https.HttpsError('already-exists', 'Username already taken');
  }

  const oldUsernameSnap = await db.ref(`users/${uid}/username`).once('value');
  const oldUsername = oldUsernameSnap.val();
  const renaming = (oldUsername || '').toLowerCase() !== username.toLowerCase();

  // Claim the new name in the same forward registry doRegister's uniqueness transaction uses
  // (usernames/{name} -> uid), so a rename can't collide with a name someone else claims between
  // the dupSnap check above and this write.
  if (renaming) {
    const claimResult = await db.ref(`usernames/${username.toLowerCase()}`).transaction(cur => cur === null ? uid : undefined);
    if (!claimResult.committed) {
      throw new functions.https.HttpsError('already-exists', 'Username already taken');
    }
  }

  const updates = {};
  updates[`users/${uid}/username`] = username;
  updates[`leaderboard/${uid}/username`] = username;
  // usernames/{uid} is the reverse index (uid -> name) processMentionsInComment relies on to
  // resolve @mentions -- without updating it, mentions of the new name never resolved.
  updates[`usernames/${uid}`] = username.toLowerCase();
  await db.ref().update(updates);

  // Release the old forward reservation now that the new one is claimed, so the old name becomes
  // available again instead of staying permanently reserved.
  if (renaming && oldUsername) {
    await db.ref(`usernames/${oldUsername.toLowerCase()}`).remove().catch(() => {});
  }

  return { success: true, username: username };
});

// Mandatory, unique, host-editable room name (rename only: the first name and its claim are written by the
// creating client, see the roomNames rules). Uniqueness is enforced the same way usernames are:
// a forward registry roomNames/{normalizedName} -> roomCode, claimed in a transaction so two hosts
// can't grab the same name in a race. The name doubles as the room's display label everywhere
// (roomList entry, room header). An empty name is rejected.
// The name's normalized form is the registry KEY, so it must avoid RTDB's forbidden key chars.
exports.setRoomName = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const roomCode = String(data.roomCode || '').trim();
  if (!isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  }
  // Names are mandatory now (rooms are created with one): no clearing, 1-24 characters, same rule as the rules file.
  const name = roomNameNormalize(data.name);
  const nameProblem = roomNameProblem(name);
  if (nameProblem === 'empty') {
    throw new functions.https.HttpsError('invalid-argument', 'Room name required');
  }
  if (nameProblem === 'too-long') {
    throw new functions.https.HttpsError('invalid-argument', 'Room name can be at most ' + ROOM_NAME_MAX + ' characters');
  }
  if (nameProblem) {
    throw new functions.https.HttpsError('invalid-argument', 'Room name cannot contain . # $ / [ ]');
  }
  if (hasHarmfulContent(name)) {
    throw new functions.https.HttpsError('permission-denied', 'Room name contains prohibited content');
  }

  const [hostSnap, oldNameSnap] = await Promise.all([
    db.ref(`rooms/${roomCode}/meta/host`).once('value'),
    db.ref(`rooms/${roomCode}/meta/name`).once('value')
  ]);
  if (hostSnap.val() !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Only the room host can name the room');
  }
  const oldName = oldNameSnap.val();
  const oldKey = oldName ? String(oldName).toLowerCase() : null;
  const newKey = name ? name.toLowerCase() : null;

  if (newKey && newKey !== oldKey) {
    const claim = await db.ref(`roomNames/${newKey}`).transaction(cur => (cur === null || cur === roomCode) ? roomCode : undefined);
    if (!claim.committed) {
      throw new functions.https.HttpsError('already-exists', 'Room name already taken');
    }
  }
  await db.ref(`rooms/${roomCode}/meta/name`).set(name || null);
  await roomListPatch(roomCode, { n: name }).catch(e => console.error('[setRoomName] roomList n', roomCode, e.message));
  // Free the previous reservation once the new one is safely claimed -- only if it is still this room's.
  if (oldKey && oldKey !== newKey) {
    await db.ref('roomNames').child(oldKey).transaction(cur => (cur === roomCode ? null : cur)).catch(() => {});
  }
  return { success: true, name: name };
});

// ══════════════════════════════════════════════════════════════════
// ROOM GAME — INVITE SPECIFIC USERS
// ══════════════════════════════════════════════════════════════════

exports.sendRoomInvite = roomFns.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const roomCode = String(data.roomCode || '').trim();
  if (!isValidRoomCode(roomCode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid room code');
  }
  const targetUids = data.targetUids;
  if (!Array.isArray(targetUids) || targetUids.length === 0 || targetUids.length > 20) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid target list');
  }
  for (const t of targetUids) {
    if (!isValidDbKey(t)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid target uid');
    }
  }
  if ((await checkAbuseScore(uid)).blocked) {
    throw new functions.https.HttpsError('permission-denied', 'Too many invites. Please wait.');
  }
  if (await checkActionRateLimit(uid, 'room_invite', 20)) {
    throw new functions.https.HttpsError('resource-exhausted', 'Slow down — max 20 invites per minute.');
  }
  await addAbuseScore(uid, targetUids.length, 'room_invite');
  const roomSnap = await db.ref(`rooms/${roomCode}/meta`).once('value');
  if (!roomSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'Room not found');
  }
  const roomMeta = roomSnap.val();
  const userSnap = await db.ref(`users/${uid}`).once('value');
  const userName = userSnap.val()?.username || 'Player';
  const roomName = roomMeta.name || roomCode;
  await Promise.all(targetUids.map(targetUid =>
    writeNotification(targetUid, 'room_invite', uid, userName, { roomCode, roomName })
  ));
  return { success: true, sent: targetUids.length };
});

// ══════════════════════════════════════════════════════════════════
// ADMIN PANEL
// ══════════════════════════════════════════════════════════════════

// Admin emails from environment or default (should be set in Cloud Functions env vars)
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'shahar070510@gmail.com').split(',').map(e => e.trim().toLowerCase());

function requireAdmin(context) {
  const email = (context.auth?.token?.email || '').toLowerCase();
  // email_verified as defense-in-depth: this whole check ultimately trusts the auth token's email
  // claim to mean "this really is שחר's account" -- Firebase Auth enforces email uniqueness so
  // that holds today, but it's a fragile trust boundary to lean on alone (relies on that
  // invariant across every sign-in method forever, including the custom-token Twitch flow). Real
  // admin account is confirmed verified, so this costs nothing for legitimate use.
  if (!context.auth || !context.auth.token?.email_verified || !ADMIN_EMAILS.includes(email)) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access only');
  }
}

exports.adminGetDashboard = functions.https.onCall(async (data, context) => {
  requireAdmin(context);

  // totalUsers/totalPosts come from maintained counters (see onUserCreatedCounter etc.) instead of
  // downloading the full users/feed nodes. The "recent" lists and pending counts are bounded, indexed
  // queries instead of full-node scans -- reports/redemptions are always created with an explicit
  // status: 'pending' (see reportUser, rateVideoImpl's auto-flag, and the redeem flow, and both nodes
  // are server-write-only), so there's no legacy "missing status" case the old `|| !r.status` covered.
  const [statsSnap, usersSnap, reportsSnap, redemptionsSnap, pendingReportsSnap, pendingRedemptionsSnap] = await Promise.all([
    db.ref('stats').once('value'),
    db.ref('users').orderByChild('createdAt').limitToLast(100).once('value'),
    db.ref('reports').orderByChild('createdAt').limitToLast(100).once('value'),
    db.ref('redemptions').orderByChild('createdAt').limitToLast(100).once('value'),
    db.ref('reports').orderByChild('status').equalTo('pending').once('value'),
    db.ref('redemptions').orderByChild('status').equalTo('pending').once('value')
  ]);

  const stats = statsSnap.val() || {};

  const users = [];
  usersSnap.forEach(c => {
    const u = c.val() || {};
    users.push({
      uid: c.key, username: u.username, email: u.email,
      pts: u.pts || 0, missions: u.totalMissionsDone || 0,
      blocked: u.blocked === true, createdAt: u.createdAt || 0
    });
  });

  const reports = [];
  reportsSnap.forEach(c => reports.push({ id: c.key, ...c.val() }));

  const redemptions = [];
  redemptionsSnap.forEach(c => redemptions.push({ id: c.key, ...c.val() }));

  return {
    stats: {
      totalUsers: stats.totalUsers || 0,
      totalPosts: stats.totalPosts || 0,
      pendingReports: pendingReportsSnap.numChildren(),
      pendingRedemptions: pendingRedemptionsSnap.numChildren()
    },
    users: users.sort((a, b) => b.createdAt - a.createdAt),
    reports: reports.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    redemptions: redemptions.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  };
});

exports.adminUpdateRedemption = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const id = String(data.id || '');
  const status = String(data.status || '');
  if (!id || !['fulfilled', 'rejected', 'pending'].includes(status)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid id or status');
  }
  await db.ref(`redemptions/${id}/status`).set(status);
  return { success: true };
});

exports.adminUpdateReport = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const id = String(data.id || '');
  const status = String(data.status || '');
  if (!id || !['reviewed', 'actioned', 'pending'].includes(status)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid id or status');
  }
  // What was actually done, distinct from status -- previously every resolution (dismissed /
  // video removed / user banned) collapsed into the same 'actioned' status with nothing to tell
  // them apart afterward, so the admin panel could only ever show "still pending" or nothing.
  // Optional so old clients / other callers don't break; the admin panel now always sends one.
  const action = String(data.action || '');
  const updates = { status };
  if (['dismissed', 'removed', 'banned'].includes(action)) updates.action = action;
  await db.ref(`reports/${id}`).update(updates);
  if (status === 'reviewed' || status === 'actioned') {
    const reportSnap = await db.ref(`reports/${id}`).once('value');
    const report = reportSnap.val();
    if (report) {
      // Resolving an auto-flagged-for-low-ratings report (the admin looked and decided the video
      // is fine) restores its visibility -- otherwise a flagged post would stay hidden forever
      // even after being cleared, since nothing else ever unsets moderationFlaggedAt.
      if (report.reason === 'auto_low_rating' && report.postId) {
        await db.ref(`feed/${report.postId}/moderationFlaggedAt`).remove();
      }
      // Let the reporter know their report was looked at -- previously the only feedback was a
      // generic "thanks" toast at submission time, with no signal that anything happened after.
      // No fromUid/fromUsername: this is a system/admin action, not attributable to another user.
      if (report.byUid && report.byUid !== 'system') {
        await writeNotification(report.byUid, 'report_resolved', null, null, {});
      }
    }
  }
  return { success: true };
});

exports.adminSetBlocked = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const uid = String(data.uid || '');
  const blocked = data.blocked === true;
  if (!uid) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing uid');
  }
  await db.ref(`users/${uid}/blocked`).set(blocked);
  return { success: true };
});

// Blocking a user only ever stopped them from posting NEW content (createFeedPost already rejects
// a blocked uid) -- their existing videos stayed fully visible to everyone, which is not what
// "block" means to שחר. This hides (not deletes) every existing post of theirs, the same
// reversible way moderationFlaggedAt already hides low-rated posts, so unblocking cleanly
// restores everything. A trigger on the flag itself (not logic inside adminSetBlocked) so this
// holds no matter which admin surface flips it -- admin-dashboard.html's Users tab writes
// users/$uid/blocked directly from the client, bypassing adminSetBlocked entirely.
exports.onUserBlockedChanged = functions.database.ref('/users/{uid}/blocked')
  .onWrite(async (change, context) => {
    const wasBlocked = change.before.val() === true;
    const isBlocked = change.after.val() === true;
    if (wasBlocked === isBlocked) return null;

    const uid = context.params.uid;
    const snap = await db.ref('feed').orderByChild('uid').equalTo(uid).once('value');
    const updates = {};
    snap.forEach(child => { updates[`${child.key}/hiddenByBlock`] = isBlocked ? true : null; });
    if (Object.keys(updates).length) await db.ref('feed').update(updates);
    return null;
  });

// Sync the caller's public leaderboard entry from their user record.
// Called on login so existing users (created before the leaderboard node) appear too.
exports.syncLeaderboard = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const snap = await db.ref(`users/${uid}`).once('value');
  const user = snap.val();
  if (!user || !user.username) {
    return { success: false };
  }

  const entry = {
    username: user.username,
    pts: user.pts || 0,
    missions: user.totalMissionsDone || 0
  };

  // Optional country code (2-letter, from client locale) for the Country tab
  const country = String(data.country || '').toUpperCase();
  if (/^[A-Z]{2}$/.test(country)) {
    entry.country = country;
  }

  await db.ref(`leaderboard/${uid}`).update(entry);

  return { success: true };
});

// Create a user record for accounts that signed in without email registration
// (e.g. Google sign-in). Safe to call repeatedly — does nothing if record exists.
exports.ensureUser = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const snap = await db.ref(`users/${uid}`).once('value');
  if (snap.exists()) {
    return { success: true, created: false };
  }

  const email = (context.auth.token.email || '').toLowerCase();
  // Sanitize display name into a valid username; fall back to email prefix
  let username = String(context.auth.token.name || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30);
  if (username.length < 3) {
    username = (email.split('@')[0] || 'player').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30);
  }
  if (username.length < 3) {
    username = 'player_' + uid.slice(0, 6);
  }

  const userData = {
    email: email,
    username: username,
    createdAt: admin.database.ServerValue.TIMESTAMP,
    pts: 0,
    totalMissionsDone: 0,
    missionsDate: getIsraelDate(),
    completedMissionsToday: {},
    verified: false,
    blocked: false,
    // The client's consent checkbox already gated the sign-in that got us here
    // (doGoogle() has no equivalent to doRegister()'s own agreedToTerms/consentAt write).
    agreedToTerms: true,
    consentAt: admin.database.ServerValue.TIMESTAMP
  };

  const updates = {};
  updates[`users/${uid}`] = userData;
  updates[`usernames/${uid}`] = username.toLowerCase();
  updates[`leaderboard/${uid}`] = { username: username, pts: 0, missions: 0 };
  await db.ref().update(updates);

  console.log(`[EnsureUser] Created record for ${uid} (${username})`);
  return { success: true, created: true, username: username };
});

exports.updateBio = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const bio = String(data.bio || '').trim().slice(0, 120);
  if (bio && hasHarmfulContent(bio)) {
    throw new functions.https.HttpsError('invalid-argument', 'Bio contains inappropriate content');
  }
  const updates = {};
  updates[`users/${uid}/bio`] = bio || null;
  updates[`leaderboard/${uid}/bio`] = bio || null;
  await db.ref().update(updates);
  return { success: true };
});

// Server-side ad reward: +50 pts, max 10/day (Israel time), keeps leaderboard in sync
// ══════════════════════════════════════════════════════════════════
// DAILY LOGIN REWARD — streak with milestones.
// The streak keeps counting past 7 days; it only resets (cleanly, to 1) when a
// full day is missed. Days 1..30 come from the table below; from day 31 on it's
// a flat daily cap, with a milestone every 30th day.
// Milestone days: 7 (week), 14, 21, and every 30th day.
// ══════════════════════════════════════════════════════════════════
const DAILY_REWARDS = [
  20, 25, 30, 35, 45, 55, 150,        // 1..7    — day 7 = one week
  60, 65, 70, 72, 74, 76, 200,        // 8..14   — day 14 = two weeks
  78, 80, 82, 84, 86, 88, 250,        // 15..21  — day 21 = three weeks
  90, 91, 92, 94, 95, 96, 97, 98, 300 // 22..30  — day 30 = one month
];
const DAILY_CAP = 100;                // flat reward per day from day 31 on
const DAILY_MILESTONE_REWARD = 300;   // every 30th day after that (60, 90, ...)

function dailyRewardFor(day) {
  if (day <= 0) return DAILY_REWARDS[0];
  if (day <= DAILY_REWARDS.length) return DAILY_REWARDS[day - 1];
  return (day % 30 === 0) ? DAILY_MILESTONE_REWARD : DAILY_CAP;
}
// The milestone day number (7/14/21/30/60/...), or 0 when this day isn't one.
function dailyMilestoneFor(day) {
  return (day === 7 || day === 14 || day === 21 || (day > 0 && day % 30 === 0)) ? day : 0;
}

exports.claimDailyReward = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }

  const today = getIsraelDate();
  // Yesterday's Israel date, derived from today's date string (day-accurate)
  const yParts = today.split('-').map(Number);
  const yDate = new Date(Date.UTC(yParts[0], yParts[1] - 1, yParts[2]) - 86400000);
  const yStr = yDate.toISOString().slice(0, 10);

  let reward = 0, day = 1, milestone = 0, abort = null;
  const result = await db.ref(`users/${uid}`).transaction(u => {
    if (u === null) return u; // retry with real data
    abort = null;
    if (u.lastDailyClaim === today) { abort = 'CLAIMED'; return; }
    // Consecutive day? (claimed yesterday) → the streak keeps growing, with no 7-day
    // wrap-around. Missed a full day → a clean reset to 1, no credit carried over.
    // NOTE: dailyClaimStreak already meant "consecutive claim days" before this change,
    // so existing streaks carry over untouched — only the streak→reward mapping moved.
    const claimStreak = (u.lastDailyClaim && u.lastDailyClaim === yStr)
      ? (u.dailyClaimStreak || 0) + 1
      : 1;
    day = claimStreak;
    reward = dailyRewardFor(day);
    milestone = dailyMilestoneFor(day);
    u.pts = (u.pts || 0) + reward;
    u.seasonPts = (u.seasonPts || 0) + reward;
    u.lastDailyClaim = today;
    u.dailyClaimStreak = claimStreak;
    // Personal best, kept separately so breaking a streak never erases the record.
    u.longestDailyStreak = Math.max(u.longestDailyStreak || 0, claimStreak);
    return u;
  });

  if (!result.committed) {
    if (abort === 'CLAIMED') {
      throw new functions.https.HttpsError('already-exists', 'Already claimed today');
    }
    throw new functions.https.HttpsError('internal', 'Transaction failed');
  }

  const u = result.snapshot.val();
  await db.ref(`leaderboard/${uid}`).update({ pts: u.pts || 0, seasonPts: u.seasonPts || 0 });

  // A milestone is a real event, so it gets a real inbox entry. The "streak in danger"
  // reminder is deliberately NOT stored — the client renders it from today's state, so it
  // self-clears on claim and never eats into MAX_NOTIFICATIONS.
  // TODO(push): send a real push for the daily reward once the native layer ships.
  if (milestone) {
    await writeNotification(uid, 'streak_milestone', null, null, { day: milestone });
  }

  return {
    success: true,
    reward: reward,
    day: day,
    streak: u.dailyClaimStreak || 1,
    longest: u.longestDailyStreak || day,
    milestone: milestone,
    dayInCycle: ((day - 1) % 7) + 1, // legacy field — older cached clients still read it
    newPoints: u.pts || 0
  };
});

// ══════════════════════════════════════════════════════════════════
// REFERRAL — both inviter and new user get a one-time bonus.
// The referral code is simply the inviter's uid (link: ?ref=<uid>).
// ══════════════════════════════════════════════════════════════════
const REFERRAL_REWARD = 200;

exports.claimReferral = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const refUid = String(data.refUid || '');
  if (!refUid || refUid === uid || !isValidDbKey(refUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid referral');
  }

  // The new user must not already be referred, and the account must be young (anti-abuse)
  const meSnap = await db.ref(`users/${uid}`).once('value');
  const me = meSnap.val();
  if (!me) throw new functions.https.HttpsError('not-found', 'User not found');
  if (me.referredBy) {
    throw new functions.https.HttpsError('already-exists', 'Referral already used');
  }
  if (me.createdAt && (Date.now() - me.createdAt) > 7 * 86400000) {
    throw new functions.https.HttpsError('failed-precondition', 'Referral window expired');
  }

  // Referrer must exist
  const refSnap = await db.ref(`users/${refUid}`).once('value');
  if (!refSnap.exists()) {
    throw new functions.https.HttpsError('not-found', 'Inviter not found');
  }

  // Award the new user
  const meTxn = await db.ref(`users/${uid}`).transaction(u => {
    if (u === null) return u;
    if (u.referredBy) return; // abort - already referred
    u.referredBy = refUid;
    u.pts = (u.pts || 0) + REFERRAL_REWARD;
    u.seasonPts = (u.seasonPts || 0) + REFERRAL_REWARD;
    return u;
  });
  if (!meTxn.committed) {
    throw new functions.https.HttpsError('already-exists', 'Referral already used');
  }

  // Award the inviter
  const refTxn = await db.ref(`users/${refUid}`).transaction(u => {
    if (u === null) return u;
    u.pts = (u.pts || 0) + REFERRAL_REWARD;
    u.seasonPts = (u.seasonPts || 0) + REFERRAL_REWARD;
    u.referralCount = (u.referralCount || 0) + 1;
    return u;
  });

  // Keep leaderboards in sync
  const meVal = meTxn.snapshot.val();
  await db.ref(`leaderboard/${uid}`).update({ pts: meVal.pts || 0, seasonPts: meVal.seasonPts || 0 });
  if (refTxn.committed) {
    const refVal = refTxn.snapshot.val();
    await db.ref(`leaderboard/${refUid}`).update({ pts: refVal.pts || 0, seasonPts: refVal.seasonPts || 0 });
    await writeNotification(refUid, 'referral', uid, me.username, {});
  }

  return { success: true, reward: REFERRAL_REWARD, newPoints: meVal.pts || 0 };
});

// ══════════════════════════════════════════════════════════════════
// MONTHLY SEASON ROLLOVER — archives top players and resets seasonPts.
// Runs at 00:05 on the 1st of every month (Israel time). Lifetime `pts`
// is never touched — only the monthly `seasonPts` competition resets.
// ══════════════════════════════════════════════════════════════════
exports.rolloverSeason = functions.pubsub
  .schedule('5 0 1 * *')
  .timeZone('Asia/Jerusalem')
  .onRun(async (context) => {
    // Label the season that just ended (previous month)
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const seasonId = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;

    // Archive top 10 by seasonPts
    const lbSnap = await db.ref('leaderboard').orderByChild('seasonPts').limitToLast(10).once('value');
    const winners = [];
    lbSnap.forEach(child => {
      const d = child.val();
      winners.push({ uid: child.key, username: d.username || 'Player', seasonPts: d.seasonPts || 0 });
    });
    winners.reverse();
    await db.ref(`seasonWinners/${seasonId}`).set({ endedAt: admin.database.ServerValue.TIMESTAMP, winners });

    // Reset seasonPts for every user and every leaderboard entry
    const [usersSnap, lbAllSnap] = await Promise.all([
      db.ref('users').once('value'),
      db.ref('leaderboard').once('value')
    ]);
    const updates = {};
    usersSnap.forEach(c => { updates[`users/${c.key}/seasonPts`] = 0; });
    lbAllSnap.forEach(c => { updates[`leaderboard/${c.key}/seasonPts`] = 0; });
    await db.ref().update(updates);

    console.log(`[Season] Rolled over ${seasonId}: ${winners.length} winners archived, seasonPts reset`);
    return null;
  });

exports.updateLanguage = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid;
  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  const lang = String(data.lang || '').toLowerCase().trim();
  const ALLOWED_LANGS = ['en', 'he', 'ar', 'fr', 'es', 'de', 'pt', 'it', 'ja', 'ko', 'zh', 'ru'];
  if (!ALLOWED_LANGS.includes(lang)) {
    throw new functions.https.HttpsError('invalid-argument', 'Unsupported language');
  }
  await db.ref(`users/${uid}/lang`).set(lang);
  return { success: true };
});

// ══════════════════════════════════════════════════════════════════
// Admin-only: delete a single feed post AND free its storage media + comments + its room cross-post
// copy, if it has one. Runs via Admin SDK so it works on any user's post (feed rules only allow
// self-deletes).
//
// The room cross-post used to be left completely untouched -- a genuinely real bug, confirmed
// live (not just from reading the code): a video uploaded from a room, then "removed" from here,
// stayed fully visible in that room forever. The two records shared no reference to find one
// from the other. createFeedPost now writes that reference both ways the moment a cross-post is
// made (feed/{postId}/roomCrossPost + rooms/{code}/posts/{id}/feedPostId), which is what makes the
// cascade below possible -- but ONLY for posts created after that fix shipped. A post cross-posted
// before it has no roomCrossPost field to find its room copy by, so it's still an orphan; there's
// no reliable way to backfill that link after the fact (nothing on either existing record ties a
// specific feed post to a specific room post -- matching by uid+mediaURL+near-timestamp risks
// deleting the WRONG room post for someone who cross-posted twice close together).
exports.adminDeletePost = functions
  .https.onCall(async (data, context) => {
    requireAdmin(context);
    const postId = typeof data?.postId === 'string' ? data.postId : '';
    if (!isValidDbKey(postId)) throw new functions.https.HttpsError('invalid-argument', 'postId required');
    const reportId = typeof data?.reportId === 'string' ? data.reportId : '';

    const snap = await db.ref(`feed/${postId}`).once('value');
    const post = snap.val();
    if (post) {
      await Promise.allSettled([deleteFirebaseStorageUrl(post.mediaURL), deleteFirebaseStorageUrl(post.thumbnailURL)]);
    }
    if (post && post.roomCrossPost && post.roomCrossPost.roomCode && post.roomCrossPost.roomPostId) {
      await db.ref(`rooms/${post.roomCrossPost.roomCode}/posts/${post.roomCrossPost.roomPostId}`).remove().catch(() => {});
    }
    await db.ref(`feed/${postId}`).remove();
    await db.ref(`comments/${postId}`).remove().catch(() => {});
    // This is the only other path (besides a reported post) that removes content, and it had no
    // trace left behind at all -- a rejected pending upload just vanished. Log it the same way an
    // auto-flagged report is logged (byUid:'system'), so it shows up in the admin panel's Blocked
    // list alongside report-driven removals instead of disappearing with zero record.
    if (!reportId && post) {
      await db.ref('reports').push({
        byUid: 'system',
        reportedUid: post.uid || null,
        postId: postId,
        reason: 'pending_rejected',
        status: 'actioned',
        action: 'removed',
        createdAt: admin.database.ServerValue.TIMESTAMP
      });
    }
    return { success: true };
  });

// Post-hoc moderation (changed from pre-approval on 2026-08-28, at explicit request): a fresh
// user upload is visible in the feed immediately (see the client's isSafePost()) -- there's still
// no automated content-moderation check on the actual media (no image/video analysis), so this is
// the real check, it just now happens after the post is already live rather than before. "approve"
// here means "reviewed, leave it up" (clears it from the admin panel's queue); adminDeletePost
// below is the actual moderation action (block/remove) an admin takes on something that shouldn't
// stay up.
exports.adminApprovePost = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const postId = typeof data?.postId === 'string' ? data.postId : '';
  if (!isValidDbKey(postId)) throw new functions.https.HttpsError('invalid-argument', 'postId required');
  await db.ref(`feed/${postId}/approved`).set(true);
  return { success: true };
});

// Post-hoc moderation means content is public before a human ever looks at it -- the only thing
// keeping that exposure window short is an admin actually noticing there's something new to
// review, so a fresh upload pushes a notification to the admin(s) instead of relying on someone
// remembering to check the panel. Triggers on approved specifically (not the whole feed/{postId}
// node) so this doesn't fire on every view/like increment -- only on the "needs review" edge
// (creation via createFeedPost, or an existing post gaining media via updatePostMedia), not when
// adminApprovePost flips it back to true or on a redundant rewrite of the same false value.
exports.notifyAdminNewUpload = functions.database
  .ref('feed/{postId}/approved')
  .onWrite(async (change, context) => {
    const after = change.after.val();
    const before = change.before.exists() ? change.before.val() : undefined;
    if (after !== false || before === false) return;

    const postId = context.params.postId;
    const postSnap = await db.ref(`feed/${postId}`).once('value');
    const post = postSnap.val();
    if (!post) return;

    const what = post.mediaType === 'video' ? 'a video' : 'a photo';
    const body = `${post.username || 'A user'} uploaded ${what}`
      + (post.missionTitle ? ` for "${post.missionTitle}"` : '') + ' — tap to review';

    await Promise.all(ADMIN_EMAILS.map(async (email) => {
      try {
        const adminUser = await admin.auth().getUserByEmail(email);
        await sendPushTo(adminUser.uid, '🔍 New upload to review', body, { type: 'admin_review', postId });
      } catch (e) {
        // Admin has no account yet, or no push token registered -- not an error worth failing the
        // trigger over.
        console.warn('[Push] admin notify failed for', email, e.message);
      }
    }));
  });

// Admin-only: flip a user's premium flag manually (for testing the premium gating).
// Call from an admin account: firebase.functions().httpsCallable('setPremium')({ uid, value:true })
// TODO(premium-purchase): a REAL subscription purchase must set premium server-side, never from
//   the client. When Play Billing / Stripe is wired, verify the purchase in a webhook/callable and
//   run `db.ref('users/'+uid+'/premium').set(true)` from that server-verified context only.
exports.setPremium = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const uid = typeof data?.uid === 'string' ? data.uid.trim() : '';
  if (!uid) throw new functions.https.HttpsError('invalid-argument', 'uid required');
  const value = !!data?.value;
  await db.ref(`users/${uid}/premium`).set(value);
  return { success: true, uid, premium: value };
});

// Cancel premium. A signed-in user can cancel ONLY their own (we use context.auth.uid and ignore
// any client-supplied uid). An admin may cancel anyone by passing { uid }.
// TODO(premium-purchase): with real billing this must NOT be an instant removal. Standard subscription
//   behaviour is: keep premium ACTIVE until the paid period ends, then stop it from renewing. So this
//   should instead cancel the recurring Play Billing / Stripe subscription server-side here, and let a
//   billing webhook flip users/$uid/premium to false only when the paid period actually expires. That
//   prevents buy-cancel-rebuy abuse and refund farming.
exports.cancelPremium = functions.https.onCall(async (data, context) => {
  const callerUid = context.auth?.uid;
  if (!callerUid) throw new functions.https.HttpsError('unauthenticated', 'Sign in required');
  const requestedUid = typeof data?.uid === 'string' ? data.uid.trim() : '';
  // Default target is the caller. Cancelling anyone else is admin-only — a normal user passing
  // someone else's uid trips requireAdmin() and is rejected, so they can never affect other accounts.
  let targetUid = callerUid;
  if (requestedUid && requestedUid !== callerUid) {
    requireAdmin(context);
    targetUid = requestedUid;
  }
  await db.ref(`users/${targetUid}/premium`).set(false);
  return { success: true, uid: targetUid, premium: false };
});

// Shared by deleteAccount (self-service) and any admin-invoked cleanup: wipes every piece of
// data a uid owns across the DB, plus its hosted media. Does NOT touch the Firebase Auth record
// itself -- callers delete that separately once this resolves.
async function _wipeAccountData(uid) {
    const updates = {};
    updates[`users/${uid}`] = null;
    updates[`follows/${uid}`] = null;
    updates[`followers/${uid}`] = null;
    updates[`userLikes/${uid}`] = null;
    updates[`userSaves/${uid}`] = null;
    updates[`userRatings/${uid}`] = null;
    updates[`leaderboard/${uid}`] = null;
    updates[`usernames/${uid}`] = null;
    updates[`notifications/${uid}`] = null;
    updates[`userBlocked/${uid}`] = null;
    updates[`userMuted/${uid}`] = null;
    updates[`userStorage/${uid}`] = null;
    updates[`userInteractions/${uid}`] = null;
    updates[`debugLogs/${uid}`] = null;
    // Separate root-level node from users/{uid}/fcmTokens — sendPushTo() and the scheduled
    // broadcast pushes read this one directly. Without clearing it, a deleted account's device
    // token stays registered forever and keeps receiving broadcast pushes under a uid that no
    // longer exists.
    updates[`fcmTokens/${uid}`] = null;

    // Release the actual username reservation too (usernames/{uid} above is a separate reverse
    // index, uid -> name; the forward registry that doRegister's uniqueness transaction and
    // signup's duplicate-check use is usernames/{name} -> uid). Without this the chosen username
    // stays permanently squatted even after the account is gone.
    const userSnap = await db.ref(`users/${uid}`).once('value');
    const username = userSnap.val() && userSnap.val().username;
    if (username) updates[`usernames/${String(username).toLowerCase()}`] = null;

    // Remove this user from other people's followers lists (follows/{uid} above only deletes
    // WHO this user follows; each person they followed still has a followers/{them}/{uid} entry
    // that inflates their follower count with a ghost). Same for follows/{other}/{uid} entries
    // that other people's following lists hold for this user.
    const myFollowsSnap = await db.ref(`follows/${uid}`).once('value');
    myFollowsSnap.forEach(c => { updates[`followers/${c.key}/${uid}`] = null; });
    const myFollowersSnap = await db.ref(`followers/${uid}`).once('value');
    myFollowersSnap.forEach(c => { updates[`follows/${c.key}/${uid}`] = null; });

    const feedSnap = await db.ref('feed')
      .orderByChild('uid')
      .equalTo(uid)
      .once('value');

    const storageUrls = [];
    feedSnap.forEach(child => {
      updates[`feed/${child.key}`] = null;
      updates[`comments/${child.key}`] = null;
      const p = child.val();
      if (p && p.mediaURL) storageUrls.push(p.mediaURL);
      if (p && p.thumbnailURL) storageUrls.push(p.thumbnailURL);
    });

    // Comments this user left on OTHER people's posts (the feedSnap loop above only wipes
    // comment threads on the user's OWN posts). No index exists for "comments by uid" -- same
    // full-scan tradeoff exportMyData already makes for the same reason.
    const allCommentsSnap = await db.ref('comments').once('value');
    allCommentsSnap.forEach(postComments => {
      postComments.forEach(c => {
        const v = c.val();
        if (v && v.uid === uid) updates[`comments/${postComments.key}/${c.key}`] = null;
      });
    });

    // Chats this user is party to -- delete the shared thread entirely (both sides' history)
    // rather than leaving the other participant with a conversation from a ghost account.
    const chatMetaSnap = await db.ref(`chatMeta/${uid}`).once('value');
    chatMetaSnap.forEach(c => {
      const chatId = c.key;
      updates[`chats/${chatId}`] = null;
      const otherUid = chatId.split('_').find(u => u !== uid);
      if (otherUid) updates[`chatMeta/${otherUid}/${chatId}`] = null;
    });
    updates[`chatMeta/${uid}`] = null;

    await db.ref().update(updates);

    // Remove the user's hosted media too (best-effort; DB already cleaned above).
    if (storageUrls.length) {
      await Promise.allSettled(storageUrls.map(u => deleteFirebaseStorageUrl(u)));
    }
}

// Deletes the Firebase Auth record for a uid too (not part of _wipeAccountData, which only
// touches the DB/media) -- without this, "deletion" only ever wiped the database, and the same
// credentials could sign straight back in afterward.
async function _deleteAuthUser(uid) {
  try {
    await admin.auth().deleteUser(uid);
  } catch (authError) {
    if (authError.code !== 'auth/user-not-found') throw authError;
  }
}

exports.deleteAccount = functions
  .https.onCall(async (data, context) => {
  const uid = context.auth?.uid;

  if (!uid || isAnonymousCaller(context)) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in');
  }
  // No email_verified gate here (there used to be one): email verification isn't otherwise
  // enforced anywhere in the app, so requiring it just for deletion would silently block most
  // real users from ever being able to delete their own account -- the opposite of what this
  // endpoint is for.

  console.log(`[Delete] User ${uid} requesting account deletion`);

  try {
    await _wipeAccountData(uid);
    await _deleteAuthUser(uid);

    console.log(`[Delete] Account deleted for user ${uid}`);

    return {
      success: true,
      message: 'Account deleted successfully'
    };
  } catch (error) {
    console.error(`[Delete] Error deleting account ${uid}:`, error);
    throw new functions.https.HttpsError(
      'internal',
      'Failed to delete account: ' + error.message
    );
  }
});
