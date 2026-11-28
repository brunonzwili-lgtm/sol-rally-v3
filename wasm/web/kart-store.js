// Devnet-only cosmetic kart store. Reads the on-chain catalog and uses the
// Privy embedded Solana wallet to create entitlement PDAs. No gameplay stats.

import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from 'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/+esm';

const CATALOG_URL = '/game/kart_catalog.json?v=3';
const encoder = new TextEncoder();
let catalog = null;
let connection = null;
let booted = false;

const byId = (id) => document.getElementById(id);

function setStatus(message, error) {
  const el = byId('store_status');
  if (!el) return;
  el.textContent = String(message || '');
  el.style.color = error ? '#ff9b76' : '#ffcc80';
}

function publishKartChange(address) {
  const payload = { type: 'solrally-karts-changed', wallet: address, at: Date.now() };
  try { localStorage.setItem('solrally-kart-event', JSON.stringify(payload)); }
  catch (_) {}
  try {
    const channel = new BroadcastChannel('solrally-karts');
    channel.postMessage(payload);
    channel.close();
  } catch (_) {}
  // A credentialless checkout iframe has partitioned storage and channels, so
  // also notify the game page directly with postMessage.
  try { if (window.parent && window.parent !== window) window.parent.postMessage(payload, '*'); }
  catch (_) {}
}

async function loadCatalog() {
  const response = await fetch(CATALOG_URL, { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load kart catalog');
  const data = await response.json();
  if (!data.programId || !data.authority || !Array.isArray(data.karts)) {
    throw new Error('Invalid kart catalog');
  }
  return data;
}

// The game page reuses this module for read-only entitlement checks. Keep the
// catalog/connection setup separate from boot() so importing the store does
// not install store-page listeners or require store DOM nodes.
export async function ensureCatalog() {
  if (!catalog) catalog = await loadCatalog();
  if (!connection) connection = new Connection(catalog.rpc, 'confirmed');
  return catalog;
}

async function discriminator(name) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(name));
  return new Uint8Array(digest).slice(0, 8);
}

function idBytes(id) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(id), true);
  return out;
}

function derivedAccounts(kart) {
  const programId = new PublicKey(catalog.programId);
  const authority = new PublicKey(catalog.authority);
  const [store] = PublicKey.findProgramAddressSync(
    [encoder.encode('store'), authority.toBuffer()],
    programId
  );
  const [treasury] = PublicKey.findProgramAddressSync(
    [encoder.encode('treasury'), store.toBuffer()],
    programId
  );
  const id = idBytes(kart.onchainId == null ? kart.id : kart.onchainId);
  const [kartPda] = PublicKey.findProgramAddressSync(
    [encoder.encode('kart'), store.toBuffer(), id],
    programId
  );
  return { programId, store, treasury, kartPda };
}

function entitlementPda(kartPda, owner) {
  return PublicKey.findProgramAddressSync(
    [encoder.encode('entitlement'), kartPda.toBuffer(), owner.toBuffer()],
    new PublicKey(catalog.programId)
  )[0];
}

async function currentOwner() {
  const api = globalThis.__solrallyPrivy;
  if (!api || !api.isSignedIn()) return '';
  let address = String(api.walletAddress() || '');
  if (!address) {
    await api.createWallets();
    address = String(api.walletAddress() || '');
  }
  return address;
}

async function hasEntitlement(kart, owner) {
  if (kart.free) return true;
  const { kartPda } = derivedAccounts(kart);
  const account = await connection.getAccountInfo(entitlementPda(kartPda, owner), 'confirmed');
  return !!account;
}

// Read-only entitlement snapshot for the game. Keys are the in-game kart
// folder idents so C++ can check prop->getIdent() directly. Free karts are
// always allowed; paid karts need one on-chain entitlement each.
export async function entitlementsForOwner(address) {
  const cat = await ensureCatalog();
  const result = {};
  const checked = [];
  for (const kart of cat.karts)
  {
    const key = kart.gameIdent || kart.ident;
    result[key] = !!kart.free;
    if (!kart.free) checked.push(kart);
  }
  if (!address || !checked.length) return result;

  const owner = new PublicKey(address);
  const accounts = await connection.getMultipleAccountsInfo(
    checked.map((kart) => entitlementPda(derivedAccounts(kart).kartPda, owner)),
    'confirmed');
  checked.forEach((kart, i) => { result[kart.gameIdent || kart.ident] = !!accounts[i]; });
  return result;
}

async function render() {
  if (!catalog || !connection) return;
  const walletEl = byId('store_wallet');
  const list = byId('karts');
  if (!list) return;

  const address = await currentOwner();
  if (walletEl) walletEl.textContent = address || 'No wallet';

  const owner = address ? new PublicKey(address) : null;
  list.innerHTML = '';

  for (const kart of catalog.karts) {
    const unlocked = kart.free || (owner ? await hasEntitlement(kart, owner) : false);
    const card = document.createElement('div');
    card.className = 'kart-card';
    card.dataset.ident = String(kart.ident || kart.gameIdent || '');

    const title = document.createElement('h3');
    title.textContent = kart.name || kart.ident;

    const detail = document.createElement('p');
    detail.textContent = kart.free
      ? 'Free to race'
      : `${(kart.priceLamports / 1_000_000_000).toFixed(4)} SOL · cosmetic unlock`;

    const status = document.createElement('span');
    status.className = unlocked ? 'status unlocked' : 'status locked';
    status.textContent = kart.free ? 'FREE' : (unlocked ? 'UNLOCKED' : 'LOCKED');

    const button = document.createElement('button');
    button.dataset.id = String(kart.id);
    button.disabled = unlocked || !owner;
    button.textContent = kart.free ? 'Ready to race'
      : (unlocked ? 'Ready to race' : 'Unlock with SOL');

    card.append(title, detail, status, button);
    list.appendChild(card);
  }
}

async function purchase(kart) {
  const api = globalThis.__solrallyPrivy;
  if (!api || !api.isSignedIn()) throw new Error('Sign in first');

  const address = await currentOwner();
  if (!address) throw new Error('Create a Solana wallet first');

  const { programId, store, treasury, kartPda } = derivedAccounts(kart);
  const owner = new PublicKey(address);
  const entitlement = entitlementPda(kartPda, owner);

  setStatus(`Unlocking ${kart.name || kart.ident}…`);

  const disc = await discriminator('global:purchase_kart');
  const data = new Uint8Array(16);
  data.set(disc, 0);
  data.set(idBytes(kart.onchainId == null ? kart.id : kart.onchainId), 8);

  const instruction = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: store, isSigner: false, isWritable: true },
      { pubkey: kartPda, isSigner: false, isWritable: false },
      { pubkey: entitlement, isSigner: false, isWritable: true },
      { pubkey: treasury, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: owner, recentBlockhash: blockhash }).add(instruction);

  const signer = await api.getSolanaSigner();
  if (signer.address !== address) throw new Error('Wallet changed; please retry');

  const result = await signer.provider.request({
    method: 'signTransaction',
    params: { transaction: tx },
  });
  const signed = result && result.signedTransaction ? result.signedTransaction : result;
  const raw = signed && typeof signed.serialize === 'function' ? signed.serialize() : signed;

  const signature = await connection.sendRawTransaction(raw);
  await connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    'confirmed'
  );

  setStatus(`Unlocked ${kart.name || kart.ident}. Signature: ${signature.slice(0, 16)}…`);
  publishKartChange(address);
  await render();
}

export async function boot() {
  if (booted) return;
  booted = true;

  try {
    catalog = await loadCatalog();
    connection = new Connection(catalog.rpc, 'confirmed');
    const clusterEl = byId('store_cluster');
    if (clusterEl) clusterEl.textContent = catalog.cluster;
    await render();
    setStatus('Devnet catalog loaded');
  } catch (err) {
    setStatus(`Store unavailable: ${err && err.message ? err.message : err}`, true);
    return;
  }

  const list = byId('karts');
  if (list) {
    list.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-id]');
      if (!button) return;
      const kart = catalog.karts.find((k) => String(k.id) === button.dataset.id);
      if (!kart) return;
      purchase(kart).catch((err) => {
        setStatus(`Purchase failed: ${err && err.message ? err.message : err}`, true);
      });
    });
  }

  const refresh = async () => {
    try {
      await render();
    } catch (err) {
      setStatus(`Refresh failed: ${err && err.message ? err.message : err}`, true);
    }
  };

  window.addEventListener('storage', (event) => {
    if (!event.key || event.key.indexOf('solrally') === 0) refresh();
  });
  window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'solrally-signed-in') refresh();
  });
  try {
    const channel = new BroadcastChannel('solrally-auth');
    channel.onmessage = refresh;
  } catch (_) {}

  globalThis.__solrallyKartStore = { refresh, purchase, render };
}
