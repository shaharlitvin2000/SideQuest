# Twitch Login — Feasibility Assessment & Plan

Status: **assessment only, nothing implemented**. Written after reading the existing auth code
end-to-end and researching Twitch's OIDC support + Firebase's requirements.

## TL;DR

- Twitch login is **feasible** on all platforms, but Firebase Auth has **no built-in Twitch
  provider**, so it needs one of two approaches (below).
- The hard requirement — *"works equally well on every phone and every browser"* — is the deciding
  factor. It's genuinely **easier to guarantee with the custom-token approach** (Approach B),
  because we control every step of the flow instead of depending on Firebase's hosted redirect
  handler + the Capacitor plugin's OIDC flow + a known Twitch id_token quirk.
- Either way this is a **medium-sized feature**: ~1 day of implementation + real cross-device
  testing, plus a Twitch Developer app registration (שחר has to do that part — it's tied to his
  Twitch account).

## How auth works today (the constraint we're building around)

- Auth is **100% Firebase JS SDK driven**. `onAuthStateChanged` (`index.html:2882`) is the single
  pickup point for the whole app. Every sign-in method ends by getting a JS SDK session, one way
  or another.
- **Google, native Android**: `FirebaseAuthentication.signInWithGoogle()` (Capacitor plugin, in
  `skipNativeAuth` mode) returns *just an ID token* → app builds a credential → `auth.signInWithCredential()`.
  Google's own OAuth is blocked inside a WebView, which is why the native plugin exists.
- **Google, browser**: `auth.signInWithPopup(new firebase.auth.GoogleAuthProvider())`.
- **Username for federated users**: auto-derived, **no picker**. The `ensureUser` Cloud Function
  (`firebase/functions/index.js:3859`) sanitizes the Google display name → `username`. Only the
  email/password signup path (`doRegister`) has a typed, uniqueness-checked username.
- `authDomain` is the default `flasharena-f35b1.firebaseapp.com`, but the app is **served from
  `flasharena-f35b1.web.app`** — a different domain. This mismatch is why `signInWithRedirect` is
  risky (see below); `signInWithPopup` is unaffected.

## Twitch as an identity provider — what's actually true

- Twitch **is OIDC-compliant**. Discovery doc: `https://id.twitch.tv/oauth2/.well-known/openid-configuration`.
  Issuer `https://id.twitch.tv/oauth2`, standard authorize/token/jwks/userinfo endpoints.
- **The catch**: Twitch's `id_token` does **not** include `preferred_username` / `email` / `picture`
  by default. Those claims only appear if the authorize request carries an explicit
  `claims={"id_token":{"preferred_username":null,...}}` parameter, *or* you use the code flow and
  read them from the `/userinfo` endpoint (or Twitch's `/helix/users` API). This directly affects
  "use the Twitch username" — the username is not just sitting in the token.
- Twitch requires a registered **Developer Application** (→ Client ID + Client Secret) with the
  exact redirect URI(s) whitelisted. This registration is on שחר's Twitch account, not something
  code can do.

---

## Approach A — Firebase Generic OIDC provider (`oidc.twitch`)

Configure Twitch as a generic OIDC provider in the Firebase Console, then:
- **Native Android**: `FirebaseAuthentication.signInWithOpenIdConnect({ providerId: 'oidc.twitch' })`
  — the plugin (v8.3.0, method exists since 6.1.0) opens a Custom Tab, Twitch redirects to
  `genericidp://firebase.auth/`, which `GenericIdpActivity` (already in the merged manifest via
  `firebase-auth`, no new manifest entry needed) catches. Returns an `OAuthCredential` → feed to
  `auth.signInWithCredential(firebase.auth.OAuthProvider('oidc.twitch').credential({...}))`,
  exactly mirroring the existing Google native pattern.
- **Browser**: `auth.signInWithPopup(new firebase.auth.OAuthProvider('oidc.twitch'))` — same call
  shape as the existing Google popup.

**Requires: upgrading the Firebase project to "Firebase Authentication with Identity Platform."**
- Free to enable, no license fee. Free tier is 50,000 MAU on Blaze (this app is pre-launch — not
  a cost concern for a long time).
- **It's a one-way door** — Google does not support downgrading back to plain Firebase Auth. It's
  a superset (adds MFA, blocking functions, audit logs, SAML/OIDC), so nothing breaks, but the
  decision is permanent and should be made deliberately.

**Pros**
- Less code (~30-40 client lines + console config), reuses the exact Google native+popup pattern.
- Firebase handles token validation, the redirect handler, and JWT signature checks.
- Real federated identity in Firebase's eyes (cleaner future account-linking).

**Cons / risks**
- The Identity Platform upgrade is permanent.
- **The username quirk**: need to configure the OIDC provider as *code flow* (client secret,
  which we'll have) so Firebase reads `preferred_username` from `/userinfo` — or pass a custom
  `claims` parameter. Some uncertainty about exactly how the username surfaces through
  `signInWithCredential` on the native path (`additionalUserInfo.profile` should carry it, but
  this is untested in this app). The client would then pass the username to a
  `ensureUser`-style Cloud Function, since arbitrary OIDC claims don't land in `context.auth.token`
  automatically.
- Browser `signInWithPopup` on some **mobile browsers** is unreliable (popup blocking). Falling
  back to `signInWithRedirect` runs into the `authDomain` ≠ hosting-domain third-party-cookie
  problem that's currently breaking `signInWithRedirect` for many Firebase apps. This is the main
  threat to the "works on every browser" requirement.
- Depends on the Capacitor plugin's OIDC flow working across Android OEMs/versions — untested here.

---

## Approach B — Custom token via a Cloud Function (we own the whole flow)

1. Client opens Twitch's authorize URL (code flow) — in a **popup** on web, a **Custom Tab**
   (`@capacitor/browser`) on native.
2. Twitch redirects to a callback URL **on our own domain** (`flasharena-f35b1.web.app/twitch-callback...`).
   - Web: a tiny `twitch-callback.html` does `postMessage(code)` to the opener + closes.
   - Native: one **App Link / custom-scheme intent filter** added to `MainActivity` (it has none
     today) catches the redirect; `@capacitor/app`'s `appUrlOpen` hands us the code; we close the
     Custom Tab.
3. Client sends the `code` to a new Cloud Function `twitchAuth`.
4. Function exchanges the code for Twitch tokens (server-side, with the client secret), calls
   Twitch `/helix/users` → gets the Twitch user id + login/display name, then mints a Firebase
   **custom token** for uid `twitch:<twitchUserId>` and returns it.
5. Client: `auth.signInWithCustomToken(token)` → normal `onAuthStateChanged` pickup.
6. The function also writes `users/<uid>.username` directly from the Twitch name (no client
   round-trip, no claims quirk).

**No Identity Platform upgrade needed** — custom tokens work on the current plan. Fully
reversible (delete the function + button).

**Pros**
- **Genuinely identical on every platform** — we control the redirect target, the token
  exchange, and the username source. No dependency on Firebase's hosted redirect handler, the
  plugin's OIDC flow, or Twitch's id_token claim behavior.
- Username comes straight from `/helix/users` server-side — 100% reliable.
- No permanent project change.

**Cons**
- More code: ~80-line Cloud Function (OAuth token exchange — no precedent in this codebase;
  `admin.auth()` is deletion-only today) + client OAuth-code flow + the native redirect handling.
- One new `MainActivity` intent filter + `@capacitor/browser` + `@capacitor/app` (App plugin is
  likely already present via Capacitor core; Browser plugin may need adding) → **requires a new
  APK build** and reinstall, not just a hosting deploy.
- We're responsible for validating the Twitch token correctly (straightforward, but must be
  right — verify `token_type`, the `aud`/`client_id`, use HTTPS, don't trust client-supplied
  anything except the `code`).
- Custom-token uids aren't "linked" to a federated identity — if we later want "link my existing
  Google account to Twitch too," that's manual. (The app's account-linking today is minimal
  anyway.)

---

## Recommendation

Given the **explicit "must work equally well everywhere" requirement**, I lean **Approach B
(custom token)**. The extra code buys certainty: the three failure modes that could make Approach
A behave differently across devices (Firebase redirect handler + third-party cookies, the
Capacitor OIDC flow across OEMs, Twitch's id_token claim quirk) all just disappear when we own
the flow. It also avoids the permanent Identity Platform upgrade.

Approach A is the right call if: (a) שחר is fine making the Identity Platform upgrade permanently
(it's a reasonable thing to want anyway — MFA/blocking-functions/audit-logs come with it), and
(b) we're willing to accept a round of "test on 5 different browsers and hope popup works" for the
web path.

## Open questions before implementation

1. **Approach A or B?** (drives everything below)
2. **Twitch Developer App**: שחר needs to create one at dev.twitch.tv → give me the Client ID
   (the secret goes into Cloud Functions secrets, never the client). What redirect URIs to
   register depends on the approach:
   - A: `https://flasharena-f35b1.firebaseapp.com/__/auth/handler`
   - B: `https://flasharena-f35b1.web.app/twitch-callback.html` (web) + the native scheme/App Link
3. **Username collisions**: Twitch usernames are globally unique on Twitch, but might already be
   taken *in this app* by a different user. Follow `doRegister`'s existing pattern (append
   `_<uid-prefix>` on collision), or add a one-time "pick your username" step for Twitch users?
   Google users currently get no such step and no uniqueness check — do we want to fix that too
   while we're here, or match the existing (loose) behavior?
4. **Button placement**: a "Continue with Twitch" button next to the existing Google button on
   the sign-up sheet (`index.html:1570`), same styling?
5. **Existing users**: if someone already signed up with Google using the same email their Twitch
   account uses — do we care about merging, or is a separate account acceptable? (Approach B with
   `twitch:<id>` uids = always separate. Approach A = Firebase's
   `account-exists-with-different-credential` handling kicks in, which the app already partially
   handles for Google/password.)

## Status (implemented, live)

Approach B, shipped. Answered along the way:
- Client ID: `y8iv0k519z9qgppbbetn7xot8pc478` (Confidential client, redirect URL
  `https://flasharena-f35b1.web.app/twitch-callback.html` registered on the Twitch app).
  `TWITCH_CLIENT_SECRET` is a Cloud Functions secret, never in code.
- Username collisions: **not** auto-suffixed. On collision the account is created with a
  throwaway unique placeholder and the client immediately opens the existing change-username
  modal so the user picks their own name (see `needsUsernameChoice` in `twitchAuthImpl`).
- Button: "Continue with Twitch" next to Google, same style.
- Existing-user merge: not built — a Twitch sign-in is always a separate `twitch:<id>` account,
  same as Approach B's original tradeoff. Not revisited since it wasn't flagged as needed.

### One-time infra gotcha (already fixed on this project, document in case of a fresh project)

`admin.auth().createCustomToken()` failed in production with:
`FirebaseAuthError: Permission 'iam.serviceAccounts.signBlob' denied ... code: 'auth/insufficient-permission'`

Cloud Functions Gen1 runs as the App Engine default service account
(`<project-id>@appspot.gserviceaccount.com`), which has no local private key to sign a custom
token with — it has to ask the IAM API to sign it, which requires that service account to hold
`roles/iam.serviceAccountTokenCreator` **on itself**. This isn't granted by default. Fixed once
via the IAM API (`serviceAccounts.setIamPolicy` on
`flasharena-f35b1@appspot.gserviceaccount.com`, granting
`roles/iam.serviceAccountTokenCreator` to `serviceAccount:flasharena-f35b1@appspot.gserviceaccount.com`).
Console equivalent: IAM & Admin → Service Accounts → the App Engine default service account →
Permissions → grant itself "Service Account Token Creator". Verified end-to-end on שחר's real
device (real Twitch OAuth grant, real custom-token sign-in, correct RTDB records) on 2026-09-11;
test records cleaned up immediately after.
