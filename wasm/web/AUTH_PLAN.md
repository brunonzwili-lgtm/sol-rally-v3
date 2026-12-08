# Auth + embedded wallet plan (decision doc)

Status: **Option A chosen; integration active locally.** No deploy. The public
App ID is set; all sign-in UI lives on `/login.html`.

## Current state

- `wasm/web/db.js` — Neon Auth (old Supabase-compatible) for email/password sign-up/sign-in, plus a `localStorage` fallback (`solrally_accounts`, `solrally_session`) so the game works offline. No social login: `GET /authorize?provider=google` on the current Neon Auth URL returns **404**.
- No `package.json`; everything is vendored/plain scripts.
- Leaderboard accounts are just strings (`account`), so identity mapping is simple but must avoid orphaned scores.
- The old bundled Supabase client (`wasm/web/auth.js`) was unreferenced and carried Solana wallet plumbing, so it was removed. Privy is the sole identity provider now.

## Goal

Social login **and** embedded wallets. The chain decision is settled: **Arc**
(EVM, USDC-native) for staking, with Privy's Ethereum embedded wallet signing
Arc transactions. Keep the local fallback working.

## Options

| Option | Social login | Embedded wallets | Multi-chain / multi-wallet | Cost at hobby scale | Main cost to us |
|---|---|---|---|---|---|
| **A. Privy as sole provider** (recommended) | Google, Apple, X, Discord, Telegram, Farcaster, email/SMS OTP, passkeys | Yes | Yes — one user can hold wallets across chains (`chainType` + `createAdditional`) | Free: 0–499 MAU, 50k signatures + $1M tx/mo | Replace Neon Auth; rework `db.js` account mapping; vendor SDK; dashboard app + allowed origins |
| **B. Neon Managed Better Auth now, wallets later** (Web3Auth/Turnkey) | Google, GitHub, Microsoft, Apple, Discord, Vercel | Not now — add later | Vendor-dependent | Neon + vendor free tiers | Migrate to Managed Better Auth; per-branch OAuth config; no wallets until phase 2 |
| **C. Web3Auth, keep Neon Auth** | Keep current (email/password) + Web3Auth social | Yes | Yes; "bring your own auth" avoids Privy's bridge fee | Free tiers available | Another vendor; account mapping; no Neon social login |
| **D. Neon + Privy JWT bridge** | Keep Neon | Yes | Yes | **Scale plan $499/M** — avoid | Not worth it for a local game |

## Why A

- Only option that delivers *both* goals in one system, with no chain decision locked in — enable chains later as needed.
- One user identity → multiple wallets maps cleanly to "chain undecided, multiple ewallets ok."
- Free at our scale; D is the trap (the JWT bridge that preserves Neon requires the $499/M Scale plan).
- Privy docs recommend MFA because delegated social login controls wallet access; enable it if real funds are ever involved.

## Implementation sketch (A)

1. **Privy dashboard** — create app, set allowed origins for `localhost:8000`, pick login methods, enable the Ethereum embedded wallet and add **Arc Testnet (`5042002`)** (and Arc mainnet (`5042`) when ready) under Networks.
2. **Vendor SDK** — no `package.json`, so either ship a browser bundle or call the REST API; avoid adding a build toolchain.
3. **Identity mapping** — map `Privy user id → leaderboard account` in `db.js`; preserve existing local accounts (link by email/nickname or keep a legacy path) so scores aren't orphaned.
4. **Sign-in UI** — add Privy social buttons; keep the local fallback path intact.
5. **Wallets** — create the Ethereum embedded wallet lazily and expose the EIP-1193 provider so `arc-stakes.js` can approve and stake USDC on Arc.
6. **Verify** — host-only browser test: sign in, wallet created, score posted, logout/login returns same account, and a staked-room transaction signs on Arc.

## Open decisions (need your call)

- Which social providers first (Google only is the smallest start)?
- Migrate existing local accounts, or start fresh?
- Enable Arc mainnet in Privy now, or only after Arc testnet staking is verified?

## Risks / notes

- Existing Neon users/scores must not be orphaned by an identity switch.
- Privy SDK is React-oriented; vanilla integration needs care.
- Keep `deploy/` untouched; all work local/uncommitted.

## What was built (local, uncommitted)

| File | Purpose |
|---|---|
| `privy-config.js` | App ID / client ID + enabled providers, OTP methods, and the Ethereum-only `walletChains`. |
| `privy-auth.js` | Vanilla ES module: boots the core SDK, restores sessions, handles OAuth/OTP, creates the Ethereum wallet, exposes `getEthereumProvider()` and installs `globalThis.__solrallyPrivy` for the game bridge. |
| `arc-config.js` | Arc network selection (testnet/mainnet), USDC address and the deployed `SolRallyStakes` address. |
| `arc-stakes.js` | Builds USDC `approve` + `joinStaked` calldata and asks the Privy wallet to sign on Arc. |
| `index.html` | No sign-in UI on the landing page. Silently imports `privy-auth.js` to restore a session; the Player Account screen inside the game owns the UI. |
| `login-callback.html` | OAuth return page; completes `loginWithCode(code, state, provider)` then returns to `/index.html#signed-in`. |
| `login.html` / `privy-login.js` | Standalone fallback screen kept for direct use; not linked from the game. The in-game screen is the primary UI. |
| `db.js` | `setPrivySession()` / `setPrivyWallets()` / `registerPrivyUser()` / `listPrivyUsers()`; `signOut()` also signs out of Privy. |
| `index.html` | Also hosts a hidden full-screen `#account_overlay` iframe. When the game opens the Player Account screen, it loads the real `/login.html?ingame=1` there, so the in-game UI is pixel-identical to the standalone page. Handles close and sign-in messages from the iframe. |
| `login.html` / `privy-login.js` | `?ingame=1` mode repoints the back/continue links at the parent overlay instead of navigating away, and posts a sign-in event so the game adopts the same session. |
| `data/gui/screens/user_screen.stkgui` | STK screen kept behind the overlay (hidden); old password form stays for valid widget pointers. |
| `src/states_screens/options/user_screen.{cpp,hpp}` | Opens the overlay in `init()`, exports `solrallyCloseAccountOverlay()` for the iframe's Back button, and still handles the legacy bridge calls. |
| `src/utils/night_bridge.{cpp,hpp}` | New calls: `showPlayerAccountOverlay`, `hidePlayerAccountOverlay`, `privySignIn`, `privySendCode`, `privyVerifyCode`, `privyCreateWallets`, `consumePrivySignIn`, `privyWalletAddress`. |
| `CMakeLists.txt` | Fixed stale `solrally` install target references to `supertuxkart` so Emscripten configure succeeds. |

The existing local email/password sign-in and Neon leaderboard still work as
before. Neon Postgres remains the database; Privy supplies identity and wallet
keys. Privy sign-ins are now also registered in Neon:

- `initSql()` creates `solrally_users (privy_id TEXT PRIMARY KEY, nickname,
  email, provider, created_at, updated_at)`.
- `setPrivySession()` upserts the user into that table via
  `registerPrivyUser()`; re-signing in updates the row instead of duplicating.
- Failures are non-fatal — the browser session and local leaderboard fallback
  still work if Neon is unreachable.
- `listPrivyUsers()` is a read-only console helper for verification.

Verified: table exists in Neon, insert + upsert both succeeded, and the
temporary verification row was deleted afterwards.

## Setup status

- [x] Public **App ID** pasted into `privy-config.js` (SDK confirmed it by
      reaching `auth.privy.io/api/v1/apps/<appId>` successfully).
- [x] Client ID left blank — it is optional in `@privy-io/js-sdk-core`.
- [x] **Google** enabled in the Privy dashboard (a valid OAuth URL was generated).
- [ ] Enable **Apple**, **X (Twitter)**, **Discord**, **email OTP**, **SMS OTP**
      in the dashboard to match `providers` / `otpMethods` in `privy-config.js`.
- [ ] Enable **Ethereum** embedded wallets (`walletChains: ['ethereum']`).
- [ ] Add **Arc Testnet (`5042002`)** under Networks so the embedded wallet can
      sign USDC staking transactions; add **Arc (`5042`)** before mainnet.
- [ ] Add `http://localhost:8000/login-callback.html` as an allowed redirect
      URI and `http://localhost:8000` as an allowed origin.

The in-game Player Account screen currently shows Google, Apple, X (Twitter),
Discord, email OTP, SMS OTP, create-wallets and sign-out. The matching config
lives in `privy-config.js`. Buttons for providers not enabled in the dashboard
will still render but fail at the provider step.

**App secret:** you supplied one, but it is deliberately NOT stored anywhere.
It is a server-only credential and must never be placed in `wasm/web/` (those
files are served to the browser). This integration doesn't need it. If you
later want server-side token verification, store it in a local env file outside
the web root and add it to `.gitignore`. If the secret was shared anywhere
other than this local session, rotate it in the Privy dashboard.

## Verification done

- `node --check` passed on all JS files.
- Local server serves every new file (200).
- Browser load reached `[Canvas]`, `ready === true`, Start Game enabled, zero
  uncaught errors from the new module. The only console output was Emscripten's
  usual transient "still waiting on run dependencies: wasm-instantiate" during
  WASM startup.
- With the app ID set, the SDK initialized against `auth.privy.io`, handled the
  logged-out state ("No tokens found in storage") correctly, and left the
  Google button enabled with the panel reading "Sign in with Google to link a
  wallet".
- Reproduced the reported `404 / [object Object]`: `auth.oauth.generateURL()`
  returns `{url: ...}`, not a string, so passing it to `location.assign`
  coerced it to `[object Object]`. Fixed by extracting `.url`. Verified the
  button now navigates to `accounts.google.com` (sign-in page reached; actual
  account sign-in was not performed).
- `/login.html` loads with no errors: all four social buttons render, email and
  SMS OTP blocks are visible, SDK reaches `auth.privy.io`, and status reads
  "Choose a sign-in method". `solrallyArkiv` is present so sign-in registers in
  Neon. Its Google button was clicked and reached `accounts.google.com`.
- `/login-callback.html` without OAuth params fails cleanly with
  "Sign-in failed: Missing OAuth response" instead of hanging or throwing.
- Landing page now has no sign-in UI at all: no Google button and no
  `/login.html` account link. It only imports `privy-auth.js` silently to
  restore a session and install `globalThis.__solrallyPrivy` (verified
  `ready === true`). The in-game Player Account screen is the only sign-in UI.
- Fixed OTP API mapping: SDK exposes `auth.email` and `auth.phone`, not
  `auth.sms`.
- In-game Player Account screen now displays the real `/login.html` in a
  full-screen iframe overlay, so the UI is exactly the standalone page (SOL
  RALLY card, social buttons, OTP blocks, wallets, status). The STK GUI widgets
  remain behind it only to keep the C++ paths valid. The Back/Continue links
  post a message that hides the overlay and calls the exported
  `solrallyCloseAccountOverlay()` to pop the screen.
- `wasm/finalize_build.sh` regex fixed: Emscripten emits
  `wasmBinaryFile="supertuxkart.wasm"`, but the shipped file is `solrally.wasm`,
  so the old regex never matched and the game fetched a nonexistent wasm. Now
  it rewrites either name to `solrally.wasm`. Verified shipped `solrally.js`
  has zero `supertuxkart` references.
- Final WASM rebuild: `[100%] Built target supertuxkart`, `FINALIZE_COMPLETE`.
  Data packs repacked: low `gz_size=128764146 chunks=7`,
  mid `gz_size=157666161 chunks=8`, high `gz_size=223133575 chunks=11`.
- Browser boot after the rebuild: landing reaches `ready === true`, Privy bridge
  `ready === true`, WASM is fetched from `/game/solrally.wasm` (no 404),
  `__solrallyGameStarted === true`, canvas present. Only the expected transient
  `wasm-instantiate` messages and harmless `__syscall_setsockopt` warnings.
- In-game OAuth uses a top-level popup: the providers (notably Google) send
  `X-Frame-Options: DENY`, so navigating the overlay iframe to
  `accounts.google.com` produced "refused to connect". `privy-login.js` now
  opens a popup synchronously from the click handler, `startOAuth` navigates
  it, and the callback posts `solrally-oauth-complete` to the login page before
  closing. Verified a real `accounts.google.com` sign-in page loads in the
  popup with no errors.
- Post-sign-in routing: the OAuth callback no longer navigates to the landing
  page with a `#signed-in` hash. COOP `same-origin` (required by the game's
  SharedArrayBuffer) severs `window.opener` during the provider hop, so the
  callback publishes `solrally-signed-in` through BroadcastChannel and a
  localStorage event. The game page receives it, adopts the Privy session and
  closes the account overlay via `solrallyCloseAccountOverlay()`, landing the
  player back in the main menu. A same-origin cookie marks popup flows so the
  callback tab closes itself instead of navigating. Standalone login returns
  to `/login.html` to show the signed-in card.
- The login/overlay page uses the orange-and-black wavy GUI background from
  the game's default skin (`data/skins/common/background.jpg`, copied to
  `wasm/web/gui_wavy_checker.jpg`), with a dark wash so the card stays readable.
- Social buttons show inline SVG brand marks (Google "G", Apple, X, Discord)
  next to the "Continue with …" label, the same way other sign-in UIs do. No
  external icon requests or third-party scripts.
- The "← Back to game" link below the card was removed entirely, so a guest
  cannot leave the Player Account screen and enter the game unsigned-in.

### Nickname adoption and editing

- The nickname field was removed from the login/account page. Nicknames are now
  set in-game: a first-time social sign-in parks a suggested name and the game
  shows the nickname gate over the main menu until the player saves it.
- On sign-in `adoptUser()` uses the saved nickname first. The email-derived
  `[SR-XXXXXX] email-name` suggestion is only used for a genuinely new identity,
  so a returning player never falls back to the email prefix. If a known
  identity has no recoverable nickname, the gate reopens instead of silently
  adopting the email.
- Pending suggestions are scoped to one Privy identity (`pendingNickname(id)`),
  so signing in with a second account in the same browser cannot inherit the
  first account's unconfirmed name.
- `db.js` re-reads `solrally_session` from localStorage before every identity
  write (`liveSession()`). The sign-in happens in the login iframe, which has a
  separate JS context, so the parent window's module-level `session` can be
  null/stale. Without this, saving the gate nickname never reached storage,
  never marked the identity known and never registered it in Neon.
- `isKnownPrivyUser()` now selects and caches the real nickname from Neon instead
  of marking the identity known with an empty name (which used to cause the
  email-prefix fallback).
- `emailFromUser()` reads Privy's real email shapes: `user.email.address`,
  provider emails such as `user.google.email`, and `linkedAccounts` entries of
  `type:'email'` with `address`. This fixes rows where email was blank.
- `registerPrivyUser()` reserves a case-insensitive unique nickname before the
  Neon upsert, appending a short Privy-ID suffix when needed, and a unique index
  on `lower(nickname)` backstops it at the database level. `setNickname()`
  awaits the write and returns the final name to the gate.
- The main menu now consumes the sign-in flag in `MainMenuScreen::onUpdate()`
  and calls `NightBridge::adoptSignedInIdentity()`, which copies the shared
  nickname onto the active `PlayerProfile`, saves it and re-stamps
  `api.setNickname()`. This is required because signing in closes the Player
  Account screen before its own `onUpdate()` could adopt the name; the menu
  label updates on the very next frame without opening any other screen.
- `BaseUserScreen::applySignedInIdentity()` now delegates to the same shared
  helper so the User Screen and main menu cannot diverge.
- `AccountStore::currentNickname()` also falls back to
  `globalThis.__currentNickname`, so a nickname saved in the account overlay is
  visible to C++ even with no session object.
- The login iframe is a separate JS context from the game window, so
  `api.sessionNickname()` now reads the authoritative `solrally_session` from
  localStorage on every call (with a `solrally_last_nick` fallback). The
  `solrally-nickname-changed` message carries the new name so the game window
  can mirror it into its own globals before raising the menu-adoption flag.
- Saving a nickname posts `solrally-nickname-changed` to the game page. Its
  handler hides the overlay and calls `solrallyCloseAccountOverlay()` **only** —
  it deliberately does not re-run `init('game')`, which would re-adopt the Privy
  profile name and overwrite the player's custom choice. The same flag reuse
  (`__solrallyPrivySignedIn = 1`) makes the menu adopt the new name immediately.
- `db.js api.clearPrivySession()` clears the local session and
  `__currentNickname` on Privy sign-out; `privy-auth.js signOutPrivy()` calls it
  inside a `finally` block, so local state clears even when the remote Privy
  logout fails (no recursion because `api.signOut()` already calls the Privy
  sign-out hook). `api.isSignedIn()` now reads localStorage so the parent
  window cannot keep reporting a stale signed-in session.
- Sign-out also posts `solrally-signed-out` to the game window, which clears its
  own session/flag. The overlay stays open so the player can set a nickname
  immediately after signing out.
- Cache versions: `script.js?v=181` (`data_version=167`, `multiplayer.js?v=121`), `privy-auth.js?v=20`, `privy-login.js?v=14`, `privy-config.js?v=1`, `db.js?v=111`, `solrally.js?v=149`.
- First-time social sign-in: `adoptUser()` checks `api.isKnownPrivyUser()`.
  New Privy identities get a suggested `[SR-XXXXXX] email-name` nickname parked
  in localStorage; the game shows it as a placeholder in a small modal over the
  main menu, leaving the input empty so the player can type their own name
  without deleting a suggestion first. Keystrokes in that input are stopped from
  reaching SDL. Saving calls `api.setNickname()`, marks the
  Privy identity known, registers it in Neon, clears the pending value, then
  closes the card. `setPrivySession()` skips Neon registration for unonboarded
  identities so a refresh cannot mark them known before the nickname is saved.
  `NightBridge::setNickname()` now calls `api.syncNickname()` so the main menu
  can mirror the displayed name without clearing the gate.
  Existing identities keep their saved nickname and proceed
  straight to the main menu. The gate is also rechecked after game startup so
  a refresh cannot skip it.
- Main-menu **Online Multiplayer**: the room screen is a plain `Screen` created
  directly by the menu, so it was never added to `GUIEngine`'s screen registry
  and `switchToScreen()` silently returned without drawing anything. The
  constructor now calls `GUIEngine::addScreenToList(this)`, the menu reuses one
  instance, and `Module._solrallyOpenMultiplayer()` calls the same helper so the
  screen can be opened and verified from the browser bridge.
- The room buttons were also dead at runtime: `TextDecoder.decode()` refuses a
  `SharedArrayBuffer`-backed `HEAPU8.subarray()` view. `multiplayer.js decode()`
  now copies into a plain `Uint8Array` first; Create / Ready / Leave were
  verified through `Module._solrallyMpAction(0/2/4)`.
- Main menu keeps only **Singleplayer** and **Online Multiplayer**. The single
  `multiplayer_lobby.stkgui` screen contains all online sub-views: landing
  (Create / Browse / Quick Join / code), active rooms, create configuration,
  kart picker, pre-race lobby and results. Only one main-menu icon exists.
- Kart selection is mandatory in every join/create path. The confirmed ident
  goes to `MultiplayerBridge::setLocalKart()`, is shown in the lobby roster and
  is used by `startNetworkRace()` instead of the old hardcoded `tux`.
- Worker (`multiplayer/worker.js`) now owns the full room lifecycle
  (CREATED/WAITING/FULL/COUNTDOWN/RACING/RESULTS/CLOSED), capacity and status
  validation, private rooms, invite codes, session-token reconnects, host
  promotion, auto-start, rematch, close and cleanup alarms. The active-room
  list lives in a durable `RoomRegistry` object instead of a per-isolate map.
- The deployed Worker still runs the old code (no `GET /api/rooms`, no registry
  or lifecycle). The local Worker is updated and can be exercised with
  `wrangler dev`; deploying it requires explicit approval.

## Known caveats

- The vanilla core SDK is low-level; Privy asks teams to contact them before
  production use. Fine for local evaluation.
- `run_server.py` sets COOP/COEP (`require-corp`); Privy's wallet iframe must
  send compatible CORP headers. If the wallet step fails in the browser, that
  header combo is the first thing to check.
- OAuth uses PKCE and needs `window.crypto.subtle`; `localhost` is a secure
  context, so this is fine locally.
