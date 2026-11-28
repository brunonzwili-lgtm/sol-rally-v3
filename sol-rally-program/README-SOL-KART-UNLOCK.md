# Sol Rally cosmetic kart unlocks (devnet)

Program ID: `3raqQWmXEpBKvjz21QTQQeTspxXHftnLuBg6jZ6GaoVP`
Devnet cluster: `https://api.devnet.solana.com`
Deployed: 2026-11-27

This program sells **permanent cosmetic kart unlocks** for SOL. It intentionally stores no speed, acceleration, handling, payout, or prize data. Every kart remains mechanically identical; purchases only grant entitlement to use a visual variant.

## Accounts

- `Store` PDA: `["store", authority]`
  - `authority`, `treasury`, `treasury_bump`
  - `kart_count`, `total_sales`, `total_lamports`
- `Treasury` PDA: `["treasury", store]` — System-owned lamport holder.
- `Kart` PDA: `["kart", store, id_le_bytes]`
  - `price_lamports`, `active`, `name`, `metadata_uri`
- `Entitlement` PDA: `["entitlement", kart, owner]`
  - One per wallet/kart, permanently non-transferable in v1.

## Instructions

- `initialize_store` — creates the store/treasury for an authority.
- `register_kart` — authority creates a priced cosmetic kart.
- `set_kart` — authority changes price, metadata, or active flag.
- `purchase_kart` — buyer pays SOL to treasury and receives an entitlement PDA.
- `withdraw` — authority withdraws treasury funds while keeping it rent-exempt.

## Build / deploy / test

```bash
cd sol-rally-program
anchor build
anchor deploy --program-name sol_kart_unlock --provider.cluster devnet
yarn test:devnet
```

The devnet program keypair is `target/deploy/sol_kart_unlock-keypair.json`.

## Business-side boundary

The contract only handles payment and entitlement. It does **not** decide game balance, assign kart speeds, or pay prizes. Any future paid kart stats should be enforced by the authoritative game backend, never inferred from the browser, and should be disclosed as sidegrades rather than speed advantages.
