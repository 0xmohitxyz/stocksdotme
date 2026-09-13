/**
 * Jupiter, via the INSTRUCTION path.
 *
 * Not Ultra, and not Swap V2's `/order` — both return a prebuilt transaction,
 * and that choice costs three things we are not willing to give up:
 *
 *   - `destinationTokenAccount`. Without it the output lands in the taker's own
 *     account and delivery becomes swap-then-transfer: two transactions, and a
 *     window where we are holding the buyer's stock. With it, swap and delivery
 *     are one atomic transaction and that window does not exist.
 *   - A durable nonce. A prebuilt transaction comes with a recent blockhash
 *     already baked in, so `nonceAdvance` cannot be instruction 0 and the
 *     exactly-once argument in lib/nonce.ts evaporates.
 *   - Simulate-then-assert before signing. We will not blind-sign a swap.
 *
 * The instruction path gives all three, at the cost of compiling the message
 * ourselves. That cost is in lib/deliver.ts and is worth paying.
 *
 * Two Jupiter defaults are traps and both are overridden here: `slippageBps`
 * defaults to 500 (5% silently given away) and `wrapAndUnwrapSol` defaults to
 * true (irrelevant for USDC→stock, and it adds instructions).
 */
import {
  AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
  type AccountMeta,
} from "@solana/web3.js";
import { connection } from "../solana.js";
import { priceImpactBps } from "../money.js";
import {
  SwapUnavailable,
  type BuildRequest,
  type QuoteRequest,
  type SwapInstructions,
  type SwapProvider,
  type SwapQuote,
} from "./types.js";

const DEFAULT_BASE = "https://lite-api.jup.ag";

interface JupQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string;
  routePlan?: { swapInfo?: { label?: string } }[];
}

interface JupIx {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}

interface JupSwapInstructions {
  computeBudgetInstructions?: JupIx[];
  setupInstructions?: JupIx[];
  swapInstruction: JupIx;
  cleanupInstruction?: JupIx;
  otherInstructions?: JupIx[];
  addressLookupTableAddresses?: string[];
  error?: string;
}

export class JupiterProvider implements SwapProvider {
  readonly name = "jupiter";
  readonly isRealMarket = true;

  constructor(
    private readonly baseUrl = process.env.JUPITER_API_URL ?? DEFAULT_BASE,
    private readonly apiKey = process.env.JUPITER_API_KEY
  ) {}

  private headers(): Record<string, string> {
    return this.apiKey ? { "x-api-key": this.apiKey } : {};
  }

  async quote(req: QuoteRequest): Promise<SwapQuote> {
    const url =
      `${this.baseUrl}/swap/v1/quote` +
      `?inputMint=${req.inputMint.toBase58()}` +
      `&outputMint=${req.outputMint.toBase58()}` +
      `&amount=${req.amountRaw}` +
      `&slippageBps=${req.slippageBps}` +
      `&swapMode=ExactIn` +
      // Direct routes only would be simpler to reason about but routinely
      // prices worse on these pairs; the impact ceiling is the real guard.
      `&restrictIntermediateTokens=true`;

    const res = await fetch(url, { headers: this.headers() });
    if (res.status === 429) {
      throw new SwapUnavailable(
        "RATE_LIMITED",
        `Jupiter rate-limited the quote. The keyless tier is 1 RPS; set JUPITER_API_KEY.`
      );
    }
    if (!res.ok) {
      throw new SwapUnavailable(
        "PROVIDER_ERROR",
        `Jupiter quote ${res.status}: ${(await res.text()).slice(0, 200)}`
      );
    }

    const q = (await res.json()) as JupQuote & { error?: string };
    if (q.error || !q.outAmount) {
      throw new SwapUnavailable("NO_ROUTE", `Jupiter found no route: ${q.error ?? "empty quote"}`);
    }

    return {
      inputMint: q.inputMint,
      outputMint: q.outputMint,
      inAmountRaw: BigInt(q.inAmount),
      outAmountRaw: BigInt(q.outAmount),
      // Jupiter's own on-chain floor. We enforce a second, oracle-derived floor
      // in deliver.ts — they fail differently, so both are kept.
      minOutRaw: BigInt(q.otherAmountThreshold),
      priceImpactBps: priceImpactBps(q.priceImpactPct),
      routeLabel:
        (q.routePlan ?? [])
          .map((r) => r.swapInfo?.label)
          .filter(Boolean)
          .join(" → ") || "unknown route",
      raw: q,
    };
  }

  async build(req: BuildRequest): Promise<SwapInstructions> {
    const res = await fetch(`${this.baseUrl}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.headers() },
      body: JSON.stringify({
        quoteResponse: req.quote.raw,
        userPublicKey: req.payer.toBase58(),
        // THE reason we are on this endpoint: output goes straight to the
        // buyer, so swap and delivery commit together.
        destinationTokenAccount: req.destinationTokenAccount.toBase58(),
        wrapAndUnwrapSol: false,
        // We build the message ourselves (nonce first), so let Jupiter create
        // any missing token accounts rather than assuming they exist.
        dynamicComputeUnitLimit: true,
        // Priority fees are added by us alongside the nonce instruction; asking
        // Jupiter for them here would put a compute-budget instruction in a
        // position we do not control.
        prioritizationFeeLamports: 0,
      }),
    });

    if (!res.ok) {
      throw new SwapUnavailable(
        "PROVIDER_ERROR",
        `Jupiter swap-instructions ${res.status}: ${(await res.text()).slice(0, 200)}`
      );
    }
    const body = (await res.json()) as JupSwapInstructions;
    if (body.error || !body.swapInstruction) {
      throw new SwapUnavailable("PROVIDER_ERROR", `Jupiter: ${body.error ?? "no swap instruction"}`);
    }

    const tables = await this.fetchLookupTables(body.addressLookupTableAddresses ?? []);

    // `otherInstructions` carries things like referral setup. Keep them in
    // setup order rather than dropping them: omitting one produces a swap that
    // simulates fine and fails on-chain.
    const setup = [...(body.otherInstructions ?? []), ...(body.setupInstructions ?? [])].map(toIx);

    // Jupiter's compute-budget instructions are discarded deliberately: the
    // message we compile puts nonceAdvance first and its own budget second, and
    // a duplicate ComputeBudget instruction is a hard transaction error.
    const cuLimit = readComputeUnitLimit(body.computeBudgetInstructions ?? []) ?? 400_000;

    return {
      setup,
      swap: toIx(body.swapInstruction),
      cleanup: body.cleanupInstruction ? [toIx(body.cleanupInstruction)] : [],
      lookupTables: tables,
      computeUnitLimit: cuLimit,
    };
  }

  private async fetchLookupTables(addresses: string[]): Promise<AddressLookupTableAccount[]> {
    if (addresses.length === 0) return [];
    const conn = connection();
    const infos = await conn.getMultipleAccountsInfo(addresses.map((a) => new PublicKey(a)));
    const out: AddressLookupTableAccount[] = [];
    infos.forEach((info, i) => {
      if (!info) return; // a table that vanished simply is not used
      out.push(
        new AddressLookupTableAccount({
          key: new PublicKey(addresses[i]!),
          state: AddressLookupTableAccount.deserialize(info.data),
        })
      );
    });
    return out;
  }
}

function toIx(ix: JupIx): TransactionInstruction {
  const keys: AccountMeta[] = ix.accounts.map((a) => ({
    pubkey: new PublicKey(a.pubkey),
    isSigner: a.isSigner,
    isWritable: a.isWritable,
  }));
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys,
    data: Buffer.from(ix.data, "base64"),
  });
}

/**
 * Pull the CU limit out of Jupiter's compute-budget instructions so we can
 * reuse their estimate without reusing their instruction.
 *
 * `SetComputeUnitLimit` is discriminator byte 0x02 followed by a u32 LE.
 */
function readComputeUnitLimit(ixs: JupIx[]): number | null {
  for (const ix of ixs) {
    const data = Buffer.from(ix.data, "base64");
    if (data.length >= 5 && data[0] === 2) return data.readUInt32LE(1);
  }
  return null;
}
