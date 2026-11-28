// privy-login.js - dedicated sign-in / sign-up screen for Sol Rally.
import {
  cfg, configured, getClient, existingUser, adoptUser,
  startOAuth, ensureWallets, signOutPrivy, setUiStatus
} from '/privy-auth.js?v=18';

const $ = function (id) { return document.getElementById(id); };
// When embedded in the game, the back/continue links close the overlay
// instead of navigating away from the running game.
const INGAME = new URLSearchParams(location.search).has('ingame');
let client = null;
let pending = null; // {type: 'email' | 'sms', value}

const LABELS = {
  google: 'Google', apple: 'Apple', twitter: 'X (Twitter)', discord: 'Discord',
  github: 'GitHub', farcaster: 'Farcaster', linkedin: 'LinkedIn', tiktok: 'TikTok'
};

// Inline brand marks so the buttons show a real logo like other sign-in UIs.
// They are plain SVG, so no extra network requests or third-party scripts.
const ICONS = {
  google: '<svg class="icon" viewBox="0 0 48 48" aria-hidden="true">' +
    '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>' +
    '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>' +
    '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>' +
    '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>' +
    '</svg>',
  apple: '<svg class="icon" viewBox="0 0 24 24" fill="#f5f5f5" aria-hidden="true">' +
    '<path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"/>' +
    '</svg>',
  twitter: '<svg class="icon" viewBox="0 0 24 24" fill="#f5f5f5" aria-hidden="true">' +
    '<path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/>' +
    '</svg>',
  discord: '<svg class="icon" viewBox="0 0 24 24" fill="#5865F2" aria-hidden="true">' +
    '<path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.11 13.11 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.098.245.203.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.331c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>' +
    '</svg>'
};

function status(msg) { setUiStatus(msg); }

function buildSocialButtons() {
  const wrap = $('social_methods');
  wrap.innerHTML = '';
  const providers = cfg().providers || ['google'];
  providers.forEach(function (provider) {
    const b = document.createElement('button');
    b.className = 'btn social';
    b.innerHTML = ICONS[provider] || '';
    const label = document.createElement('span');
    label.textContent = 'Continue with ' + (LABELS[provider] || provider);
    b.appendChild(label);
    b.addEventListener('click', function () {
      // The provider pages refuse to load in an iframe, so in-game sign-in
      // uses a real top-level popup. Open it synchronously with the click or
      // the browser's popup blocker will reject it.
      let popup = null;
      if (INGAME) {
        popup = window.open('', '_blank');
        if (!popup) { status('Popup blocked — allow popups to sign in'); return; }
      }
      status('Opening ' + provider + '…');
      startOAuth(provider, popup).catch(function (e) {
        status('Error: ' + e.message);
        if (popup) popup.close();
      });
    });
    wrap.appendChild(b);
  });
}

async function showSignedIn(user) {
  $('signed_out').hidden = true;
  $('signed_in').hidden = false;
  const api = globalThis.solrallyArkiv;
  const nick = api && api.sessionNickname ? api.sessionNickname() : '';
  $('account_line').textContent = 'Signed in as ' + (nick || 'Racer');
  const wallets = globalThis.__solrallyWallets || [];
  $('wallet_list').innerHTML = wallets.length
    ? wallets.map(function (w) {
        const a = String(w.address || '');
        return '<div class="wallet"><span>' + w.chain + '</span><code>' + a.slice(0, 10) + '…' + a.slice(-6) + '</code></div>';
      }).join('')
    : '<p class="muted">No wallets yet.</p>';
  if (INGAME && window.parent && window.parent !== window)
    window.parent.postMessage({ type: 'solrally-signed-in' }, '*');
  return user;
}

// The SDK exposes auth.email for email OTP and auth.phone for SMS OTP.
function authApi(type) { return client.auth[type === 'sms' ? 'phone' : 'email']; }

function otpStart(type) {
  const value = (type === 'email' ? $('email_input').value : $('phone_input').value).trim();
  if (!value) { status('Enter your ' + type + ' first'); return; }
  pending = { type: type, value: value };
  $('code_step').hidden = false;
  $('code_input').value = '';
  status('Sending code…');
  authApi(type).sendCode(value).then(function () {
    status('Code sent to ' + value);
  }).catch(function (e) { status('Could not send code: ' + e.message); });
}

async function otpVerify() {
  if (!pending) { status('Request a code first'); return; }
  const code = $('code_input').value.trim();
  if (!code) { status('Enter the code'); return; }
  try {
    const session = await authApi(pending.type).loginWithCode(pending.value, code);
    const user = (session && session.user) ? session.user : await existingUser(client);
    await adoptUser(user, pending.type === 'email' ? 'Email' : 'SMS');
    await showSignedIn(user);
  } catch (e) {
    status('Sign-in failed: ' + e.message);
  }
}

async function init() {
  if (!configured()) {
    status('Privy not configured — add the App ID in privy-config.js');
    return;
  }
  buildSocialButtons();
  const methods = cfg().otpMethods || [];
  $('otp_email').hidden = methods.indexOf('email') < 0;
  $('otp_sms').hidden = methods.indexOf('sms') < 0;
  try {
    client = await getClient();
    const user = await existingUser(client);
    if (user) await showSignedIn(user);
    else status('Choose a sign-in method');
  } catch (e) {
    status('Privy error: ' + e.message);
  }
}

$('email_send').addEventListener('click', function () { otpStart('email'); });
$('sms_send').addEventListener('click', function () { otpStart('sms'); });
$('code_verify').addEventListener('click', function () { otpVerify().catch(function (e) { status(e.message); }); });
$('create_wallets').addEventListener('click', function () {
  ensureWallets().then(function () { return showSignedIn(); }).catch(function (e) { status('Wallet error: ' + e.message); });
});
$('sign_out').addEventListener('click', function () {
  signOutPrivy().catch(function () {}).then(function () {
    $('signed_in').hidden = true;
    $('signed_out').hidden = false;
    status('Signed out');
    // Keep the game window's JS context in sync; its in-memory session and
    // sign-in flag are separate from this iframe's.
    if (INGAME && window.parent && window.parent !== window)
      window.parent.postMessage({ type: 'solrally-signed-out' }, '*');
  });
});

// The OAuth callback publishes this on a BroadcastChannel because COOP severs
// window.opener during the cross-origin hop. Restore the shared session so the
// signed-in card is shown (briefly, before the game closes the overlay).
try {
  const channel = new BroadcastChannel('solrally-auth');
  channel.onmessage = function (e) {
    if (e.data && e.data.type === 'solrally-signed-in') {
      status('Signed in successfully');
      init();
    }
  };
} catch (_) {}
window.addEventListener('storage', function (e) {
  if (e.key === 'solrally-signin-event') {
    status('Signed in successfully');
    init();
  }
});
if (new URLSearchParams(location.search).has('oauth')) status('Signed in successfully');

// In-game mode: the only remaining link is inside the signed-in card. Point it
// at the parent overlay so it closes the Player Account screen. There is no
// "Back to game" link any more, so guests cannot leave the sign-in screen.
if (INGAME) {
  const link = document.querySelector('a.link');
  if (link) {
    link.setAttribute('href', '#');
    link.addEventListener('click', function (e) {
      e.preventDefault();
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'solrally-close-account' }, '*');
      }
    });
  }
}

init();
