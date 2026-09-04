# Google Play Store Listing — Side Quest

> Refreshed 2026-09-04 for the actual submission pass. Supersedes the 2026-07-31 draft —
> most of what that version flagged as missing (app icon, feature graphic, release
> signing) has since been done; this pass re-verified all of it against the current
> app and corrected two stale promises found along the way (see "Fixed this pass").

## App name (30 chars max)
**EN:** Side Quest: Real-Life Missions *(30/30 chars)*
**HE:** Side Quest: משימות מהחיים *(25/30 chars)*

## Short description (80 chars max)
**EN:** Complete real-life missions, earn points, and climb the leaderboard! *(68/80)*
**HE:** השלימו משימות אמיתיות, צברו נקודות וטפסו בטבלת המובילים! *(56/80)*

> ⚠️ Both replace the old short description's "...and win real rewards!" — the Rewards
> Shop is disabled (no real fulfillment process exists, see `4ee5591`), so that line
> promised something the app doesn't currently deliver. Same category of issue as the
> stale terms.html line fixed this pass.

## Full description (4000 chars max)

**EN:**
```
⚡ Side Quest turns your everyday life into a game!

Every day you get real-life missions — talk to a stranger, explore somewhere new, take on a dare. Complete them, snap a photo or video as proof, and earn points.

🎯 DAILY MISSIONS
Fresh challenges every day. Easy, medium and hard — the harder the mission, the more points you earn. Keep your streak alive for bonus rewards.

🕹️ CHALLENGE ROOMS
Create or join a room with a 5-character code and do missions together with friends in real time — shared chat, shared feed, one host in charge.

🏆 LEADERBOARDS
Compete with friends, your country, and the whole world. Climb the all-time rankings and become a Legend.

🎬 SHARE YOUR WINS
Your mission proofs become posts in a TikTok-style feed. Get likes, comments and followers. Discover what others are doing with hashtags and search.

💬 CHAT WITH FRIENDS
Send direct messages, follow your favorite creators, and build your crew.

🛡️ SAFE BY DESIGN
Every photo and video is automatically screened before it goes public, all text content is filtered, you control who can message you, and you can report or block anyone in one tap. Your profile can be made private any time.

Side Quest is for ages 13+. Missions take place in the real world — always stay safe and follow local laws.

Privacy Policy: https://flasharena-f35b1.web.app/privacy.html
Terms of Service: https://flasharena-f35b1.web.app/terms.html
```
*(1,097 chars — well under the 4000 limit)*

**HE:**
```
⚡ Side Quest הופך את היום-יום שלכם למשחק!

כל יום מחכות לכם משימות מהחיים האמיתיים — לדבר עם זר, לגלות מקום חדש, לקחת אתגר. השלימו אותן, צלמו תמונה או סרטון כהוכחה, וצברו נקודות.

🎯 משימות יומיות
אתגרים חדשים כל יום. קלות, בינוניות וקשות — ככל שהמשימה קשה יותר, כך תרוויחו יותר נקודות. שמרו על רצף ימים בשביל בונוסים.

🕹️ חדרי אתגר
צרו או הצטרפו לחדר עם קוד בן 5 תווים ובצעו משימות יחד עם חברים בזמן אמת — צ'אט משותף, פיד משותף, ומארח אחד שמנהל את החדר.

🏆 טבלאות מובילים
התחרו מול חברים, המדינה שלכם, והעולם כולו. טפסו בדירוג הכללי והפכו ל-Legend.

🎬 שתפו את ההצלחות שלכם
ההוכחות שלכם למשימות הופכות לפוסטים בפיד בסגנון TikTok. קבלו לייקים, תגובות ועוקבים. גלו מה אחרים עושים דרך האשטגים וחיפוש.

💬 צ'אט עם חברים
שלחו הודעות ישירות, עקבו אחרי היוצרים האהובים עליכם, ובנו את החבורה שלכם.

🛡️ בטוח מעצם התכנון
כל תמונה וסרטון נבדקים אוטומטית לפני שהם עולים לציבור, כל תוכן טקסטואלי מסונן, אתם שולטים במי יכול לשלוח לכם הודעות, ותוכלו לדווח או לחסום כל אחד בלחיצה אחת. אפשר להפוך את הפרופיל לפרטי בכל רגע.

Side Quest מיועד לגילאי 13 ומעלה. המשימות מתבצעות בעולם האמיתי — תמיד שמרו על הבטיחות שלכם ופעלו לפי החוק המקומי.

מדיניות פרטיות: https://flasharena-f35b1.web.app/privacy.html
תנאי שימוש: https://flasharena-f35b1.web.app/terms.html
```

<!--
⚠️ Premium is deliberately NOT mentioned above: setPremium/cancelPremium exist in
the backend but there's no real purchase flow yet (admin-granted only, confirmed
still true 2026-09-04). Don't add a "Go Premium" bullet until real Play Billing is
wired up — this is one of the two items שחר is separately clarifying scope on.

⚠️ No rewards-shop bullet, same reasoning as the short description above.
-->

## Category
Social

## Tags
social, missions, challenges, leaderboard, real-life

## Content rating questionnaire — recommended answers
Re-verified against the current app 2026-09-04 (not just carried over from July):
- **User-generated content:** YES — photos, videos, captions, comments, bios, room chat, DMs
- **Users can communicate with each other:** YES — DMs, comments, room chat, all server-side moderated
- **Users can share their location:** NO — only coarse country from device locale, never precise, never shown to other users
- **Digital purchases:** NO *(re-confirmed: `setPremium`/`cancelPremium` are still admin-only, no real billing wired up — flip this the moment that changes)*
- **Violence / sexuality / profanity:** the app **prohibits** all of these and actively moderates for them (text keyword filter across en/he/ar + Google Cloud Vision SafeSearch on every photo/video before it's public), but — important — this is a "dare"-style UGC app where users write and film their own real-life challenges. **My recommendation: don't answer this section as if the app has no risk of this content.** Answer honestly that it's user-generated and moderated, not that such content is absent by design. Given UGC + real-life dares/challenges + messaging, I'd expect this to land in **Teen (13+)** at minimum in Play's IARC questionnaire, possibly higher depending on exactly how the questionnaire's "user-generated content" and "may contain user-to-user communication" branches score it. This isn't something I can finalize for you — the actual IARC questionnaire is filled out live in Play Console and produces the real rating — but go in expecting "above Everyone," not "Everyone."
- **Target age / audience:** 13+ — app self-enforces this (real date-of-birth field blocks registration under 13 on email signup; explicit 13+ checkbox + visible text on Google signup). When Play Console asks "is this app directed at children," answer **no** — nothing here is designed for or targets under-13s, it just permits 13+ same as most social apps.

## Data Safety form — declare these
Re-verified against the current, live `privacy.html` 2026-09-04:
- **Email address** — account management, required
- **Username** — account management, visible to others, required
- **Photos & videos** — app functionality, user-generated content, required for missions
  - Hosted across two processors: **Firebase Storage** (images) and **Bunny.net** (video CDN) — both are already disclosed in the Privacy Policy
- **Messages** — app functionality — DMs + room chat, stored server-side
- **Approximate location** — app functionality — country only, derived from device locale, never precise, never shown to other users
- **Device push token** (Firebase Cloud Messaging) — app functionality, notifications
- **Crash logs & diagnostics** (Sentry) — app functionality
- All data encrypted in transit (HTTPS/TLS). Users can request deletion via in-app account deletion (Profile → Delete My Account), self-service, no waiting on support.

## Assets checklist
- [x] **App icon 512×512** — `icon-512.png`, verified current branding (coral/purple gradient bolt-question-mark mark), correct dimensions, matches the native app's own mipmap icons pixel-for-pixel
- [x] **Feature graphic 1024×500** — `feature-graphic.png`, verified current branding + correct dimensions, includes wordmark
- [ ] **Phone screenshots (2–8 required)** — only got 2 of a planned ~5 captured (Missions/home screen, Feed) before pausing device work because שחר was actively using the phone in real time. Have NOT captured Profile, a Room, or Leaderboard yet. **Also worth flagging honestly:** the feed screenshot I did get shows genuinely limited real content right now (pre-launch — mostly שחר's own test posts, one of which is his desk/monitor, not great marketing material). The screenshots will look substantially better once a few real users have posted a variety of missions — worth considering whether to wait on this specific asset, or note that Play Console usually allows updating screenshots after initial submission without a new review cycle.
- [x] **Privacy policy URL** — `https://flasharena-f35b1.web.app/privacy.html`, confirmed live (HTTP 200), linked from in-app Settings and every consent screen
- [x] **Terms URL** — `https://flasharena-f35b1.web.app/terms.html`, confirmed live (HTTP 200)

## Release build — READY
- **Signed release AAB built and verified:** `android/app/build/outputs/bundle/release/app-release.aab` (5,366,887 bytes / 5.1 MB), built clean via `./gradlew bundleRelease`, `jarsigner -verify` confirms **"jar verified."** against the real release keystore (not debug).
- **Release keystore:** `android/keystore-release/sidequest-release.jks` (correctly gitignored, not committed), alias `sidequest`, cert valid until 2056-08-02. A backup copy already exists at `OneDrive\שולחן העבודה\SideQuest-KEYSTORE-BACKUP-DO-NOT-LOSE\sidequest-release.jks` — good, this is the one file that's genuinely unrecoverable if lost (losing it means never being able to publish an update to this app again once it's live).
- **versionCode:** 8 · **versionName:** 1.5 — this being the first Play Store submission, starting above 1 is completely fine; Play Console only requires each future upload's versionCode to be strictly higher than the last one it has on record.
- **targetSdk 36 / minSdk 24 / compileSdk 36** — targetSdk is current, satisfies Play's target-API requirement.

## ⚠️ Found this pass — Google Sign-In will likely break on the Play-distributed build
Checked `google-services.json`: only **one** certificate SHA-1 is registered for Google Sign-In on this Firebase project — `2d05ff1b7354fd8f02c876b286ffe4bc5ab1df94`, which is the **debug** keystore's fingerprint (the one everything has been tested against this whole engagement). The **release** keystore's own SHA-1 (`B4:F7:20:DE:EF:99:54:34:BD:B6:04:7F:85:D6:E0:00:7C:0A:58:7A`) is registered nowhere.

This matters because of how Play Store signing works: when you upload the AAB, Google Play App Signing (mandatory for new apps) generates **its own** app signing certificate and re-signs the APK it actually distributes to users with that — a **third**, not-yet-known SHA-1, different from both the debug one and the release upload key above.

**What this means practically:** Google Sign-In will not work for anyone who installs the app from the Play Store, until you take the SHA-1 fingerprint Play Console shows you after the first upload (Play Console → your app → Setup → App integrity → App signing) and add it in Firebase Console → Project Settings → Your Android app → Add fingerprint. This is a known, standard step for Capacitor/Firebase apps going to Play Store — not a bug, just an easy-to-miss setup step, worth doing right after the first upload rather than discovering it from a bug report. I can add the release upload key's own fingerprint to Firebase right now if you want (I have the CLI access), but I did not do it without asking since it's a live change to your Firebase project's OAuth configuration.

## Explicitly not started (per שחר's instruction, pending his clarification)
- **Advertising** setup — AdMob/ad units, ad-related Play Console declarations
- **Payments** setup — Play Billing, developer payment profile, anything monetization-related

## Still needs שחר directly
- A Google Play Developer account ($25 one-time), if not already set up
- The 3 remaining screenshots (Profile, a Room, Leaderboard) — I can finish these next time the phone is free
- Deciding on the Google Sign-In fingerprint step above (want me to add it now, or after your first Play Console upload once you have the real app-signing SHA-1?)
- Actually filling in and submitting the Content Rating questionnaire and Data Safety form in Play Console itself — I can only hand you accurate answers to give it, not submit on your behalf
- Uploading the AAB and going through Play Console's own submission flow
