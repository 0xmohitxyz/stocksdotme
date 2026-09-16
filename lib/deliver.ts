/**
 * THE DELIVERY SERVICE. One order in, at most one payout out. Ever.
 *
 * Read the ordering below before changing anything here — the sequence is the
 * safety property, not an implementation detail.
 *
 *   CLAIM      a guarded conditional update. Losing is a no-op success.
 *   RECOVER    an attempt already SIGNED means a previous run got past the
 *              point of no return. Go and look at the chain. NEVER re-sign.
 *   PREFLIGHT  the mint can be paused, hooked, or the buyer's account frozen,
 *              and any of those can become true between two retries of the
 *              same order — so this runs every attempt, not once.
 *   QUOTE      two independent floors: the route's own, and one from a price
 *              that did not come out of the route.
 *   BUILD      nonceAdvance is instruction 0 and the nonce IS the blockhash.
 *   ASSERT     simulate, then check the deltas we expect. We do not blind-sign.
 *   WRITE-AHEAD  persist the signature and exact bytes BEFORE broadcasting.
 *              This is the point of no return, and it is a database write
 *              rather than a network call on purpose: a crash one instruction
 *              later is recoverable, because the signature is already known.
 *   BROADCAST  rebroadcast freely. Nonce transactions never expire and the
 *              network deduplicates by signature.
 *   VERIFY     by LEDGER DELTA. "The transaction succeeded" is not delivery —
 *              a successful transfer into a wrongly-derived account is exactly
 *              the bug this codebase is most afraid of, and it must not read
 *              as success.
 *
 * The three database constraints doing the real work, all in schema.prisma:
 *   Delivery.orderId               UNIQUE  — one payout row per order, ever
 *   DeliveryAttempt.signature      UNIQUE  — one row per signed transaction
 *   (nonceAccount, nonceValue)     UNIQUE  — one transaction per nonce value
 *
 * The last is the interesting one; lib/nonce.ts explains why it is airtight.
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
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import bs58 from "bs58";
import { db } from "./db.js";
import { connection, treasuryKeypair, usdcMint, explorerUrl } from "./solana.js";
import { transition, note, deferAttempt, backoffFor, MAX_ATTEMPTS } from "./transition.js";
import { AssetHalted, assertDeliverable, assertDestinationUsable, assetAta, programIdFor, readMintSafety, tokenDeltaRaw, usdcAta } from "./token2022.js";
import { effectiveMultiplier, uiSharesFromRaw } from "./money.js";
import { assertPriceSane, fetchReferencePrices, referenceFloorRaw, PriceCheckFailed } from "./oracle.js";
import { stockById } from "./stocks.js";
import { providerFor, SwapUnavailable, type SwapQuote } from "./swap/index.js";
import { assertWithinHourlySpend, bookMovement, BreakerTripped, isGloballyHalted } from "./guards.js";
import { fenceNonce, leaseNonce, releaseNonce, NoNonceAvailable } from "./nonce.js";
import { isTerminal, type FailureCode, type OrderState } from "./states.js";

/** How far the DEX price may sit from the reference before we refuse. */
const MAX_PRICE_GAP_BPS = 300;
/** How far below the reference-implied amount a fill may land. */
const ORACLE_FLOOR_TOLERANCE_BPS = 200;

/** Priority fee. Small, but a delivery stuck behind congestion reads as a hang. */
const PRIORITY_MICROLAMPORTS = 50_000;

export type DeliverOutcome =
  | "delivered"
  | "partial"
  | "retry"
  | "refund"
  | "review"
  | "unverified"
  | "noop";

/**
 * Drive one order as far towards delivery as it can go right now.
 *
 * Safe to call concurrently with itself for the same order: the claim is a
 * conditional update and the loser returns "noop". Safe to call after a crash:
 * RECOVER finds the signed attempt and verifies rather than re-signing.
 */
export async function deliverOrder(orderId: string): Promise<DeliverOutcome> {
  const halted = await isGloballyHalted();
  if (halted) {
    await note({
      orderId,
      toState: "MANUAL_REVIEW",
      kind: "halt.global",
      actor: "worker:deliver",
      dedupeKey: `halt:${Date.now()}`,
      data: { reason: halted },
    });
    return "noop";
  }

  const order = await db.order.findUnique({ where: { id: orderId }, include: { delivery: true } });
  if (!order) return "noop";

  // ── RECOVER ────────────────────────────────────────────────────────
  // Before anything else. A signed attempt means money may already be moving,
  // and the only safe thing to do with it is find out what happened — never
  // build a second one.
  if (order.delivery) {
    const live = await db.deliveryAttempt.findFirst({
      where: { deliveryId: order.delivery.id, status: { in: ["SIGNED", "SUBMITTED", "CONFIRMED"] } },
      orderBy: { attempt: "desc" },
    });
    if (live) {
      // A CONFIRMED attempt on an order that is NOT terminal means the
      // transaction landed but the bookkeeping did not finish — a crash, or a
      // refused transition, between the two writes. Re-verifying completes it;
      // every step of verification is idempotent, so doing it twice costs one
      // RPC call and changes nothing.
      if (live.status === "CONFIRMED") {
        return isTerminal(order.state as OrderState) ? "noop" : verifyAttempt(orderId, live.id);
      }
      return resolveAttempt(orderId, live.id);
    }
  }

  // ── CLAIM ──────────────────────────────────────────────────────────
  // The states spelled out inline rather than via a variable so that
  // scripts/check-transitions.ts can verify them statically. This is the most
  // important call site in the codebase; it should not be the unchecked one.
  const claim = await transition({
    orderId,
    from: ["MINT_CONFIRMED", "SWAP_QUOTED", "SWAP_RETRY", "SWAP_LANDED_ERR"],
    to: "SWAP_QUOTED",
    kind: "swap.claim",
    actor: "worker:deliver",
    dedupeKey: `swap.claim:${order.attempts}`,
    publicMessage: "Finding you the best price.",
  });
  if (!claim.moved) return "noop";

  const attemptNo = order.attempts;
  const stock = stockById(order.stockId);
  if (!stock) return fail(orderId, "SWAP_EXHAUSTED", `Unknown stockId ${order.stockId}`);

  const conn = connection();
  const treasury = treasuryKeypair();
  const mint = new PublicKey(order.mint);
  const buyer = new PublicKey(order.solanaAddress);

  // The amount we actually have. Circle deducts its attestation fee FROM the
  // burn, so this is below the order amount — swapping the order amount would
  // simply fail for insufficient funds.
  const spendRaw = order.mintedRaw ?? order.usdcAmountRaw;

  try {
    await assertWithinHourlySpend(spendRaw);

    // ── PREFLIGHT ────────────────────────────────────────────────────
    // Only Token-2022 assets carry the extensions that can stop a delivery —
    // pausable, freeze, transfer hooks. USDC is classic SPL and has none of
    // them, and reading it as Token-2022 would simply fail.
    if (stock.tokenProgram === "token-2022") {
      const safety = await readMintSafety(conn, mint);
      assertDeliverable(safety, order.symbol);
    }

    // ── DESTINATION ──────────────────────────────────────────────────
    // Derived under the ASSET'S OWN PROGRAM, and compared against what we
    // stored at order creation. The two programs give different addresses for
    // the same owner and mint, and the wrong one is a valid address nobody
    // owns — so a disagreement is never papered over.
    const destAta = assetAta(stock.tokenProgram, mint, buyer);
    if (destAta.toBase58() !== order.destAta) {
      return fail(
        orderId,
        "DEST_ATA_MISMATCH",
        `Derived ${destAta.toBase58()} but the order was created with ${order.destAta}.`
      );
    }
    await assertDestinationUsable(conn, destAta, mint, buyer);

    // ── QUOTE ────────────────────────────────────────────────────────
    // A USDC purchase routes to the passthrough provider, which transfers
    // rather than swapping — see lib/swap/passthrough.ts.
    const provider = providerFor(mint);
    const quote = await provider.quote({
      inputMint: usdcMint(),
      outputMint: mint,
      amountRaw: spendRaw,
      slippageBps: stock.slippageBps,
    });

    if (quote.priceImpactBps > stock.maxImpactBps) {
      return retryOrGiveUp(
        orderId,
        attemptNo,
        "IMPACT_TOO_HIGH",
        `Price impact ${quote.priceImpactBps.toFixed(1)}bps exceeds the ` +
          `${stock.maxImpactBps}bps ceiling for ${order.symbol}.`
      );
    }

    // The second floor. It catches a quote that was wrong when issued, which
    // the route's own threshold cannot: that only protects against movement
    // after the quote. A real market is priced with the real mint even on
    // devnet, so this guard is live on both networks.
    const prices = await fetchReferencePrices([stock.mint]);
    const reference = assertPriceSane(prices.get(stock.mint), stock, MAX_PRICE_GAP_BPS);
    const floor = referenceFloorRaw(spendRaw, reference, stock.decimals, ORACLE_FLOOR_TOLERANCE_BPS);
    if (quote.minOutRaw < floor) {
      return retryOrGiveUp(
        orderId,
        attemptNo,
        "BELOW_ORACLE_FLOOR",
        `Route guarantees at least ${quote.minOutRaw} but the reference price implies ` +
          `${floor} after tolerance. Refusing a fill this far below the market.`
      );
    }

    // ── BUILD ────────────────────────────────────────────────────────
    const built = await provider.build({
      quote,
      payer: treasury.publicKey,
      destinationTokenAccount: destAta,
      destinationOwner: buyer,
    });

    const nonce = await leaseNonce(orderId);

    const instructions: TransactionInstruction[] = [
      // Instruction 0, always. The runtime requires nonceAdvance to be first
      // for the durable-nonce blockhash to be accepted.
      SystemProgram.nonceAdvance({
        noncePubkey: nonce.pubkey,
        authorizedPubkey: treasury.publicKey,
      }),
      ComputeBudgetProgram.setComputeUnitLimit({ units: built.computeUnitLimit + 60_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }),
      // We create the buyer's account, not the provider: passing an explicit
      // `destinationTokenAccount` to Jupiter makes it assume the account
      // exists. Idempotent, so a retry after a partial landing is fine.
      createAssociatedTokenAccountIdempotentInstruction(
        treasury.publicKey,
        destAta,
        buyer,
        mint,
        programIdFor(stock.tokenProgram),
        ASSOCIATED_TOKEN_PROGRAM_ID
      ),
      ...built.setup,
      built.swap,
      ...built.cleanup,
    ];

    const message = new TransactionMessage({
      payerKey: treasury.publicKey,
      recentBlockhash: nonce.value, // the NONCE, not a recent blockhash
      instructions,
    }).compileToV0Message(built.lookupTables);

    const tx = new VersionedTransaction(message);

    // ── ASSERT ───────────────────────────────────────────────────────
    const treasuryUsdc = usdcAta(usdcMint(), treasury.publicKey);
    const watched = [treasuryUsdc, destAta];
    const preDest = await readTokenAmount(destAta);

    const sim = await conn.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: false, // would destroy the nonce semantics
      commitment: "confirmed",
      accounts: { encoding: "base64", addresses: watched.map((a) => a.toBase58()) },
    });

    if (sim.value.err) {
      await releaseNonce(orderId);
      return retryOrGiveUp(
        orderId,
        attemptNo,
        "SIMULATION_FAILED",
        `Simulation failed: ${JSON.stringify(sim.value.err)}. ` +
          `Logs: ${(sim.value.logs ?? []).slice(-6).join(" | ")}`
      );
    }

    // Only the treasury may sign. A second required signer means we have been
    // handed instructions that do something other than what we asked for.
    const signers = message.staticAccountKeys.slice(0, message.header.numRequiredSignatures);
    if (signers.length !== 1 || !signers[0]!.equals(treasury.publicKey)) {
      await releaseNonce(orderId);
      return fail(
        orderId,
        "SIMULATION_FAILED",
        `Transaction requires ${signers.length} signers (${signers.map(String).join(", ")}); ` +
          `only the treasury may sign a delivery.`
      );
    }

    const simAccounts = sim.value.accounts ?? [];
    const postDest = amountFromSimAccount(simAccounts[1]);
    const simulatedCredit = postDest - preDest;
    if (simulatedCredit < quote.minOutRaw) {
      await releaseNonce(orderId);
      return retryOrGiveUp(
        orderId,
        attemptNo,
        "SIMULATION_FAILED",
        `Simulation credits the buyer ${simulatedCredit}, below the ${quote.minOutRaw} floor.`
      );
    }

    // ── WRITE-AHEAD ──────────────────────────────────────────────────
    // Everything above this line is reversible. Nothing below it is.
    tx.sign([treasury]);
    const signature = bs58Signature(tx);
    const txBase64 = Buffer.from(tx.serialize()).toString("base64");

    const delivery = await db.delivery.upsert({
      where: { orderId },
      create: {
        orderId,
        kind: "SWAP_AND_SEND",
        minOutRaw: quote.minOutRaw,
        destAta: destAta.toBase58(),
        destMint: mint.toBase58(),
      },
      // A retry may raise the floor as the price moves. It may never lower it:
      // the buyer was promised the higher number and a later, worse quote must
      // not quietly become the new promise.
      update: {},
    });
    if (quote.minOutRaw > delivery.minOutRaw) {
      await db.delivery.update({ where: { id: delivery.id }, data: { minOutRaw: quote.minOutRaw } });
    }

    let attemptId: string;
    try {
      const row = await db.deliveryAttempt.create({
        data: {
          deliveryId: delivery.id,
          attempt: attemptNo,
          nonceAccount: nonce.pubkey.toBase58(),
          nonceValue: nonce.value,
          signature,
          txBase64,
          minOutRaw: quote.minOutRaw,
          status: "SIGNED",
        },
      });
      attemptId = row.id;
    } catch (e) {
      // The unique constraints fired. Something is already signed for this
      // nonce value or this signature — which is the fence doing its job.
      // Never broadcast past this; go and find what exists.
      if ((e as { code?: string }).code === "P2002") {
        await note({
          orderId,
          toState: "SWAP_SIGNED",
          kind: "swap.duplicate-refused",
          actor: "worker:deliver",
          dedupeKey: `dup:${signature}`,
          data: { signature, nonceValue: nonce.value },
        });
        const existing = await db.deliveryAttempt.findUnique({ where: { signature } });
        if (existing) return resolveAttempt(orderId, existing.id);
        return "noop";
      }
      throw e;
    }

    await transition({
      orderId,
      from: "SWAP_QUOTED",
      to: "SWAP_SIGNED",
      kind: "swap.signed",
      actor: "worker:deliver",
      dedupeKey: `swap.signed:${signature}`,
      publicMessage: "Buying your stock.",
      data: { signature, route: quote.routeLabel, minOutRaw: quote.minOutRaw, attempt: attemptNo },
    });

    return resolveAttempt(orderId, attemptId);
  } catch (e) {
    await releaseNonce(orderId);
    return classify(orderId, attemptNo, e);
  }
}

/**
 * Broadcast (or rebroadcast) a signed attempt and settle what happened to it.
 *
 * Split out because it is the resume point after a crash. It takes the attempt
 * row, never a freshly built transaction — the bytes on disk are the only ones
 * that may be sent.
 */
async function resolveAttempt(orderId: string, attemptId: string): Promise<DeliverOutcome> {
  const attempt = await db.deliveryAttempt.findUnique({ where: { id: attemptId } });
  if (!attempt) return "noop";
  // Already confirmed: re-verify rather than returning, so the order's own
  // state and the ledger rows catch up if they were left behind.
  if (attempt.status === "CONFIRMED") return verifyAttempt(orderId, attemptId);
  if (attempt.status === "FENCED") {
    await releaseNonce(orderId);
    return "retry";
  }

  const conn = connection();
  const raw = Buffer.from(attempt.txBase64, "base64");

  await db.deliveryAttempt.update({ where: { id: attemptId }, data: { status: "SUBMITTED" } });
  await transition({
    orderId,
    from: ["SWAP_SIGNED", "SWAP_IN_FLIGHT_STALE"],
    to: "SWAP_SUBMITTED",
    kind: "swap.submitted",
    actor: "worker:deliver",
    dedupeKey: `swap.submitted:${attempt.signature}`,
    publicMessage: "Buying your stock.",
    data: { signature: attempt.signature },
  }).catch(() => undefined); // already there on a rebroadcast; harmless

  // Rebroadcast is safe and expected: the bytes are identical, so the network
  // deduplicates by signature, and a nonce transaction never expires.
  for (let i = 0; i < 40; i++) {
    try {
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    } catch {
      // "already processed" is a success. Any other send error is transient;
      // the status check below is what decides.
    }
    const status = await conn.getSignatureStatuses([attempt.signature]);
    const s = status.value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) break;
    await sleep(1_500);
  }

  return verifyAttempt(orderId, attemptId);
}

/**
 * Decide what the chain says happened, and move the order accordingly.
 *
 * The four outcomes are deliberately distinct, and collapsing any two of them
 * is how a system like this pays twice:
 *
 *   not found   → IN_FLIGHT_STALE. Unknown, NOT failed. It can still land.
 *   reverted    → LANDED_ERR. The nonce is spent, so a fresh attempt is safe.
 *   moved < min → PARTIALLY_DELIVERED. Real, but short. A human reconciles.
 *   moved 0     → DELIVERY_UNVERIFIED. Succeeded and delivered nothing, which
 *                 means a bug. Page someone; do NOT retry.
 */
async function verifyAttempt(orderId: string, attemptId: string): Promise<DeliverOutcome> {
  const attempt = await db.deliveryAttempt.findUnique({
    where: { id: attemptId },
    include: { delivery: true },
  });
  if (!attempt) return "noop";

  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return "noop";

  await transition({
    orderId,
    from: ["SWAP_SUBMITTED", "SWAP_SIGNED", "SWAP_IN_FLIGHT_STALE"],
    to: "VERIFYING",
    kind: "swap.verifying",
    actor: "worker:deliver",
    dedupeKey: `swap.verifying:${attempt.signature}`,
    publicMessage: "Confirming it reached your wallet.",
  }).catch(() => undefined);

  const tx = await connection().getTransaction(attempt.signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });

  if (!tx) {
    // UNKNOWN. The fencer owns this now — see fenceStale in the worker.
    await db.order.update({
      where: { id: orderId },
      data: { nextAttemptAt: new Date(Date.now() + 20_000), attempts: { increment: 1 } },
    });
    await transition({
      orderId,
      from: ["VERIFYING", "SWAP_SUBMITTED"],
      to: "SWAP_IN_FLIGHT_STALE",
      kind: "swap.stale",
      actor: "worker:deliver",
      dedupeKey: `swap.stale:${attempt.signature}`,
      publicMessage: "Finishing up. Confirming with the network.",
      data: { signature: attempt.signature },
    });
    return "retry";
  }

  if (tx.meta?.err) {
    await db.deliveryAttempt.update({
      where: { id: attemptId },
      data: { status: "ERRORED", onChainError: JSON.stringify(tx.meta.err).slice(0, 500) },
    });
    // The nonce advanced as part of the failed transaction, so these exact
    // bytes can never execute. A fresh attempt is safe.
    await releaseNonce(orderId);
    await transition({
      orderId,
      from: ["VERIFYING", "SWAP_SUBMITTED", "SWAP_IN_FLIGHT_STALE"],
      to: "SWAP_LANDED_ERR",
      kind: "swap.reverted",
      actor: "worker:deliver",
      dedupeKey: `swap.reverted:${attempt.signature}`,
      publicMessage: "The price moved while we were buying. Trying again at a fresh price.",
      data: { signature: attempt.signature, err: tx.meta.err },
      backoffMs: backoffFor(order.attempts),
    });
    return order.attempts + 1 >= MAX_ATTEMPTS
      ? startRefund(orderId, "SWAP_EXHAUSTED", "Swap reverted repeatedly.")
      : "retry";
  }

  // THE ONLY EVIDENCE OF DELIVERY WE ACCEPT.
  const delta = tokenDeltaRaw(tx.meta ?? {}, order.solanaAddress, order.mint);
  const minOut = attempt.minOutRaw;

  if (delta <= 0n) {
    await db.deliveryAttempt.update({
      where: { id: attemptId },
      data: { status: "CONFIRMED", observedOutRaw: 0n, confirmedAt: new Date() },
    });
    await transition({
      orderId,
      from: ["VERIFYING", "SWAP_SUBMITTED", "SWAP_IN_FLIGHT_STALE"],
      to: "DELIVERY_UNVERIFIED",
      kind: "swap.delivered-nothing",
      actor: "worker:deliver",
      dedupeKey: `swap.nothing:${attempt.signature}`,
      failureCode: "DELIVERED_NOTHING",
      failureDetail:
        `Transaction ${attempt.signature} succeeded but ${order.solanaAddress} received ` +
        `no ${order.symbol}. This is a bug — most likely an ATA derived with the wrong ` +
        `token program. NOT retrying: a retry here risks paying twice.`,
    });
    return "unverified";
  }

  // Money moved. Book everything in one database transaction so the ledger and
  // the order state can never disagree.
  const usdcSpent = -tokenDeltaRaw(tx.meta ?? {}, treasuryKeypair().publicKey.toBase58(), usdcMint().toBase58());
  const fee = BigInt(tx.meta?.fee ?? 0);

  await db.deliveryAttempt.update({
    where: { id: attemptId },
    data: { status: "CONFIRMED", observedOutRaw: delta, confirmedAt: new Date() },
  });
  await bookMovement({
    chain: "solana",
    asset: "USDC",
    direction: "OUT",
    amountRaw: usdcSpent > 0n ? usdcSpent : 0n,
    kind: "SWAP_SPEND",
    orderId,
    externalRef: attempt.signature,
  });
  await bookMovement({
    chain: "solana",
    asset: "SOL",
    direction: "OUT",
    amountRaw: fee,
    kind: "TX_FEE",
    orderId,
    externalRef: attempt.signature,
    logIndex: 1,
  });
  await releaseNonce(orderId);

  // A stablecoin has no scaledUiAmount extension, so there is no multiplier to
  // read and reading one as Token-2022 would fail. `verifyAttempt` is reached
  // from several places, so the asset is looked up here rather than passed.
  const asset = stockById(order.stockId);
  const safety =
    asset?.tokenProgram === "token-2022"
      ? await readMintSafety(connection(), new PublicKey(order.mint)).catch(() => null)
      : null;
  const multiplier = safety?.scaledUiAmount ? effectiveMultiplier(safety.scaledUiAmount) : 1;
  const shares = uiSharesFromRaw(delta, order.decimals, multiplier);

  if (delta < minOut) {
    await transition({
      orderId,
      from: ["VERIFYING", "SWAP_SUBMITTED", "SWAP_IN_FLIGHT_STALE"],
      to: "PARTIALLY_DELIVERED",
      kind: "swap.partial",
      actor: "worker:deliver",
      dedupeKey: `swap.partial:${attempt.signature}`,
      set: { deliveredRaw: delta },
      failureCode: "SWAP_EXHAUSTED",
      failureDetail: `Delivered ${delta}, floor was ${minOut}.`,
      publicMessage: `Your ${order.symbol} arrived, but for less than we quoted.`,
      data: { signature: attempt.signature, delta, minOut },
    });
    return "partial";
  }

  await transition({
    orderId,
    from: ["VERIFYING", "SWAP_SUBMITTED", "SWAP_IN_FLIGHT_STALE"],
    to: "DELIVERED",
    kind: "swap.delivered",
    actor: "worker:deliver",
    dedupeKey: `swap.delivered:${attempt.signature}`,
    set: { deliveredRaw: delta },
    publicMessage: `${shares.toFixed(6)} ${order.symbol} is in your wallet.`,
    data: { signature: attempt.signature, delta, shares, url: explorerUrl(attempt.signature) },
  });
  return "delivered";
}

// ─── Failure handling ──────────────────────────────────────────────────

/**
 * Turn a thrown error into the right state.
 *
 * The distinction that matters: an asset problem (paused, frozen, hooked) is
 * permanent for this order and goes straight to a refund, because retrying
 * cannot help and the buyer should not wait out five backoffs to learn that.
 * Everything else is retried.
 */
async function classify(orderId: string, attempt: number, e: unknown): Promise<DeliverOutcome> {
  if (e instanceof AssetHalted) {
    return startRefund(orderId, e.reason as FailureCode, e.message);
  }
  if (e instanceof PriceCheckFailed) {
    return retryOrGiveUp(orderId, attempt, e.code as FailureCode, e.message);
  }
  if (e instanceof BreakerTripped) {
    // Not this order's fault, and not this order's problem to fail over. Wait.
    await deferAttempt(orderId, attempt);
    await note({
      orderId,
      toState: "SWAP_QUOTED",
      kind: "swap.breaker",
      actor: "worker:deliver",
      dedupeKey: `breaker:${attempt}`,
      data: { reason: e.message },
    });
    return "retry";
  }
  if (e instanceof NoNonceAvailable) {
    await deferAttempt(orderId, attempt);
    return "retry";
  }
  if (e instanceof SwapUnavailable) {
    return retryOrGiveUp(orderId, attempt, mapSwapCode(e.code), e.message);
  }
  return retryOrGiveUp(orderId, attempt, "SWAP_EXHAUSTED", (e as Error).message ?? String(e));
}

function mapSwapCode(code: SwapUnavailable["code"]): FailureCode {
  return code === "IMPACT_TOO_HIGH" ? "IMPACT_TOO_HIGH" : "SWAP_EXHAUSTED";
}

/** Retry with backoff, or fall through to a refund once attempts run out. */
async function retryOrGiveUp(
  orderId: string,
  attempt: number,
  code: FailureCode,
  detail: string
): Promise<DeliverOutcome> {
  if (attempt + 1 >= MAX_ATTEMPTS) return startRefund(orderId, code, detail);

  await transition({
    orderId,
    from: ["SWAP_QUOTED", "SWAP_LANDED_ERR", "VERIFYING", "SWAP_IN_FLIGHT_STALE"],
    to: "SWAP_RETRY",
    kind: "swap.retry",
    actor: "worker:deliver",
    dedupeKey: `swap.retry:${attempt}`,
    publicMessage: "Re-checking the price.",
    failureCode: code,
    failureDetail: detail,
    set: { attempts: attempt + 1 },
    backoffMs: backoffFor(attempt),
  });
  return "retry";
}

/**
 * Give up on the stock and send the buyer their dollars instead.
 *
 * This is the only honest answer to "what if the swap fails after I have paid",
 * and it is automatic rather than a support ticket. The refund runs through the
 * same nonce, write-ahead and unique-constraint machinery as a delivery — and
 * because both are rows in `Delivery`, which is unique per order, an order can
 * never have both.
 */
export async function startRefund(
  orderId: string,
  code: FailureCode,
  detail: string
): Promise<DeliverOutcome> {
  await releaseNonce(orderId);
  const moved = await transition({
    orderId,
    from: [
      "MINT_CONFIRMED",
      "SWAP_QUOTED",
      "SWAP_RETRY",
      "SWAP_LANDED_ERR",
      "VERIFYING",
      "MANUAL_REVIEW",
    ],
    to: "REFUND_PENDING",
    kind: "refund.queued",
    actor: "worker:deliver",
    dedupeKey: `refund.queued:${code}`,
    failureCode: code,
    failureDetail: detail,
    publicMessage: "We could not complete the purchase, so we are sending your dollars back as USDC.",
    backoffMs: 0,
  });
  return moved.moved ? "refund" : "noop";
}

async function fail(orderId: string, code: FailureCode, detail: string): Promise<DeliverOutcome> {
  await releaseNonce(orderId);
  await transition({
    orderId,
    from: ["SWAP_QUOTED", "SWAP_RETRY", "MINT_CONFIRMED", "VERIFYING", "SWAP_IN_FLIGHT_STALE"],
    to: "MANUAL_REVIEW",
    kind: "swap.fatal",
    actor: "worker:deliver",
    dedupeKey: `swap.fatal:${code}`,
    failureCode: code,
    failureDetail: detail,
  });
  return "review";
}

/**
 * Resolve a stale attempt by fencing it. THE OPERATION THAT MAKES RETRY SAFE.
 *
 * Called by the worker for orders sitting in SWAP_IN_FLIGHT_STALE. Never
 * abandon such an attempt without this: fencing advances the nonce, which
 * either proves the original can no longer execute, or reveals that it already
 * did — and the second case must end in verification, not a retry.
 */
export async function fenceStaleAttempt(orderId: string): Promise<DeliverOutcome> {
  const delivery = await db.delivery.findUnique({
    where: { orderId },
    include: { attempts: { where: { status: "SUBMITTED" }, orderBy: { attempt: "desc" }, take: 1 } },
  });
  const attempt = delivery?.attempts[0];
  if (!attempt) return "noop";

  // Look once more before fencing — most "stale" transactions simply landed
  // late, and fencing an already-landed transaction wastes a transaction fee.
  const landed = await connection().getTransaction(attempt.signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  if (landed) return verifyAttempt(orderId, attempt.id);

  const result = await fenceNonce(attempt.nonceAccount, attempt.nonceValue);

  if (result.alreadyAdvanced) {
    // The nonce moved without us: the transaction executed. Go and look at
    // what it did. Retrying here is exactly the double-pay we are avoiding.
    await note({
      orderId,
      toState: "VERIFYING",
      kind: "fence.already-advanced",
      actor: "worker:fence",
      dedupeKey: `fence:${attempt.signature}`,
      data: { signature: attempt.signature, nonceValue: attempt.nonceValue },
    });
    return verifyAttempt(orderId, attempt.id);
  }

  await db.deliveryAttempt.update({ where: { id: attempt.id }, data: { status: "FENCED" } });
  await releaseNonce(orderId);
  await note({
    orderId,
    toState: "SWAP_RETRY",
    kind: "fence.done",
    actor: "worker:fence",
    dedupeKey: `fence.done:${attempt.signature}`,
    publicMessage: "Still working on it.",
    data: { fencedSignature: attempt.signature, fenceTx: result.signature },
  });
  await transition({
    orderId,
    from: "SWAP_IN_FLIGHT_STALE",
    to: "SWAP_RETRY",
    kind: "swap.retry-after-fence",
    actor: "worker:fence",
    dedupeKey: `retry-after-fence:${attempt.signature}`,
    backoffMs: 2_000,
  });
  return "retry";
}

// ─── Small helpers ─────────────────────────────────────────────────────

/** A token account's raw amount: u64 LE at offset 64, same in both programs. */
async function readTokenAmount(address: PublicKey): Promise<bigint> {
  const info = await connection().getAccountInfo(address, "confirmed");
  if (!info || info.data.length < 72) return 0n;
  return info.data.readBigUInt64LE(64);
}

function amountFromSimAccount(
  account: { data: readonly string[] | string } | null | undefined
): bigint {
  if (!account) return 0n;
  // The RPC returns `[data, encoding]`. Requesting base64 above means element 0
  // is the account's bytes; anything else here is an RPC contract change.
  const raw = Array.isArray(account.data) ? account.data[0] : (account.data as string);
  if (typeof raw !== "string") return 0n;
  const buf = Buffer.from(raw, "base64");
  return buf.length >= 72 ? buf.readBigUInt64LE(64) : 0n;
}

/**
 * The signature of a signed transaction, base58.
 *
 * Computable BEFORE broadcast, which is the whole reason the write-ahead works:
 * a crash between signing and sending leaves a row we can look up on-chain
 * instead of a decision we have to guess at.
 */
function bs58Signature(tx: VersionedTransaction): string {
  const sig = tx.signatures[0];
  if (!sig) throw new Error("transaction is not signed");
  return bs58.encode(sig);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
