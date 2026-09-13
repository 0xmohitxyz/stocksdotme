/**
 * Durable nonces: the reason this system cannot pay twice.
 *
 * A normal Solana transaction uses a recent blockhash and expires after ~60-90
 * seconds. That expiry is what makes "the RPC does not know about my
 * transaction" ambiguous: it might be dropped, or it might land in two seconds.
 * If you retry and it was the latter, you have paid twice.
 *
 * A durable nonce replaces the blockhash with a value stored in an on-chain
 * account. Two properties follow, and together they close the hole:
 *
 *   1. THE TRANSACTION NEVER EXPIRES. So "not found" never means "definitely
 *      dead", and — crucially — rebroadcasting the identical bytes is always
 *      safe. The network deduplicates by signature.
 *
 *   2. THE NONCE ADVANCES EXACTLY ONCE PER VALUE, INCLUDING ON FAILURE. The
 *      runtime commits the `nonceAdvance` even when the rest of the transaction
 *      reverts, precisely to stop replay. So a given (nonceAccount, nonceValue)
 *      pair can be consumed by at most one transaction, ever.
 *
 * Property 2 plus `@@unique([nonceAccount, nonceValue])` on DeliveryAttempt
 * means the database physically cannot hold two different signed transactions
 * for the same nonce value. A retry is therefore always one of:
 *   - the same bytes rebroadcast (deduplicated on-chain), or
 *   - refused by the unique constraint.
 * There is no third case. That is the whole argument.
 *
 * The cost is that a nonce is a serialising resource: one in-flight delivery
 * per nonce account. Hence a pool, and hence FENCING — the operator's most
 * important button. To abandon a transaction you cannot see, you must first
 * advance its nonce yourself, which proves the original can never execute.
 */
import {
  Connection,
  Keypair,
  NonceAccount,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { db } from "./db.js";
import { connection, treasuryKeypair } from "./solana.js";

export class NoNonceAvailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoNonceAvailable";
  }
}

export interface LeasedNonce {
  pubkey: PublicKey;
  /** The nonce's CURRENT value, read on-chain just now. Use as the blockhash. */
  value: string;
}

/**
 * Take exclusive use of a nonce account for `orderId`.
 *
 * Re-entrant on purpose: an order that already holds a lease gets the same
 * account back. A crashed job that resumes must reuse its nonce, or it would
 * build against a different one and the unique constraint would no longer
 * relate the two attempts.
 *
 * The claim is a conditional update, not a transaction-level lock, for the same
 * reason as everywhere else in this codebase: losing the race must be cheap and
 * must not throw.
 */
export async function leaseNonce(orderId: string): Promise<LeasedNonce> {
  const held = await db.nonceAccount.findUnique({ where: { leasedOrderId: orderId } });
  if (held) return { pubkey: new PublicKey(held.pubkey), value: await readNonceValue(held.pubkey) };

  const free = await db.nonceAccount.findMany({
    where: { leasedOrderId: null, healthy: true },
    orderBy: { createdAt: "asc" },
    take: 10,
    select: { pubkey: true },
  });
  if (free.length === 0) {
    const total = await db.nonceAccount.count({ where: { healthy: true } });
    throw new NoNonceAvailable(
      total === 0
        ? `The nonce pool is empty. Run \`npm run nonce:create\` before delivering anything.`
        : `All ${total} nonce accounts are leased. Deliveries are serialised on this pool — ` +
          `either something is stuck (check for stale leases) or the pool is too small.`
    );
  }

  for (const candidate of free) {
    const claimed = await db.nonceAccount.updateMany({
      where: { pubkey: candidate.pubkey, leasedOrderId: null },
      data: { leasedOrderId: orderId, leasedAt: new Date() },
    });
    if (claimed.count === 1) {
      return { pubkey: new PublicKey(candidate.pubkey), value: await readNonceValue(candidate.pubkey) };
    }
    // Someone else took it between the read and the write. Try the next.
  }

  throw new NoNonceAvailable(
    `Lost the race for every free nonce account. This is benign under load; retry shortly.`
  );
}

/**
 * Release a lease.
 *
 * ONLY safe once the attempt is finished on-chain — confirmed, reverted, or
 * fenced. Releasing a nonce whose transaction might still land hands it to
 * another order, whose delivery would then be built against a value that is
 * about to change underneath it. That is a wasted transaction, not a double
 * payment (the unique constraint still holds), but it is an avoidable one.
 */
export async function releaseNonce(orderId: string): Promise<void> {
  await db.nonceAccount.updateMany({
    where: { leasedOrderId: orderId },
    data: { leasedOrderId: null, leasedAt: null },
  });
}

/** The nonce's current value, read from chain. Never trust the cached column. */
export async function readNonceValue(pubkey: string | PublicKey): Promise<string> {
  const key = typeof pubkey === "string" ? new PublicKey(pubkey) : pubkey;
  const info = await connection().getAccountInfo(key, "confirmed");
  if (!info) {
    await markUnhealthy(key.toBase58(), "account not found on chain");
    throw new Error(`Nonce account ${key.toBase58()} does not exist.`);
  }
  if (!info.owner.equals(SystemProgram.programId)) {
    await markUnhealthy(key.toBase58(), `owned by ${info.owner.toBase58()}, not the system program`);
    throw new Error(`${key.toBase58()} is not a nonce account.`);
  }
  const state = NonceAccount.fromAccountData(info.data);
  // `updateMany`, not `update`: this is also called during pool creation, just
  // before the row exists, and `update` treats a missing row as an error loud
  // enough to look like a failure. The cached value is advisory — a delivery
  // must never fail over it — so a zero-row update is exactly right.
  await db.nonceAccount.updateMany({
    where: { pubkey: key.toBase58() },
    data: { lastKnownValue: state.nonce },
  });
  return state.nonce;
}

export async function markUnhealthy(pubkey: string, note: string): Promise<void> {
  await db.nonceAccount.updateMany({
    where: { pubkey },
    data: { healthy: false, note: note.slice(0, 500) },
  });
}

/**
 * FENCE. Make it impossible for an in-flight transaction to ever execute.
 *
 * This is how `SWAP_IN_FLIGHT_STALE` is resolved, and it is the only honest
 * way out of it. Sending a nonce-advance-only transaction moves the nonce past
 * the value the stale transaction was signed against, so:
 *
 *   - if the stale transaction had already landed, THIS fails (the nonce it
 *     would advance from is gone) — and we learn it landed, which is the
 *     information we wanted;
 *   - if it had not landed, it now never can.
 *
 * Either way the ambiguity is gone. Never retry a delivery without fencing
 * first; that is the one sequence that can double-pay.
 *
 * @returns the new nonce value, or `alreadyAdvanced` when the fence found the
 *          nonce had moved on its own — meaning the original transaction DID
 *          execute and the caller must go and verify it, not retry.
 */
export async function fenceNonce(
  pubkey: string | PublicKey,
  expectedValue: string
): Promise<{ fenced: boolean; alreadyAdvanced: boolean; value: string; signature?: string }> {
  const key = typeof pubkey === "string" ? new PublicKey(pubkey) : pubkey;
  const current = await readNonceValue(key);

  if (current !== expectedValue) {
    // The nonce moved without us. The stale transaction executed — or someone
    // else fenced it. Do NOT retry; verify.
    return { fenced: false, alreadyAdvanced: true, value: current };
  }

  const conn: Connection = connection();
  const payer: Keypair = treasuryKeypair();
  const tx = new Transaction();
  tx.add(SystemProgram.nonceAdvance({ noncePubkey: key, authorizedPubkey: payer.publicKey }));
  // Advance the nonce using the nonce itself, so this transaction is also
  // durable and a slow confirmation cannot leave us guessing a second time.
  tx.recentBlockhash = current;
  tx.feePayer = payer.publicKey;

  const signature = await sendAndConfirmTransaction(conn, tx, [payer], {
    commitment: "confirmed",
    skipPreflight: false,
  });

  const value = await readNonceValue(key);
  return { fenced: true, alreadyAdvanced: false, value, signature };
}

/**
 * Leases held longer than `maxAgeMs` with no live attempt behind them.
 *
 * Reported, never auto-released. A stale lease usually means a worker died
 * mid-delivery, and the safe response is to fence that attempt — which the
 * delivery job does — not to hand the nonce to someone else.
 */
export async function staleLeases(maxAgeMs = 10 * 60 * 1000) {
  return db.nonceAccount.findMany({
    where: { leasedOrderId: { not: null }, leasedAt: { lt: new Date(Date.now() - maxAgeMs) } },
    select: { pubkey: true, leasedOrderId: true, leasedAt: true },
  });
}

export interface PoolHealth {
  total: number;
  healthy: number;
  free: number;
  leased: number;
  stale: number;
}

export async function poolHealth(): Promise<PoolHealth> {
  const [total, healthy, leased, stale] = await Promise.all([
    db.nonceAccount.count(),
    db.nonceAccount.count({ where: { healthy: true } }),
    db.nonceAccount.count({ where: { leasedOrderId: { not: null } } }),
    staleLeases().then((r) => r.length),
  ]);
  return { total, healthy, free: healthy - leased, leased, stale };
}
