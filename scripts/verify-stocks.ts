/**
 * Verify the stock registry and the Token-2022 module against mainnet reality.
 *
 * Run this before any mainnet demo. It checks four things that silently rot:
 *
 *   1. Every mint is really Token-2022 with the decimals we recorded.
 *   2. The live scaledUiAmount multiplier, so display math is calibrated.
 *   3. Liquidity, against what lib/stocks.ts claims — it moves, and the order
 *      size cap is derived from it.
 *   4. The Pyth oracle price agrees with the DEX price. Disagreement means the
 *      oracle floor would reject every swap, or worse, wave through a bad one.
 *
 * It also demonstrates the wrong-program-id footgun concretely, by deriving
 * both ATAs for the same wallet and showing they differ.
 *
 *   npm run verify:stocks
 */
import { Connection, PublicKey, clusterApiUrl } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { STOCKS, maxOrderRawFor, USDC_MINT, TOKEN_2022_PROGRAM_ID } from "../lib/stocks.js";
import { readMintSafety, stockAta } from "../lib/token2022.js";
import { effectiveMultiplier, uiSharesFromRaw, formatUsdc } from "../lib/money.js";
import { fetchReferencePrices, assertPriceSane, referenceFloorRaw } from "../lib/oracle.js";

const RPC = process.env.SOLANA_MAINNET_RPC_URL ?? clusterApiUrl("mainnet-beta");
const JUP = process.env.JUPITER_API_URL ?? "https://lite-api.jup.ag";
const HERMES = process.env.PYTH_HERMES_URL ?? "https://hermes.pyth.network";

/** An arbitrary well-known wallet, only used to demonstrate ATA derivation. */
const SAMPLE_WALLET = new PublicKey("2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9");

const FAIL: string[] = [];
const WARN: string[] = [];

async function jupQuote(outputMint: string, usdcRaw: bigint) {
  const url =
    `${JUP}/swap/v1/quote?inputMint=${USDC_MINT.mainnet}&outputMint=${outputMint}` +
    `&amount=${usdcRaw}&slippageBps=75&restrictIntermediateTokens=true`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Jupiter ${r.status}: ${(await r.text()).slice(0, 120)}`);
  return (await r.json()) as { outAmount: string; priceImpactPct: string; routePlan: unknown[] };
}

async function jupTokenInfo(mint: string) {
  const r = await fetch(`${JUP}/tokens/v2/search?query=${mint}`);
  if (!r.ok) throw new Error(`Jupiter tokens ${r.status}`);
  const arr = (await r.json()) as {
    id: string;
    decimals: number;
    tokenProgram: string;
    usdPrice: number;
    liquidity: number;
  }[];
  return arr.find((t) => t.id === mint);
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  console.log(`RPC: ${RPC}\n`);

  // ── The footgun, shown rather than asserted ─────────────────────────
  const aapl = STOCKS[0]!;
  const mintPk = new PublicKey(aapl.mint);
  const right = stockAta(mintPk, SAMPLE_WALLET);
  const wrong = getAssociatedTokenAddressSync(
    mintPk,
    SAMPLE_WALLET,
    false,
    TOKEN_PROGRAM_ID, // the DEFAULT — i.e. what you get by forgetting
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  console.log("ATA derivation (why lib/token2022.ts exists)");
  console.log(`  Token-2022 (correct): ${right.toBase58()}`);
  console.log(`  classic    (WRONG):   ${wrong.toBase58()}`);
  if (right.equals(wrong)) {
    FAIL.push("Token-2022 and classic ATA derivations matched — impossible; check the library.");
  } else {
    console.log(`  → different addresses. Delivering to the classic one burns the order.\n`);
  }

  // ── Per-stock checks ────────────────────────────────────────────────
  const probe = 10_000_000n; // $10 probe order

  // One batched call: the free Jupiter tier is 1 RPS.
  let refs = new Map<string, Awaited<ReturnType<typeof fetchReferencePrices>> extends Map<string, infer V> ? V : never>();
  try {
    refs = await fetchReferencePrices(STOCKS.map((s) => s.mint));
  } catch (e) {
    WARN.push(`reference prices unavailable: ${(e as Error).message}`);
  }

  for (const s of STOCKS) {
    console.log(`── ${s.symbol} (${s.name}) ${"─".repeat(Math.max(0, 44 - s.symbol.length))}`);
    const mint = new PublicKey(s.mint);

    try {
      const safety = await readMintSafety(conn, mint);

      if (safety.decimals !== s.decimals) {
        FAIL.push(`${s.symbol}: decimals ${safety.decimals} on-chain, registry says ${s.decimals}`);
      }
      if (!safety.scaledUiAmount) {
        WARN.push(`${s.symbol}: no scaledUiAmount extension — display math assumes one`);
      }

      const mult = safety.scaledUiAmount ? effectiveMultiplier(safety.scaledUiAmount) : 1;
      console.log(`  decimals:        ${safety.decimals}   multiplier: ${mult}`);
      console.log(
        `  paused:          ${safety.paused ? "YES ⛔" : "no"}` +
          `   transferHook: ${safety.hasTransferHook ? "SET ⛔" : "none"}`
      );
      console.log(
        `  permanentDelegate: ${safety.permanentDelegate ? "yes (disclose)" : "no"}` +
          `   freezeAuthority: ${safety.freezeAuthority ? "yes" : "no"}`
      );
      if (safety.paused) FAIL.push(`${s.symbol}: mint is PAUSED — not deliverable`);
      if (safety.hasTransferHook) FAIL.push(`${s.symbol}: transfer hook set — not deliverable`);

      // ── liquidity + price cross-check ──────────────────────────────
      const info = await jupTokenInfo(s.mint);
      if (!info) {
        WARN.push(`${s.symbol}: Jupiter has no token info`);
      } else {
        if (info.tokenProgram !== TOKEN_2022_PROGRAM_ID) {
          FAIL.push(`${s.symbol}: tokenProgram is ${info.tokenProgram}, expected Token-2022`);
        }
        const drift = ((info.liquidity - s.liquidityUsd) / s.liquidityUsd) * 100;
        console.log(
          `  liquidity:       $${Math.round(info.liquidity).toLocaleString()} ` +
            `(registry $${Math.round(s.liquidityUsd).toLocaleString()}, ${drift >= 0 ? "+" : ""}${drift.toFixed(0)}%)`
        );
        if (Math.abs(drift) > 40) {
          WARN.push(
            `${s.symbol}: liquidity moved ${drift.toFixed(0)}% — update liquidityUsd in lib/stocks.ts`
          );
        }
        console.log(`  max order:       $${formatUsdc(maxOrderRawFor(s))}`);

        // Reference vs DEX — exactly the comparison the delivery preflight
        // makes, so a gap here means deliveries would be refused.
        const ref = refs.get(s.mint);
        if (!ref) {
          WARN.push(`${s.symbol}: no reference price — the price guard would refuse to quote`);
        } else {
          console.log(
            `  price:           DEX $${ref.dexUsd.toFixed(2)} vs reference $${ref.referenceUsd.toFixed(2)} ` +
              `(${ref.gapBps >= 0 ? "+" : ""}${(ref.gapBps / 100).toFixed(3)}%, ` +
              `ref ${Math.round((Date.now() - ref.updatedAt.getTime()) / 1000)}s old)`
          );
          try {
            assertPriceSane(ref, s, 200);
            const floor = referenceFloorRaw(probe, ref, s.decimals, 200);
            console.log(`  $10 floor:       raw ${floor} (reference − 200bps)`);
          } catch (e) {
            WARN.push(`${s.symbol}: price guard would reject — ${(e as Error).message}`);
          }
        }
      }

      // ── a real routable quote ──────────────────────────────────────
      try {
        const q = await jupQuote(s.mint, probe);
        const outRaw = BigInt(q.outAmount);
        const shares = uiSharesFromRaw(outRaw, safety.decimals, mult);
        console.log(
          `  $10 buys:        ${shares.toFixed(6)} shares (raw ${outRaw}) ` +
            `via ${q.routePlan.length} hop(s), impact ${(Number(q.priceImpactPct) * 100).toFixed(3)}%`
        );
      } catch (e) {
        FAIL.push(`${s.symbol}: no Jupiter route for a $10 order: ${(e as Error).message}`);
      }
    } catch (e) {
      FAIL.push(`${s.symbol}: ${(e as Error).message}`);
    }
    console.log();
  }

  // ── Market hours, for the UI banner ─────────────────────────────────
  try {
    const r = await fetch(`${HERMES}/v2/price_feeds?query=AAPL`);
    const feeds = (await r.json()) as {
      id: string;
      market_hours?: { is_open: boolean; next_open: number | null };
    }[];
    const equity = feeds.find((f) => f.id === STOCKS[0]!.pyth.equity.replace(/^0x/, ""));
    if (equity?.market_hours) {
      const open = equity.market_hours.is_open;
      console.log(
        `US equity market: ${open ? "OPEN" : "CLOSED"}` +
          (open || !equity.market_hours.next_open
            ? ""
            : ` (reopens ${new Date(equity.market_hours.next_open * 1000).toISOString()})`)
      );
      if (!open) {
        console.log(
          "  xStocks still trade 24/7 on-chain, but the issuer mints/redeems only\n" +
            "  24/5, so off-hours AMM prices can drift from the real share. The UI\n" +
            "  must say so, and the oracle floor must stay on."
        );
      }
    }
  } catch {
    WARN.push("could not read market hours from Hermes");
  }

  // ── Verdict ─────────────────────────────────────────────────────────
  console.log("\n" + "═".repeat(60));
  for (const w of WARN) console.log(`⚠️  ${w}`);
  for (const f of FAIL) console.log(`❌ ${f}`);
  if (!FAIL.length && !WARN.length) console.log("✅ registry and Token-2022 module agree with mainnet");
  else if (!FAIL.length) console.log(`\n✅ no failures, ${WARN.length} warning(s)`);
  if (FAIL.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
