/**
 * All raw ↔ display conversion. THE ONLY PLACE IT MAY HAPPEN.
 *
 * xStocks carry the Token-2022 `scaledUiAmount` extension, so the number of
 * shares a holder sees is NOT `rawAmount / 10**decimals`. It is
 *
 *     uiShares = rawAmount / 10**decimals * multiplier
 *
 * and the multiplier CHANGES over time — the mint publishes a current value
 * plus a `newMultiplier` that takes effect at a future timestamp. AAPLx was at
 * ~1.00266 when this was written.
 *
 * Two rules follow, and breaking either is the most likely source of a
 * user-visible bug in this codebase:
 *
 *   1. Every quote, slippage floor, reservation and balance comparison is done
 *      in RAW base units with bigint. A multiplier must never enter that math.
 *   2. The multiplier is applied ONCE, at the display boundary, and only to
 *      produce a human-readable share count.
 *
 * Corollary: we never promise a share count. Up to five minutes pass between
 * quoting and fiat settling, and the multiplier can move in that window, so the
 * UI quotes a USD notional and shows shares as an estimate. The exact delivered
 * figure comes from the ledger afterwards.
 */

/** USDC and every fiat amount we settle in: 6 decimals. */
export const USDC_DECIMALS = 6;

/**
 * The `scaledUiAmountConfig` extension state, as decoded from the mint.
 * Mirrors the on-chain layout; see lib/token2022.ts for the decoder.
 */
export interface ScaledUiAmountConfig {
  multiplier: number;
  newMultiplier: number;
  /** Unix seconds at which `newMultiplier` becomes the active one. */
  newMultiplierEffectiveTimestamp: number;
}

/**
 * The multiplier in force at `nowUnix`.
 *
 * The mint stores both the current and the next multiplier. Reading the wrong
 * one across the switchover shows a share count that is quietly off.
 */
export function effectiveMultiplier(
  cfg: ScaledUiAmountConfig,
  nowUnix: number = Math.floor(Date.now() / 1000)
): number {
  return nowUnix >= cfg.newMultiplierEffectiveTimestamp ? cfg.newMultiplier : cfg.multiplier;
}

/**
 * Raw base units → display share count.
 *
 * Returns a `number` deliberately: this is for rendering only, and a float is
 * the right type for something a human reads. Never feed the result back into
 * amount math — that is what `rawFromUiShares` is for, and even then only for
 * UI affordances, never for a slippage floor.
 */
export function uiSharesFromRaw(raw: bigint, decimals: number, multiplier: number): number {
  return (Number(raw) / 10 ** decimals) * multiplier;
}

/**
 * Display share count → raw base units. The inverse of `uiSharesFromRaw`.
 *
 * Only for turning a user-entered share count into an amount. Our product is
 * dollar-denominated ("$20 of AAPL"), so this is a convenience, not a core path.
 */
export function rawFromUiShares(shares: number, decimals: number, multiplier: number): bigint {
  if (multiplier <= 0) throw new Error(`Invalid scaledUiAmount multiplier: ${multiplier}`);
  return BigInt(Math.floor((shares / multiplier) * 10 ** decimals));
}

/** Micro-USDC → a plain decimal string, e.g. 99400000n -> "99.40". */
export function formatUsdc(raw: bigint, dp = 2): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const unit = 10n ** BigInt(USDC_DECIMALS);
  const whole = abs / unit;
  const frac = abs % unit;
  const fracStr = frac.toString().padStart(USDC_DECIMALS, "0").slice(0, dp);
  return `${neg ? "-" : ""}${whole}${dp > 0 ? "." + fracStr : ""}`;
}

/**
 * A decimal USDC string → micro-USDC. Truncates beyond 6dp rather than
 * rounding, so we can never promise more than the user paid for.
 */
export function parseUsdc(value: string): bigint {
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(value.trim());
  if (!m) throw new Error(`Not a decimal amount: ${value}`);
  const [, sign, whole = "0", frac = ""] = m;
  const padded = (frac ?? "").padEnd(USDC_DECIMALS, "0").slice(0, USDC_DECIMALS);
  const raw = BigInt(whole || "0") * 10n ** BigInt(USDC_DECIMALS) + BigInt(padded || "0");
  return sign === "-" ? -raw : raw;
}

/** Basis points of a raw amount, rounded down. */
export function bpsOf(raw: bigint, bps: number): bigint {
  return (raw * BigInt(Math.round(bps))) / 10_000n;
}

/** `raw` reduced by `bps`. Used to turn an expected output into a floor. */
export function applySlippageFloor(raw: bigint, bps: number): bigint {
  return raw - bpsOf(raw, bps);
}

/**
 * Jupiter reports price impact as a decimal string ("-0.00204..." or
 * "0.0019..."). Return it as absolute basis points so it can be compared
 * against a per-stock ceiling.
 *
 * Note the sign is not meaningful for our purposes — Jupiter uses negative for
 * favourable impact — so we take the magnitude.
 */
export function priceImpactBps(pct: string | number): number {
  const n = typeof pct === "string" ? Number(pct) : pct;
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) * 10_000;
}

/**
 * The minimum raw output an oracle price says `usdcRaw` should buy, minus a
 * tolerance — an independent floor to sit alongside Jupiter's own
 * `otherAmountThreshold`.
 *
 * Two floors, not one, because they fail differently: Jupiter's protects
 * against movement between quote and execution, this one protects against a
 * quote that was wrong or stale to begin with (a drained pool, a bad route, a
 * compromised endpoint). Both are enforced in raw units.
 *
 * @param usdcRaw     what we are spending, in micro-USDC
 * @param oracleUsd   oracle price of ONE raw-unit-denominated token, in USD
 * @param decimals    the stock mint's decimals
 * @param toleranceBps how far below oracle parity we will still accept
 */
export function oracleFloorRaw(
  usdcRaw: bigint,
  oracleUsd: number,
  decimals: number,
  toleranceBps: number
): bigint {
  if (oracleUsd <= 0) throw new Error(`Invalid oracle price: ${oracleUsd}`);
  const usd = Number(usdcRaw) / 10 ** USDC_DECIMALS;
  const parity = (usd / oracleUsd) * 10 ** decimals;
  return applySlippageFloor(BigInt(Math.floor(parity)), toleranceBps);
}
