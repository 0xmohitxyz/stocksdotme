/**
 * Create the durable nonce pool.
 *
 * Each account is ~80 bytes and costs about 0.00144 SOL in rent, which is
 * recoverable. Ten of them is a rounding error and gives the worker ten
 * concurrent deliveries — a nonce serialises everything built against it, so
 * the pool size IS the delivery concurrency limit.
 *
 * Idempotent: re-running tops the pool up to the target rather than creating a
 * second pool, so it is safe to run before every demo.
 *
 *   npm run nonce:create
 *   NONCE_POOL_SIZE=20 npm run nonce:create
 */
import {
  Keypair,
  LAMPORTS_PER_SOL,
  NONCE_ACCOUNT_LENGTH,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { db, applyPragmas } from "../lib/db.js";
import { connection, treasuryKeypair, explorerUrl } from "../lib/solana.js";
import { cluster, optionalEnv } from "../lib/env.js";
import { poolHealth, readNonceValue } from "../lib/nonce.js";

const TARGET = Number(optionalEnv("NONCE_POOL_SIZE", "10"));

async function main(): Promise<void> {
  await applyPragmas();

  const conn = connection();
  const treasury = treasuryKeypair();

  console.log(`nonce pool on ${cluster()}`);
  console.log(`  authority ${treasury.publicKey.toBase58()}`);

  const before = await poolHealth();
  console.log(`  have ${before.total}, want ${TARGET}`);
  if (before.total >= TARGET) {
    console.log(`\nNothing to do. ${before.free} free of ${before.total}.`);
    await report();
    return;
  }

  const rent = await conn.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
  const needed = TARGET - before.total;
  const cost = (rent * needed) / LAMPORTS_PER_SOL;

  const balance = await conn.getBalance(treasury.publicKey);
  console.log(`  rent ${rent / LAMPORTS_PER_SOL} SOL each, ${cost.toFixed(5)} SOL for ${needed}`);
  console.log(`  treasury holds ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);

  // Leave headroom for transaction fees and ATA rent; an empty treasury mid-run
  // leaves half a pool and a confusing error.
  if (balance < rent * needed + 0.05 * LAMPORTS_PER_SOL) {
    throw new Error(
      `Not enough SOL. Need about ${(cost + 0.05).toFixed(4)} including headroom for fees ` +
        `and account rent. Airdrop with \`solana airdrop 2 ${treasury.publicKey.toBase58()} ` +
        `--url ${cluster()}\`.`
    );
  }

  for (let i = 0; i < needed; i++) {
    const nonceKp = Keypair.generate();

    // Create and initialise in ONE transaction. Split across two, a crash
    // between them leaves a funded system account that is not a nonce account
    // and that nothing will ever pick up.
    const tx = new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: treasury.publicKey,
        newAccountPubkey: nonceKp.publicKey,
        lamports: rent,
        space: NONCE_ACCOUNT_LENGTH,
        programId: SystemProgram.programId,
      }),
      SystemProgram.nonceInitialize({
        noncePubkey: nonceKp.publicKey,
        authorizedPubkey: treasury.publicKey,
      })
    );

    const sig = await sendAndConfirmTransaction(conn, tx, [treasury, nonceKp], {
      commitment: "confirmed",
    });

    // Read it back through the same path the worker uses. A nonce account that
    // does not parse is worse than a missing one, because it would be leased.
    const value = await readNonceValue(nonceKp.publicKey).catch(() => null);

    await db.nonceAccount.create({
      data: {
        pubkey: nonceKp.publicKey.toBase58(),
        authority: treasury.publicKey.toBase58(),
        lastKnownValue: value,
        healthy: value !== null,
        ...(value === null ? { note: "did not parse as a nonce account after creation" } : {}),
      },
    });

    console.log(
      `  ${i + 1}/${needed} ${nonceKp.publicKey.toBase58()} ${value ? "ok" : "UNREADABLE"} ` +
        `${explorerUrl(sig)}`
    );
  }

  await report();
}

async function report(): Promise<void> {
  const h = await poolHealth();
  console.log(`\n${"═".repeat(52)}`);
  console.log(`pool: ${h.total} total, ${h.healthy} healthy, ${h.free} free, ${h.leased} leased`);
  if (h.stale > 0) console.log(`⚠ ${h.stale} stale lease(s) — a worker may have died mid-delivery`);
  console.log(
    `\nThe pool size is the delivery concurrency limit: one in-flight delivery\n` +
      `per nonce account, because a nonce serialises everything built against it.`
  );
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
