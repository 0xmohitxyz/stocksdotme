/**
 * The swap interface, and why it exists.
 *
 * Real xStocks are mainnet-only, and Jupiter does not serve devnet at all. So a
 * testnet build has no way to exercise the swap leg against the real thing.
 * The response is not to skip it — the swap leg is where the delivery
 * transaction is assembled, and that assembly is what we most need to test —
 * but to define the leg by its INSTRUCTIONS rather than by its provider.
 *
 * Both implementations return the same shape: setup instructions, one swap
 * instruction, cleanup instructions, and the address lookup tables to compile
 * against. `lib/deliver.ts` builds, simulates, signs, broadcasts and verifies
 * the same way for both. Only routing differs. So the nonce mechanics, the
 * write-ahead, the assertions and the ledger-delta verification are all
 * exercised for real on devnet, against a mint that can actually be paused and
 * frozen — which mainnet AAPLx never could be.
 *
 * The contract every implementation must honour:
 *
 *   1. Output goes to `destinationTokenAccount`, and nowhere else. This is what
 *      makes swap-and-deliver ONE transaction, so there is no window in which
 *      we hold the buyer's stock.
 *   2. `minOutRaw` is a hard floor the instruction itself enforces on-chain.
 *      A provider that cannot enforce it must say so and be rejected.
 *   3. No instruction may require a signer other than the treasury.
 *   4. Amounts are raw base units, bigint. No multipliers, ever.
 */
import type { AddressLookupTableAccount, PublicKey, TransactionInstruction } from "@solana/web3.js";

export interface QuoteRequest {
  inputMint: PublicKey;
  outputMint: PublicKey;
  /** What we are spending, in raw input units (micro-USDC). */
  amountRaw: bigint;
  slippageBps: number;
}

export interface SwapQuote {
  inputMint: string;
  outputMint: string;
  inAmountRaw: bigint;
  /** Expected output, raw units of the output mint. Not a promise. */
  outAmountRaw: bigint;
  /**
   * The floor the swap will enforce on-chain. THIS is the promise, and it is
   * what `lib/deliver.ts` asserts the ledger delta against.
   */
  minOutRaw: bigint;
  /** Absolute price impact in basis points. */
  priceImpactBps: number;
  /** Human-readable route, for the event log. "Raydium CLMM → Orca". */
  routeLabel: string;
  /** Opaque provider state carried from quote to instructions. */
  raw: unknown;
}

export interface SwapInstructions {
  /** Runs before the swap: ATA creation, wSOL wrapping, and so on. */
  setup: TransactionInstruction[];
  swap: TransactionInstruction;
  /** Runs after: closing temporary accounts. */
  cleanup: TransactionInstruction[];
  /**
   * Tables the message must be compiled against. A Jupiter route routinely
   * touches more than 64 accounts and simply will not fit without them.
   */
  lookupTables: AddressLookupTableAccount[];
  /** Compute units to request. Providers know their own routes' cost. */
  computeUnitLimit: number;
}

export interface BuildRequest {
  quote: SwapQuote;
  /** Signs and pays. Must be the only signer the instructions require. */
  payer: PublicKey;
  /**
   * Where the output lands. For stock this is a TOKEN-2022 ATA derived by
   * `lib/token2022.ts` — deriving it any other way is the single most likely
   * catastrophic bug in this codebase.
   */
  destinationTokenAccount: PublicKey;
  /** The buyer's wallet, which owns `destinationTokenAccount`. */
  destinationOwner: PublicKey;
}

export interface SwapProvider {
  /** "jupiter" | "mock". Recorded on the order so a fill can be explained. */
  readonly name: string;
  /** False on devnet's mock, and the UI says so rather than implying a market. */
  readonly isRealMarket: boolean;

  quote(req: QuoteRequest): Promise<SwapQuote>;
  build(req: BuildRequest): Promise<SwapInstructions>;
}

export class SwapUnavailable extends Error {
  constructor(
    readonly code:
      | "NO_ROUTE"
      | "IMPACT_TOO_HIGH"
      | "PROVIDER_ERROR"
      | "RATE_LIMITED"
      | "INSUFFICIENT_RESERVE",
    message: string
  ) {
    super(message);
    this.name = "SwapUnavailable";
  }
}
