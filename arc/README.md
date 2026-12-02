# Arc staking setup

USDC staking replaces the old Solana money flow. The game keeps Privy sign-in
and the in-game Kart Market; karts remain cosmetic.

## Networks

| | Testnet | Mainnet |
| :- | :- | :- |
| Chain ID | `5042002` (`0x4cef52`) | `5042` (`0x13b2`) |
| RPC | `https://rpc.testnet.arc.io` | `https://rpc.mainnet.arc.io` |
| Explorer | `https://explorer.testnet.arc.io` | `https://explorer.arc.io` |
| USDC (ERC-20 interface) | `0x3600000000000000000000000000000000000000` | `0x3600000000000000000000000000000000000000` |
| ERC-20 decimals | 6 | 6 |
| Native gas token | USDC (18 decimals) | USDC (18 decimals) |

Testnet USDC comes from <https://faucet.circle.com> (select Arc Testnet).

## Deploy the escrow

```bash
cd arc
# Arc Foundry is a Foundry fork that understands Arc's USDC gas model.
# https://docs.arc.io/arc/tutorials/install-arc-foundry.md
forge install foundry-rs/forge-std --no-commit

export PRIVATE_KEY=0x...          # funded Arc deployer key, never commit
export USDC_ADDRESS=0x3600000000000000000000000000000000000000

arc-forge script script/Deploy.s.sol \
  --rpc-url https://rpc.testnet.arc.io \
  --private-key "$PRIVATE_KEY" \
  --broadcast
```

The deployer becomes `owner` and `operator`. For production, call
`setOperator(<worker signer>)` so the room server can open, settle and cancel
rooms without holding the owner key.

## Wire the client

Set the deployed address in the served page config (for example in
`wasm/web/neon-config.js` or the inline Arc block in `wasm/web/index.html`):

```js
globalThis.__SOLRALLY_STAKES_ADDRESS = '0x...';
globalThis.__SOLRALLY_ARC_NETWORK = 'testnet'; // or 'mainnet'
```

`wasm/web/arc-config.js` also accepts `__SOLRALLY_USDC_ADDRESS` if the USDC
address ever differs per network.

## Privy

In the Privy dashboard for the app:

1. Enable **Ethereum** embedded wallets (`Settings -> Wallets`).
2. Add **Arc Testnet** (`5042002`, RPC `https://rpc.testnet.arc.io`, currency
   `USDC`) and later **Arc** (`5042`) under `Embedded wallets -> Networks`.
3. Keep the app secret server-side. `wasm/web/privy-config.js` only holds the
   public App ID.

## Room rules

- A staked room has a fixed USDC entry fee; free rooms cost nothing.
- Staked players approve the escrow once, then `joinStaked(roomId)`.
- Before players can join, the room operator must call
  `openRoom(roomId, stake, maxSeats)`. `roomId` is the `SOLRALLY` + room-code
  bytes32 value produced by `roomIdForCode()` in `wasm/web/arc-stakes.js`.
- The room server settles only after a completed race and passes the top three
  **staked** finishers. Free entrants keep their finishing position but never
  receive money.
- Payouts: 1st 50%, 2nd 30%, 3rd 20% of the staked pot.
- A staked room cannot start without at least three staked seats, so the
  three-place payout always has three recipients.
- A cancelled room refunds every staked seat.

## Current status

- Local escrow checks: `forge test --skip script -vv` runs the dependency-free
  tests for 50/30/20 payouts, invalid winners, refunds, operator permissions,
  duplicate seats and room capacity. All five tests pass; these use mock USDC,
  not the Arc testnet token.

- `SolRallyStakes` is **not deployed**. `__SOLRALLY_STAKES_ADDRESS` is empty, so
  the client refuses staked seats and free rooms keep working.
- The Worker does not yet hold an Arc operator key. It cannot call `openRoom`,
  `settle` or `cancelRoom`, so even a deployed escrow cannot settle a race until
  that signer exists (for example, a Cloudflare secret-backed signer).
- The embedded wallet needs a little native USDC for gas in addition to the
  ERC-20 USDC it stakes. Fund test wallets from <https://faucet.circle.com>.

## Safety

- Never commit a private key or a Worker secret.
- Deploy testnet first, run one complete staked race, then promote to mainnet.
- The current escrow trusts the room operator to name winners. Deciding whether
  to add an on-chain result oracle is a mainnet decision.
