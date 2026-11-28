// Sol Rally <-> Supabase auth bridge, bundled for the browser.
//
// Wallet = identity (Solana, injected providers like Phantom), nickname =
// display name, Supabase holds the accounts table. The game canvas cannot
// reach any of this from C++ directly, so every entry point is exposed on
// globalThis and the C++ side calls through EM_ASM with the same polling
// protocol the rest of the game uses:
//
//   - JS is async: calls settle into globals that C++ polls each frame.
//   - Strings crossing the boundary are NUL-terminated pointers ($0), never
//     JS strings; decode them with readCString(). slice() not subarray():
//     wasm memory is a SharedArrayBuffer (COOP/COEP threads) and
//     TextDecoder.decode() throws on a view over shared memory.

import { createClient } from "@supabase/supabase-js";

// Inlined at bundle time by build.mjs (esbuild --define), from solrally_js/.env.
const SUPABASE_URL = "__SUPABASE_URL__";
const SUPABASE_ANON_KEY = "__SUPABASE_ANON_KEY__";

const CONFIGURED =
  typeof SUPABASE_URL === "string" &&
  SUPABASE_URL.startsWith("http") &&
  typeof SUPABASE_ANON_KEY === "string" &&
  SUPABASE_ANON_KEY.length > 20;

const supabase = CONFIGURED ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const SESSION_KEY = "solrally.session";

let connectedAccount = null;
let nickname = null;

// ---------------------------------------------------------------------------
// Wallet (Solana, injected provider)

function findProvider() {
  if (typeof window === "undefined") return null;
  const sol = window.solana;
  if (Array.isArray(sol)) {
    return sol.find((p) => p && p.isPhantom) || sol[0] || null;
  }
  if (sol && sol.connect) return sol;
  if (window.solflare && window.solflare.connect) return window.solflare;
  return null;
}

function shortAddress(a) {
  const s = String(a ?? "");
  return s.length > 12 ? s.slice(0, 4) + ".." + s.slice(-4) : s;
}

function addressOf(provider) {
  const pub = provider && provider.publicKey;
  if (!pub) return "";
  return typeof pub.toBase58 === "function" ? pub.toBase58() : String(pub);
}

function adoptAccount(addr, provider) {
  connectedAccount = addr;
  const session = readSession();
  nickname = session || shortAddress(addr);
  // Keep the label honest if the user switches accounts in the wallet.
  if (provider && typeof provider.on === "function" && !provider.__solrallyHooked) {
    provider.__solrallyHooked = true;
    provider.on("disconnect", () => {
      connectedAccount = null;
      nickname = null;
    });
    provider.on("accountChanged", (key) => {
      const next = key && typeof key.toBase58 === "function" ? key.toBase58() : String(key ?? "");
      if (next && next !== connectedAccount) {
        connectedAccount = next;
        const s = readSession();
        nickname = s || shortAddress(next);
      }
    });
  }
  return connectedAccount;
}

export async function connectWallet() {
  const provider = findProvider();
  if (!provider) {
    throw new Error("No Solana wallet found. Install Phantom.");
  }
  await provider.connect();
  const addr = addressOf(provider);
  if (!addr) throw new Error("Wallet connected but returned no address.");
  return adoptAccount(addr, provider);
}

// A wallet that was trusted on a previous page load reconnects silently, so
// a refresh does not drop the address out from under the user screen. Any
// rejection just means "ask again when the player clicks Connect".
(async function restoreTrustedWallet() {
  const provider = findProvider();
  if (!provider || !provider.connect) return;
  try {
    await provider.connect({ onlyIfTrusted: true });
    const addr = addressOf(provider);
    if (addr) adoptAccount(addr, provider);
  } catch (e) {
    /* not trusted yet; the Connect button handles it */
  }
})();

export function getAccount() {
  return connectedAccount;
}

export function isConnected() {
  return connectedAccount !== null;
}

export function setNickname(n) {
  const clean = String(n ?? "").trim().slice(0, 24);
  nickname = clean.length > 0 ? clean : null;
  return nickname;
}

export function getNickname() {
  return nickname;
}

// ---------------------------------------------------------------------------
// Session (localStorage) -- survives a browser refresh without Supabase.

function readSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    return s && s.nickname ? String(s.nickname) : "";
  } catch (e) {
    return "";
  }
}

function writeSession(nick) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ nickname: nick }));
}

export function sessionNickname() {
  return readSession();
}

export function isSignedIn() {
  return readSession().length > 0;
}

export function signOut() {
  localStorage.removeItem(SESSION_KEY);
  nickname = null;
}

// ---------------------------------------------------------------------------
// Accounts (Supabase `accounts` table)
//
// Identity is the wallet; the nickname is the display name. Register writes
// a row and so needs a connected wallet. Login only reads, but it still
// needs the wallet to know who is asking.
//
// RLS lets anon insert, so this is demo-grade auth: no signature challenge
// (SIWS) backs the insert. Unique constraints stop duplicates, not
// impersonation. Hardening path: verify a wallet signature server-side.

async function findAccount(column, value) {
  const { data, error } = await supabase
    .from("accounts")
    .select("wallet, nickname, created_at")
    .eq(column, value)
    .limit(1);
  if (error) throw error;
  return data && data.length > 0 ? data[0] : null;
}

function isUniqueViolation(error) {
  return (
    error &&
    (error.code === "23505" ||
      String(error.message || "").includes("duplicate key"))
  );
}

export async function registerAccount(name) {
  if (!CONFIGURED) return { ok: false, reason: "no_backend" };
  if (!connectedAccount) return { ok: false, reason: "no_wallet" };

  const nick = String(name ?? "").trim().slice(0, 24);
  if (nick.length < 2) return { ok: false, reason: "bad_name" };

  // The nickname is the display identity, so it has to be free.
  const byNick = await findAccount("nickname", nick);
  if (byNick) return { ok: false, reason: "name_taken" };

  // One account per wallet.
  const byWallet = await findAccount("wallet", connectedAccount);
  if (byWallet) return { ok: false, reason: "wallet_registered" };

  const { error } = await supabase
    .from("accounts")
    .insert({ wallet: connectedAccount, nickname: nick });
  if (error) {
    if (isUniqueViolation(error)) {
      const msg = String(error.message || "");
      return {
        ok: false,
        reason: msg.includes("wallet") ? "wallet_registered" : "name_taken",
      };
    }
    return { ok: false, reason: "no_backend" };
  }

  writeSession(nick);
  nickname = nick;
  return { ok: true, nickname: nick };
}

export async function loginAccount() {
  if (!CONFIGURED) return { ok: false, reason: "no_backend" };
  if (!connectedAccount) return { ok: false, reason: "no_wallet" };

  const row = await findAccount("wallet", connectedAccount);
  if (!row || !row.nickname) return { ok: false, reason: "no_user" };

  writeSession(row.nickname);
  nickname = row.nickname;
  return { ok: true, nickname: row.nickname };
}

// ---- surface for the C++ side --------------------------------------------
globalThis.solrallyAuth = {
  connectWallet,
  getAccount,
  isConnected,
  getNickname,
  setNickname,
  sessionNickname,
  isSignedIn,
  signOut,
  registerAccount,
  loginAccount,
  connected: () => connectedAccount,
  // C++ hands UTF-8 NUL-terminated pointers across EM_ASM. $0 is an address,
  // never a string, so every crossing has to be decoded explicitly.
  readCString(ptr) {
    if (!ptr) return "";
    const heap = HEAPU8;
    let end = ptr;
    while (end < heap.length && heap[end] !== 0) end++;
    return new TextDecoder().decode(heap.slice(ptr, end));
  },
};
