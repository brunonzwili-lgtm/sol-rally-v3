// Cosmetic kart catalog. Karts change appearance only; there are no on-chain
// entitlements and no gameplay stat differences. Every kart is choosable.

const CATALOG_URL = '/kart_catalog.json?v=5';

let catalog = null;
let booted = false;

const byId = (id) => document.getElementById(id);

function setStatus(message, error) {
  const el = byId('store_status');
  if (!el) return;
  el.textContent = String(message || '');
  el.style.color = error ? '#ff9b76' : '#ffcc80';
}

export async function ensureCatalog() {
  if (!catalog) {
    const response = await fetch(CATALOG_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load kart catalog');
    const data = await response.json();
    if (!Array.isArray(data.karts)) throw new Error('Invalid kart catalog');
    catalog = data;
  }
  return catalog;
}

// Read-only availability snapshot for the game. Every kart is available while
// the kart market is purely cosmetic.
export async function entitlementsForOwner() {
  const cat = await ensureCatalog();
  const result = {};
  for (const kart of cat.karts) result[kart.gameIdent || kart.ident] = true;
  return result;
}

async function render() {
  const cat = await ensureCatalog();
  const walletEl = byId('store_wallet');
  const list = byId('karts');
  if (!list) return;

  if (walletEl) walletEl.textContent = 'Cosmetic garage';
  list.innerHTML = '';

  for (const kart of cat.karts) {
    const card = document.createElement('div');
    card.className = 'kart-card';
    card.dataset.ident = String(kart.ident || kart.gameIdent || '');

    const title = document.createElement('h3');
    title.textContent = kart.name || kart.ident;

    const detail = document.createElement('p');
    detail.textContent = 'Cosmetic skin · same speed and handling';

    const status = document.createElement('span');
    status.className = 'status unlocked';
    status.textContent = kart.free ? 'FREE' : 'READY';

    const button = document.createElement('button');
    button.dataset.id = String(kart.id);
    button.disabled = true;
    button.textContent = 'Ready to race';

    card.append(title, detail, status, button);
    list.appendChild(card);
  }
}

export async function boot() {
  if (booted) return;
  booted = true;

  try {
    await ensureCatalog();
    await render();
    setStatus('Cosmetic garage ready');
  } catch (err) {
    setStatus(`Garage unavailable: ${err && err.message ? err.message : err}`, true);
    return;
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

  globalThis.__solrallyKartStore = { refresh, render };
}
