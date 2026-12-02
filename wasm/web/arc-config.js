// Arc network configuration for Sol Rally.
//
// Arc is an EVM chain, so the Privy embedded Ethereum wallet signs here
// directly. Native gas is USDC (18 decimals) while the ERC-20 USDC token uses
// 6 decimals; stake amounts always use the ERC-20 interface below.
//
// Pick the network at build/deploy time:
//   globalThis.__SOLRALLY_ARC_NETWORK = 'mainnet'
// and set the deployed escrow address:
//   globalThis.__SOLRALLY_STAKES_ADDRESS = '0x...'
//
// Leave the address empty to keep free rooms working while staking is not
// deployed; the client refuses staked seats instead of pretending to pay.

export const ARC_TESTNET = {
  key: 'testnet',
  chainId: 5042002,
  chainIdHex: '0x4cef52',
  name: 'Arc Testnet',
  rpc: 'https://rpc.testnet.arc.io',
  explorer: 'https://explorer.testnet.arc.io',
  usdc: '0x3600000000000000000000000000000000000000',
  usdcDecimals: 6,
};

export const ARC_MAINNET = {
  key: 'mainnet',
  chainId: 5042,
  chainIdHex: '0x13b2',
  name: 'Arc',
  rpc: 'https://rpc.mainnet.arc.io',
  explorer: 'https://explorer.arc.io',
  usdc: '0x3600000000000000000000000000000000000000',
  usdcDecimals: 6,
};

const requested = String(globalThis.__SOLRALLY_ARC_NETWORK || 'testnet').toLowerCase();
export const ARC = requested === 'mainnet' ? ARC_MAINNET : ARC_TESTNET;

// Set after `forge script Deploy` publishes SolRallyStakes.
export const STAKES_ADDRESS = String(globalThis.__SOLRALLY_STAKES_ADDRESS || '');
export const USDC_ADDRESS = String(globalThis.__SOLRALLY_USDC_ADDRESS || ARC.usdc);

export function stakesConfigured() {
  return /^0x[0-9a-fA-F]{40}$/.test(STAKES_ADDRESS);
}

export function arcExplorerTx(hash) {
  return hash ? ARC.explorer + '/tx/' + hash : ARC.explorer;
}
