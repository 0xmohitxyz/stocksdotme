/**
 * Buying dollars with rupees: the delivery leg when the asset IS the dollars.
 *
 * The fiat pipeline already ends with USDC sitting in our Solana treasury —
 * that is what every purchase bridges. For a stock, the last step swaps those
 * dollars into the equity. For a USDC purchase there is nothing to swap: the
 * bridged dollars are the thing the buyer asked for, so the last step is a
 * transfer.
 *
 * WHY THIS IS A SwapProvider AND NOT A SPECIAL CASE IN deliver.ts. Everything
 * that makes a delivery safe lives in that file: the durable nonce, the
 * simulate-and-assert, the signature written ahead of the broadcast, the
 * confirmation by ledger delta. A second code path for stablecoins would mean
 * writing all of it again, slightly differently, and the second copy is where
 * the double-payment bug would eventually live. Dressing the transfer as a
 * one-to-one swap means the stablecoin path inherits every one of those
 * guarantees for free.
 *
 * The exchange rate is exactly 1.0, enforced by construction: `minOutRaw`
 * equals the input, so `deliver.ts` fails the delivery if a single micro-dollar
 * goes missing.
 */
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createTransferCheckedInstruction } from "@solana/spl-token";
import { treasuryKeypair, usdcMint } from "../solana.js";
import { usdcAta } from "../token2022.js";
import { USDC_DECIMALS } from "../money.js";
import {
  SwapUnavailable,
  type BuildRequest,
  type QuoteRequest,
  type SwapInstructions,
  type SwapProvider,
  type SwapQuote,
} from "./types.js";

export class UsdcPassthroughProvider implements SwapProvider {
  readonly name = "usdc-passthrough";
  /** No market is consulted, because none is needed for a dollar. */
  readonly isRealMarket = false;

  async quote(req: QuoteRequest): Promise<SwapQuote> {
    const usdc = usdcMint();
    if (!req.outputMint.equals(usdc)) {
      throw new SwapUnavailable(
        "NO_ROUTE",
        `The passthrough provider only delivers USDC, not ${req.outputMint.toBase58()}.`
      );
    }

    // One to one, and the floor is the full amount. A dollar that arrives as
    // 99 cents is a bug, not slippage, and should fail the delivery.
    return {
      inputMint: req.inputMint.toBase58(),
      outputMint: usdc.toBase58(),
      inAmountRaw: req.amountRaw,
      outAmountRaw: req.amountRaw,
      minOutRaw: req.amountRaw,
      priceImpactBps: 0,
      routeLabel: "direct transfer, no swap",
      raw: { passthrough: true },
    };
  }

  async build(req: BuildRequest): Promise<SwapInstructions> {
    const usdc = usdcMint();
    const treasury = treasuryKeypair().publicKey;

    const swap: TransactionInstruction = createTransferCheckedInstruction(
      usdcAta(usdc, treasury),
      usdc,
      req.destinationTokenAccount,
      treasury,
      req.quote.outAmountRaw,
      USDC_DECIMALS,
      [],
      // USDC is CLASSIC SPL. Deriving or transferring it under Token-2022
      // would produce a valid-looking address nobody owns.
      TOKEN_PROGRAM_ID
    );

    return {
      setup: [],
      swap,
      cleanup: [],
      lookupTables: [],
      // One transfer. The real cost in this transaction is the idempotent ATA
      // creation deliver.ts prepends.
      computeUnitLimit: 40_000,
    };
  }
}

/** Is this order a stablecoin purchase rather than a stock one? */
export function isUsdcDelivery(outputMint: PublicKey): boolean {
  return outputMint.equals(usdcMint());
}
