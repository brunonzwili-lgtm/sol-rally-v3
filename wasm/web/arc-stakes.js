// Arc USDC staking helper for Sol Rally.
//
// The browser only builds calldata and asks Privy's embedded Ethereum wallet
// to sign it. The escrow contract (arc/contracts/SolRallyStakes.sol) trusts a
// room operator for settlement; this module never decides winners.

import { ARC, USDC_ADDRESS, STAKES_ADDRESS, stakesConfigured } from './arc-config.js';

const SELECTOR_APPROVE = '095ea7b3';
const SELECTOR_ALLOWANCE = 'dd62ed3e';
const SELECTOR_BALANCE = '70a08231';
const SELECTOR_JOIN = '24c5e693';

function hex32(value) {
  return BigInt(value).toString(16).padStart(64, '0');
}

function addr32(address) {
  const clean = String(address || '').replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) throw new Error('Invalid Arc wallet address');
  return clean.padStart(64, '0');
}

/** Stable bytes32 room id shared with the operator script. */
export function roomIdForCode(code) {
  const bytes = new Uint8Array(32);
  const prefix = new TextEncoder().encode('SOLRALLY');
  const room = new TextEncoder().encode(String(code || '').toUpperCase());
  bytes.set(prefix.slice(0, 8), 0);
  bytes.set(room.slice(0, 5), 8);
  return '0x' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function providerFor(provider) {
  if (provider) return provider;
  const api = globalThis.__solrallyPrivy;
  if (!api || typeof api.getEthereumProvider !== 'function')
    throw new Error('Sign in with a Privy wallet first');
  const wallet = await api.getEthereumProvider();
  return wallet.provider;
}

async function addressFor(provider) {
  const accounts = await provider.request({ method: 'eth_accounts' });
  const address = Array.isArray(accounts) ? accounts[0] : '';
  if (!address) throw new Error('No Arc wallet is available');
  return address;
}

export async function ensureArc(provider) {
  const p = await providerFor(provider);
  const chainId = await p.request({ method: 'eth_chainId' });
  if (String(chainId).toLowerCase() === ARC.chainIdHex) return p;
  try {
    await p.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: ARC.chainIdHex }],
    });
  } catch (error) {
    // 4902: the chain is not known to the wallet yet.
    if (!error || Number(error.code) !== 4902) throw error;
    await p.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: ARC.chainIdHex,
        chainName: ARC.name,
        nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
        rpcUrls: [ARC.rpc],
        blockExplorerUrls: [ARC.explorer],
      }],
    });
  }
  return p;
}

async function call(provider, to, data) {
  return provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] });
}

export async function usdcBalance(address, provider) {
  const p = await ensureArc(provider);
  const owner = address || await addressFor(p);
  const result = await call(p, USDC_ADDRESS, '0x' + SELECTOR_BALANCE + addr32(owner));
  return BigInt(result || '0x0');
}

export async function usdcAllowance(owner, spender, provider) {
  const p = await ensureArc(provider);
  const result = await call(p, USDC_ADDRESS,
    '0x' + SELECTOR_ALLOWANCE + addr32(owner) + addr32(spender));
  return BigInt(result || '0x0');
}

async function waitForReceipt(provider, hash, timeoutMs = 120000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const receipt = await provider.request({
      method: 'eth_getTransactionReceipt',
      params: [hash],
    });
    if (receipt && receipt.status) {
      if (BigInt(receipt.status) === 0n)
        throw new Error('Arc transaction reverted: ' + hash);
      return receipt;
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  throw new Error('Timed out waiting for Arc transaction ' + hash);
}

export async function approveUsdc(amountUnits, provider) {
  if (!stakesConfigured()) throw new Error('Staking contract is not deployed yet');
  const p = await ensureArc(provider);
  const from = await addressFor(p);
  const hash = await p.request({
    method: 'eth_sendTransaction',
    params: [{
      from,
      to: USDC_ADDRESS,
      value: '0x0',
      data: '0x' + SELECTOR_APPROVE + addr32(STAKES_ADDRESS) + hex32(amountUnits),
    }],
  });
  await waitForReceipt(p, hash);
  return { from, hash };
}

/** Approve (when needed) and pay one staked seat for a room code. */
export async function joinStake(code, amountUnits, provider) {
  if (!stakesConfigured()) throw new Error('Staking contract is not deployed yet');
  const p = await ensureArc(provider);
  const from = await addressFor(p);
  const amount = BigInt(amountUnits);
  if (amount <= 0n) throw new Error('Stake amount must be greater than zero');
  const allowance = await usdcAllowance(from, STAKES_ADDRESS, p);
  let approval = '';
  if (allowance < amount) {
    approval = (await approveUsdc(amount, p)).hash;
  }
  const hash = await p.request({
    method: 'eth_sendTransaction',
    params: [{
      from,
      to: STAKES_ADDRESS,
      value: '0x0',
      data: '0x' + SELECTOR_JOIN + roomIdForCode(code).replace(/^0x/, ''),
    }],
  });
  await waitForReceipt(p, hash);
  return { from, approval, hash, roomId: roomIdForCode(code) };
}

export { stakesConfigured };
