// Local logic check for the Seeker hook - no device, no SDK download, no deploy.
//   node wasm/web/seeker.test.mjs
// The native bridge path is exercised so the CDN Wallet Standard path is not
// imported here. See SEEKER.md for the on-device flow.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const events = [];
let wallets = null;

globalThis.window = {
  location: { search: '', origin: 'http://127.0.0.1:8787' },
  addEventListener() {},
  dispatchEvent(event) { events.push(event); return true; }
};
globalThis.document = { getElementById() { return null; } };
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'Android Sol Seeker' }, configurable: true
});
globalThis.CustomEvent = class CustomEvent {
  constructor(type, options) { this.type = type; this.detail = options && options.detail; }
};
globalThis.solrallyArkiv = {
  setPrivyWallets(list) {
    wallets = list;
    const primary = list.find((w) => w && w.chain === 'solana') || list[0];
    globalThis.__solrallyWallet = primary && primary.address ? primary.address : '';
    return list;
  }
};

const source = await readFile(join(ROOT, 'seeker.js'), 'utf8');
await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(source));

const seeker = globalThis.__solrallySeeker;
assert.ok(seeker && seeker.ready, 'hook installs globalThis.__solrallySeeker');
assert.equal(seeker.relayDomain, 'relay.solanamobile.com');
assert.equal(seeker.chain, 'solana:devnet');
assert.equal(seeker.supported(), true);
assert.equal(typeof globalThis.solrallySeekerResult, 'function');
console.log('  ok  Seeker hook defaults and globals');

globalThis.SolrallySeekerBridge = {
  getWalletAddress() { return 'SolSeekerAddress123'; },
  requestConnect() {}
};
const connected = await seeker.connect();
assert.equal(connected.address, 'SolSeekerAddress123');
assert.equal(seeker.address(), 'SolSeekerAddress123');
assert.equal(seeker.isConnected(), true);
assert.equal(globalThis.__solrallyWallet, 'SolSeekerAddress123');
assert.equal(wallets && wallets[0].source, 'native');
assert.ok(events.some((e) => e.type === 'solrally-seeker-connected'));
console.log('  ok  native bridge restores and publishes a Seeker address');

await seeker.disconnect();
assert.equal(seeker.address(), '');
assert.equal(seeker.isConnected(), false);
console.log('  ok  disconnect clears the wallet');

let rejected = false;
globalThis.SolrallySeekerBridge = {
  requestConnect() {
    setTimeout(() => globalThis.solrallySeekerResult({ error: 'user denied' }), 0);
  }
};
try { await seeker.connect(); }
catch (e) { rejected = /user denied/.test(String(e && e.message)); }
assert.equal(rejected, true);
assert.match(seeker.status(), /user denied/);
console.log('  ok  native bridge failures are surfaced in words');

console.log('\nSeeker hook local checks passed.');
