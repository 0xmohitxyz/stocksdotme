/**
 * The automatic refund.
 *
 * WHY USDC ON SOLANA, AND NOT THE FIAT BACK. The buyer's rupees left as a UPI
 * push to a merchant. A push payment cannot be reversed programmatically by
 * anyone, including us — undoing it needs P2P.me support and a human on the
 * other side, which is a `MANUAL_REVIEW`, not an automatic path.
 *
 * What we DO have, by the time anything can fail, is the buyer's Solana address
 * and their dollars sitting in our treasury as native USDC. So the only
 * compensation we can actually perform, automatically and within seconds, is to
 * send them that USDC. Making it first-class rather than a support process is
 * the honest answer to "what happens if the swap fails after I have paid" —
 * and that question gets asked every time.
 *
 * It reuses the delivery machinery wholesale: durable nonce, simulate-then-
 * assert, signature written ahead, verification by ledger delta. Most
 * importantly it reuses `Delivery`, which is UNIQUE per order — so an order
 * physically cannot have both a delivery and a refund.
 */
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
} from "@solana/spl-token";
import bs58 from "bs58";
import { db } from "./db.js";
import { connection, treasuryKeypair, usdcMint, explorerUrl } from "./solana.js";
import { transition, backoffFor, MAX_ATTEMPTS } from "./transition.js";
import { tokenDeltaRaw, usdcAta } from "./token2022.js";
import { formatUsdc, USDC_DECIMALS } from "./money.js";
import { bookMovement } from "./guards.js";
import { fenceNonce, leaseNonce, releaseNonce } from "./nonce.js";

const PRIORITY_MICROLAMPORTS = 50_000;

export type RefundOutcome = "refunded" | "retry" | "review" | "noop";

/**
 * Send the buyer's USDC back.
 *
 * Same shape as `deliverOrder`, deliberately: claim, recover, build, assert,
 * write ahead, broadcast, verify. The differences are one instruction and the
 * classic SPL token program (USDC is not Token-2022).
 */
export async function refundOrder(orderId: string): Promise<RefundOutcome> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { delivery: true } });
  if (!order) return "noop";
  if (order.state !== "REFUND_PENDING") return "noop";

  // An order that already has a SWAP_AND_SEND delivery row must never also be
  // refunded. The unique constraint would stop it, but failing here says why.
  if (order.delivery && order.delivery.kind !== "REFUND_USDC") {
    await transition({
      orderId,
      from: "REFUND_PENDING",
      to: "MANUAL_REVIEW",
      kind: "refund.conflict",
      actor: "worker:refund",
      dedupeKey: "refund.conflict",
      failureCode: "OPERATOR",
      failureDetail:
        `Refund requested but this order already has a ${order.delivery.kind} delivery row. ` +
        `An order may have one payout or the other, never both. A human must decide.`,
    });
    return "review";
  }

  // RECOVER first — a signed refund is past the point of no return too.
  if (order.delivery) {
    const live = await db.deliveryAttempt.findFirst({
      where: { deliveryId: order.delivery.id, status: { in: ["SIGNED", "SUBMITTED"] } },
      orderBy: { attempt: "desc" },
    });
    if (live) return broadcastAndVerify(orderId, live.id);
  }

  const conn = connection();
  const treasury = treasuryKeypair();
  const mint = usdcMint();
  const buyer = new PublicKey(order.solanaAddress);
  const attemptNo = order.attempts;

  // Refund what actually arrived on Solana, not what was ordered. Circle's
  // attestation fee came out of the burn and we never held the difference;
  // claiming otherwise would make the treasury books wrong by ~1.3bps an order.
  const amountRaw = order.mintedRaw ?? order.usdcAmountRaw;

  try {
    const destination = usdcAta(mint, buyer);
    const source = usdcAta(mint, treasury.publicKey);
    const nonce = await leaseNonce(orderId);

    const instructions: TransactionInstruction[] = [
      SystemProgram.nonceAdvance({
        noncePubkey: nonce.pubkey,
        authorizedPubkey: treasury.publicKey,
      }),
      ComputeBudgetProgram.setComputeUnitLimit({ units: 80_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }),
      // USDC is CLASSIC SPL, so this ATA derives under a different program than
      // the stock one. Mixing them up is the same class of bug as Token-2022.
      createAssociatedTokenAccountIdempotentInstruction(
        treasury.publicKey,
        destination,
        buyer,
        mint,
        TOKEN_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      ),
      createTransferCheckedInstruction(
        source,
        mint,
        destination,
        treasury.publicKey,
        amountRaw,
        USDC_DECIMALS,
        [],
        TOKEN_PROGRAM_ID
      ),
    ];

    const message = new TransactionMessage({
      payerKey: treasury.publicKey,
      recentBlockhash: nonce.value,
      instructions,
    }).compileToV0Message();

    const tx = new VersionedTransaction(message);

    const sim = await conn.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: false,
      commitment: "confirmed",
    });
    if (sim.value.err) {
      await releaseNonce(orderId);
      return deferOrReview(
        orderId,
        attemptNo,
        `Refund simulation failed: ${JSON.stringify(sim.value.err)}. ` +
          `Logs: ${(sim.value.logs ?? []).slice(-6).join(" | ")}`
      );
    }

    // ── Write-ahead ──────────────────────────────────────────────────
    tx.sign([treasury]);
    const sigBytes = tx.signatures[0];
    if (!sigBytes) throw new Error("refund transaction is not signed");
    const signature = bs58.encode(sigBytes);

    const delivery = await db.delivery.upsert({
      where: { orderId },
      create: {
        orderId,
        kind: "REFUND_USDC",
        minOutRaw: amountRaw,
        destAta: destination.toBase58(),
        destMint: mint.toBase58(),
      },
      update: {},
    });

    let attemptId: string;
    try {
      const row = await db.deliveryAttempt.create({
        data: {
          deliveryId: delivery.id,
          attempt: attemptNo,
          nonceAccount: nonce.pubkey.toBase58(),
          nonceValue: nonce.value,
          signature,
          txBase64: Buffer.from(tx.serialize()).toString("base64"),
          minOutRaw: amountRaw,
          status: "SIGNED",
        },
      });
      attemptId = row.id;
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        const existing = await db.deliveryAttempt.findUnique({ where: { signature } });
        if (existing) return broadcastAndVerify(orderId, existing.id);
        return "noop";
      }
      throw e;
    }

    return broadcastAndVerify(orderId, attemptId);
  } catch (e) {
    await releaseNonce(orderId);
    return deferOrReview(orderId, attemptNo, (e as Error).message ?? String(e));
  }
}

async function broadcastAndVerify(orderId: string, attemptId: string): Promise<RefundOutcome> {
  const attempt = await db.deliveryAttempt.findUnique({ where: { id: attemptId } });
  if (!attempt) return "noop";
  if (attempt.status === "CONFIRMED") return "refunded";

  const conn = connection();
  const raw = Buffer.from(attempt.txBase64, "base64");
  await db.deliveryAttempt.update({ where: { id: attemptId }, data: { status: "SUBMITTED" } });

  for (let i = 0; i < 40; i++) {
    try {
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    } catch {
      /* identical bytes; the status check decides */
    }
    const s = (await conn.getSignatureStatuses([attempt.signature])).value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) break;
    await new Promise((r) => setTimeout(r, 1_500));
  }

  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return "noop";

  const tx = await conn.getTransaction(attempt.signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });

  if (!tx) {
    // Same rule as delivery: unknown is not failed. Fence before retrying.
    const fence = await fenceNonce(attempt.nonceAccount, attempt.nonceValue);
    if (fence.alreadyAdvanced) return broadcastAndVerify(orderId, attemptId);
    await db.deliveryAttempt.update({ where: { id: attemptId }, data: { status: "FENCED" } });
    await releaseNonce(orderId);
    return deferOrReview(orderId, order.attempts, `Refund ${attempt.signature} went stale; fenced.`);
  }

  if (tx.meta?.err) {
    await db.deliveryAttempt.update({
      where: { id: attemptId },
      data: { status: "ERRORED", onChainError: JSON.stringify(tx.meta.err).slice(0, 500) },
    });
    await releaseNonce(orderId);
    return deferOrReview(orderId, order.attempts, `Refund reverted: ${JSON.stringify(tx.meta.err)}`);
  }

  const delta = tokenDeltaRaw(tx.meta ?? {}, order.solanaAddress, usdcMint().toBase58());
  if (delta <= 0n) {
    await db.deliveryAttempt.update({
      where: { id: attemptId },
      data: { status: "CONFIRMED", observedOutRaw: 0n, confirmedAt: new Date() },
    });
    await transition({
      orderId,
      from: "REFUND_PENDING",
      to: "MANUAL_REVIEW",
      kind: "refund.delivered-nothing",
      actor: "worker:refund",
      dedupeKey: `refund.nothing:${attempt.signature}`,
      failureCode: "DELIVERED_NOTHING",
      failureDetail:
        `Refund ${attempt.signature} succeeded but ${order.solanaAddress} received no USDC. ` +
        `NOT retrying — a retry here risks refunding twice.`,
    });
    return "review";
  }

  await db.deliveryAttempt.update({
    where: { id: attemptId },
    data: { status: "CONFIRMED", observedOutRaw: delta, confirmedAt: new Date() },
  });
  await bookMovement({
    chain: "solana",
    asset: "USDC",
    direction: "OUT",
    amountRaw: delta,
    kind: "REFUND",
    orderId,
    externalRef: attempt.signature,
  });
  await releaseNonce(orderId);

  await transition({
    orderId,
    from: "REFUND_PENDING",
    to: "REFUNDED_USDC",
    kind: "refund.sent",
    actor: "worker:refund",
    dedupeKey: `refund.sent:${attempt.signature}`,
    set: { refundedRaw: delta },
    publicMessage:
      `We could not buy the stock, so we sent $${formatUsdc(delta)} of USDC to your wallet.`,
    data: { signature: attempt.signature, delta, url: explorerUrl(attempt.signature) },
  });
  return "refunded";
}

/** Back off, or ask for a human once the attempts are spent. */
async function deferOrReview(
  orderId: string,
  attempt: number,
  detail: string
): Promise<RefundOutcome> {
  if (attempt + 1 >= MAX_ATTEMPTS) {
    await transition({
      orderId,
      from: "REFUND_PENDING",
      to: "MANUAL_REVIEW",
      kind: "refund.exhausted",
      actor: "worker:refund",
      dedupeKey: "refund.exhausted",
      failureCode: "OPERATOR",
      failureDetail: detail,
    });
    return "review";
  }
  await db.order.update({
    where: { id: orderId },
    data: { attempts: attempt + 1, nextAttemptAt: new Date(Date.now() + backoffFor(attempt)) },
  });
  return "retry";
}
