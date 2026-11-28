// privy-auth.js - Privy identity + embedded wallets for Sol Rally.
// Plain browser ES module, no build step. Nothing runs until privy-config.js
// has a public App ID. This module owns the client; UI pages call into it.

const SDK_URL = 'https://cdn.jsdelivr.net/npm/@privy-io/js-sdk-core@0.80.0/+esm';
const CALLBACK_PATH = '/login-callback.html';

let sdk = null;
let privy = null;
let iframe = null;
let messageListener = null;
let currentUser = null;
let initPromise = null;
let uiWired = false;
let solanaProviderCache = { address: '', provider: null };

const AUTH_CHANNEL = 'solrally-auth';

// COOP same-origin is required by the game's SharedArrayBuffer, and it severs
// window.opener when the OAuth popup crosses origins. BroadcastChannel and a
// localStorage event are same-origin only, so they survive that hop and let
// the callback tell the running game that sign-in completed.
function publishSignedIn() {
  const payload = { type: 'solrally-signed-in', at: Date.now() };
  try { localStorage.setItem('solrally-signin-event', JSON.stringify(payload)); }
  catch (_) {}
  try {
    const channel = new BroadcastChannel(AUTH_CHANNEL);
    channel.postMessage(payload);
    channel.close();
  } catch (_) {}
  try { if (window.parent && window.parent !== window) window.parent.postMessage(payload, '*'); }
  catch (_) {}
}

export function cfg() { return globalThis.__SOLRALLY_PRIVY || {}; }
export function configured() { return !!cfg().appId; }

export function setUiStatus(msg) {
  const text = String(msg || '');
  for (const id of ['privy_status', 'login_status']) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }
  globalThis.__solrallyPrivyStatus = text;
  // The in-game Player Account screen drains this through NightBridge.
  globalThis.__solrallyStatus = text;
  globalThis.__solrallyStatusReady = 1;
  const g = document.getElementById('privy_google');
  if (g) g.disabled = !configured();
}

// The SDK throws "No tokens found in storage" when nobody is signed in.
export async function existingUser(p) {
  try {
    const result = await p.user.get();
    return result && result.user ? result.user : null;
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (/no tokens found|not authenticated|no session|unauthenticated/i.test(msg)) return null;
    throw e;
  }
}

function cleanNicknamePart(value) {
  return String(value || '')
    .replace(/[^a-z0-9._ -]/gi, '')
    .replace(/^[._ -]+|[._ -]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 24);
}

function nicknameFromUser(user) {
  // The sign-in email is the most predictable suggestion. Strip the domain and
  // any +tag, then fall back to the provider profile name for accounts without
  // an email attached.
  const email = emailFromUser(user);
  if (email) {
    const at = email.indexOf('@');
    const local = (at > 0 ? email.slice(0, at) : email).replace(/\+.*$/, '');
    const cleaned = cleanNicknamePart(local);
    if (cleaned) return cleaned;
  }
  const accounts = (user && user.linkedAccounts) || [];
  for (const a of accounts) {
    if (a && a.name && a.type !== 'email') {
      const cleaned = cleanNicknamePart(a.name);
      if (cleaned) return cleaned;
    }
  }
  return 'Racer';
}

function solrallyId(user) {
  const raw = String(user && user.id || '');
  const compact = raw.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return 'SR-' + (compact.slice(-6) || 'RACER');
}

// First-time players get a suggestion based on their sign-in email and Sol
// Rally ID. The game shows it as a placeholder, leaving the field empty so the
// player can type their own name without deleting anything first.
function suggestedNickname(user) {
  return ('[' + solrallyId(user) + '] ' + nicknameFromUser(user)).slice(0, 24);
}

function validEmail(value) {
  const email = String(value || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function emailFromUser(user) {
  if (!user) return '';
  const candidates = [];
  // Privy exposes the primary email as user.email.address, social emails as
  // user.<provider>.email, and linked accounts as type:'email', address:'...'.
  if (user.email) candidates.push(typeof user.email === 'string' ? user.email : user.email.address);
  for (const key of ['google', 'apple', 'twitter', 'discord', 'telegram',
                     'github', 'farcaster', 'instagram', 'linkedin', 'spotify']) {
    const provider = user[key];
    if (provider) candidates.push(typeof provider === 'string' ? provider : provider.email);
  }
  const accounts = user.linkedAccounts || user.linked_accounts || [];
  for (const a of accounts) {
    if (!a) continue;
    if (a.type === 'email') candidates.push(a.address || a.email);
    if (a.email) candidates.push(typeof a.email === 'string' ? a.email : a.email.address);
    if (typeof a.address === 'string' && a.address.indexOf('@') > 0) candidates.push(a.address);
  }
  for (const candidate of candidates) {
    const email = validEmail(candidate);
    if (email) return email;
  }
  return '';
}

export async function getClient() {
  if (privy) return privy;
  if (initPromise) return initPromise;
  initPromise = (async function () {
    const c = cfg();
    sdk = await import(SDK_URL);
    const Privy = sdk.default;
    if (typeof Privy !== 'function') throw new Error('Privy SDK did not load');
    // Only one client per application, per Privy's requirement.
    privy = new Privy({
      appId: c.appId,
      clientId: c.clientId || undefined,
      storage: new sdk.LocalStorage()
    });
    await privy.initialize();

    iframe = document.createElement('iframe');
    iframe.src = privy.embeddedWallet.getURL();
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);
    privy.setMessagePoster(iframe.contentWindow);

    messageListener = function (e) {
      if (!iframe || e.source !== iframe.contentWindow) return;
      let data = e.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (_) { return; }
      }
      privy.embeddedWallet.onMessage(data);
    };
    window.addEventListener('message', messageListener);
    return privy;
  })();
  try {
    return await initPromise;
  } catch (e) {
    initPromise = null;
    privy = null;
    throw e;
  }
}

function walletsFromUser(user) {
  const out = [];
  if (!sdk || !user) return out;
  try {
    const w = sdk.getUserEmbeddedSolanaWallet(user);
    if (w && w.address) out.push({ chain: 'solana', address: w.address });
  } catch (_) {}
  try {
    const w = sdk.getUserEmbeddedEthereumWallet(user);
    if (w && w.address) out.push({ chain: 'ethereum', address: w.address });
  } catch (_) {}
  return out;
}

export function applyWallets(wallets) {
  const list = Array.isArray(wallets) ? wallets : [];
  globalThis.__solrallyWallets = list;
  const primary = list.find(function (w) { return w && w.chain === 'solana'; }) || list[0];
  globalThis.__solrallyWallet = primary && primary.address ? primary.address : '';
  const api = globalThis.solrallyArkiv;
  if (api && typeof api.setPrivyWallets === 'function') api.setPrivyWallets(list);
  if (primary) setUiStatus('Wallet ' + primary.address.slice(0, 8) + '…');
  return list;
}

export async function adoptUser(user, label) {
  if (!user) throw new Error('No user returned from Privy');
  currentUser = user;
  globalThis.__solrallyPrivySignedIn = 1;
  let token = '';
  try { token = await privy.getAccessToken(); } catch (_) {}

  const api = globalThis.solrallyArkiv;
  let known = true;
  if (api && typeof api.isKnownPrivyUser === 'function') {
    try { known = !!(await api.isKnownPrivyUser(user.id)); } catch (_) { known = true; }
  }
  const pending = api && typeof api.pendingNickname === 'function'
    ? api.pendingNickname() : '';
  const stored = api && typeof api.privyUserNickname === 'function'
    ? api.privyUserNickname(user.id) : '';
  let nickname = known
    ? (stored ||
       (api && typeof api.sessionNickname === 'function' ? api.sessionNickname() : '') ||
       nicknameFromUser(user))
    : suggestedNickname(user);
  if (pending) nickname = pending;

  const needsNickname = !known || !!pending;
  globalThis.__solrallyNeedsNickname = needsNickname;
  globalThis.__solrallySuggestedNickname = nickname;
  if (needsNickname && api && typeof api.setPendingNickname === 'function')
    api.setPendingNickname(nickname);

  if (api && typeof api.setPrivySession === 'function') {
    await api.setPrivySession({
      id: user.id,
      nickname: nickname,
      email: emailFromUser(user),
      token: token,
      providerLabel: label || 'Privy',
      deferRegistration: needsNickname
    });
  }
  applyWallets(walletsFromUser(user));
  if (needsNickname) setUiStatus('Set your nickname to continue');
  else if (!globalThis.__solrallyWallets || !globalThis.__solrallyWallets.length) {
    setUiStatus('Signed in as ' + nickname + ' — create a wallet when ready');
  }
  updateUI();
  return user;
}

function updateUI() {
  const signedIn = !!currentUser;
  const g = document.getElementById('privy_google');
  const w = document.getElementById('privy_wallets');
  const o = document.getElementById('privy_signout');
  if (g) { g.hidden = signedIn; g.disabled = !configured(); }
  if (w) w.hidden = !signedIn;
  if (o) o.hidden = !signedIn;
}

function wireUI() {
  if (uiWired) return;
  const g = document.getElementById('privy_google');
  const w = document.getElementById('privy_wallets');
  const o = document.getElementById('privy_signout');
  if (g) g.addEventListener('click', function () { startOAuth('google').catch(report); });
  if (w) w.addEventListener('click', function () { ensureWallets().catch(report); });
  if (o) o.addEventListener('click', function () { signOutPrivy().catch(report); });
  uiWired = !!(g || w || o);
}

function report(e) {
  console.warn('Privy action failed:', e);
  setUiStatus('Privy error: ' + (e && e.message ? e.message : 'unknown'));
}

export async function startOAuth(provider, popup) {
  // Remember whether this flow uses a popup. window.opener is null by the
  // time the callback returns (COOP), but a cookie on our own origin is not.
  try {
    document.cookie = popup
      ? 'solrally_oauth_popup=1; path=/; SameSite=Lax'
      : 'solrally_oauth_popup=; path=/; SameSite=Lax; Max-Age=0';
  } catch (_) {}
  const p = await getClient();
  const redirectURI = new URL(CALLBACK_PATH, window.location.origin).toString();
  const init = await p.auth.oauth.generateURL(provider, redirectURI);
  // The SDK returns {url: '...'}, not a bare string.
  const oauthURL = typeof init === 'string' ? init : (init && init.url);
  if (!oauthURL) throw new Error('Privy did not return an OAuth URL');
  setUiStatus('Opening ' + provider + ' sign-in…');
  // accounts.google.com (and the other providers) send X-Frame-Options: DENY,
  // so the in-game overlay iframe must use a real top-level popup instead of
  // navigating itself. The popup is opened synchronously from the click
  // handler in privy-login.js, then navigated here once the URL is ready.
  if (popup) popup.location.assign(oauthURL);
  else window.location.assign(oauthURL);
}

export async function signInWithGoogle() { return startOAuth('google'); }

// OTP methods used by both /login.html and the in-game Player Account screen.
// The SDK calls phone OTP "phone", never "sms".
function otpApi(type) { return (type === 'sms' ? 'phone' : 'email'); }

export async function sendCode(type, value) {
  const p = await getClient();
  if (!value) throw new Error('Enter your ' + type + ' first');
  setUiStatus('Sending code...');
  await p.auth[otpApi(type)].sendCode(String(value));
  setUiStatus('Code sent to ' + value);
  return true;
}

export async function verifyCode(type, value, code) {
  const p = await getClient();
  if (!code) throw new Error('Enter the code');
  setUiStatus('Verifying code...');
  const session = await p.auth[otpApi(type)].loginWithCode(String(value), String(code));
  const user = (session && session.user) ? session.user : await existingUser(p);
  return adoptUser(user, type === 'sms' ? 'SMS' : 'Email');
}

export async function handleCallback() {
  const q = new URLSearchParams(window.location.search);
  const code = q.get('privy_oauth_code');
  const state = q.get('privy_oauth_state');
  const provider = q.get('privy_oauth_provider') || undefined;
  if (!code || !state) throw new Error('Missing OAuth response');
  const p = await getClient();
  const session = await p.auth.oauth.loginWithCode(code, state, provider);
  const user = (session && session.user) ? session.user : await existingUser(p);
  return adoptUser(user, 'Social');
}

export async function getSolanaSigner() {
  const p = await getClient();
  const user = currentUser || await existingUser(p);
  if (!user) throw new Error('Sign in first');
  const account = sdk.getUserEmbeddedSolanaWallet(user);
  if (!account || !account.address) throw new Error('Create a Solana wallet first');
  if (solanaProviderCache.address === account.address && solanaProviderCache.provider) {
    return solanaProviderCache;
  }
  const entropy = sdk.getEntropyDetailsFromUser(user) || {};
  const provider = await p.embeddedWallet.getSolanaProvider(
    account,
    entropy.entropyId,
    entropy.entropyIdVerifier
  );
  solanaProviderCache = { address: account.address, provider };
  return solanaProviderCache;
}

export async function ensureWallets() {
  const p = await getClient();
  const chains = cfg().walletChains || ['solana', 'ethereum'];
  let user = currentUser || await existingUser(p);
  if (!user) throw new Error('Sign in first');
  if (chains.indexOf('solana') >= 0 && !walletsFromUser(user).some(function (w) { return w.chain === 'solana'; })) {
    user = (await p.embeddedWallet.createSolana()).user;
  }
  if (chains.indexOf('ethereum') >= 0 && !walletsFromUser(user).some(function (w) { return w.chain === 'ethereum'; })) {
    user = (await p.embeddedWallet.create({})).user;
  }
  currentUser = user;
  applyWallets(walletsFromUser(user));
  return globalThis.__solrallyWallets || [];
}

export async function signOutPrivy() {
  // The remote logout can fail (offline, expired token) but the local session
  // must clear regardless, so the player is never left half-signed-in.
  try {
    if (privy) {
      const user = currentUser || await existingUser(privy);
      if (user && user.id) await privy.auth.logout({ userId: user.id });
    }
  } catch (e) {
    // Ignore: local cleanup below is what matters to the game.
  } finally {
    currentUser = null;
    solanaProviderCache = { address: '', provider: null };
    globalThis.__solrallyPrivySignedIn = 0;
    applyWallets([]);
    const store = globalThis.solrallyArkiv;
    if (store && typeof store.clearPrivySession === 'function')
      store.clearPrivySession();
    updateUI();
    setUiStatus('Signed out of Privy');
  }
}

export async function init(mode) {
  globalThis.__solrallyPrivySignOut = function () { return signOutPrivy(); };
  wireUI();
  if (!configured()) {
    setUiStatus('Privy not configured');
    return false;
  }
  try {
    const p = await getClient();
    if (mode === 'callback') {
      await handleCallback();
      const isPopup = /(?:^|;\s*)solrally_oauth_popup=1(?:;|$)/.test(document.cookie);
      try { document.cookie = 'solrally_oauth_popup=; path=/; SameSite=Lax; Max-Age=0'; }
      catch (_) {}
      // Never navigate to the landing page with a sign-in hash: that leaves
      // the player outside the game. Signal the running game instead
      // so it can return to the main menu.
      publishSignedIn();
      if (isPopup) {
        window.close();
        // Fallback for browsers that refuse to close a script-opened tab.
        setTimeout(function () {
          try { window.location.replace('/login.html?oauth=done'); } catch (_) {}
        }, 500);
      } else {
        window.location.replace('/login.html');
      }
      return true;
    }
    const user = await existingUser(p);
    if (user) await adoptUser(user, 'Privy');
    else if (mode !== 'game') setUiStatus('Choose a sign-in method');
    updateUI();
    return true;
  } catch (e) {
    console.warn('Privy init failed:', e);
    const msg = document.getElementById('msg');
    if (msg) msg.textContent = 'Sign-in failed: ' + (e && e.message ? e.message : 'unknown error');
    setUiStatus('Privy unavailable: ' + (e && e.message ? e.message : 'error'));
    return false;
  }
}

// Installed at module load so the WASM game can call these through
// NightBridge even before init() finishes restoring a session.
globalThis.__solrallyPrivy = {
  ready: configured(),
  startOAuth: function (provider, popup) { return startOAuth(provider, popup); },
  sendCode: function (type, value) { return sendCode(type, value); },
  verifyCode: function (type, value, code) { return verifyCode(type, value, code); },
  createWallets: function () { return ensureWallets(); },
  getSolanaSigner: function () { return getSolanaSigner(); },
  signOut: function () { return signOutPrivy(); },
  isSignedIn: function () { return !!currentUser; },
  walletAddress: function () { return String(globalThis.__solrallyWallet || ''); }
};
