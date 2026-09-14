/**
 * Watching Base. The only place an order is allowed to become money-good.
 *
 * The checkout widget will happily tell the browser the payment completed, and
 * the browser will happily tell us. Neither is evidence. Acting on a client
 * callback would mean anyone holding an order id could trigger a payout, so the
 * rule is absolute: an order reaches `FIAT_CONFIRMED` when, and only when, this
 * module finds `StockDeliveryRequested` in a confirmed Base log with the `ref`
 * and amount we stored at creation.
 *
 * `POST /api/orders/:id/hints` exists so the browser can still be useful — it
 * moves this check forward in the queue, cutting detection latency from ~10s to
 * ~1s, and it cannot mutate anything.
 */
import { db } from "./db.js";
import {
  basePublicClient,
  findDeliveryRequest,
  readBridgeOutcome,
  integratorAddress,
  INTEGRATOR_ABI,
} from "./base.js";
import { transition, note } from "./transition.js";
import { formatUsdc } from "./money.js";
import type { OrderState } from "./states.js";
import type { Hex } from "viem";

export type WatchOutcome = "confirmed" | "unbridged" | "waiting" | "mismatch" | "noop";

/** Blocks to look back when we cannot pin the placement block. */
const FALLBACK_LOOKBACK = 5_000n;

/**
 * Check whether one order's fiat has settled on Base.
 *
 * Returns "waiting" for the whole of an order's normal life. That is not an
 * error and should not be logged as one.
 */
export async function checkSettlement(orderId: string): Promise<WatchOutcome> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return "noop";

  const fromBlock = await placementBlock(order.p2pPlaceTxHash);
  const found = await findDeliveryRequest(order.ref as Hex, fromBlock);
  if (!found) return "waiting";

  // Replay protection: a log we have already acted on must be a no-op, however
  // many times a reorg or a restart hands it to us again.
  const already = await db.processedChainEvent.findUnique({
    where: { txHash_logIndex: { txHash: found.txHash, logIndex: found.logIndex } },
  });
  if (already) return "noop";

  // The log is authoritative, so DISAGREEMENT IS NEVER RESOLVED IN THE ORDER'S
  // FAVOUR. A settlement whose amount or destination differs from what we
  // recorded means something we do not understand has happened, and a human
  // decides — spending against it would be spending against a guess.
  if (found.usdcAmountRaw < order.usdcAmountRaw) {
    await transition({
      orderId,
      from: ["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"],
      to: "MANUAL_REVIEW",
      kind: "fiat.amount-mismatch",
      actor: "chain",
      dedupeKey: `mismatch:${found.txHash}`,
      failureCode: "OPERATOR",
      failureDetail:
        `Settlement delivered ${found.usdcAmountRaw} but the order is for ` +
        `${order.usdcAmountRaw}. Refusing to deliver against a smaller settlement.`,
    }).catch(() => undefined);
    return "mismatch";
  }
  if (found.solanaWallet !== order.solanaAddress) {
    await transition({
      orderId,
      from: ["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"],
      to: "MANUAL_REVIEW",
      kind: "fiat.recipient-mismatch",
      actor: "chain",
      dedupeKey: `recipient-mismatch:${found.txHash}`,
      failureCode: "OPERATOR",
      failureDetail:
        `The chain pinned delivery to ${found.solanaWallet}, the order says ` +
        `${order.solanaAddress}. The chain wins, but this should be impossible.`,
    }).catch(() => undefined);
    return "mismatch";
  }

  await db.processedChainEvent.create({
    data: {
      txHash: found.txHash,
      logIndex: found.logIndex,
      orderId,
      kind: "StockDeliveryRequested",
    },
  });

  await transition({
    orderId,
    from: ["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"],
    to: "FIAT_CONFIRMED",
    kind: "fiat.confirmed",
    actor: "chain",
    dedupeKey: `fiat.confirmed:${found.txHash}`,
    publicMessage: `Payment confirmed. $${formatUsdc(found.usdcAmountRaw)} is on its way to Solana.`,
    set: {
      burnTxHash: found.txHash,
      p2pOrderId: found.orderId.toString(),
      attempts: 0,
      nextAttemptAt: new Date(),
    },
    data: { txHash: found.txHash, orderId: found.orderId.toString(), block: found.blockNumber.toString() },
  });

  // The event is emitted BEFORE the burn is attempted, so its presence proves
  // the buyer paid and says nothing about the bridge. Read the burn separately.
  const bridge = await readBridgeOutcome(found.txHash);
  if (bridge.bridged) {
    await transition({
      orderId,
      from: "FIAT_CONFIRMED",
      to: "BURN_CONFIRMED",
      kind: "cctp.burned",
      actor: "chain",
      dedupeKey: `cctp.burned:${found.txHash}`,
      publicMessage: "Your dollars are on their way to Solana.",
      set: { attempts: 0, nextAttemptAt: new Date() },
    });
    return "confirmed";
  }

  // Fail-closed, not fund-loss: the USDC is reserved on Base and `retryBridge`
  // is permissionless, so the worker keeps pushing.
  await transition({
    orderId,
    from: "FIAT_CONFIRMED",
    to: "BRIDGE_UNBRIDGED",
    kind: "cctp.burn-failed",
    actor: "chain",
    dedupeKey: `cctp.burn-failed:${found.txHash}`,
    failureCode: "BRIDGE_FAILED",
    failureDetail: bridge.failureReason ?? "No BridgedToSolana log in the settlement transaction.",
    publicMessage:
      "Your payment arrived but the transfer to Solana has not gone through yet. " +
      "Your funds are held safely and we are retrying.",
    backoffMs: 5_000,
  });
  return "unbridged";
}

/**
 * Push a stuck order's burn through.
 *
 * `retryBridge` is permissionless by design — anyone may advance a stuck order
 * along its pinned path, and the path cannot be redirected because the
 * recipient is immutable in the bytecode. So this is a favour we do for the
 * buyer, not a privilege we hold.
 */
export async function retryBridge(orderId: string): Promise<WatchOutcome> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order?.p2pOrderId) return "noop";

  const client = basePublicClient();
  const { baseAccount, baseWalletClient } = await import("./base.js");

  try {
    const { request } = await client.simulateContract({
      address: integratorAddress(),
      abi: INTEGRATOR_ABI,
      functionName: "retryBridge",
      account: baseAccount(),
      args: [BigInt(order.p2pOrderId)],
    });
    const hash = await baseWalletClient().writeContract(request as never);
    await client.waitForTransactionReceipt({ hash, confirmations: 1 });

    const bridge = await readBridgeOutcome(hash);
    if (!bridge.bridged) {
      await note({
        orderId,
        toState: "BRIDGE_UNBRIDGED",
        kind: "cctp.retry-failed",
        actor: "worker:bridge",
        dedupeKey: `retry-bridge:${hash}`,
        data: { hash, reason: bridge.failureReason },
      });
      await db.order.update({
        where: { id: orderId },
        data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 60_000) },
      });
      return "unbridged";
    }

    await transition({
      orderId,
      from: "BRIDGE_UNBRIDGED",
      to: "BURN_CONFIRMED",
      kind: "cctp.retry-bridged",
      actor: "worker:bridge",
      dedupeKey: `cctp.retry-bridged:${hash}`,
      publicMessage: "Your dollars are on their way to Solana.",
      // The burn now lives in THIS transaction, not the settlement one, and the
      // attestation is looked up by transaction hash.
      set: { burnTxHash: hash, attempts: 0, nextAttemptAt: new Date() },
      data: { hash },
    });
    return "confirmed";
  } catch (e) {
    await db.order.update({
      where: { id: orderId },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 60_000) },
    });
    await note({
      orderId,
      toState: "BRIDGE_UNBRIDGED",
      kind: "cctp.retry-error",
      actor: "worker:bridge",
      dedupeKey: `retry-error:${Date.now()}`,
      data: { error: (e as Error).message },
    });
    return "unbridged";
  }
}

/**
 * Stop watching orders that were never paid — closely, at least.
 *
 * The window is generous on purpose. It is OUR timer, not the network's: a
 * merchant can be slow to accept, and a buyer can wander off to their banking
 * app and come back. Expiring at thirty minutes turned out to be short enough
 * to catch a human simply taking their time.
 *
 * Expiry is not the end of the story either — `FIAT_EXPIRED` stays on the
 * watcher's slow rota, so a payment that lands afterwards still pulls the order
 * back into the pipeline. Anything else would mean pocketing a late payment.
 */
export async function expireStaleOrders(
  maxAgeMs = Number(process.env.ORDER_EXPIRY_MS ?? 2 * 60 * 60 * 1000)
): Promise<number> {
  const stale = await db.order.findMany({
    where: {
      state: { in: ["AWAITING_FIAT", "FIAT_ACCEPTED"] },
      createdAt: { lt: new Date(Date.now() - maxAgeMs) },
    },
    select: { id: true, state: true },
  });

  let expired = 0;
  for (const o of stale) {
    // Check the chain one last time before writing anyone off. An order that
    // settled while we were not looking must never be expired.
    if ((await checkSettlement(o.id)) !== "waiting") continue;
    const moved = await transition({
      orderId: o.id,
      from: o.state as OrderState,
      to: "FIAT_EXPIRED",
      kind: "fiat.expired",
      actor: "worker:expire",
      dedupeKey: "fiat.expired",
      publicMessage: "This order expired before payment. You were not charged.",
    });
    if (moved.moved) expired++;
  }
  return expired;
}

const blockCache = new Map<string, bigint>();

/**
 * The block to start scanning from.
 *
 * Public RPCs cap `getLogs` ranges, so scanning from genesis is not merely
 * slow — it fails. The placement transaction pins the range exactly; the
 * fallback is a bounded look-back for orders placed before we recorded one.
 */
async function placementBlock(txHash: string | null): Promise<bigint> {
  if (!txHash) {
    const latest = await basePublicClient().getBlockNumber();
    return latest > FALLBACK_LOOKBACK ? latest - FALLBACK_LOOKBACK : 0n;
  }
  const cached = blockCache.get(txHash);
  if (cached !== undefined) return cached;
  try {
    const receipt = await basePublicClient().getTransactionReceipt({ hash: txHash as Hex });
    blockCache.set(txHash, receipt.blockNumber);
    return receipt.blockNumber;
  } catch {
    const latest = await basePublicClient().getBlockNumber();
    return latest > FALLBACK_LOOKBACK ? latest - FALLBACK_LOOKBACK : 0n;
  }
}

