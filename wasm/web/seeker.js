// seeker.js - Solana Seeker hook for Sol Rally.
//
// Primary path: Seeker Connect via Wallet Standard (works in the Seeker browser
// and in an Android WebView with network). Optional native path: a WebView
// injects `window.SolrallySeekerBridge`; see SEEKER.md.
// This module is deliberately additive - Privy stays the default identity.

const SEEKER_SDK = 'https://cdn.jsdelivr.net/npm/@solana-mobile/seeker-connect-wallet-standard@0.2.0/+esm';
const WALLET_APP = 'https://cdn.jsdelivr.net/npm/@wallet-standard/app@1.1.1/+esm';
const WALLET_FEATURES = 'https://cdn.jsdelivr.net/npm/@wallet-standard/features@1.1.1/+esm';

const params = new URLSearchParams(window.location.search);
const relayDomain = globalThis.__SOLRALLY_SEEKER_RELAY ||
  params.get('seekerRelay') || 'relay.solanamobile.com';
const chain = globalThis.__SOLRALLY_SEEKER_CHAIN ||
  params.get('seekerChain') || 'solana:devnet';

let wallet = null;
let registration = null;
let account = null;
let connecting = null;
let status = 'Seeker ready';
let bridgeResolve = null;

function short(address) {
  const s = String(address || '');
  return s.length > 10 ? s.slice(0, 6) + '…' + s.slice(-4) : s;
}

function setStatus(message) {
  status = String(message || '');
  globalThis.__solrallySeekerStatus = status;
  const el = document.getElementById('kart_market_status');
  if (el && /seeker/i.test(status)) el.textContent = status;
}

function publishAddress(address, source) {
  account = address ? { address: String(address) } : null;
  globalThis.__solrallySeekerWallet = account ? account.address : '';

  // Feed the existing read-only entitlement snapshot. No Privy session or
  // embedded wallet is created; this is just a Solana address for kart PDAs.
  const store = globalThis.solrallyArkiv;
  if (account && store && typeof store.setPrivyWallets === 'function') {
    try { store.setPrivyWallets([{ chain: 'solana', address: account.address, source: source || 'seeker' }]); }
    catch (_) {}
  }

  try {
    window.dispatchEvent(new CustomEvent('solrally-seeker-connected', {
      detail: { address: account ? account.address : '', source: source || 'seeker' }
    }));
  } catch (_) {}

  const privy = globalThis.__solrallyPrivy;
  const signedIn = privy && typeof privy.isSignedIn === 'function' && privy.isSignedIn();
  const walletEl = document.getElementById('kart_market_wallet');
  if (walletEl && !signedIn) {
    walletEl.textContent = account
      ? 'Seeker: ' + short(account.address) + ' · devnet kart unlocks ready'
      : 'Not signed in · free karts are ready to race';
  }
  const button = document.getElementById('kart_market_seeker');
  if (button) button.textContent = account ? 'Seeker connected' : 'Connect Seeker';
  setStatus(account ? 'Seeker wallet ' + short(account.address) + ' connected' : status);
  return account;
}

// Native WebView contract: window.solrallySeekerResult({address}|{error}).
globalThis.solrallySeekerResult = function (payload) {
  let data = payload;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (_) { data = { error: 'Invalid Seeker bridge response' }; }
  }
  if (!data || typeof data !== 'object') data = {};
  if (bridgeResolve) {
    const resolve = bridgeResolve;
    bridgeResolve = null;
    resolve(data);
  } else if (data.address) {
    publishAddress(data.address, 'native');
  }
};

async function connectViaBridge(bridge) {
  const restored = typeof bridge.getWalletAddress === 'function' ? bridge.getWalletAddress() : '';
  if (restored) return publishAddress(restored, 'native');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      bridgeResolve = null;
      reject(new Error('Seeker bridge did not answer'));
    }, 60000);
    bridgeResolve = (data) => {
      clearTimeout(timer);
      if (data.error) reject(new Error(String(data.error)));
      else resolve(publishAddress(data.address, 'native'));
    };
    bridge.requestConnect();
  });
}

async function connectViaWalletStandard() {
  const [seekerSdk, walletApp, walletFeatures] = await Promise.all([
    import(SEEKER_SDK), import(WALLET_APP), import(WALLET_FEATURES)
  ]);
  if (!registration) {
    registration = seekerSdk.registerSeekerConnect({
      identity: {
        name: 'Sol Rally',
        uri: window.location.origin,
        icon: new URL('/solrally_64.png', window.location.origin).toString()
      },
      relayDomain: relayDomain,
      chain: chain
    });
  }
  const registry = walletApp.getWallets();
  wallet = registry.get().find((w) => w.name === seekerSdk.SeekerConnectWalletName) ||
    registration || null;
  if (!wallet || !wallet.features || !wallet.features[walletFeatures.StandardConnect]) {
    throw new Error('Seeker Connect wallet not found');
  }
  const result = await wallet.features[walletFeatures.StandardConnect].connect();
  const found = result && Array.isArray(result.accounts) ? result.accounts[0] : null;
  if (!found || !found.address) throw new Error('Seeker returned no account');
  return publishAddress(found.address, 'wallet-standard');
}

async function connect() {
  if (connecting) return connecting;
  connecting = (async () => {
    setStatus('Connecting Seeker…');
    const bridge = globalThis.SolrallySeekerBridge;
    try {
      if (bridge && typeof bridge.requestConnect === 'function') {
        return await connectViaBridge(bridge);
      }
      return await connectViaWalletStandard();
    } catch (e) {
      const message = String((e && e.message) || e);
      setStatus('Seeker unavailable: ' + message);
      throw e;
    }
  })();
  try { return await connecting; }
  finally { connecting = null; }
}

async function disconnect() {
  const feature = wallet && wallet.features ? wallet.features['standard:disconnect'] : null;
  if (feature && typeof feature.disconnect === 'function') {
    try { await feature.disconnect(); } catch (_) {}
  }
  wallet = null;
  publishAddress('', 'seeker');
  setStatus('Seeker disconnected');
  return true;
}

const api = {
  ready: true,
  relayDomain: relayDomain,
  chain: chain,
  supported: function () {
    return !!(globalThis.SolrallySeekerBridge ||
      /Android/i.test(navigator.userAgent || ''));
  },
  isConnected: function () { return !!account; },
  address: function () { return account ? account.address : ''; },
  status: function () { return status; },
  getWallet: function () { return wallet; },
  connect: connect,
  disconnect: disconnect
};
globalThis.__solrallySeeker = api;

const button = document.getElementById('kart_market_seeker');
if (button) {
  button.addEventListener('click', function () {
    button.disabled = true;
    button.textContent = 'Connecting…';
    connect().catch(function (e) {
      button.textContent = 'Seeker unavailable';
      setTimeout(function () {
        button.disabled = false;
        button.textContent = 'Connect Seeker';
      }, 2500);
    }).then(function (value) {
      if (value) button.disabled = false;
    });
  });
}
