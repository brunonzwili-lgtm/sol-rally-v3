import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { assert } from "chai";

const { Keypair, SystemProgram, LAMPORTS_PER_SOL } = anchor.web3;

async function expectFailure(promise: Promise<unknown>, message: RegExp) {
  let error: unknown;
  try {
    await promise;
  } catch (err) {
    error = err;
  }
  if (!error) {
    assert.fail(`Expected transaction to fail: ${message}`);
  }
  const text = String((error as { message?: string })?.message ?? error);
  assert.match(text, message);
}

describe("sol-kart-unlock (devnet)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  // Untyped cast keeps explicit PDA account lists readable in these devnet tests.
  const program = anchor.workspace.solKartUnlock as any;

  const authority = Keypair.generate();
  const buyer = Keypair.generate();
  const secondBuyer = Keypair.generate();

  const KART_ID = new BN(1);
  const BAD_KART_ID = new BN(2);
  const PRICE = new BN(Math.floor(LAMPORTS_PER_SOL / 200));
  const FUND_AMOUNT = Math.floor(LAMPORTS_PER_SOL / 50);

  const idBytes = (id: BN) => {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64LE(BigInt(id.toString()));
    return buf;
  };

  const [store] = PublicKey.findProgramAddressSync(
    [Buffer.from("store"), authority.publicKey.toBuffer()],
    program.programId
  );
  const [treasury] = PublicKey.findProgramAddressSync(
    [Buffer.from("treasury"), store.toBuffer()],
    program.programId
  );
  const [kart] = PublicKey.findProgramAddressSync(
    [Buffer.from("kart"), store.toBuffer(), idBytes(KART_ID)],
    program.programId
  );
  const [badKart] = PublicKey.findProgramAddressSync(
    [Buffer.from("kart"), store.toBuffer(), idBytes(BAD_KART_ID)],
    program.programId
  );

  const entitlement = (owner: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("entitlement"), kart.toBuffer(), owner.toBuffer()],
      program.programId
    )[0];

  const fund = async (destination: PublicKey, lamports: number) => {
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.transfer({
        fromPubkey: provider.wallet.publicKey,
        toPubkey: destination,
        lamports,
      })
    );
    await provider.sendAndConfirm(tx);
  };

  before(async () => {
    for (const key of [authority, buyer, secondBuyer]) {
      await fund(key.publicKey, FUND_AMOUNT);
    }
  });

  it("initializes a store with a treasury PDA", async () => {
    await program.methods
      .initializeStore()
      .accounts({
        authority: authority.publicKey,
        store,
        treasury,
        systemProgram: SystemProgram.programId,
      })
      .signers([authority])
      .rpc();

    const account = await program.account.store.fetch(store);
    assert.equal(account.authority.toBase58(), authority.publicKey.toBase58());
    assert.equal(account.treasury.toBase58(), treasury.toBase58());
    assert.equal(account.kartCount.toNumber(), 0);
    assert.equal(account.totalSales.toNumber(), 0);
    assert.equal(account.totalLamports.toNumber(), 0);
  });

  it("registers a cosmetic kart with no gameplay stats", async () => {
    await program.methods
      .registerKart(KART_ID, PRICE, "Coastal Drift", "ipfs://solrally/coastal-drift", true)
      .accounts({
        authority: authority.publicKey,
        store,
        kart,
        systemProgram: SystemProgram.programId,
      })
      .signers([authority])
      .rpc();

    const account = await program.account.kart.fetch(kart);
    assert.equal(account.id.toNumber(), KART_ID.toNumber());
    assert.equal(account.priceLamports.toNumber(), PRICE.toNumber());
    assert.equal(account.name, "Coastal Drift");
    assert.equal(account.metadataUri, "ipfs://solrally/coastal-drift");
    assert.equal(account.active, true);
    assert.equal(account.store.toBase58(), store.toBase58());
    assert.notProperty(account, "speed");

    const storeAccount = await program.account.store.fetch(store);
    assert.equal(storeAccount.kartCount.toNumber(), 1);
  });

  it("rejects a zero-price kart", async () => {
    await expectFailure(
      program.methods
        .registerKart(BAD_KART_ID, new BN(0), "Free Kart", "ipfs://solrally/free", true)
        .accounts({
          authority: authority.publicKey,
          store,
          kart: badKart,
          systemProgram: SystemProgram.programId,
        })
        .signers([authority])
        .rpc(),
      /Price must be greater than zero|6000/i
    );
  });

  it("sells a permanent cosmetic entitlement for SOL", async () => {
    const before = await provider.connection.getBalance(treasury);

    await program.methods
      .purchaseKart(KART_ID)
      .accounts({
        buyer: buyer.publicKey,
        store,
        kart,
        entitlement: entitlement(buyer.publicKey),
        treasury,
        systemProgram: SystemProgram.programId,
      })
      .signers([buyer])
      .rpc();

    const after = await provider.connection.getBalance(treasury);
    assert.equal(after - before, PRICE.toNumber());

    const ent = await program.account.entitlement.fetch(entitlement(buyer.publicKey));
    assert.equal(ent.owner.toBase58(), buyer.publicKey.toBase58());
    assert.equal(ent.kart.toBase58(), kart.toBase58());
    assert.equal(ent.store.toBase58(), store.toBase58());
    assert.equal(ent.paidLamports.toNumber(), PRICE.toNumber());
    assert.isAbove(ent.purchasedAt.toNumber(), 0);

    const storeAccount = await program.account.store.fetch(store);
    assert.equal(storeAccount.totalSales.toNumber(), 1);
    assert.equal(storeAccount.totalLamports.toNumber(), PRICE.toNumber());
  });

  it("rejects a duplicate purchase", async () => {
    await expectFailure(
      program.methods
        .purchaseKart(KART_ID)
        .accounts({
          buyer: buyer.publicKey,
          store,
          kart,
          entitlement: entitlement(buyer.publicKey),
          treasury,
          systemProgram: SystemProgram.programId,
        })
        .signers([buyer])
        .rpc(),
      /already in use/i
    );
  });

  it("rejects inactive karts", async () => {
    await program.methods
      .setKart(KART_ID, PRICE, "Coastal Drift", "ipfs://solrally/coastal-drift", false)
      .accounts({
        authority: authority.publicKey,
        store,
        kart,
      })
      .signers([authority])
      .rpc();

    await expectFailure(
      program.methods
        .purchaseKart(KART_ID)
        .accounts({
          buyer: secondBuyer.publicKey,
          store,
          kart,
          entitlement: entitlement(secondBuyer.publicKey),
          treasury,
          systemProgram: SystemProgram.programId,
        })
        .signers([secondBuyer])
        .rpc(),
      /Kart is inactive|6003/i
    );

    await program.methods
      .setKart(KART_ID, PRICE, "Coastal Drift", "ipfs://solrally/coastal-drift", true)
      .accounts({
        authority: authority.publicKey,
        store,
        kart,
      })
      .signers([authority])
      .rpc();
  });

  it("withdraws treasury funds but keeps rent exemption", async () => {
    const rentMinimum = await provider.connection.getMinimumBalanceForRentExemption(0);
    const before = await provider.connection.getBalance(treasury);
    const amount = new BN(before - rentMinimum);

    await program.methods
      .withdraw(amount)
      .accounts({
        authority: authority.publicKey,
        store,
        treasury,
        systemProgram: SystemProgram.programId,
      })
      .signers([authority])
      .rpc();

    const after = await provider.connection.getBalance(treasury);
    assert.equal(after, rentMinimum);

    await expectFailure(
      program.methods
        .withdraw(new BN(1))
        .accounts({
          authority: authority.publicKey,
          store,
          treasury,
          systemProgram: SystemProgram.programId,
        })
        .signers([authority])
        .rpc(),
      /rent-exempt|InsufficientTreasury|6007/i
    );
  });
});
