// Registers the devnet cosmetic kart catalog from wasm/web/game/kart_catalog.json.
// The store authority is the configured Solana CLI wallet.

const fs = require('fs');
const path = require('path');
const anchor = require('@coral-xyz/anchor');

const { PublicKey, SystemProgram } = anchor.web3;

const ROOT = path.resolve(__dirname, '..');
const CATALOG_PATH = path.resolve(ROOT, '../wasm/web/game/kart_catalog.json');
const IDL_PATH = path.resolve(ROOT, 'target/idl/sol_kart_unlock.json');

const idBytes = (id) => {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(id));
  return buf;
};

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const idl = JSON.parse(fs.readFileSync(IDL_PATH, 'utf8'));
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  const program = new anchor.Program(idl, provider);

  if (idl.address !== catalog.programId) {
    throw new Error('IDL program ID does not match kart_catalog.json');
  }

  const authority = provider.wallet.publicKey;
  if (authority.toBase58() !== catalog.authority) {
    throw new Error('Wallet does not match kart_catalog.json authority');
  }

  const [store] = PublicKey.findProgramAddressSync(
    [Buffer.from('store'), authority.toBuffer()],
    program.programId
  );
  const [treasury] = PublicKey.findProgramAddressSync(
    [Buffer.from('treasury'), store.toBuffer()],
    program.programId
  );

  let storeExists = true;
  try {
    await program.account.store.fetch(store);
    console.log('Store already initialized:', store.toBase58());
  } catch (_) {
    storeExists = false;
    const sig = await program.methods
      .initializeStore()
      .accounts({
        authority,
        store,
        treasury,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log('Store initialized:', store.toBase58(), sig);
  }

  if (!storeExists) {
    // Wait for the store to be visible before registering karts.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  for (const kart of catalog.karts) {
    const [kartPda] = PublicKey.findProgramAddressSync(
      [Buffer.from('kart'), store.toBuffer(), idBytes(kart.id)],
      program.programId
    );

    let exists = true;
    try {
      const account = await program.account.kart.fetch(kartPda);
      console.log(
        `Kart ${kart.id} ${kart.ident} already registered at`,
        account.priceLamports.toNumber(),
        'lamports'
      );
    } catch (_) {
      exists = false;
      const sig = await program.methods
        .registerKart(
          new anchor.BN(kart.id),
          new anchor.BN(kart.priceLamports),
          kart.ident,
          `solrally://kart/${kart.ident}`,
          true
        )
        .accounts({
          authority,
          store,
          kart: kartPda,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      console.log(
        `Kart ${kart.id} ${kart.ident} registered at`,
        kart.priceLamports,
        'lamports:',
        sig
      );
    }

    if (!exists) await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const storeAccount = await program.account.store.fetch(store);
  console.log('Store kart count:', storeAccount.kartCount.toNumber());
  console.log('Treasury:', treasury.toBase58());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
