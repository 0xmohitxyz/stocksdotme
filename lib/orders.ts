/**
 * Quoting and order creation — everything between "I want $20 of Apple" and a
 * row in the database with an on-chain order behind it.
 *
 * Two things here are load-bearing and easy to get wrong.
 *
 * NEVER PROMISE A SHARE COUNT. Up to five minutes pass between the quote and
 * fiat settling, and the scaledUiAmount multiplier can move inside that window
 * on top of the price. So the quote is a USD NOTIONAL — the thing we can
 * actually hold to — and shares are shown as an estimate with a range. The
 * exact figure comes off the ledger after delivery and never from here.
 *
 * THE FIAT FIGURE IS INDICATIVE. The P2P network's own peers set the real rate
 * when an order is matched, and `fiatAmountLimit` is the buyer's ceiling, not a
 * price. Showing a precise-looking rupee number as if it were a quote would be
 * a lie by formatting, so it is labelled as approximate wherever it appears.
 */
import { PublicKey } from "@solana/web3.js";
import { db } from "./db.js";
import { connection, usdcMint } from "./solana.js";
import { environment } from "./env.js";
import { STOCKS, maxOrderRawFor, mintFor, stockById, type Stock } from "./stocks.js";
import { assertIsWalletNotTokenAccount, assetAta, readMintSafety } from "./token2022.js";
import { assertPriceSane, fetchReferencePrices, isUsEquityMarketOpen } from "./oracle.js";
import { effectiveMultiplier, formatUsdc, parseUsdc, USDC_DECIMALS } from "./money.js";
import { isStockHalted } from "./guards.js";
import { recordPrices, readSeries } from "./priceHistory.js";
import { transition, appendEvent } from "./transition.js";
import {
  currencyToBytes32,
  integratorAddress,
  INTEGRATOR_ABI,
  availablePlacer,
  freeBurnReserve,
  basePublicClient,
  baseWalletClient,
  randomRef,
  solanaAddressToBytes32,
} from "./base.js";

/** The currencies we take, and what to call them. */
export const CURRENCIES = {
  INR: { symbol: "₹", name: "Indian Rupee", rail: "UPI", country: "India" },
  BRL: { symbol: "R$", name: "Brazilian Real", rail: "PIX", country: "Brazil" },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;
export const isCurrency = (v: string): v is CurrencyCode => v in CURRENCIES;

/**
 * Indicative FX, for showing "about ₹1,700" next to "$20".
 *
 * Hardcoded fallbacks with a live lookup in front, because a failed FX call
 * must never block a purchase — the USD figure is the real one and the fiat
 * number is decoration. Rates observed 2026-09-13.
 */
const FALLBACK_RATES: Record<CurrencyCode, number> = { INR: 88.4, BRL: 5.42 };
const FX_CACHE_MS = 10 * 60 * 1000;
let fxCache: { at: number; rates: Record<string, number> } | null = null;

export async function fiatPerUsd(currency: CurrencyCode): Promise<number> {
  if (fxCache && Date.now() - fxCache.at < FX_CACHE_MS) {
    return fxCache.rates[currency] ?? FALLBACK_RATES[currency];
  }
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD", {
      signal: AbortSignal.timeout(4_000),
    });
    if (res.ok) {
      const body = (await res.json()) as { rates?: Record<string, number> };
      if (body.rates?.INR && body.rates?.BRL) {
        fxCache = { at: Date.now(), rates: body.rates };
        return body.rates[currency] ?? FALLBACK_RATES[currency];
      }
    }
  } catch {
    // Indicative only. Fall through.
  }
  return FALLBACK_RATES[currency];
}

export interface Quote {
  stockId: number;
  symbol: string;
  name: string;
  usdcAmountRaw: string;
  usdAmount: string;

  currency: CurrencyCode;
  /** Indicative. Labelled as such everywhere it is rendered. */
  approxFiat: string;
  fiatSymbol: string;
  rail: string;

  /** Reference price of one underlying share, USD. */
  referenceUsd: number;
  /** What the pools say, USD. The gap is the off-hours risk. */
  dexUsd: number;
  gapBps: number;

  /** An ESTIMATE. Never rendered without that word next to it. */
  estimatedShares: number;
  /** The range we would actually accept, from the slippage tolerance. */
  sharesLow: number;
  sharesHigh: number;

  marketOpen: boolean | null;
  /** Non-null means we will refuse to create this order, and why. */
  blocked: string | null;
  /** Advisory. Shown, does not block. */
  warnings: string[];
}

export async function buildQuote(
  stockId: number,
  usdAmount: string,
  currency: CurrencyCode
): Promise<Quote> {
  const stock = stockById(stockId);
  if (!stock) throw new OrderRejected("UNKNOWN_STOCK", `No stock with id ${stockId}.`);

  const usdcAmountRaw = parseUsdc(usdAmount);
  const warnings: string[] = [];
  let blocked: string | null = null;

  const cap = maxOrderRawFor(stock);
  if (usdcAmountRaw <= 0n) blocked = "Enter an amount above zero.";
  else if (usdcAmountRaw < 1_000_000n) blocked = "The minimum order is $1.";
  else if (usdcAmountRaw > cap) blocked = `The maximum order is $${formatUsdc(cap, 0)}.`;

  const halt = await isStockHalted(stockId);
  if (halt) blocked = `${stock.symbol} is not available right now: ${halt}`;

  /*
   * A dollar costs a dollar.
   *
   * There is no reference feed for USDC and there should not be one: asking an
   * oracle what a dollar is worth in dollars invites a price that is not
   * exactly 1.0, and any deviation would be noise we then have to decide
   * whether to act on. The stablecoin path is priced by definition and the
   * sanity checks below — which exist to catch a dislocated POOL — have nothing
   * to compare.
   */
  const price = stock.isStablecoin
    ? { referenceUsd: 1, dexUsd: 1, gapBps: 0, liquidityUsd: 0, change24hPct: 0, updatedAt: new Date() }
    : (await fetchReferencePrices([stock.mint])).get(stock.mint);

  if (!price) {
    throw new OrderRejected(
      "NO_PRICE",
      `We cannot price ${stock.symbol} right now, so we will not quote it.`
    );
  }
  if (!stock.isStablecoin) {
    try {
      assertPriceSane(price, stock, 300);
    } catch (e) {
      blocked = (e as Error).message;
    }
  }

  // The multiplier is a DISPLAY concern. It scales the share count the buyer
  // sees and never enters any amount we compute or enforce.
  const multiplier = await currentMultiplier(stock);

  const usd = Number(usdcAmountRaw) / 10 ** USDC_DECIMALS;
  const estimatedShares = (usd / price.referenceUsd) * multiplier;
  const tolerance = stock.slippageBps / 10_000;

  const market = await isUsEquityMarketOpen(stock);
  if (market && !market.open) {
    warnings.push(
      "The US market is closed. These tokens trade around the clock, but prices off-hours " +
        "are derived and spreads are wider."
    );
  }
  if (Math.abs(price.gapBps) > 100) {
    warnings.push(
      `The on-chain price is ${(price.gapBps / 100).toFixed(2)}% from the reference share price.`
    );
  }

  const rate = await fiatPerUsd(currency);
  const meta = CURRENCIES[currency];

  return {
    stockId,
    symbol: stock.symbol,
    name: stock.name,
    usdcAmountRaw: usdcAmountRaw.toString(),
    usdAmount: formatUsdc(usdcAmountRaw),
    currency,
    approxFiat: (usd * rate).toLocaleString("en-US", { maximumFractionDigits: 0 }),
    fiatSymbol: meta.symbol,
    rail: meta.rail,
    referenceUsd: price.referenceUsd,
    dexUsd: price.dexUsd,
    gapBps: price.gapBps,
    estimatedShares,
    sharesLow: estimatedShares * (1 - tolerance),
    sharesHigh: estimatedShares * (1 + tolerance),
    marketOpen: market?.open ?? null,
    blocked,
    warnings,
  };
}

/** The live scaledUiAmount multiplier, cached briefly. Display only. */
const MULTIPLIER_CACHE_MS = 60_000;
const multiplierCache = new Map<string, { at: number; value: number }>();

async function currentMultiplier(stock: Stock): Promise<number> {
  const mint = mintFor(stock, environment());
  const hit = multiplierCache.get(mint);
  if (hit && Date.now() - hit.at < MULTIPLIER_CACHE_MS) return hit.value;
  try {
    // Only Token-2022 assets have a multiplier; a stablecoin is 1:1.
    if (stock.tokenProgram !== "token-2022") return 1;
    const safety = await readMintSafety(connection(), new PublicKey(mint));
    const value = safety.scaledUiAmount ? effectiveMultiplier(safety.scaledUiAmount) : 1;
    multiplierCache.set(mint, { at: Date.now(), value });
    return value;
  } catch {
    return 1;
  }
}

export class OrderRejected extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "OrderRejected";
  }
}

export interface CreateOrderInput {
  stockId: number;
  usdAmount: string;
  currency: CurrencyCode;
  /** The buyer's Solana WALLET. Validated hard — see below. */
  solanaAddress: string;
  /** P2P circle to route the fiat through. */
  circleId?: bigint;
  /** The browser's relay public key, for the checkout widget. */
  relayPubkey?: string;
}

export interface CreatedOrder {
  id: string;
  ref: string;
  state: string;
  streamUrl: string;
}

/**
 * Create an order and place it on Base.
 *
 * The Base transaction is sent by OUR hot wallet, not the buyer's. If the buyer
 * had to send it they would need an EVM wallet and Base gas, which is the exact
 * barrier this product exists to remove. They sign nothing, anywhere.
 *
 * The database row is written BEFORE the chain call, in `DRAFT`. A placement
 * that succeeds on-chain but crashes before we record it would otherwise create
 * an order nobody can find — money in motion with no ledger entry. Writing
 * first means the worst case is a `PLACE_FAILED` row, which is recoverable and
 * visible.
 */
export async function createOrder(input: CreateOrderInput): Promise<CreatedOrder> {
  const stock = stockById(input.stockId);
  if (!stock) throw new OrderRejected("UNKNOWN_STOCK", `No stock with id ${input.stockId}.`);

  const quote = await buildQuote(input.stockId, input.usdAmount, input.currency);
  if (quote.blocked) throw new OrderRejected("BLOCKED", quote.blocked);

  // Validate the destination BEFORE taking money. A pasted associated token
  // account here would be a plausible mistake with an unrecoverable result, so
  // it is rejected with an explanation rather than accepted and worked around.
  let buyer: PublicKey;
  try {
    buyer = new PublicKey(input.solanaAddress);
  } catch {
    throw new OrderRejected("BAD_ADDRESS", `${input.solanaAddress} is not a Solana address.`);
  }
  try {
    await assertIsWalletNotTokenAccount(connection(), buyer);
  } catch (e) {
    throw new OrderRejected("BAD_ADDRESS", (e as Error).message);
  }

  const env = environment();
  const mint = new PublicKey(mintFor(stock, env));
  const destAta = assetAta(stock.tokenProgram, mint, buyer);
  const usdcAmountRaw = parseUsdc(input.usdAmount);

  // THE LAST CHECK BEFORE WE TAKE SOMEONE'S MONEY.
  //
  // `onOrderComplete` clamps the delivered amount to what the burn reserve can
  // back, and clamping is correct on-chain — the money has arrived by then and
  // reverting would strand it. But an exhausted reserve therefore settles as
  // ZERO: the buyer's rupees are gone, nothing bridges, and no refund is
  // possible because a refund pays out USDC that never reached Solana.
  //
  // So the reserve is checked HERE, while refusing still costs the buyer
  // nothing. This is not a nicety: one $10 order drained the reserve and the
  // next four settled against nothing before this existed.
  const free = await freeBurnReserve();
  if (free < usdcAmountRaw) {
    throw new OrderRejected(
      "RESERVE_EXHAUSTED",
      free === 0n
        ? `We cannot take orders right now — our bridge reserve is empty. This is ` +
          `our problem, not yours, and nothing has been charged.`
        : `The largest order we can complete right now is $${formatUsdc(free)}. ` +
          `Our bridge reserve is low. Nothing has been charged.`
    );
  }

  const id = randomId();
  const ref = randomRef();

  await db.order.create({
    data: {
      id,
      ref,
      state: "DRAFT",
      environment: env,
      stockId: stock.id,
      symbol: stock.symbol,
      mint: mint.toBase58(),
      decimals: stock.decimals,
      currency: input.currency,
      fiatAmount: quote.approxFiat.replace(/,/g, ""),
      usdcAmountRaw,
      solanaAddress: buyer.toBase58(),
      destAta: destAta.toBase58(),
      quoteSnapshot: JSON.stringify(quote),
    },
  });
  await db.$transaction((tx) =>
    appendEvent(tx, {
      orderId: id,
      toState: "DRAFT",
      kind: "order.created",
      actor: "api:orders",
      dedupeKey: "order.created",
      publicMessage: `Order for $${quote.usdAmount} of ${stock.symbol}.`,
      data: { destAta: destAta.toBase58(), mint: mint.toBase58() },
    })
  );

  await transition({
    orderId: id,
    from: "DRAFT",
    to: "PLACING_FIAT",
    kind: "order.placing",
    actor: "api:orders",
    publicMessage: "Reserving your order on Base.",
  });

  try {
    const { hash, orderId: p2pOrderId, blockNumber, placer } = await placeOnBase({
      amount: usdcAmountRaw,
      stockId: stock.id,
      currency: input.currency,
      solanaAddress: buyer.toBase58(),
      ref,
      circleId: input.circleId ?? 1n,
      relayPubkey: input.relayPubkey ?? "",
    });

    await transition({
      orderId: id,
      from: "PLACING_FIAT",
      to: "AWAITING_FIAT",
      kind: "order.placed",
      actor: "api:orders",
      publicMessage: `Scan the QR and pay with ${CURRENCIES[input.currency].rail}. You have not been charged yet.`,
      set: {
        p2pPlaceTxHash: hash,
        placerAddress: placer,
        ...(p2pOrderId !== null ? { p2pOrderId: p2pOrderId.toString() } : {}),
      },
      data: { txHash: hash, p2pOrderId: p2pOrderId?.toString(), blockNumber: blockNumber?.toString() },
    });
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    await transition({
      orderId: id,
      from: "PLACING_FIAT",
      to: "PLACE_FAILED",
      kind: "order.place-failed",
      actor: "api:orders",
      failureCode: "PLACE_REVERTED",
      failureDetail: message,
      publicMessage: "We could not create the order. You were not charged.",
    });
    throw new OrderRejected("PLACE_FAILED", explainPlacementFailure(message));
  }

  return { id, ref, state: "AWAITING_FIAT", streamUrl: `/api/orders/${id}/events` };
}

interface PlacementResult {
  hash: string;
  orderId: bigint | null;
  blockNumber: bigint | null;
  /// Which placer sent it. Recorded on the order, because a later
  /// confirmation must come from this same address or the Diamond refuses it.
  placer: string;
}

async function placeOnBase(args: {
  amount: bigint;
  stockId: number;
  currency: CurrencyCode;
  solanaAddress: string;
  ref: `0x${string}`;
  circleId: bigint;
  relayPubkey: string;
}): Promise<PlacementResult> {
  const client = basePublicClient();
  // Pick a placer with daily capacity left. The contract's limit is keyed on
  // msg.sender, so with one wallet the whole platform stops at ten orders a
  // day — see the note on placerKeys() in lib/base.ts.
  const account = await availablePlacer();
  const wallet = baseWalletClient(account);

  const params = [
    args.amount,
    args.stockId,
    currencyToBytes32(args.currency),
    solanaAddressToBytes32(args.solanaAddress),
    args.ref,
    args.circleId,
    args.relayPubkey,
    0n, // preferredPaymentChannelConfigId — let the network choose
    0n, // fiatAmountLimit — 0 means no ceiling beyond the contract's own
  ] as const;

  // Simulate first: a revert here costs nothing and the error names the reason,
  // where a blind send costs gas and reports a hash that failed.
  const { request } = await client.simulateContract({
    address: integratorAddress(),
    abi: INTEGRATOR_ABI,
    functionName: "userBuyStock",
    account,
    args: params as never,
  });

  const hash = await wallet.writeContract(request as never);
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1 });
  if (receipt.status !== "success") throw new Error(`Placement transaction ${hash} reverted.`);

  // The order id comes off the OrderPlaced log; the return value of a state-
  // changing call is not available to a sender.
  const { parseEventLogs } = await import("viem");
  const logs = parseEventLogs({ abi: INTEGRATOR_ABI, eventName: "OrderPlaced", logs: receipt.logs });
  return {
    hash,
    orderId: logs[0]?.args.orderId ?? null,
    blockNumber: receipt.blockNumber,
    placer: account.address,
  };
}

/**
 * Turn a revert into something a person can act on.
 *
 * The one that matters today: the Diamond rejects any integrator it has not
 * registered, and it does so with a selector our ABI cannot name. Saying
 * "0xa5fa8d2b" to a user is useless; saying what it means is not.
 */
/**
 * Turn a revert into something a person can act on.
 *
 * The fallback used to be a bare "We could not create the order", which is
 * exactly as useful as it sounds: a real failure (the platform's daily cap)
 * surfaced as that sentence, and finding out what actually happened meant
 * decoding a 4-byte selector by hand. So the selector is now carried into the
 * message whenever we cannot name the cause — an operator reading a screenshot
 * should not have to come back and ask.
 */
function explainPlacementFailure(message: string): string {
  if (/0xa5fa8d2b/i.test(message)) {
    return (
      "The payment network has not whitelisted this integrator yet, so fiat orders " +
      "cannot be placed. Everything after the payment works — see the README on " +
      "whitelisting, or use the dev simulation."
    );
  }
  if (/StockNotEnabled/i.test(message)) return "That stock is not enabled on the contract.";
  if (/TxLimitExceeded/i.test(message)) return "That is over the per-order limit.";

  // The contract counts orders per SENDER, and we send every order from a pool
  // of hot wallets — so this is our capacity, not the buyer's behaviour, and
  // telling them "you have reached your limit" would be a lie.
  if (/DailyLimitExceeded|0x194bd314/i.test(message)) {
    return (
      "We have hit the daily order limit on our side — the contract caps orders per " +
      "sending wallet and ours are used up for today. It resets at midnight UTC. " +
      "You have not been charged."
    );
  }
  if (/InvalidSolanaRecipient/i.test(message)) return "That Solana address was not accepted.";
  if (/CurrencyMismatch/i.test(message)) {
    return "That currency does not match the payment circle we are configured for.";
  }
  if (/insufficient funds/i.test(message)) {
    return "Our order wallet is out of gas. This is our problem, not yours — please try shortly.";
  }

  // Anything unrecognised: carry the selector out, so it is one lookup away
  // rather than a mystery. `npm run decode -- <selector>` names it.
  const selector = /0x[0-9a-fA-F]{8}\b/.exec(message)?.[0];
  return selector
    ? `We could not create the order (${selector}). You were not charged.`
    : "We could not create the order. You were not charged.";
}

/** 32 bytes of randomness as the public order id: unguessable, so no login. */
function randomId(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("hex");
}

/** The catalogue, with live prices, for the picker. */
export async function listStocksWithPrices() {
  // Stablecoins are not on the price feed and do not need to be.
  const priced = STOCKS.filter((s) => !s.isStablecoin);
  const prices = await fetchReferencePrices(priced.map((s) => s.mint));

  // Record what we just saw. The chart has no other source -- see
  // lib/priceHistory.ts for why we keep our own.
  void recordPrices(
    priced
      .map((s) => ({ stockId: s.id, priceUsd: prices.get(s.mint)?.referenceUsd ?? 0 }))
      .filter((p) => p.priceUsd > 0)
  );

  const series = await readSeries(STOCKS.map((s) => s.id));

  return Promise.all(
    STOCKS.map(async (s) => {
      const p = s.isStablecoin
        ? { referenceUsd: 1, gapBps: 0, change24hPct: 0 }
        : prices.get(s.mint);
      return {
        id: s.id,
        symbol: s.symbol,
        name: s.name,
        priceUsd: p?.referenceUsd ?? null,
        gapBps: p?.gapBps ?? null,
        // From the feed, so it is available immediately -- unlike the series,
        // which only exists once we have been watching.
        change24hPct: p?.change24hPct ?? null,
        sparkline: series.get(s.id)?.points ?? [],
        liquidityUsd: s.liquidityUsd,
        maxOrderUsd: formatUsdc(maxOrderRawFor(s), 0),
        isStablecoin: s.isStablecoin ?? false,
        halted: await isStockHalted(s.id),
      };
    })
  );
}

export const usdcMintAddress = () => usdcMint().toBase58();
