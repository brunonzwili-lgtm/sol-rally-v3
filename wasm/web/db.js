// db.js - Neon Auth + Neon Postgres leaderboard bridge for Sol Rally
(function () {
  'use strict';

  function refreshLeaderboardUI(track) {
    if (typeof globalThis.updateLeaderboard === 'function') {
      globalThis.updateLeaderboard(track);
    }
  }


  const AUTH = 'https://ep-soft-truth-bbpw28eb.neonauth.c-15.us-east-1.aws.neon.tech/neondb/auth';
  const AUTH_RELAY = '/api/auth';
  const CONN = String(globalThis.__SOLRALLY_NEON_CONN || '');
  const ORIGIN = (typeof window !== 'undefined' && window.location && window.location.origin)
    ? window.location.origin : 'http://localhost:8000';
  const IS_LOCAL = /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:|$)/i.test(ORIGIN);

  // Local runs talk to Neon Auth directly (localhost is an allowed origin).
  // Deployed runs use the same-origin Vercel relay so the public site needs no
  // credential and Neon still sees an allowed Origin header.
  function authUrl(path) {
    return IS_LOCAL ? (AUTH + '/' + path) : (AUTH_RELAY + '?path=' + encodeURIComponent(path));
  }

  function loadSession() { try { const r = localStorage.getItem('solrally_session'); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function saveSession(s) { try { localStorage.setItem('solrally_session', JSON.stringify(s)); } catch (e) {} }
  function clearSession() { try { localStorage.removeItem('solrally_session'); } catch (e) {} }

  let session = loadSession();

  globalThis.__acctResult = 0;
  globalThis.__acctReady = 0;
  globalThis.__solrallyStatus = '';
  globalThis.__solrallyStatusReady = 0;
  globalThis.__solrallyWallet = '';
  globalThis.__solrallyWallets = [];
  globalThis.__solrallyLinesReady = 0;
  globalThis.__solrallyLinesPending = 0;

  function setStatus(msg) { globalThis.__solrallyStatus = String(msg || ''); globalThis.__solrallyStatusReady = 1; }
  function setResult(code) { globalThis.__acctResult = code; globalThis.__acctReady = 1; }

  // Leaderboard is registered-racers only. "Guest" is a placeholder from an
  // unauthenticated game session, never a real entry.
  function isGuest(name) {
    const n = String(name || '').trim().toLowerCase();
    return !n || n === 'guest' || n === 'anonymous' || n === 'anon';
  }

  const api = {};
  globalThis.solrallyArkiv = api;

  // Helper to refresh leaderboard UI dynamically
globalThis.refreshLeaderboardUI = function(track) {
  if(window.updateLeaderboard) {
    window.updateLeaderboard(track);
  }
};


  // Neon SQL (serverless driver over HTTP)
  let sql = null;
  let sqlReady = false;
  let sqlInitPromise = null;

  function fmtTime(ms) {
    ms = Number(ms) || 0;
    const m = Math.floor(ms / 60000);
    const sec = (ms % 60000) / 1000;
    const s = sec.toFixed(3);
    return m > 0 ? (m + ':' + (sec < 10 ? '0' : '') + s) : (s + 's');
  }

  async function initSql() {
    if (sqlReady) return true;
    if (sqlInitPromise) return sqlInitPromise;
    sqlInitPromise = (async function () {
      if (!CONN) {
        console.warn('Neon SQL is not configured; using local storage only.');
        sqlInitPromise = null;
        return false;
      }
      try {
        const m = await import('https://cdn.jsdelivr.net/npm/@neondatabase/serverless@0.10.4/+esm');
        sql = m.neon(CONN);
        await sql`CREATE TABLE IF NOT EXISTS race_results (id SERIAL PRIMARY KEY, track TEXT, track_id TEXT, player TEXT, kart TEXT, lap_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT now())`;
        // Privy identities are registered here so an account exists in our own
        // database, not just in Privy plus the browser's localStorage.
        await sql`CREATE TABLE IF NOT EXISTS solrally_users (privy_id TEXT PRIMARY KEY, nickname TEXT NOT NULL, email TEXT, provider TEXT, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now())`;
        // Nicknames are the public identity, so two racers must never share
        // one. Case-insensitive uniqueness is enforced here as well as in JS.
        try {
          await sql`CREATE UNIQUE INDEX IF NOT EXISTS solrally_users_nickname_lower_key ON solrally_users (lower(nickname))`;
        } catch (e) {
          console.warn('Could not create unique nickname index:', e);
        }
        sqlReady = true;
        return true;
      } catch (e) {
        sql = null;
        sqlReady = false;
        // Allow a later call to retry. Without resetting this, one transient
        // network failure permanently pins every submit to localStorage.
        sqlInitPromise = null;
        console.warn('Neon SQL unavailable, falling back to local storage:', e);
        return false;
      }
    })();
    return sqlInitPromise;
  }
  initSql().catch(function () {});

  const LB_KEY = 'solrally_leaderboard';
  function loadLB() { try { const r = localStorage.getItem(LB_KEY); return r ? JSON.parse(r) : []; } catch (e) { return []; } }
  function saveLB(list) { try { localStorage.setItem(LB_KEY, JSON.stringify(list)); } catch (e) {} }

  // Accounts live in the same browser store when no Neon connection is
  // configured. The public build intentionally ships without a credential,
  // so registration and sign-in must work without reaching Neon Auth.
  const ACCOUNTS_KEY = 'solrally_accounts';
  function loadAccounts() { try { const r = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '{}'); return (r && typeof r === 'object') ? r : {}; } catch (e) { return {}; } }
  function saveAccounts(accounts) { try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts)); } catch (e) {} }

  // Privy identities we have already onboarded. A first-time sign-in writes a
  // pending nickname here; only saving the nickname marks the identity known.
  const KNOWN_PRIVY_KEY = 'solrally_known_privy_users';
  const PENDING_NICK_KEY = 'solrally_pending_nickname';
  function privyKey(id) {
    const raw = String(id || '');
    return raw.indexOf('privy:') === 0 ? raw : ('privy:' + raw);
  }
  function loadKnownPrivy() { try { const r = JSON.parse(localStorage.getItem(KNOWN_PRIVY_KEY) || '{}'); return (r && typeof r === 'object') ? r : {}; } catch (e) { return {}; } }
  function saveKnownPrivy(map) { try { localStorage.setItem(KNOWN_PRIVY_KEY, JSON.stringify(map)); } catch (e) {} }

  // Pick a nickname that is not already used by a different Privy identity.
  // The short suffix comes from the Privy ID so the result is stable and easy
  // to recognise if two racers happen to choose the same name.
  async function uniqueNickname(desired, id) {
    const base = String(desired || 'Racer').trim().slice(0, 24) || 'Racer';
    const pid = String(id || '');
    if (!sql) return base;
    const suffix = pid.replace(/[^a-z0-9]/gi, '').slice(-4).toLowerCase() || '0001';
    let nick = base;
    for (let attempt = 0; attempt < 12; attempt++) {
      const rows = await sql`
        SELECT privy_id FROM solrally_users
        WHERE lower(nickname) = lower(${nick}) AND privy_id <> ${pid}
        LIMIT 1
      `;
      if (!rows || !rows.length) return nick;
      const stem = base.slice(0, 24 - (suffix.length + 1 + String(attempt).length));
      nick = (stem + '-' + suffix + (attempt ? String(attempt) : '')).slice(0, 24);
    }
    return base;
  }

  function registerLocal(nick, em, pw) {
    const accounts = loadAccounts();
    const key = String(nick).toLowerCase();
    if (accounts[key]) { setResult(4); setStatus('That nickname is already taken.'); return Promise.resolve({ ok:false, reason:'name_taken' }); }
    accounts[key] = { email: em, password: pw, createdAt: new Date().toISOString() };
    saveAccounts(accounts);
    session = { nickname: nick, email: em, password: pw, account: 'local:' + key, token: '' };
    saveSession(session);
    globalThis.__currentNickname = nick;
    try { localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    setResult(0); setStatus('Registered locally as ' + nick + '.');
    return Promise.resolve({ ok:true });
  }

  function loginLocal(nick, pw) {
    const accounts = loadAccounts();
    const key = String(nick || '').toLowerCase();
    const entry = accounts[key];
    if (!entry) { setResult(2); setStatus('No account found. Register first.'); return Promise.resolve({ ok:false, reason:'no_user' }); }
    const storedPw = (typeof entry === 'string') ? '' : (entry.password || '');
    if (storedPw && pw && storedPw !== pw) { setResult(3); setStatus('Wrong password.'); return Promise.resolve({ ok:false, reason:'bad_password' }); }
    const em = (typeof entry === 'string') ? entry : (entry.email || '');
    session = { nickname: nick, email: em, password: pw || storedPw, account: 'local:' + key, token: '' };
    saveSession(session);
    globalThis.__currentNickname = nick;
    try { localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    setResult(0); setStatus('Signed in locally as ' + nick + '.');
    return Promise.resolve({ ok:true });
  }

  api.readCString = function (ptr) {
    let s = ''; const heap = (typeof HEAPU8 !== 'undefined') ? HEAPU8 : null; if (!heap) return '';
    for (let i = 0; heap[ptr + i] !== 0 && i < 4096; i++) s += String.fromCharCode(heap[ptr + i]);
    return s;
  };
  api.connectWallet = function () { const a = 'db-user'; globalThis.__solrallyWallet = a; setStatus('Connected (DB mode).'); return Promise.resolve(a); };
  api.getAccount = function () { return globalThis.__solrallyWallet || (session ? session.account : ''); };
  api.connectedAccount = function () { return api.getAccount(); };
  api.markPrivyUserKnown = function (id, nick) {
    const map = loadKnownPrivy();
    map[privyKey(id)] = { nickname: String(nick || ''), at: new Date().toISOString() };
    saveKnownPrivy(map);
    return true;
  };
  api.privyUserNickname = function (id) {
    const entry = loadKnownPrivy()[privyKey(id)];
    return entry && entry.nickname ? String(entry.nickname) : '';
  };
  // Has this Privy identity ever finished the required nickname step? Neon is
  // authoritative when reachable, with the browser map as the offline fallback.
  api.isKnownPrivyUser = function (id) {
    const key = privyKey(id);
    if (loadKnownPrivy()[key]) return Promise.resolve(true);
    return initSql().then(function (ok) {
      if (!ok || !sql) return false;
      return sql`SELECT 1 FROM solrally_users WHERE privy_id = ${key} LIMIT 1`
        .then(function (rows) {
          if (rows && rows.length) api.markPrivyUserKnown(key, '');
          return !!(rows && rows.length);
        }, function () { return false; });
    }).catch(function () { return false; });
  };
  // A first-time sign-in parks the suggested name here until the player saves
  // it. The game overlay reads this on startup too, so a refresh cannot skip it.
  api.setPendingNickname = function (nick) {
    try {
      if (nick) localStorage.setItem(PENDING_NICK_KEY, String(nick).slice(0, 24));
      else localStorage.removeItem(PENDING_NICK_KEY);
    } catch (e) {}
    return String(nick || '');
  };
  api.pendingNickname = function () {
    try { return localStorage.getItem(PENDING_NICK_KEY) || ''; } catch (e) { return ''; }
  };
  // The C++ menu calls this to mirror the profile name into JS. It must not
  // complete onboarding: a first-time player still has to save the nickname in
  // the gate before the identity becomes "known".
  api.syncNickname = function (nick) {
    nick = String(nick || '').trim().slice(0, 24);
    if (session) { session.nickname = nick; saveSession(session); }
    globalThis.__currentNickname = nick;
    try { if (nick) localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    return nick;
  };
  // Returns the final nickname (which may have gained a short suffix if the
  // chosen name was already taken). The nickname gate awaits this before it
  // closes so the player sees the name that was actually stored.
  api.setNickname = async function (nick) {
    let finalNick = api.syncNickname(nick);
    try { localStorage.removeItem(PENDING_NICK_KEY); } catch (e) {}
    if (session && session.provider === 'privy') {
      const id = session.account;
      api.markPrivyUserKnown(id, finalNick);
      const stored = await api.registerPrivyUser({
        id: id, nickname: finalNick,
        email: session.email, provider: session.providerLabel || 'Privy'
      });
      if (stored && stored !== finalNick) {
        finalNick = api.syncNickname(stored);
        api.markPrivyUserKnown(id, finalNick);
      }
    }
    return finalNick;
  };
  // Read the authoritative copy from localStorage on every call: the game's
  // login iframe is a separate JS context, so its own `session` and globals are
  // not visible to the parent window that hosts the WASM.
  api.sessionNickname = function () {
    const s = loadSession();
    if (s && s.nickname) return s.nickname;
    return globalThis.__currentNickname || (function () {
      try { return localStorage.getItem('solrally_last_nick') || ''; } catch (e) { return ''; }
    })();
  };
  // Privy sign-out clears the local session without calling back into Privy —
  // api.signOut() already calls __solrallyPrivySignOut(), so calling it here
  // would recurse forever.
  api.clearPrivySession = function () {
    session = null; clearSession();
    globalThis.__currentNickname = '';
    globalThis.__solrallyWallet = ''; globalThis.__solrallyWallets = [];
  };
  api.isSignedIn = function () { return !!loadSession(); };
  api.signOut = function () {
    session = null; clearSession(); globalThis.__solrallyWallet = ''; globalThis.__solrallyWallets = []; setStatus('Signed out.');
    try {
      if (typeof globalThis.__solrallyPrivySignOut === 'function') {
        globalThis.__solrallyPrivySignOut().catch(function () {});
      }
    } catch (e) {}
    if (CONN || !IS_LOCAL) fetch(authUrl('sign-out'), { method: 'POST', headers: { 'Origin': ORIGIN, 'Content-Type': 'application/json' }, body: '{}' }).catch(function(){});
  };

  // Privy (option A) supplies the identity; Neon Postgres stays the database.
  // A Privy user maps to the same account string the leaderboard already uses,
  // with a suffix if a local account already owns that nickname.
  api.setPrivySession = function (info) {
    info = info || {};
    let nick = String(info.nickname || 'Racer').trim().slice(0, 24);
    if (nick.length < 2) nick = 'Racer';
    const accounts = loadAccounts();
    const existing = accounts[nick.toLowerCase()];
    if (existing && String(existing.email || '') !== String(info.email || '')) {
      nick = (nick + '-' + String(info.id || '').slice(0, 4)).slice(0, 24);
    }
    session = {
      nickname: nick,
      email: String(info.email || ''),
      password: '',
      account: 'privy:' + String(info.id || ''),
      token: String(info.token || ''),
      provider: 'privy',
      providerLabel: String(info.providerLabel || 'Privy')
    };
    saveSession(session);
    globalThis.__currentNickname = nick;
    try { localStorage.setItem('solrally_last_nick', nick); } catch (e) {}
    setResult(0);
    setStatus('Signed in as ' + nick + (info.providerLabel ? ' via ' + info.providerLabel : '') + '.');
    refreshLeaderboardUI();
    // A first-time player is signed in but not onboarded yet. Registering them
    // here would make the next reload look like an existing user and skip the
    // required nickname gate, so wait until setNickname() confirms the name.
    if (info.deferRegistration) return Promise.resolve(false);
    return api.registerPrivyUser({
      id: session.account,
      nickname: session.nickname,
      email: session.email,
      provider: info.providerLabel || 'Privy'
    });
  };

  // Upsert the Privy identity into Neon. Failures are non-fatal: the browser
  // session still works and the leaderboard keeps its local fallback.
  // Returns the nickname actually stored, or '' if Neon was unavailable.
  api.registerPrivyUser = async function (info) {
    info = info || {};
    const id = String(info.id || '');
    if (!id) return '';
    try {
      const ok = await initSql();
      if (!ok || !sql) return '';
      const desired = String(info.nickname || 'Racer').trim().slice(0, 24) || 'Racer';
      const finalNick = await uniqueNickname(desired, id);
      if (finalNick !== desired && session && session.account === id)
        api.syncNickname(finalNick);
      await sql`
        INSERT INTO solrally_users (privy_id, nickname, email, provider, updated_at)
        VALUES (${id}, ${finalNick}, ${String(info.email || '')}, ${String(info.provider || 'Privy')}, now())
        ON CONFLICT (privy_id) DO UPDATE SET
          nickname = EXCLUDED.nickname,
          email = EXCLUDED.email,
          provider = EXCLUDED.provider,
          updated_at = now()
      `;
      return finalNick;
    } catch (e) {
      console.warn('Neon user registration failed:', e);
      return '';
    }
  };

  // Read-only helper for verifying registrations from the browser console.
  api.listPrivyUsers = function () {
    return initSql().then(function (ok) {
      if (!ok || !sql) return [];
      return sql`SELECT privy_id, nickname, email, provider, created_at FROM solrally_users ORDER BY created_at DESC LIMIT 50`;
    }).catch(function () { return []; });
  };

  api.setPrivyWallets = function (wallets) {
    globalThis.__solrallyWallets = Array.isArray(wallets) ? wallets : [];
    const primary = globalThis.__solrallyWallets.find(function (w) { return w && w.chain === 'ethereum'; }) || globalThis.__solrallyWallets[0];
    globalThis.__solrallyWallet = primary && primary.address ? primary.address : '';
    if (primary) setStatus('Wallet ready: ' + primary.address.slice(0, 8) + '…');
    return globalThis.__solrallyWallets;
  };

  api.registerAccount = function (name, email, password) {
    const nick = (typeof name === 'string') ? name : String(name || '');
    let em = (typeof email === 'string' && email.indexOf('@') >= 0) ? email : '';
    let pw = (typeof password === 'string' && password.length >= 4) ? password : '';
    if (!nick || nick.length < 2) { setResult(5); setStatus('Nickname must be at least 2 characters.'); return Promise.resolve({ ok:false, reason:'bad_name' }); }
    if (!em) em = String(nick).toLowerCase().replace(/[^a-z0-9]/g, '') + '@solrally.local';
    if (!pw) pw = 'neon-solrally';
    if (pw.length < 4) pw = 'neon-solrally';
    if (!CONN && IS_LOCAL) return registerLocal(nick, em, pw);
    return fetch(authUrl('sign-up/email'), { method:'POST', headers:{'Content-Type':'application/json','Origin':ORIGIN}, body: JSON.stringify({email:em, password:pw, name:nick}) })
      .then(function (res) { return res.json().then(function (data) {
        if (data && data.user) {
          session = { nickname: nick, email: em, password: pw, account: data.user.id, token: data.token };
          saveSession(session);
          try { const c = JSON.parse(localStorage.getItem('solrally_accounts')||'{}'); c[nick.toLowerCase()] = { email: em, password: pw }; localStorage.setItem('solrally_accounts', JSON.stringify(c)); } catch(e){}
          globalThis.__currentNickname = nick;
          try { localStorage.setItem('solrally_last_nick', nick); } catch(e){}
          setResult(0); setStatus('Registered as ' + nick + '.'); return { ok:true };
        }
        const code = (data && data.code) ? data.code : '';
        if (code === 'INVALID_ORIGIN') { return registerLocal(nick, em, pw); }
        if (code === 'USER_ALREADY_EXISTS') { setResult(4); setStatus('That nickname is already taken.'); return { ok:false, reason:'name_taken' }; }
        setResult(8); setStatus('Registration failed: ' + ((data && data.message)?data.message:'')); return { ok:false, reason:'failed' };
      }); })
      .catch(function (e) { console.warn('Neon Auth relay failed; using local account:', e); return registerLocal(nick, em, pw); });
  };

  api.loginAccount = function (name, password, emailOverride) {
    let nick = (typeof name === 'string') ? name : String(name || '');
    if (!nick && globalThis.__currentNickname) nick = globalThis.__currentNickname;
    if (!nick) { try { nick = localStorage.getItem('solrally_last_nick') || ''; } catch (e) {} }
    if (!nick && session && session.nickname) nick = session.nickname;
    let pw = (typeof password === 'string') ? password : String(password || '');
    let email = (typeof emailOverride === 'string' && emailOverride.indexOf('@') >= 0) ? emailOverride : '';
    if (!email) {
      try {
        const c = JSON.parse(localStorage.getItem('solrally_accounts')||'{}');
        const entry = c[nick.toLowerCase()];
        if (typeof entry === 'string') { email = entry; }
        else if (entry && entry.email) { email = entry.email; if (!pw && entry.password) pw = entry.password; }
      } catch(e){}
    }
    if (!email && session && session.nickname === nick) email = session.email || '';
    if (!pw) {
      try {
        const c = JSON.parse(localStorage.getItem('solrally_accounts')||'{}');
        const entry = c[nick.toLowerCase()];
        if (entry && entry.password) pw = entry.password;
      } catch(e){}
    }
    if (session && session.nickname === nick && session.password) pw = pw || session.password;
    if (!pw) pw = 'neon-solrally';
    if (!email) email = String(nick).toLowerCase().replace(/[^a-z0-9]/g, '') + '@solrally.local';
    if (!email) { setResult(2); setStatus('No account found. Register first.'); return Promise.resolve({ ok:false, reason:'no_user' }); }
    if (!CONN && IS_LOCAL) return loginLocal(nick, pw);
    return fetch(authUrl('sign-in/email'), { method:'POST', headers:{'Content-Type':'application/json','Origin':ORIGIN}, body: JSON.stringify({email:email, password:pw}) })
      .then(function (res) { return res.json().then(function (data) {
        if (data && data.user) {
          session = { nickname: nick, email: email, password: pw, account: data.user.id, token: data.token };
          saveSession(session);
          globalThis.__currentNickname = nick;
          try { localStorage.setItem('solrally_last_nick', nick); } catch(e){}
          setResult(0); setStatus('Signed in as ' + nick + '.'); return { ok:true };
        }
        const code = (data && data.code) ? data.code : '';
        if (code === 'INVALID_ORIGIN') { return loginLocal(nick, pw); }
        if (code === 'INVALID_EMAIL_OR_PASSWORD') { setResult(3); setStatus('Wrong password.'); return { ok:false, reason:'bad_password' }; }
        setResult(8); setStatus('Sign in failed: ' + ((data && data.message)?data.message:'')); return { ok:false, reason:'failed' };
      }); })
      .catch(function (e) { console.warn('Neon Auth relay failed; using local account:', e); return loginLocal(nick, pw); });
  };

  api.leaderboardLines = function () {
    return initSql().then(function (ok) {
      if (ok && sql) {
        return sql`SELECT track, player, kart, lap_time_ms FROM race_results WHERE player IS NOT NULL AND lower(trim(player)) NOT IN ('guest', 'anonymous', 'anon', '') ORDER BY lap_time_ms ASC LIMIT 200`
          .then(function (rows) {
            const lines = (rows || []).filter(function (e) { return !isGuest(e.player); }).map(function (e) {
              return (e.track || 'Track') + '  |  ' + e.player + '  |  ' + (e.kart || 'Kart') + '  |  ' + fmtTime(e.lap_time_ms);
            });
            return lines.join('\n');
          })
          .catch(function (e) {
            console.warn('Neon leaderboard read failed:', e);
            return '__ERROR__ ' + String(e && e.message ? e.message : e).slice(0, 120);
          });
      }
      const list = loadLB();
      const lines = list.filter(function (e) { return !isGuest(e.player); })
        .sort(function (a, b) { return (a.lapTimeMs || 0) - (b.lapTimeMs || 0); })
        .map(function (e) { return (e.track || 'Track') + '  |  ' + e.player + '  |  ' + (e.kart || 'Kart') + '  |  ' + fmtTime(e.lapTimeMs); });
      return lines.join('\n');
    });
  };

  const SUBMIT_LOG_KEY = 'solrally_submit_log';
  function logSubmit(entry) {
    try {
      const log = JSON.parse(localStorage.getItem(SUBMIT_LOG_KEY) || '[]');
      log.push(entry);
      while (log.length > 30) log.shift();
      localStorage.setItem(SUBMIT_LOG_KEY, JSON.stringify(log));
    } catch (e) {}
  }

  // Laps that could not reach Neon are parked here and retried automatically.
  // A local copy is never the final destination -- it only keeps the lap safe
  // until the outbox flush succeeds.
  const OUTBOX_KEY = 'solrally_outbox';
  function loadOutbox() { try { const r = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); return Array.isArray(r) ? r : []; } catch (e) { return []; } }
  function saveOutbox(list) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(list)); } catch (e) {} }

  // The game supplies lap times as a JS double with fractional milliseconds
  // (e.g. 264800.789). Neon's lap_time_ms column is INTEGER, so an unrounded
  // value makes Postgres reject the whole INSERT and the lap looks "local".
  // Round once here, at the single point where every write flows through,
  // including outbox retries of laps queued by older builds.
  function cleanLapMs(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : 0;
  }

  function insertRow(row, player) {
    return sql`INSERT INTO race_results (track, track_id, player, kart, lap_time_ms) VALUES (${row.track}, ${row.trackId}, ${player}, ${row.kart}, ${cleanLapMs(row.lapTimeMs)})`;
  }

  function queueLocal(row, player, finishedAt) {
    const list = loadLB();
    list.push({ track: row.track, trackId: row.trackId, kart: row.kart, mode: 'Race', position: 1,
      lapTimeMs: row.lapTimeMs, player: player, finishedAt: finishedAt || new Date().toISOString() });
    if (list.length > 200) list.splice(0, list.length - 200);
    saveLB(list);
    const ob = loadOutbox();
    ob.push({ row: row, player: player });
    saveOutbox(ob);
  }

  api.flushOutbox = function () {
    if (!sqlReady || !sql) return Promise.resolve(0);
    const ob = loadOutbox();
    if (!ob.length) return Promise.resolve(0);
    let sent = 0;
    const left = [];
    return ob.reduce(function (chain, item) {
      return chain.then(function () {
        return insertRow(item.row, item.player).then(function () { sent++; }, function () { left.push(item); });
      });
    }, Promise.resolve()).then(function () {
      saveOutbox(left);
      if (sent) logSubmit({ at: new Date().toISOString(), event: 'outbox_flush', sent: sent, remaining: left.length });
      return sent;
    });
  };

  api.submitRaceResult = function (r) {
    r = r || {};
    console.log('submitRaceResult called', r);
    const player = (session && session.nickname) ? session.nickname
      : (r && r.player) ? r.player
      : (globalThis.__currentNickname || (typeof api.sessionNickname === 'function' ? api.sessionNickname() : '') || 'Guest');
    const row = {
      track: r.track || r.trackId || 'Track',
      trackId: r.trackId || '',
      kart: r.kart || 'Kart',
      lapTimeMs: r.lapTimeMs || 0
    };
    const trace = {
      at: new Date().toISOString(),
      player: player,
      inGamePlayer: r.player || '',
      sessionNick: (session && session.nickname) || '',
      signedIn: !!session,
      sqlReady: sqlReady,
      track: row.track,
      lapTimeMs: row.lapTimeMs
    };
    logSubmit(trace);
    const pending = initSql().then(function (ok) {
      if (ok && sql) {
        return insertRow(row, player)
          .then(function () { return { txHash: 'neon-' + Date.now(), player: player, track: row.track, lapTimeMs: row.lapTimeMs }; })
          .catch(function (e) {
            trace.error = String((e && e.message) || e).slice(0, 200);
            console.warn('Neon submit failed, queued for retry:', e);
            queueLocal(row, player, r.finishedAt);
            return { txHash: 'local-' + Date.now(), player: player, track: row.track, lapTimeMs: row.lapTimeMs };
          });
      }
      queueLocal(row, player, r.finishedAt);
      return { txHash: 'local-' + Date.now(), player: player, track: row.track, lapTimeMs: row.lapTimeMs };
    });
    return pending.then(function (res) {
      trace.outcome = String((res && res.txHash) || '').slice(0, 5);
      logSubmit(trace);
      return res;
    }).catch(function (e) {
      trace.outcome = 'error';
      trace.error = String((e && e.message) || e).slice(0, 200);
      logSubmit(trace);
      throw e;
    });
  };

  // Retry any parked laps on load and periodically afterwards. The first
  // delay gives the Neon driver time to initialise before the first flush.
  setTimeout(function () { api.flushOutbox().catch(function () {}); }, 5000);
  setInterval(function () { api.flushOutbox().catch(function () {}); }, 30000);

  api.moduleReady = function () { return globalThis.solrallyArkivLoaded === true; };

  globalThis.__solrallyArkivLoading = false;
  globalThis.__solrallyArkivError = null;
  setTimeout(function () { globalThis.solrallyArkivLoaded = true; }, 0);

  // Compatibility alias for legacy wasm builds that look for Midnight.
  globalThis.solrallyMidnight = globalThis.solrallyArkiv;

  console.log('db.js (Neon Auth) loaded');
})();
