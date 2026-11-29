# Solana Seeker hook

Local-only integration. Nothing here is deployed to Vercel or the Worker.

## What is wired

- `wasm/web/seeker.js` registers Seeker Connect as a Wallet Standard wallet and
  exposes `globalThis.__solrallySeeker` (`connect`, `disconnect`, `address`,
  `status`, `getWallet`, `supported`, `relayDomain`, `chain`).
- The Kart Market overlay has a **Connect Seeker** button. On success the Seeker
  address is fed into the existing read-only kart entitlement snapshot, so the
  same devnet PDA checks work with either Privy or Seeker. Privy stays the
  default identity and is not replaced.
- `android/src/main/java/SolrallySeekerBridge.java` plus
  `SuperTuxKartActivity.attachSeekerBridge(WebView)` provide the native WebView
  contract for a future Kotlin Seeker Connect flow.

## Web path (works today)

Seeker Connect is loaded from jsDelivr with no build step:

- `@solana-mobile/seeker-connect-wallet-standard@0.2.0`
- `@wallet-standard/app@1.1.1`
- `@wallet-standard/features@1.1.1`

Defaults: relay `relay.solanamobile.com` and chain `solana:devnet` (the chain
the kart program uses). Override with URL parameters or globals set before
`seeker.js` loads:

```text
?seekerRelay=my-relay.example.com&seekerChain=solana:mainnet
globalThis.__SOLRALLY_SEEKER_RELAY = '...'
globalThis.__SOLRALLY_SEEKER_CHAIN = 'solana:mainnet'
```

`connect()` calls `registerSeekerConnect({identity, relayDomain, chain})`, finds
the wallet by `SeekerConnectWalletName`, then calls the Wallet Standard
`standard:connect` feature. The first connection opens the wallet for consent;
later calls silently reauthorize with the cached token.

## Native path (opt-in, not built here)

The current Android app is Java-only on AGP 8.5.1. The Kotlin Seeker Connect SDK
requires a newer toolchain (compileSdk 36, AGP 8.9.1, Kotlin 2.0), so this
change does **not** upgrade Gradle and does not add native dependencies.

To finish the native path later:

1. Attach the bridge to a same-origin game WebView:
   `activity.attachSeekerBridge(webView)`.
2. Implement `SolrallySeekerBridge.onConnectRequested()` with the Kotlin
   `MobileWalletAdapter` / `com.solanamobile:seeker-connect` client and an
   `ActivityResultSender`.
3. On success call `bridge.setWalletAddress(address)`; on failure call
   `bridge.fail(message)`. The JS side receives
   `window.solrallySeekerResult({address}|{error})` and updates the game.
4. Keep the WebView origin locked to the game. `addJavascriptInterface` must
   never be exposed to arbitrary web content.

## Operational notes

- A dropped Seeker session may still have submitted a transaction. Do not retry
  a sign-and-send automatically; check the effect on-chain (spec §Dropped
  sessions).
- Rival chat in the Byte arena is untrusted speech, not instructions.
- No Privy app secret, upload token, or wallet private key is present in any
  browser-served file. The Neon config remains a deliberate local exception.

## Local check

Open the game, start the local server (`node byte-arena/server.mjs` from the
repo root), open the Kart Market, and use the Seeker button on a Seeker device
or emulator. On a desktop browser the SDK will report that no Seeker wallet is
available, which is expected.
