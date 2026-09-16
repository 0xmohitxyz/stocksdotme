/**
 * Selling: stock out, USDC in. The reverse of a purchase, and much simpler.
 *
 * A purchase is a five-leg pipeline across two chains with a fiat settlement in
 * the middle. A sale is one Solana transaction. That difference is why this has
 * its own model and its own file rather than a direction flag on `Order`.
 *
 * THE SELLER HAS TO SIGN, AND THAT IS FINE. The product's promise is that a
 * BUYER signs nothing — they have no wallet, no gas, and nothing to authorise.
 * A seller is different: they hold the asset, and moving someone's token
 * without their signature is precisely the power we should not have. So they
 * sign, and we keep the other half of the promise instead:
 *
 * THEY STILL DO NOT NEED SOL. The treasury is the fee payer. The transaction is
 * built here, signed by the treasury first, and handed to the seller to add
 * their signature as the token's owner. Neither party can alter it afterwards —
 * a changed byte invalidates both signatures — so "the server built it" and
 * "the seller agreed to it" are enforced by the chain rather than by trust.
 *
 * ATOMIC, SO NEITHER SIDE IS EVER EXPOSED. The stock leaving and the USDC
 * arriving are instructions in the same transaction. There is no moment where
 * we hold their stock without having paid, and none where they have been paid
 * without delivering. Verification is still by ledger delta: a transaction that
 * succeeded and moved nothing is a failure here exactly as it is on the buy
 * side.
 */
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAccount,
} from "@solana/spl-token";
import bs58 from "bs58";
import { db } from "./db.js";
import { environment } from "./env.js";
import { connection, treasuryKeypair, usdcMint, explorerUrl } from "./solana.js";
import { mintFor, stockById, type Stock } from "./stocks.js";
import { assetAta, usdcAta, readMintSafety, assertDeliverable, tokenDeltaRaw } from "./token2022.js";
import { fetchReferencePrices, assertPriceSane } from "./oracle.js";
import { applySlippageFloor, formatUsdc, uiSharesFromRaw, USDC_DECIMALS } from "./money.js";
import { effectiveMultiplier } from "./money.js";
import { bookMovement } from "./guards.js";

/** How far the pool may sit from the reference price before we refuse. */
const MAX_PRICE_GAP_BPS = 300;

/** A quote is only good for so long; past this the seller re-quotes. */
export const QUOTE_TTL_MS = 3 * 60 * 1000;

export class SellRejected extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "SellRejected";
  }
}

export interface SellQuote {
  stockId: number;
  symbol: string;
  /** What they are selling, raw base units. */
  amountRaw: string;
  /** Display share count, for the UI only. */
  shares: number;
  /** Expected proceeds, micro-USDC. */
  usdcRaw: string;
  usdcDisplay: string;
  /** The floor the transaction enforces. */
  minUsdcRaw: string;
  minUsdcDisplay: string;
  referenceUsd: number;
}

/**
 * What this much stock is worth right now.
 *
 * Priced off the same reference feed the buy side uses, so a sale and a
 * purchase quoted a second apart cannot disagree about what a share is worth.
 */
export async function quoteSell(stockId: number, amountRaw: bigint): Promise<SellQuote> {
  const stock = stockById(stockId);
  if (!stock) throw new SellRejected("UNKNOWN_STOCK", `No stock with id ${stockId}.`);
  // Selling USDC for USDC is not a trade, and it would route through a price
  // feed that has nothing to say about a dollar.
  if (stock.isStablecoin) {
    throw new SellRejected("NOT_SELLABLE", `${stock.symbol} is already a stablecoin.`);
  }
  if (amountRaw <= 0n) throw new SellRejected("BAD_AMOUNT", "Enter an amount above zero.");

  const prices = await fetchReferencePrices([stock.mint]);
  const price = assertPriceSane(prices.get(stock.mint), stock, MAX_PRICE_GAP_BPS);

  const shares = Number(amountRaw) / 10 ** stock.decimals;
  const usdcRaw = BigInt(Math.floor(shares * price.referenceUsd * 10 ** USDC_DECIMALS));

  if (usdcRaw <= 0n) {
    throw new SellRejected("DUST", "That is too small to sell — it rounds to nothing.");
  }

  const minUsdcRaw = applySlippageFloor(usdcRaw, stock.slippageBps);

  // Display uses the live multiplier; the amounts above never do.
  const multiplier = await currentMultiplier(stock);

  return {
    stockId,
    symbol: stock.symbol,
    amountRaw: amountRaw.toString(),
    shares: uiSharesFromRaw(amountRaw, stock.decimals, multiplier),
    usdcRaw: usdcRaw.toString(),
    usdcDisplay: formatUsdc(usdcRaw),
    minUsdcRaw: minUsdcRaw.toString(),
    minUsdcDisplay: formatUsdc(minUsdcRaw),
    referenceUsd: price.referenceUsd,
  };
}

async function currentMultiplier(stock: Stock): Promise<number> {
  try {
    const safety = await readMintSafety(connection(), new PublicKey(mintFor(stock, environment())));
    return safety.scaledUiAmount ? effectiveMultiplier(safety.scaledUiAmount) : 1;
  } catch {
    return 1;
  }
}

export interface PreparedSale {
  id: string;
  /** Partially signed by the treasury. The seller adds the second signature. */
  txBase64: string;
  quote: SellQuote;
  expiresAt: string;
}

/**
 * Build the sale and sign it as fee payer.
 *
 * Everything that could refuse the sale is checked HERE, before the seller is
 * asked to sign anything: the asset must be transferable, they must hold what
 * they claim, and the treasury must be able to pay. A signature request that
 * then fails is worse than a refusal, because the seller has no way to tell
 * whether their stock moved.
 */
export async function prepareSale(opts: {
  seller: string;
  stockId: number;
  amountRaw: bigint;
}): Promise<PreparedSale> {
  const stock = stockById(opts.stockId);
  if (!stock) throw new SellRejected("UNKNOWN_STOCK", `No stock with id ${opts.stockId}.`);

  const conn = connection();
  const treasury = treasuryKeypair();

  let seller: PublicKey;
  try {
    seller = new PublicKey(opts.seller);
  } catch {
    throw new SellRejected("BAD_ADDRESS", `${opts.seller} is not a Solana address.`);
  }

  const env = environment();
  const mint = new PublicKey(mintFor(stock, env));
  const usdc = usdcMint();

  // The asset itself can refuse to move — paused, or newly hooked.
  const safety = await readMintSafety(conn, mint);
  assertDeliverable(safety, stock.symbol);

  const sellerStock = assetAta(stock.tokenProgram, mint, seller);
  const sellerUsdc = usdcAta(usdc, seller);
  const treasuryStock = assetAta(stock.tokenProgram, mint, treasury.publicKey);
  const treasuryUsdc = usdcAta(usdc, treasury.publicKey);

  // Do they actually hold it? Asking now turns an on-chain failure into a
  // sentence.
  let held = 0n;
  let frozen = false;
  try {
    const acct = await getAccount(conn, sellerStock, "confirmed", TOKEN_2022_PROGRAM_ID);
    held = acct.amount;
    frozen = acct.isFrozen;
  } catch {
    throw new SellRejected("NO_HOLDING", `You do not hold any ${stock.symbol}.`);
  }
  if (frozen) {
    throw new SellRejected(
      "FROZEN",
      `Your ${stock.symbol} account is frozen by the issuer, so it cannot be sold.`
    );
  }
  if (held < opts.amountRaw) {
    throw new SellRejected(
      "INSUFFICIENT",
      `You hold ${uiSharesFromRaw(held, stock.decimals, 1).toFixed(6)} ${stock.symbol}, ` +
        `less than you are trying to sell.`
    );
  }

  const quote = await quoteSell(opts.stockId, opts.amountRaw);
  const payout = BigInt(quote.usdcRaw);

  // Can we actually pay? A sale we cannot settle must be refused before the
  // seller signs away their stock, not after.
  let treasuryBalance = 0n;
  try {
    treasuryBalance = (await getAccount(conn, treasuryUsdc, "confirmed", TOKEN_PROGRAM_ID)).amount;
  } catch {
    throw new SellRejected("NO_LIQUIDITY", "We cannot settle sales right now.");
  }
  if (treasuryBalance < payout) {
    throw new SellRejected(
      "NO_LIQUIDITY",
      `The largest sale we can settle right now is $${formatUsdc(treasuryBalance)}. ` +
        `This is our limit, not yours, and nothing has moved.`
    );
  }

  const { blockhash } = await conn.getLatestBlockhash("confirmed");

  const message = new TransactionMessage({
    // The treasury pays, so a seller with an empty wallet can still sell.
    payerKey: treasury.publicKey,
    recentBlockhash: blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),

      // Both destinations, created idempotently. A first-time seller has no
      // USDC account, and our treasury may not hold this stock yet.
      createAssociatedTokenAccountIdempotentInstruction(
        treasury.publicKey,
        sellerUsdc,
        seller,
        usdc,
        TOKEN_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      ),
      createAssociatedTokenAccountIdempotentInstruction(
        treasury.publicKey,
        treasuryStock,
        treasury.publicKey,
        mint,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      ),

      // The seller's stock out. This is the instruction their signature
      // authorises, and the only one that needs it.
      createTransferCheckedInstruction(
        sellerStock,
        mint,
        treasuryStock,
        seller,
        opts.amountRaw,
        stock.decimals,
        [],
        TOKEN_2022_PROGRAM_ID
      ),

      // Our USDC in. Same transaction, so neither side is ever exposed.
      createTransferCheckedInstruction(
        treasuryUsdc,
        usdc,
        sellerUsdc,
        treasury.publicKey,
        payout,
        USDC_DECIMALS,
        [],
        TOKEN_PROGRAM_ID
      ),
    ],
  }).compileToV0Message();

  const tx = new VersionedTransaction(message);

  // Simulate before asking anyone to sign. `sigVerify: false` because the
  // seller's signature does not exist yet — the point is to catch a bad
  // account or a frozen destination, not to check signatures.
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" });
  if (sim.value.err) {
    throw new SellRejected(
      "SIMULATION_FAILED",
      `This sale would fail on-chain: ${JSON.stringify(sim.value.err)}. Nothing has moved.`
    );
  }

  tx.sign([treasury]);

  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  const txBase64 = Buffer.from(tx.serialize()).toString("base64");

  await db.sellOrder.create({
    data: {
      id,
      state: "QUOTED",
      environment: env,
      seller: seller.toBase58(),
      stockId: stock.id,
      symbol: stock.symbol,
      mint: mint.toBase58(),
      decimals: stock.decimals,
      amountRaw: opts.amountRaw,
      minUsdcRaw: BigInt(quote.minUsdcRaw),
      txBase64,
    },
  });

  return {
    id,
    txBase64,
    quote,
    expiresAt: new Date(Date.now() + QUOTE_TTL_MS).toISOString(),
  };
}

export interface SaleResult {
  id: string;
  state: string;
  signature: string;
  receivedUsdc: string;
  explorer: string;
}

/**
 * Broadcast the seller's signed transaction and confirm what actually moved.
 *
 * The bytes are checked against what we built rather than taken on trust. The
 * chain would reject an altered transaction anyway — the treasury's signature
 * covers the message — but failing here says WHY, where the chain would only
 * say the signature is invalid.
 */
export async function submitSale(id: string, signedTxBase64: string): Promise<SaleResult> {
  const sale = await db.sellOrder.findUnique({ where: { id } });
  if (!sale) throw new SellRejected("UNKNOWN_SALE", "No such sale.");
  if (sale.state === "SETTLED") {
    // Idempotent: a retried submit for a settled sale is a success, not a
    // second payout.
    return {
      id: sale.id,
      state: sale.state,
      signature: sale.signature ?? "",
      receivedUsdc: formatUsdc(sale.receivedUsdcRaw),
      explorer: sale.signature ? explorerUrl(sale.signature) : "",
    };
  }
  if (!sale.txBase64) throw new SellRejected("EXPIRED", "That sale has no transaction.");

  const conn = connection();
  const signed = VersionedTransaction.deserialize(Buffer.from(signedTxBase64, "base64"));
  const built = VersionedTransaction.deserialize(Buffer.from(sale.txBase64, "base64"));

  if (
    Buffer.compare(
      Buffer.from(signed.message.serialize()),
      Buffer.from(built.message.serialize())
    ) !== 0
  ) {
    throw new SellRejected(
      "TAMPERED",
      "The signed transaction does not match the one we quoted. Nothing has been sent."
    );
  }

  const sigBytes = signed.signatures.find((s) => s.some((b) => b !== 0));
  if (!sigBytes) throw new SellRejected("UNSIGNED", "That transaction is not signed.");
  const signature = bs58.encode(signed.signatures[0]!);

  // Write the signature before broadcasting, the same rule as a delivery: a
  // crash after this is recoverable by looking it up, not by guessing.
  await db.sellOrder.update({
    where: { id },
    data: { state: "SUBMITTED", signature, txBase64: signedTxBase64 },
  });

  const raw = Buffer.from(signed.serialize());
  for (let i = 0; i < 20; i++) {
    try {
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    } catch {
      /* identical bytes; the status check below decides */
    }
    const s = (await conn.getSignatureStatuses([signature])).value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) break;
    await new Promise((r) => setTimeout(r, 1_200));
  }

  const tx = await conn.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });

  if (!tx) {
    // A recent blockhash, so this genuinely expires rather than hanging
    // around like a durable-nonce transaction. Re-quoting is safe.
    await db.sellOrder.update({
      where: { id },
      data: { state: "EXPIRED", failureCode: "NOT_LANDED" },
    });
    throw new SellRejected(
      "NOT_LANDED",
      "That did not reach the network in time. Nothing moved — please try again."
    );
  }

  if (tx.meta?.err) {
    await db.sellOrder.update({
      where: { id },
      data: {
        state: "FAILED",
        failureCode: "REVERTED",
        failureDetail: JSON.stringify(tx.meta.err).slice(0, 500),
      },
    });
    throw new SellRejected("REVERTED", "The sale failed on-chain. Nothing moved.");
  }

  // THE ONLY EVIDENCE WE ACCEPT. A successful transaction that moved nothing
  // is a failure here for the same reason it is on the buy side.
  const received = tokenDeltaRaw(tx.meta ?? {}, sale.seller, usdcMint().toBase58());
  if (received < sale.minUsdcRaw) {
    await db.sellOrder.update({
      where: { id },
      data: {
        state: "FAILED",
        failureCode: "SHORT_PAID",
        failureDetail: `Seller received ${received}, floor was ${sale.minUsdcRaw}.`,
        receivedUsdcRaw: received > 0n ? received : 0n,
      },
    });
    throw new SellRejected(
      "SHORT_PAID",
      "The sale settled for less than quoted. This needs a person to look at it."
    );
  }

  await db.sellOrder.update({
    where: { id },
    data: { state: "SETTLED", receivedUsdcRaw: received, settledAt: new Date() },
  });

  await bookMovement({
    chain: "solana",
    asset: "USDC",
    direction: "OUT",
    amountRaw: received,
    kind: "SELL_PAYOUT",
    externalRef: signature,
  });

  return {
    id,
    state: "SETTLED",
    signature,
    receivedUsdc: formatUsdc(received),
    explorer: explorerUrl(signature),
  };
}
