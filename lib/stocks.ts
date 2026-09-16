/**
 * The deliverable-stock registry.
 *
 * Every value here was read from mainnet or from Pyth's Hermes API during
 * planning — none of it is guessed. Re-verify with `npm run verify:stocks`
 * before a mainnet demo; liquidity in particular moves.
 *
 * IMPORTANT: xStocks are SPL **Token-2022** (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`),
 * not classic SPL Token. Deriving an ATA without the Token-2022 program id
 * silently produces a different, valid-looking address — and delivery into the
 * void. See lib/token2022.ts, which is the only place ATAs may be derived.
 */

export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Circle USDC, classic SPL Token on both clusters. */
export const USDC_MINT = {
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
} as const;

export type Environment = "testnet" | "mainnet";

export interface Stock {
  /** Our own id. Pinned on-chain in StocksIntegrator — NEVER renumber. */
  id: number;
  symbol: string;
  name: string;
  /** Token-2022 mint on Solana mainnet. */
  mint: string;
  /** Raw mint decimals. NOT the same as displayed shares — see scaledUiAmount. */
  decimals: number;

  /**
   * Pyth feed ids (Hermes, hex).
   *
   * `oracle` prices the TOKEN WE ACTUALLY BUY and trades 24/7 — use it for the
   * pre-swap price floor. `equity` prices the underlying share and carries
   * market-hours metadata — use it only to tell the user the US market is shut
   * and spreads are wider. `redemption` is the xStock↔share rate, for display.
   */
  pyth: { oracle: string; equity: string; redemption: string };

  /** On-chain DEX liquidity in USD, measured 2026-09-12. Drives the size cap. */
  liquidityUsd: number;
  /** Hard price-impact ceiling for a single order. */
  maxImpactBps: number;
  /** Slippage we ask Jupiter for. Never leave this to Jupiter's 500bps default. */
  slippageBps: number;

  /**
   * Which SPL program owns this mint.
   *
   * xStocks are Token-2022; USDC is the classic program. The two derive
   * DIFFERENT associated token accounts for the same owner and mint, so
   * anything that touches an ATA has to know which. Defaulting this would
   * reintroduce exactly the bug lib/token2022.ts exists to prevent.
   */
  tokenProgram: "token-2022" | "token";

  /**
   * True for a stablecoin bought or sold at face value.
   *
   * Set on USDC, which is deliverable through the same fiat pipeline as a
   * stock but needs no swap: the bridged dollars ARE the asset. Everything
   * downstream — the nonce, the write-ahead, the ledger-delta check — is
   * unchanged; only the middle step differs.
   */
  isStablecoin?: boolean;
}

/**
 * Ship only the deep four. GOOGLx ($0.29M) and METAx ($0.27M) are too thin to
 * fill a demo order without embarrassing slippage.
 */
export const STOCKS: readonly Stock[] = [
  {
    id: 1,
    symbol: "AAPLx",
    name: "Apple",
    mint: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
    decimals: 8,
    pyth: {
      oracle: "0x978e6cc68a119ce066aa830017318563a9ed04ec3a0a6439010fc11296a58675",
      equity: "0x49f6b65cb1de6b10eaf75e7c03ca029c306d0357e91b5311b175084a5ad55688",
      redemption: "0x25babb83691a056fd65f879bfd7197eabd840aae741f69c87ccb31e204a979b2",
    },
    liquidityUsd: 901_377,
    maxImpactBps: 150,
    slippageBps: 75,
    tokenProgram: "token-2022",
  },
  {
    id: 2,
    symbol: "TSLAx",
    name: "Tesla",
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    decimals: 8,
    pyth: {
      oracle: "0x47a156470288850a440df3a6ce85a55917b813a19bb5b31128a33a986566a362",
      equity: "0x16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1",
      redemption: "0x997362625415627e9e3177f6c0d32f200d4a221ccadb3dddab80d6079d03ea24",
    },
    liquidityUsd: 1_247_024,
    maxImpactBps: 150,
    slippageBps: 75,
    tokenProgram: "token-2022",
  },
  {
    id: 3,
    symbol: "NVDAx",
    name: "NVIDIA",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    decimals: 8,
    pyth: {
      oracle: "0x4244d07890e4610f46bbde67de8f43a4bf8b569eebe904f136b469f148503b7f",
      equity: "0xb1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593",
      redemption: "0xb675c4e9f46d94afa9174a7df09966b77a2950970bb50a77ec8ad4fcfd8266f4",
    },
    liquidityUsd: 1_902_339,
    maxImpactBps: 150,
    slippageBps: 75,
    tokenProgram: "token-2022",
  },
  {
    id: 4,
    symbol: "SPYx",
    name: "S&P 500 ETF",
    mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    decimals: 8,
    pyth: {
      oracle: "0x2817b78438c769357182c04346fddaad1178c82f4048828fe0997c3c64624e14",
      equity: "0x19e09bb805456ada3979a7d1cbb4b6d63babc3a0f8e8a9509f68afa5c4c11cd5",
      redemption: "0x9e916cc00d292da2367646ffd6537d6b8d0c3f15e2d5891ac44aed31291811a9",
    },
    liquidityUsd: 4_545_378,
    maxImpactBps: 150,
    slippageBps: 75,
    tokenProgram: "token-2022",
  },
  {
    /*
     * USDC, bought with fiat. Not a stock, but deliverable through the same
     * pipeline — the bridged dollars ARE the asset, so the delivery leg
     * transfers instead of swapping. Everything else is unchanged: the same
     * durable nonce, the same write-ahead signature, the same ledger-delta
     * confirmation.
     *
     * Id 100 keeps stablecoins out of the 1-99 range stocks use, so the two can
     * never be confused at a glance in a log or an on-chain event. Like every
     * id here it is pinned forever.
     */
    id: 100,
    symbol: "USDC",
    name: "US Dollar",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    decimals: 6,
    // No equity behind it, so no feeds.
    pyth: { oracle: "", equity: "", redemption: "" },
    // A dollar is a dollar: no pool to drain, no impact, no slippage to allow.
    liquidityUsd: Number.MAX_SAFE_INTEGER,
    maxImpactBps: 0,
    slippageBps: 0,
    tokenProgram: "token",
    isStablecoin: true,
  },
] as const;

/**
 * Global per-order ceiling, in micro-USDC. Mirrors `StocksIntegrator.MAX_TX_LIMIT`
 * — the contract is authoritative; this exists so the UI can refuse early with a
 * readable message instead of surfacing a revert.
 */
export const MAX_ORDER_USDC_RAW = 50_000_000n; // $50

/** Never let one order eat more than this share of a pool. */
const MAX_POOL_FRACTION = 0.005; // 0.5%

/**
 * Largest order we will accept for `stock`, in micro-USDC: the lower of the
 * global cap and a fraction of the pool. Today the global cap binds for all
 * four, but that stops being true if liquidity drops — so compute it, don't
 * assume it.
 */
export function maxOrderRawFor(stock: Stock): bigint {
  const byPool = BigInt(Math.floor(stock.liquidityUsd * MAX_POOL_FRACTION * 1e6));
  return byPool < MAX_ORDER_USDC_RAW ? byPool : MAX_ORDER_USDC_RAW;
}

const BY_ID = new Map(STOCKS.map((s) => [s.id, s]));
const BY_SYMBOL = new Map(STOCKS.map((s) => [s.symbol.toLowerCase(), s]));

export function stockById(id: number): Stock | undefined {
  return BY_ID.get(id);
}

export function stockBySymbol(symbol: string): Stock | undefined {
  return BY_SYMBOL.get(symbol.toLowerCase());
}

/**
 * The mint to trade for `stock` in `env`.
 *
 * On testnet, real xStocks do not exist (they are mainnet-only, and Jupiter
 * does not serve devnet at all). `scripts/create-mock-xstock.ts` mints a
 * Token-2022 lookalike carrying the SAME extension set, and writes its address
 * into `MOCK_MINT_<SYMBOL>`. That mock is what makes the pausable / frozen-ATA
 * failure paths testable, which mainnet AAPLx never could be.
 */
export function mintFor(stock: Stock, env: Environment): string {
  // A stablecoin is real on both clusters — Circle issues USDC on devnet too —
  // so there is nothing to mock and mocking it would be worse: a fake dollar
  // would break the one asset whose whole value is that it is not fake.
  if (stock.isStablecoin) {
    return env === "mainnet" ? USDC_MINT.mainnet : USDC_MINT.devnet;
  }

  if (env === "mainnet") return stock.mint;
  const key = `MOCK_MINT_${stock.symbol.toUpperCase()}`;
  const mock = process.env[key];
  if (!mock) {
    throw new Error(
      `${key} is not set. Run scripts/create-mock-xstock.ts to create the ` +
        `devnet Token-2022 lookalike for ${stock.symbol}, then put its mint in .env.`
    );
  }
  return mock;
}
