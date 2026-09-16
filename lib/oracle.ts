/**
 * The reference price used to sanity-check a swap before we sign it.
 *
 * WHY A SECOND PRICE AT ALL. Jupiter's `otherAmountThreshold` already protects
 * against the market moving between quote and execution. It does not protect
 * against a quote that was wrong when issued — a drained pool, a stale route, a
 * mispriced hop, or a compromised endpoint. Those are the cases where we would
 * sign away real money for near-nothing, so the floor is computed from a price
 * that did not come out of the route.
 *
 * HOW WE GET IT, AND WHAT WE GAVE UP. The intended source was Pyth. It did not
 * work out, and the reasons are worth recording:
 *
 *   - Hermes (`hermes.pyth.network`) serves feed METADATA publicly but returns
 *     401 on every price endpoint without credentials. Pyth publishes exactly
 *     what we want — `Crypto.AAPLX/USD` (the token, 24/7) and
 *     `Equity.US.AAPL/USD` (the share, with market hours) — so the feed ids are
 *     kept in lib/stocks.ts and this becomes a drop-in upgrade the day we have
 *     a key.
 *   - Reading Pyth on-chain instead would avoid the key, but these equity feeds
 *     are not pushed to Solana as sponsored accounts (verified: even a known
 *     sponsored control feed was absent at the derived address), so there is
 *     nothing to read without posting a price update ourselves — which needs
 *     Hermes data anyway.
 *
 * So we use Jupiter's price API, whose `stockData.price` is a reference price
 * for the UNDERLYING SHARE, sourced from the issuer rather than from pool
 * reserves, alongside `usdPrice` which is the DEX price. Measured gaps across
 * the four listed stocks were -0.16%, -0.12%, +0.51% and +0.11%.
 *
 * BE HONEST ABOUT THE LIMIT: this comes from Jupiter, so it is not fully
 * independent of Jupiter. It is a different pipeline from route construction,
 * which catches the realistic failure (a broken or stale route for one pair).
 * It would NOT catch Jupiter itself being wrong across the board. That is an
 * accepted, documented gap for a hackathon, and the Pyth path closes it.
 */
import type { Stock } from "./stocks.js";

const JUP = process.env.JUPITER_API_URL ?? "https://lite-api.jup.ag";

/** How stale a reference price may be before we refuse to use it. */
const MAX_REFERENCE_AGE_MS = 10 * 60 * 1000;

export interface ReferencePrice {
  /** Reference price of one underlying share, in USD. */
  referenceUsd: number;
  /** Price implied by the DEX pools, in USD. */
  dexUsd: number;
  /** Signed gap of dex vs reference, in basis points. */
  gapBps: number;
  /** On-chain liquidity Jupiter sees for the pair, in USD. */
  liquidityUsd: number;
  /**
   * Move over the last 24 hours, as a percentage.
   *
   * Reported by the price feed rather than computed here — we hold no price
   * history, and inventing this number would put a fabricated figure next to
   * real ones, which is the worst place for it.
   */
  change24hPct: number | null;
  /** When the reference price was last updated. */
  updatedAt: Date;
}

interface PriceV3Entry {
  usdPrice?: number;
  liquidity?: number;
  decimals?: number;
  priceChange24h?: number;
  stockData?: { price?: number; updatedAt?: string };
}

/**
 * Fetch reference prices for several mints in one call.
 *
 * Batched deliberately: the free Jupiter tier is 1 RPS, so per-stock calls
 * would exhaust it during a demo.
 */
export async function fetchReferencePrices(
  mints: readonly string[]
): Promise<Map<string, ReferencePrice>> {
  if (mints.length === 0) return new Map();

  const res = await fetch(`${JUP}/price/v3?ids=${mints.join(",")}`);
  if (!res.ok) {
    throw new Error(`Jupiter price API ${res.status}: ${(await res.text()).slice(0, 160)}`);
  }
  const body = (await res.json()) as Record<string, PriceV3Entry>;

  const out = new Map<string, ReferencePrice>();
  for (const [mint, entry] of Object.entries(body)) {
    const dexUsd = entry.usdPrice;
    const referenceUsd = entry.stockData?.price;
    const updatedAtRaw = entry.stockData?.updatedAt;
    if (!dexUsd || !referenceUsd || !updatedAtRaw) continue;

    out.set(mint, {
      referenceUsd,
      dexUsd,
      gapBps: ((dexUsd - referenceUsd) / referenceUsd) * 10_000,
      liquidityUsd: entry.liquidity ?? 0,
      change24hPct: typeof entry.priceChange24h === "number" ? entry.priceChange24h : null,
      updatedAt: new Date(updatedAtRaw),
    });
  }
  return out;
}

export class PriceCheckFailed extends Error {
  constructor(
    readonly code: "NO_REFERENCE_PRICE" | "REFERENCE_STALE" | "DEX_PRICE_DISLOCATED",
    message: string
  ) {
    super(message);
    this.name = "PriceCheckFailed";
  }
}

/**
 * Refuse to trade when the DEX price has come loose from the reference.
 *
 * This is the guard that matters off-hours. xStocks trade 24/7 on-chain but the
 * issuer only mints and redeems 24/5, so there is no arbitrage pressure holding
 * the pool to the share price at 3am on a Sunday. A buyer should not silently
 * eat that.
 *
 * Failing closed here costs the user a refund and an apology. Failing open
 * costs them real money.
 */
export function assertPriceSane(
  price: ReferencePrice | undefined,
  stock: Stock,
  maxGapBps: number,
  now: Date = new Date()
): ReferencePrice {
  if (!price) {
    throw new PriceCheckFailed(
      "NO_REFERENCE_PRICE",
      `No reference price for ${stock.symbol}; refusing to quote blind.`
    );
  }

  const ageMs = now.getTime() - price.updatedAt.getTime();
  if (ageMs > MAX_REFERENCE_AGE_MS) {
    throw new PriceCheckFailed(
      "REFERENCE_STALE",
      `${stock.symbol} reference price is ${Math.round(ageMs / 1000)}s old ` +
        `(limit ${MAX_REFERENCE_AGE_MS / 1000}s).`
    );
  }

  if (Math.abs(price.gapBps) > maxGapBps) {
    throw new PriceCheckFailed(
      "DEX_PRICE_DISLOCATED",
      `${stock.symbol} on-chain price is ${(price.gapBps / 100).toFixed(2)}% from the ` +
        `reference share price, over the ${(maxGapBps / 100).toFixed(2)}% limit. ` +
        `This usually means thin off-hours liquidity.`
    );
  }

  return price;
}

/**
 * The minimum raw token amount `usdcRaw` should buy at the reference price,
 * less `toleranceBps`.
 *
 * Enforced alongside Jupiter's own `otherAmountThreshold` — see the module
 * header for why both exist. Raw units throughout; the scaledUiAmount
 * multiplier must never enter this calculation.
 */
export function referenceFloorRaw(
  usdcRaw: bigint,
  price: ReferencePrice,
  decimals: number,
  toleranceBps: number
): bigint {
  const usd = Number(usdcRaw) / 1e6;
  const expected = (usd / price.referenceUsd) * 10 ** decimals;
  const floor = expected * (1 - toleranceBps / 10_000);
  return BigInt(Math.floor(Math.max(0, floor)));
}

/**
 * Whether the US equity market is open, for the UI banner.
 *
 * Uses the market-hours metadata on Pyth's equity feed, which IS public (only
 * the price endpoints are gated). Best-effort: a failure must never block a
 * purchase, it just means we do not show the banner.
 */
export async function isUsEquityMarketOpen(
  stock: Stock
): Promise<{ open: boolean; nextOpen: Date | null } | null> {
  try {
    const hermes = process.env.PYTH_HERMES_URL ?? "https://hermes.pyth.network";
    const res = await fetch(`${hermes}/v2/price_feeds?query=${stock.symbol.replace(/x$/, "")}`);
    if (!res.ok) return null;
    const feeds = (await res.json()) as {
      id: string;
      market_hours?: { is_open: boolean; next_open: number | null };
    }[];
    const want = stock.pyth.equity.replace(/^0x/, "");
    const hours = feeds.find((f) => f.id === want)?.market_hours;
    if (!hours) return null;
    return {
      open: hours.is_open,
      nextOpen: hours.next_open ? new Date(hours.next_open * 1000) : null,
    };
  } catch {
    return null;
  }
}
