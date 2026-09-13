/**
 * The devnet swap. A real transfer of a real Token-2022 token, at a real price.
 *
 * This is a stand-in for Jupiter, not a stand-in for the swap leg. It emits the
 * same instruction shape (setup / swap / cleanup), so the transaction that
 * lib/deliver.ts compiles, simulates, asserts on, signs, broadcasts and
 * verifies is structurally identical to the mainnet one. Everything except
 * routing is exercised for real.
 *
 * Two things it does BETTER than mainnet, which is why the devnet path is worth
 * having rather than merely tolerable:
 *
 *   - The price is real. It comes from the same reference feed the oracle guard
 *     uses, keyed on the MAINNET mint of the same stock. A devnet AAPLx trade
 *     fills at Apple's actual price.
 *   - The failure modes are reachable. We hold the pause authority, the freeze
 *     authority and the scaledUiAmount authority on these mints, so the paused
 *     asset, frozen destination and mid-order multiplier move can all actually
 *     be triggered. None of those can be provoked against mainnet AAPLx, and
 *     they are exactly the paths that decide whether a buyer gets a refund or a
 *     silent hang.
 *
 * On the interface contract: a `transferChecked` has no on-chain minimum-output
 * parameter, because it has no price risk — it moves exactly the amount encoded
 * in the instruction or it fails. So `minOutRaw` is enforced by construction
 * rather than by the program, which satisfies the contract's intent. The ledger
 * delta is still what proves delivery; nothing here is taken on trust.
 */
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  createTransferCheckedInstruction,
  getAccount,
} from "@solana/spl-token";
import { connection, treasuryKeypair } from "../solana.js";
import { applySlippageFloor } from "../money.js";
import { stockAta } from "../token2022.js";
import { fetchReferencePrices } from "../oracle.js";
import { STOCKS, mintFor, type Stock } from "../stocks.js";
import {
  SwapUnavailable,
  type BuildRequest,
  type QuoteRequest,
  type SwapInstructions,
  type SwapProvider,
  type SwapQuote,
} from "./types.js";

export class MockProvider implements SwapProvider {
  readonly name = "mock";
  readonly isRealMarket = false;

  /** devnet mock mint → the stock it stands for. */
  private readonly byMockMint: Map<string, Stock>;

  constructor() {
    this.byMockMint = new Map();
    for (const s of STOCKS) {
      try {
        this.byMockMint.set(mintFor(s, "testnet"), s);
      } catch {
        // Not every stock needs a mock minted; the ones missing simply cannot
        // be quoted, and the error at quote time names them.
      }
    }
  }

  private resolve(outputMint: PublicKey): Stock {
    const stock = this.byMockMint.get(outputMint.toBase58());
    if (!stock) {
      throw new SwapUnavailable(
        "NO_ROUTE",
        `No devnet mock is registered for mint ${outputMint.toBase58()}. ` +
          `Run \`npm run mock:xstock\` and set MOCK_MINT_<SYMBOL> in .env.`
      );
    }
    return stock;
  }

  async quote(req: QuoteRequest): Promise<SwapQuote> {
    const stock = this.resolve(req.outputMint);

    // Priced off the MAINNET mint. The mock token has no market of its own, and
    // inventing a price would make every downstream guard meaningless.
    const prices = await fetchReferencePrices([stock.mint]);
    const price = prices.get(stock.mint);
    if (!price) {
      throw new SwapUnavailable(
        "PROVIDER_ERROR",
        `No reference price for ${stock.symbol}; refusing to quote the devnet mock blind.`
      );
    }

    const usd = Number(req.amountRaw) / 1e6;
    const outAmountRaw = BigInt(Math.floor((usd / price.referenceUsd) * 10 ** stock.decimals));
    if (outAmountRaw <= 0n) {
      throw new SwapUnavailable("NO_ROUTE", `${usd} USD rounds to zero ${stock.symbol}.`);
    }

    // The reserve is finite and its exhaustion should read as a provider
    // failure — the same way a drained pool would on mainnet.
    const reserveAta = stockAta(req.outputMint, treasuryKeypair().publicKey);
    let held = 0n;
    try {
      held = (await getAccount(connection(), reserveAta, "confirmed", TOKEN_2022_PROGRAM_ID)).amount;
    } catch {
      throw new SwapUnavailable(
        "INSUFFICIENT_RESERVE",
        `The treasury holds no ${stock.symbol} reserve at ${reserveAta.toBase58()}. ` +
          `Run \`npm run mock:xstock\` to mint one.`
      );
    }
    if (held < outAmountRaw) {
      throw new SwapUnavailable(
        "INSUFFICIENT_RESERVE",
        `Treasury ${stock.symbol} reserve is ${held}, need ${outAmountRaw}.`
      );
    }

    return {
      inputMint: req.inputMint.toBase58(),
      outputMint: req.outputMint.toBase58(),
      inAmountRaw: req.amountRaw,
      outAmountRaw,
      minOutRaw: applySlippageFloor(outAmountRaw, req.slippageBps),
      // A fixed-price transfer moves no market, and reporting a fake impact
      // would hide a real one if this provider were ever used by mistake.
      priceImpactBps: 0,
      routeLabel: `devnet mock @ ${price.referenceUsd.toFixed(2)} (reference)`,
      raw: { stockId: stock.id, decimals: stock.decimals, outAmountRaw: outAmountRaw.toString() },
    };
  }

  async build(req: BuildRequest): Promise<SwapInstructions> {
    const outputMint = new PublicKey(req.quote.outputMint);
    const stock = this.resolve(outputMint);
    const treasury = treasuryKeypair().publicKey;
    const source = stockAta(outputMint, treasury);

    let amount = req.quote.outAmountRaw;

    // Chaos hook: deliberately under-deliver, to exercise PARTIALLY_DELIVERED
    // without waiting for a real bad fill. Testnet only, and it announces
    // itself in the logs rather than failing quietly.
    const shortfall = Number(process.env.MOCK_SHORTFALL_BPS ?? 0);
    if (shortfall > 0) {
      amount = applySlippageFloor(amount, shortfall);
      console.warn(
        `[mock] MOCK_SHORTFALL_BPS=${shortfall} — delivering ${amount} instead of ` +
          `${req.quote.outAmountRaw}. This is a chaos setting; unset it for a real run.`
      );
    }

    const swap: TransactionInstruction = createTransferCheckedInstruction(
      source,
      outputMint,
      req.destinationTokenAccount,
      treasury, // the reserve's owner, and our only signer
      amount,
      stock.decimals,
      [],
      TOKEN_2022_PROGRAM_ID
    );

    return {
      setup: [],
      swap,
      cleanup: [],
      lookupTables: [],
      // A single transferChecked is cheap; the real cost in this transaction is
      // the idempotent ATA creation deliver.ts prepends.
      computeUnitLimit: 60_000,
    };
  }
}
