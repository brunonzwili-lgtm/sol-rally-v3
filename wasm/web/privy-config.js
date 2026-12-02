// Local-only Privy configuration for Sol Rally.
//
// PUBLIC values only — this file is served to the browser. Never put an app
// secret here. The secret is only for a trusted server, and this integration
// does not need it (the browser SDK handles auth and wallet sessions itself).
//
// 1. Create an app at https://dashboard.privy.io
// 2. Paste the public App ID below. Client ID is optional in the SDK, but if
//    your dashboard shows one (Settings -> Clients), paste it too.
// 3. Settings -> Login methods: enable Google.
// 4. Settings -> Redirects / Domains: allow
//      http://localhost:8000/login-callback.html
//    and add http://localhost:8000 as an allowed origin.
// 5. Wallet settings: enable Ethereum embedded wallets and add Arc Testnet
//    (chain 5042002) under Embedded wallets -> Networks.
//
// While the appId is empty, the game keeps its existing local email/password
// sign-in and no Privy code is loaded.
globalThis.__SOLRALLY_PRIVY = {
  appId: 'cmwrukiks00490hl2jz7r1xes',
  clientId: '',
  // Social methods shown on /login.html. Each must also be enabled in the
  // Privy dashboard under Login methods.
  providers: ['google', 'apple', 'twitter', 'discord'],
  otpMethods: ['email', 'sms'],
  walletChains: ['ethereum']
};
