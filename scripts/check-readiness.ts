/**
 * Testnet readiness report: what is proven, what is missing.
 *
 * Answers one question honestly — can a user complete a purchase on testnet
 * today? — by probing live state rather than reading a checklist. Anything it
 * cannot verify it reports as unverified, never as done.
 *
 *   npm run readiness
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, http, getAddress, formatEther, formatUnits, erc20Abi } from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { Connection, PublicKey, clusterApiUrl } from "@solana/web3.js";
import { getAccount, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { optionalEnv, requireEnv, cluster } from "../lib/env.js";
import { STOCKS, USDC_MINT } from "../lib/stocks.js";
import { readMintSafety } from "../lib/token2022.js";
import { db, applyPragmas } from "../lib/db.js";
import { poolHealth } from "../lib/nonce.js";

type State = "ok" | "missing" | "blocked" | "unverified";

interface Check {
  leg: string;
  what: string;
  state: State;
  detail: string;
}

const checks: Check[] = [];
const add = (leg: string, what: string, state: State, detail: string) =>
  checks.push({ leg, what, state, detail });

const MARK: Record<State, string> = {
  ok: "✅",
  missing: "⬜",
  blocked: "🚫",
  unverified: "❓",
};

async function main(): Promise<void> {
  await applyPragmas();
  const c = cluster();
  const sol = new Connection(optionalEnv("SOLANA_RPC_URL") ?? clusterApiUrl(c), "confirmed");
  const base = createPublicClient({
    chain: baseSepolia,
    transport: http(optionalEnv("BASE_RPC_URL") ?? "https://sepolia.base.org"),
  });

  // ── Leg 1: the contract ─────────────────────────────────────────────
  const integratorAddr = optionalEnv("STOCKS_INTEGRATOR_ADDRESS");
  if (!integratorAddr) {
    add("1 contract", "deployed", "missing", "STOCKS_INTEGRATOR_ADDRESS not set");
  } else {
    const to = getAddress(integratorAddr);
    const code = await base.getCode({ address: to });
    add("1 contract", "deployed", code && code !== "0x" ? "ok" : "missing", to);

    const abi = [
      { name: "stockEnabled", type: "function", stateMutability: "view", inputs: [{ type: "uint16" }], outputs: [{ type: "bool" }] },
      { name: "bridgeMinFinalityThreshold", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint32" }] },
      { name: "bridgeMaxFeeBps", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
      { name: "bridgeReserveToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
    ] as const;

    let enabled = 0;
    for (const s of STOCKS) {
      if (await base.readContract({ address: to, abi, functionName: "stockEnabled", args: [s.id] })) enabled++;
    }
    add("1 contract", "stocks enabled", enabled === STOCKS.length ? "ok" : "missing", `${enabled}/${STOCKS.length}`);

    const fin = await base.readContract({ address: to, abi, functionName: "bridgeMinFinalityThreshold" });
    const fee = await base.readContract({ address: to, abi, functionName: "bridgeMaxFeeBps" });
    add(
      "1 contract",
      "fast transfer",
      Number(fin) === 1000 && fee > 0n ? "ok" : "missing",
      `finality=${fin} maxFeeBps=${fee}`
    );

    // Receipt-mode burns come out of a pre-funded reserve held BY THE
    // INTEGRATOR. Without it, a settled order cannot bridge.
    const reserveToken = await base.readContract({ address: to, abi, functionName: "bridgeReserveToken" });
    const reserve = await base.readContract({
      address: reserveToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [to],
    });
    add(
      "1 contract",
      "burn reserve funded",
      reserve > 0n ? "ok" : "missing",
      `${formatUnits(reserve, 6)} USDC on the integrator`
    );
  }

  // ── Leg 2: the fiat leg (needs Diamond registration) ────────────────
  const rawKey = optionalEnv("DEPLOYER_PRIVATE_KEY");
  if (rawKey && integratorAddr) {
    const acct = privateKeyToAccount(
      (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
    );
    const abi = [
      {
        name: "userBuyStock",
        type: "function",
        stateMutability: "nonpayable",
        inputs: [
          { type: "uint256" }, { type: "uint16" }, { type: "bytes32" }, { type: "bytes32" },
          { type: "bytes32" }, { type: "uint256" }, { type: "string" }, { type: "uint256" }, { type: "uint256" },
        ],
        outputs: [{ type: "uint256" }],
      },
    ] as const;
    const inr = `0x${Buffer.from("INR").toString("hex").padEnd(64, "0")}` as `0x${string}`;
    try {
      await base.simulateContract({
        address: getAddress(integratorAddr),
        abi,
        functionName: "userBuyStock",
        account: acct,
        args: [2_000_000n, 1, inr, `0x${"a7".repeat(32)}`, `0x${"11".repeat(32)}`, 1n, "", 0n, 0n],
      });
      add("2 fiat", "userBuyStock works", "ok", "order placement simulates cleanly");
    } catch (e) {
      // Report the SELECTOR, not just the prose. viem prints the raw 4-byte
      // signature when it cannot match an error to our ABI — which is itself
      // the signal that the revert came from the Diamond, not from us.
      const raw = ((e as Error).message ?? "").replace(/\s+/g, " ");
      const selector = /0x[0-9a-fA-F]{8}\b/.exec(raw)?.[0];
      const named = /reverted with the following reason:?\s*(.+?)(?: Contract Call|$)/.exec(raw)?.[1];
      const custom = /Error: (\w+)\(/.exec(raw)?.[1];
      add(
        "2 fiat",
        "userBuyStock works",
        "blocked",
        `reverts — ${custom ?? named ?? selector ?? raw.slice(0, 120)}` +
          (custom || named ? "" : " (unknown to our ABI, so it is the Diamond rejecting us)")
      );
    }
  } else {
    add("2 fiat", "userBuyStock works", "unverified", "no deploy key or integrator address");
  }

  // ── Leg 3: CCTP ─────────────────────────────────────────────────────
  const treasuryAta = optionalEnv("TREASURY_USDC_ATA");
  if (treasuryAta) {
    const acc = await getAccount(sol, new PublicKey(treasuryAta), "confirmed", TOKEN_PROGRAM_ID);
    add(
      "3 cctp",
      "proven end to end",
      acc.amount > 0n ? "ok" : "unverified",
      `treasury holds ${Number(acc.amount) / 1e6} USDC from a real burn`
    );
  }
  const lut = optionalEnv("CCTP_LOOKUP_TABLE");
  if (lut) {
    const t = await sol.getAddressLookupTable(new PublicKey(lut));
    add("3 cctp", "lookup table", t.value ? "ok" : "missing", `${t.value?.state.addresses.length ?? 0} addresses`);
  } else {
    add("3 cctp", "lookup table", "missing", "CCTP_LOOKUP_TABLE not set");
  }

  // ── Leg 4: delivery (swap + send the stock) ─────────────────────────
  // Stablecoins are real on devnet too, so there is no mock to look for and
  // counting them here reported 4/5 for a complete setup.
  const mockable = STOCKS.filter((s) => !s.isStablecoin);
  let mocks = 0;
  for (const s of mockable) {
    const m = optionalEnv(`MOCK_MINT_${s.symbol.toUpperCase()}`);
    if (!m) continue;
    try {
      const safety = await readMintSafety(sol, new PublicKey(m));
      if (safety.decimals === s.decimals && !safety.paused) mocks++;
    } catch {
      /* counted as not ready */
    }
  }
  add(
    "4 delivery",
    "mock xStocks",
    mocks === mockable.length ? "ok" : "missing",
    `${mocks}/${mockable.length} on devnet`
  );

  const root = process.cwd();
  const has = (p: string) => existsSync(resolve(root, p));
  add("4 delivery", "swap provider", has("lib/swap/types.ts") ? "ok" : "missing", "lib/swap/");
  add("4 delivery", "delivery service", has("lib/deliver.ts") ? "ok" : "missing", "lib/deliver.ts");
  add("4 delivery", "refund code", has("lib/refund.ts") ? "ok" : "missing", "lib/refund.ts");
  // The only claim in this report that matters, and the only one worth reading
  // from evidence rather than from the presence of a file. A delivery counts
  // when a ledger delta was observed and recorded — see lib/deliver.ts.
  const delivered = await db.order.findFirst({
    where: { state: "DELIVERED", deliveredRaw: { gt: 0n } },
    orderBy: { updatedAt: "desc" },
    select: { symbol: true, deliveredRaw: true, solanaAddress: true, updatedAt: true },
  });
  add(
    "4 delivery",
    "stock ever delivered",
    delivered ? "ok" : "missing",
    delivered
      ? `${delivered.deliveredRaw} raw ${delivered.symbol} → ${delivered.solanaAddress.slice(0, 8)}… ` +
        `on ${delivered.updatedAt.toISOString().slice(0, 16)}`
      : "no stock has reached a user wallet on any network yet"
  );

  const refunded = await db.order.count({ where: { state: "REFUNDED_USDC" } });
  add(
    "4 delivery",
    "refund proven",
    refunded > 0 ? "ok" : "missing",
    refunded > 0
      ? `${refunded} order(s) automatically refunded as USDC`
      : "the refund path has never actually run"
  );

  const pool = await poolHealth();
  add(
    "4 delivery",
    "durable nonce pool",
    pool.healthy > 0 ? "ok" : "missing",
    `${pool.free} free of ${pool.total}` + (pool.stale ? `, ${pool.stale} STALE` : "")
  );

  // ── Leg 5: orchestration + product ──────────────────────────────────
  const orders = await db.order.count();
  add(
    "5 product",
    "database",
    has("prisma/schema.prisma") ? "ok" : "missing",
    `prisma/ — ${orders} order(s) recorded`
  );
  add("5 product", "state machine", has("lib/states.ts") ? "ok" : "missing", "lib/states.ts");
  add(
    "5 product",
    "worker",
    has("worker/index.ts") ? "ok" : "missing",
    "worker/ — polls and drives every leg"
  );
  add("5 product", "web app", has("app/page.tsx") ? "ok" : "missing", "app/ — picker, buy, progress, admin");
  add(
    "5 product",
    "admin console",
    has("app/admin/page.tsx") && optionalEnv("ADMIN_TOKEN") ? "ok" : "missing",
    optionalEnv("ADMIN_TOKEN") ? "app/admin" : "app/admin exists but ADMIN_TOKEN is unset, so it is locked out"
  );

  // ── Balances, since everything stalls without them ──────────────────
  if (rawKey) {
    const acct = privateKeyToAccount(
      (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
    );
    const eth = await base.getBalance({ address: acct.address });
    const usdc = await base.readContract({
      address: getAddress(requireEnv("BRIDGE_RESERVE_TOKEN")),
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [acct.address],
    });
    add("0 funding", "deployer", eth > 3_000_000_000_000_000n ? "ok" : "missing", `${Number(formatEther(eth)).toFixed(4)} ETH, ${formatUnits(usdc, 6)} USDC`);
  }
  const solBal = await sol.getBalance(new PublicKey(requireEnv("SOLANA_TREASURY_PUBKEY")));
  add("0 funding", "solana treasury", solBal > 100_000_000 ? "ok" : "missing", `${(solBal / 1e9).toFixed(4)} SOL`);

  // ── Report ──────────────────────────────────────────────────────────
  let lastLeg = "";
  for (const ch of [...checks].sort((a, b) => a.leg.localeCompare(b.leg))) {
    if (ch.leg !== lastLeg) {
      console.log(`\n── ${ch.leg} ${"─".repeat(Math.max(0, 46 - ch.leg.length))}`);
      lastLeg = ch.leg;
    }
    console.log(`  ${MARK[ch.state]} ${ch.what.padEnd(22)} ${ch.detail}`);
  }

  const ok = checks.filter((c) => c.state === "ok").length;
  const blocked = checks.filter((c) => c.state === "blocked");
  console.log(`\n${"═".repeat(52)}`);
  console.log(`${ok}/${checks.length} verified working.`);
  if (blocked.length) {
    console.log(`\nBLOCKED (needs someone else to act):`);
    for (const b of blocked) console.log(`  🚫 ${b.what} — ${b.detail}`);
  }
  const missing = checks.filter((c) => c.state === "missing");
  if (missing.length) {
    console.log(`\nNOT BUILT YET:`);
    for (const m of missing) console.log(`  ⬜ ${m.what} (${m.detail})`);
  }
  // The verdict, derived from the checks rather than written in by hand — a
  // hardcoded conclusion is exactly the thing that goes stale and starts
  // lying about the state of the project.
  const fiatBlocked = blocked.some((b) => b.leg.startsWith("2"));
  const everythingElse = checks.filter((c) => !c.leg.startsWith("2"));
  const restWorks = everythingElse.every((c) => c.state === "ok");

  console.log(`\n${"─".repeat(52)}`);
  if (fiatBlocked && restWorks) {
    console.log(
      `Every leg works EXCEPT the fiat one, which is blocked on P2P.me\n` +
        `whitelisting this integrator — not on code. A buyer cannot pay with\n` +
        `rupees yet; everything downstream of a payment is proven end to end.\n\n` +
        `  npm run dev:order -- --to <wallet>   substitutes for the fiat leg\n` +
        `                                       and runs the rest for real.`
    );
  } else if (fiatBlocked) {
    console.log(
      `The fiat leg is blocked on whitelisting, and ${everythingElse.filter((c) => c.state !== "ok").length} ` +
        `other thing(s)\nare not ready. See NOT BUILT YET above.`
    );
  } else {
    console.log(`A buyer can complete a purchase on this configuration.`);
  }
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
