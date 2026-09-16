/**
 * What a wallet actually holds, read from the chain.
 *
 * Deliberately NOT built from our order rows. Our database knows what we
 * delivered; the chain knows what the buyer has. Those differ the moment
 * somebody sells, transfers, or buys the same token somewhere else — and a
 * portfolio that quietly means "things you bought from us" would be wrong in a
 * way the user cannot see. The order history is a separate question, answered
 * separately.
 *
 * Two consequences worth stating:
 *
 *   - This works for a wallet that has never used stocks.me. Paste any address
 *     and it reports the truth about it.
 *   - A balance we did not deliver still shows. That is correct. It is their
 *     wallet, not our ledger.
 *
 * Prices come from the same reference feed the swap guard uses, so a valuation
 * here and a quote on the buy page cannot disagree.
 */
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { connection, usdcMint } from "./solana.js";
import { environment } from "./env.js";
import { STOCKS, mintFor, type Stock } from "./stocks.js";
import { assetAta, usdcAta, readMintSafety } from "./token2022.js";
import { fetchReferencePrices } from "./oracle.js";
import { readSeries, recordPrices } from "./priceHistory.js";
import { effectiveMultiplier, formatUsdc, uiSharesFromRaw, USDC_DECIMALS } from "./money.js";

export interface Holding {
  stockId: number;
  symbol: string;
  name: string;
  mint: string;
  /** Raw base units, the authoritative figure. */
  raw: string;
  /** Display share count: raw × scaledUiAmount multiplier. */
  shares: number;
  /** Reference price of one underlying share, USD. */
  priceUsd: number | null;
  /** shares × price. Null when we cannot price it — never guessed. */
  valueUsd: number | null;
  /** The issuer can freeze an account; a frozen holding is not sellable. */
  frozen: boolean;
}

export interface Portfolio {
  wallet: string;
  /** Sum of every holding we could price. */
  totalUsd: number;
  /** True when at least one holding could not be priced, so the total is short. */
  partial: boolean;
  holdings: Holding[];
  /** Plain USDC in the wallet — not a stock, but people want to see it. */
  usdc: { raw: string; display: string };
  /** SOL, because an empty wallet cannot pay for anything it later tries. */
  solLamports: string;
  /**
   * What these holdings would have been worth over the window, from prices we
   * observed.
   *
   * Current holdings valued at historical prices -- NOT a record of what the
   * account was actually worth, which would need every past balance and would
   * be a different (and, for someone who has just bought, a much duller) chart.
   * Empty until enough prices have been recorded; see lib/priceHistory.ts.
   */
  series: number[];
  /** Move across the window, in dollars and percent. Null when unknown. */
  changeUsd: number | null;
  changePct: number | null;
  readAt: string;
}

/**
 * Read every position in one pass.
 *
 * Batched with `getMultipleAccountsInfo` rather than a call per stock: a
 * portfolio page is polled, four sequential RPC reads is four times the
 * latency, and public RPCs rate-limit.
 */
export async function readPortfolio(
  walletAddress: string,
  windowMs = 24 * 60 * 60 * 1000
): Promise<Portfolio> {
  const conn = connection();
  const owner = new PublicKey(walletAddress);
  const env = environment();

  // Resolve the mint each stock trades as in THIS environment, skipping any
  // the registry cannot place (a devnet mock that was never minted).
  const tracked: { stock: Stock; mint: PublicKey; ata: PublicKey }[] = [];
  for (const stock of STOCKS) {
    let mint: PublicKey;
    try {
      mint = new PublicKey(mintFor(stock, env));
    } catch {
      continue;
    }
    // USDC is reported separately below, so listing it as a holding too would
    // double-count it in the total.
    if (stock.isStablecoin) continue;
    tracked.push({ stock, mint, ata: assetAta(stock.tokenProgram, mint, owner) });
  }

  const usdcAccount = usdcAta(usdcMint(), owner);
  const infos = await conn.getMultipleAccountsInfo(
    [...tracked.map((t) => t.ata), usdcAccount],
    "confirmed"
  );

  // Price by MAINNET mint even on devnet: the mock has no market of its own,
  // and valuing it at an invented number would be worse than not valuing it.
  const prices = await fetchReferencePrices(tracked.map((t) => t.stock.mint)).catch(
    () => new Map<string, { referenceUsd: number }>()
  );

  const holdings: Holding[] = [];
  let totalUsd = 0;
  let partial = false;

  for (let i = 0; i < tracked.length; i++) {
    const entry = tracked[i]!;
    const info = infos[i];
    // No account, or an empty one, is not a holding. Listing every tracked
    // stock at zero turns a portfolio into a price list.
    if (!info || info.data.length < 72) continue;

    const raw = info.data.readBigUInt64LE(64);
    if (raw === 0n) continue;

    const frozen = info.data.length > 108 && info.data[108] === 2; // AccountState::Frozen

    // Display only — the multiplier never enters an amount we act on.
    let multiplier = 1;
    try {
      const safety = await readMintSafety(conn, entry.mint);
      if (safety.scaledUiAmount) multiplier = effectiveMultiplier(safety.scaledUiAmount);
    } catch {
      /* a missing multiplier skews the share count slightly, never the raw */
    }

    const shares = uiSharesFromRaw(raw, entry.stock.decimals, multiplier);
    const priceUsd = prices.get(entry.stock.mint)?.referenceUsd ?? null;
    const valueUsd = priceUsd !== null ? shares * priceUsd : null;

    if (valueUsd !== null) totalUsd += valueUsd;
    else partial = true;

    holdings.push({
      stockId: entry.stock.id,
      symbol: entry.stock.symbol,
      name: entry.stock.name,
      mint: entry.mint.toBase58(),
      raw: raw.toString(),
      shares,
      priceUsd,
      valueUsd,
      frozen,
    });
  }

  // Biggest first. A portfolio sorted by registry order buries the position
  // that matters.
  holdings.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));

  const usdcInfo = infos[tracked.length];
  const usdcRaw = usdcInfo && usdcInfo.data.length >= 72 ? usdcInfo.data.readBigUInt64LE(64) : 0n;
  const solLamports = await conn.getBalance(owner, "confirmed").catch(() => 0);

  // The series is only meaningful once every held asset has history; a partial
  // sum would show the portfolio dropping as assets drop out of the window.
  const histories = await readSeries(holdings.map((h) => h.stockId), windowMs);
  const usable = holdings.filter((h) => (histories.get(h.stockId)?.points.length ?? 0) > 1);
  const length = Math.min(...usable.map((h) => histories.get(h.stockId)!.points.length), Infinity);

  const series: number[] = [];
  if (usable.length > 0 && Number.isFinite(length) && length > 1) {
    for (let i = 0; i < length; i++) {
      let total = 0;
      for (const h of usable) {
        const asset = tracked.find((t) => t.stock.id === h.stockId);
        const shares = Number(h.raw) / 10 ** (asset?.stock.decimals ?? 8);
        total += shares * histories.get(h.stockId)!.points[i]!;
      }
      series.push(total);
    }
  }

  const first = series[0];
  const last = series[series.length - 1];
  const changeUsd = first !== undefined && last !== undefined ? last - first : null;
  const changePct =
    first !== undefined && last !== undefined && first > 0 ? ((last - first) / first) * 100 : null;

  return {
    wallet: owner.toBase58(),
    totalUsd,
    partial,
    holdings,
    usdc: { raw: usdcRaw.toString(), display: formatUsdc(usdcRaw) },
    solLamports: String(solLamports),
    series,
    changeUsd,
    changePct,
    readAt: new Date().toISOString(),
  };
}

export { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, USDC_DECIMALS };
