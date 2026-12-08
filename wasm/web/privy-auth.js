const SDK_URL = 'https://cdn.jsdelivr.net/npm/@privy-io/js-sdk-core@0.80.0/+esm';
const CALLBACK_PATH = '/login-callback.html';

let sdk = null;
let privy = null;
let iframe = null;
let messageListener = null;
let currentUser = null;
let initPromise = null;
let uiWired = false;
let ethereumProviderCache = { address: '', provider: null };

const AUTH_CHANNEL = 'solrally-auth';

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

  globalThis.__solrallyStatus = text;
  globalThis.__solrallyStatusReady = 1;
  const g = document.getElementById('privy_google');
  if (g) g.disabled = !configured();
}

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
    const w = sdk.getUserEmbeddedEthereumWallet(user);
    if (w && w.address) out.push({ chain: 'ethereum', address: w.address });
  } catch (_) {}
  return out;
}

export function applyWallets(wallets) {
  const list = Array.isArray(wallets) ? wallets : [];
  globalThis.__solrallyWallets = list;
  const primary = list[0];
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
    ? api.pendingNickname(user.id) : '';
  const stored = api && typeof api.privyUserNickname === 'function'
    ? api.privyUserNickname(user.id) : '';
  const sessionNick = api && typeof api.privySessionNickname === 'function'
    ? api.privySessionNickname(user.id) : '';
  const suggestion = suggestedNickname(user);

  let nickname = '';
  let needsNickname = false;
  if (!known) {
    nickname = pending || suggestion;
    needsNickname = true;
  } else if (stored) {
    nickname = stored;
    try { if (pending && typeof api.setPendingNickname === 'function') api.setPendingNickname(''); } catch (_) {}
  } else if (sessionNick) {
    nickname = sessionNick;
    try { if (pending && typeof api.setPendingNickname === 'function') api.setPendingNickname(''); } catch (_) {}
  } else {
    nickname = pending || suggestion;
    needsNickname = true;
  }

  globalThis.__solrallyNeedsNickname = needsNickname;
  globalThis.__solrallySuggestedNickname = nickname;
  if (needsNickname && api && typeof api.setPendingNickname === 'function')
    api.setPendingNickname(nickname, user.id);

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

  try {
    document.cookie = popup
      ? 'solrally_oauth_popup=1; path=/; SameSite=Lax'
      : 'solrally_oauth_popup=; path=/; SameSite=Lax; Max-Age=0';
  } catch (_) {}
  const p = await getClient();
  const redirectURI = new URL(CALLBACK_PATH, window.location.origin).toString();
  const init = await p.auth.oauth.generateURL(provider, redirectURI);

  const oauthURL = typeof init === 'string' ? init : (init && init.url);
  if (!oauthURL) throw new Error('Privy did not return an OAuth URL');
  setUiStatus('Opening ' + provider + ' sign-in…');

  if (popup) popup.location.assign(oauthURL);
  else window.location.assign(oauthURL);
}

export async function signInWithGoogle() { return startOAuth('google'); }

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

export async function getEthereumProvider() {
  const p = await getClient();
  const user = currentUser || await existingUser(p);
  if (!user) throw new Error('Sign in first');
  const account = sdk.getUserEmbeddedEthereumWallet(user);
  if (!account || !account.address) throw new Error('Create a wallet first');
  if (ethereumProviderCache.address === account.address && ethereumProviderCache.provider) {
    return ethereumProviderCache;
  }
  const entropy = sdk.getEntropyDetailsFromUser(user) || {};
  const provider = await p.embeddedWallet.getEthereumProvider({
    wallet: account,
    entropyId: entropy.entropyId,
    entropyIdVerifier: entropy.entropyIdVerifier
  });
  ethereumProviderCache = { address: account.address, provider };
  return ethereumProviderCache;
}

export async function ensureWallets() {
  const p = await getClient();
  let user = currentUser || await existingUser(p);
  if (!user) throw new Error('Sign in first');
  if (!walletsFromUser(user).some(function (w) { return w.chain === 'ethereum'; })) {
    user = (await p.embeddedWallet.create({})).user;
  }
  currentUser = user;
  applyWallets(walletsFromUser(user));
  return globalThis.__solrallyWallets || [];
}

export async function signOutPrivy() {

  try {
    if (privy) {
      const user = currentUser || await existingUser(privy);
      if (user && user.id) await privy.auth.logout({ userId: user.id });
    }
  } catch (e) {

  } finally {
    currentUser = null;
    ethereumProviderCache = { address: '', provider: null };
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

      publishSignedIn();
      if (isPopup) {
        window.close();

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

globalThis.__solrallyPrivy = {
  ready: configured(),
  startOAuth: function (provider, popup) { return startOAuth(provider, popup); },
  sendCode: function (type, value) { return sendCode(type, value); },
  verifyCode: function (type, value, code) { return verifyCode(type, value, code); },
  createWallets: function () { return ensureWallets(); },
  getEthereumProvider: function () { return getEthereumProvider(); },
  signOut: function () { return signOutPrivy(); },
  isSignedIn: function () { return !!currentUser; },
  walletAddress: function () { return String(globalThis.__solrallyWallet || ''); }
};
