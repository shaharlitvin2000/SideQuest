# In-Feed Ads — Implementation Plan (scoping only, not started)

> Drafted 2026-09-04 per שחר's brief: ads roughly every 5–10 content items across the
> main feed, profile video-viewing, and rooms. This is planning/research only — no
> code written yet, holding for a go-ahead. Premium/subscription is a separate,
> still-unscoped piece (waiting on what premium unlocks) and isn't covered here.

## The one thing worth deciding before anything else: interstitial, not true "native in-feed"

שחר's brief said "AdMob interstitial/native ads mixed into the video feed, TikTok-style."
Worth being precise about what's actually buildable here, because those are two
different things:

- **A true in-feed native ad** (an ad card that scrolls *as if it were the next post*,
  seamlessly inline in the feed) is how TikTok's own app does it — but TikTok is a
  fully native app. This app's feed is HTML/CSS/JS running inside a WebView; AdMob's
  native ad views are Android platform Views, not web content. Rendering one so it
  visually sits inline between two WebView-rendered feed slots, scrolls at the same
  rate, and overlaps correctly, means precisely positioning a native Android View on
  top of a specific scroll offset inside a WebView every frame — fragile, and a much
  bigger native-Android engineering effort than anything else touched so far in this
  app (which has stayed almost entirely in the web layer, by design — recall
  `capacitor.config.json`'s `server.url` architecture).
- **A full-screen interstitial ad**, shown *between* swipes rather than woven into the
  scroll itself, is what `@capacitor-community/admob` actually does well, and is how
  most hybrid (Capacitor/Ionic/React Native) TikTok-style apps handle this in practice.
  The user experience is: swipe past your Nth video → the next swipe shows a
  full-screen ad instead of a post → closing it lands you on the next real post.

**Recommendation: build interstitials at the 5–10 cadence, not true in-feed native
ads.** Functionally delivers exactly what was asked (an ad roughly every 5-10 items,
on all 3 surfaces) without the fragile native-overlay engineering. Flagging this
distinction now specifically so it's a decision, not a surprise later.

## Plugin

**`@capacitor-community/admob`, v8.1.0** — current, actively maintained, built for
Capacitor 8 (this project is on 8.4.2) and Android minSdk 24 (this project's
`minSdkVersion` is also 24 — no floor bump needed). Pins Google Mobile Ads SDK 25.4.x.
[GitHub](https://github.com/capacitor-community/admob) · [npm](https://www.npmjs.com/package/@capacitor-community/admob)

## What needs שחר before any of this can actually run

1. **An AdMob account** (Google account, separate signup from Play Console) and an
   **AdMob App ID** for `com.sidequest.app`.
2. **Ad unit IDs** — at minimum one Interstitial ad unit; could do one shared unit
   across all 3 surfaces or one each if he wants separate reporting per surface later.
3. Until those exist, everything below can be built and fully tested against **Google's
   published test ad unit IDs** (safe to ship to a test build, never in the real
   release) — so I don't need to block on this to start, just to ship for real.

## Native setup (one-time)

- `npm i @capacitor-community/admob`, `npx cap sync android`.
- `AndroidManifest.xml`: add the `com.google.android.gms.ads.APPLICATION_ID` meta-data
  tag under `<application>` (the App ID from step 1 above, via a `strings.xml` entry —
  small, mechanical addition to the manifest reviewed a few turns ago).
- `AdMob.initialize()` once at boot (alongside the existing Firebase init in the boot
  sequence).
- **Consent (GDPR/UMP) and Google Play policy declaration:**
  - Google requires a consent flow for EU/EEA/UK users before showing personalized
    ads (the plugin's `requestConsentInfo()`/`showConsentForm()` — Google's UMP SDK
    under the hood). This needs wiring in regardless of ad placement design, or the
    app risks an AdMob policy strike.
  - Play Console's "App content" section has its own **Ads declaration** ("Does your
    app contain ads?" → Yes) — separate from, and in addition to, the content-rating
    questionnaire I already drafted answers for. Worth updating that listing prep
    once this ships.
  - `privacy.html` needs a new line disclosing AdMob as a data processor (device
    identifiers for ad delivery/targeting) — same pattern as the existing Bunny.net/
    Sentry disclosures, just one more entry.

## Per-surface integration points (checked against the actual current code)

The three surfaces turned out to be **three architecturally different navigation
systems**, not one shared component — worth knowing before estimating effort:

| Surface | Current navigation mechanism | Where a counter would hook in |
|---|---|---|
| **Main feed** | `feedSlide()` / `feedSlideFollowing()` — discrete "commit to post N" calls on every swipe | Right where `feedPos`/`followingPos` actually changes (the same spot the like-targeting fix from this session reset its own tracking state) |
| **Profile video-viewing** | `feedViewPost()` + `fpvSlide()` — the standalone single-post viewer (also what the admin Reports fix from this session repurposed) | Inside `fpvSlide()`, on each committed slide |
| **Rooms** | `openRoomViewer()` → `openMediaViewer()`, a **different**, simpler viewer using an `IntersectionObserver` (scroll-snap, not discrete slide calls) — also shared by Saved Posts and hashtag search, which do **not** get ads | Inside the `IntersectionObserver` callback, but **only when opened from a room** — needs a flag/param threaded through `openMediaViewer()` so Saved/hashtag callers don't get ads leaked in by accident |

That third one is the one real gotcha: without scoping it, a naive implementation
would put ads in Saved Posts and hashtag search too, which nobody asked for.

## Frequency/counter design (draft, open to feedback)

- Per-surface counter (feed, profile-viewer, room-viewer each track independently —
  watching 8 room videos shouldn't "use up" progress toward a feed ad, they're
  different sessions/contexts).
- Threshold **randomized per-cycle within 5–10** (re-rolled fresh after every ad
  shown) rather than a fixed number — avoids a user learning "it's always the 7th
  video" and gaming/anticipating it, matches how most apps actually do this.
- Ad show is a **swipe-time interstitial**, not a hard block — if the ad fails to
  preload (offline, no fill, AdMob error), the swipe just proceeds to the next real
  post rather than getting stuck. Never let an ad failure break navigation.
- Preload the *next* interstitial proactively once one is shown/dismissed, so there's
  no visible load-delay stutter when the counter hits threshold next time.
- Not yet decided, worth your input: does an interstitial pause/count against a video
  that's mid-playback, or only trigger on a genuine "swiped past" commit? (Leaning
  toward the latter — matches how the counter design above already treats a swipe as
  the countable unit.)

## Rough scope estimate

Once ad unit IDs exist (or using Google's test IDs to build against in the meantime):
plugin install + native manifest wiring + consent flow is a self-contained, one-time
piece; the 3 surface integrations are each small but genuinely separate (per the table
above); the room-viewer scoping fix (not leaking into Saved/hashtag) is a small but
easy-to-miss detail. Realistic as a single focused build-and-verify pass once
approved, similar in size to the moderation-pipeline work already shipped this
engagement.

## Open questions for שחר (before I start building)

1. Interstitial-only, per the recommendation above — confirm, or does he want to
   discuss the true in-feed-native alternative despite the engineering cost?
2. One shared ad unit across all 3 surfaces, or separate ones per surface?
3. Should watching a room's videos and browsing the main feed share one ad "budget,"
   or track independently (my draft assumes independently — see above)?
4. OK to build/test against Google's test ad unit IDs now and swap in real ones once
   his AdMob account exists, so this isn't blocked waiting on that?
