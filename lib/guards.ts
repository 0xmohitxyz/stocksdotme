/**
 * The blast-radius limits on a hot treasury key.
 *
 * The $50 per-order cap is in the contract's immutable bytecode, so it holds
 * even against a compromised owner. These are the off-chain complements, and
 * they exist because the contract cannot see the one thing that distinguishes
 * a busy demo from a drained treasury: the rate.
 *
 * Both live in the database rather than in process memory, because the worker
 * and the web app are separate processes and a breaker only one of them can see
 * is not a breaker.
 */
import { db } from "./db.js";
import { MAX_ORDER_USDC_RAW } from "./stocks.js";

/** Most we will spend from the treasury in any rolling hour. */
export const HOURLY_SPEND_CAP_RAW = 500_000_000n; // $500

export class BreakerTripped extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BreakerTripped";
  }
}

/**
 * Refuse to spend if this order would take the last hour over the cap.
 *
 * Counted from `TreasuryMovement`, which is written inside the same database
 * transaction that confirms a delivery — so the count cannot drift from what
 * actually left the treasury.
 */
export async function assertWithinHourlySpend(amountRaw: bigint): Promise<void> {
  if (amountRaw > MAX_ORDER_USDC_RAW) {
    throw new BreakerTripped(
      `Order is ${amountRaw} micro-USDC, over the ${MAX_ORDER_USDC_RAW} per-order cap.`
    );
  }

  const since = new Date(Date.now() - 60 * 60 * 1000);
  const rows = await db.treasuryMovement.findMany({
    where: { direction: "OUT", asset: "USDC", createdAt: { gte: since } },
    select: { amountRaw: true },
  });
  const spent = rows.reduce((sum, r) => sum + r.amountRaw, 0n);

  if (spent + amountRaw > HOURLY_SPEND_CAP_RAW) {
    throw new BreakerTripped(
      `Hourly spend breaker: ${spent} already spent in the last hour, this order is ` +
        `${amountRaw}, cap is ${HOURLY_SPEND_CAP_RAW}. Deliveries are paused until the ` +
        `window rolls forward or an operator raises the cap.`
    );
  }
}

/**
 * Per-stock halt, set by an operator.
 *
 * Distinct from the issuer pausing a mint: that is discovered in preflight and
 * refunds the buyer. This is us deciding not to trade something — a pool we do
 * not like the look of, a price we do not trust — and it stops orders being
 * CREATED rather than stranding ones in flight.
 */
export async function isStockHalted(stockId: number): Promise<string | null> {
  const row = await db.operationalFlag.findUnique({ where: { key: haltKey(stockId) } });
  return row ? row.value : null;
}

export async function setStockHalted(stockId: number, reason: string | null): Promise<void> {
  const key = haltKey(stockId);
  if (reason === null) {
    await db.operationalFlag.deleteMany({ where: { key } });
    return;
  }
  await db.operationalFlag.upsert({
    where: { key },
    create: { key, value: reason },
    update: { value: reason },
  });
}

const haltKey = (stockId: number) => `halt:stock:${stockId}`;

/** Stop-everything switch. Lets an operator freeze the worker without a deploy. */
export async function isGloballyHalted(): Promise<string | null> {
  const row = await db.operationalFlag.findUnique({ where: { key: "halt:global" } });
  return row ? row.value : null;
}

export async function setGloballyHalted(reason: string | null): Promise<void> {
  if (reason === null) {
    await db.operationalFlag.deleteMany({ where: { key: "halt:global" } });
    return;
  }
  await db.operationalFlag.upsert({
    where: { key: "halt:global" },
    create: { key: "halt:global", value: reason },
    update: { value: reason },
  });
}

/**
 * Record something that left or entered the treasury.
 *
 * Idempotent on (chain, ref, logIndex, asset, direction): booking the same
 * movement twice is a normal consequence of a retried job and must not
 * double-count against the breaker.
 */
export async function bookMovement(m: {
  chain: "base" | "solana";
  asset: string;
  direction: "IN" | "OUT";
  amountRaw: bigint;
  kind: string;
  orderId?: string;
  externalRef: string;
  logIndex?: number;
}): Promise<void> {
  // `upsert` rather than create-and-swallow-P2002: a duplicate here is the
  // NORMAL case (any retried job re-books its movements), and letting Prisma
  // raise a constraint violation every time fills the log with errors that
  // look like failures during a perfectly healthy delivery.
  //
  // The update is empty on purpose. A movement is a historical fact — if this
  // reference has been booked, the booked amount is the one that happened, and
  // overwriting it with a recomputed figure would let a later bug rewrite the
  // ledger.
  await db.treasuryMovement.upsert({
    where: {
      chain_externalRef_logIndex_asset_direction: {
        chain: m.chain,
        externalRef: m.externalRef,
        logIndex: m.logIndex ?? 0,
        asset: m.asset,
        direction: m.direction,
      },
    },
    create: {
      chain: m.chain,
      asset: m.asset,
      direction: m.direction,
      amountRaw: m.amountRaw,
      kind: m.kind,
      orderId: m.orderId ?? null,
      externalRef: m.externalRef,
      logIndex: m.logIndex ?? 0,
    },
    update: {},
  });
}
