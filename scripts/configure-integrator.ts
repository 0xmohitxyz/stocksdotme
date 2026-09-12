/**
 * Bring a deployed StocksIntegrator to its intended configuration.
 *
 * Separate from the deploy, and idempotent, because the two failures are
 * different: a failed deploy means start over, a failed config step means
 * finish the job. Our first Base Sepolia deploy died on an RPC read between
 * deploying and enabling stocks, leaving a perfectly good contract that could
 * not sell anything. Re-running this fixed it without redeploying — which
 * matters, because the address is what gets whitelisted.
 *
 *   npm run configure          # apply
 *   npm run configure -- --check   # report only, exit 1 if work is pending
 */
import { createPublicClient, createWalletClient, http, getAddress, formatUnits } from "viem";
import { baseSepolia, base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { STOCKS } from "../lib/stocks.js";
import { requireEnv, optionalEnv } from "../lib/env.js";

const CHECK_ONLY = process.argv.includes("--check");

const ABI = [
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "txLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "dailyTxCountLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "receiptMode", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { name: "bridgeMinFinalityThreshold", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint32" }] },
  { name: "bridgeMaxFeeBps", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "bridgeReserveToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "unbridgedTotal", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "treasuryUsdcAta", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  {
    name: "stockEnabled",
    type: "function",
    stateMutability: "view",
    inputs: [{ type: "uint16" }],
    outputs: [{ type: "bool" }],
  },
  {
    name: "setStockEnabled",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ type: "uint16" }, { type: "bool" }],
    outputs: [],
  },
] as const;

async function main(): Promise<void> {
  const to = getAddress(
    requireEnv("STOCKS_INTEGRATOR_ADDRESS", "configure the deployed integrator")
  );
  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "sign owner-only configuration calls");
  const account = privateKeyToAccount(
    (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
  );

  const chainId = Number(optionalEnv("CHAIN_ID", "84532"));
  const chain = chainId === 8453 ? base : baseSepolia;
  const rpc =
    optionalEnv("BASE_SEPOLIA_RPC") ??
    optionalEnv("BASE_RPC_URL") ??
    chain.rpcUrls.default.http[0];

  const pub = createPublicClient({ chain, transport: http(rpc) });
  const wallet = createWalletClient({ account, chain, transport: http(rpc) });

  const read = <T>(functionName: string, args?: readonly unknown[]): Promise<T> =>
    pub.readContract({ address: to, abi: ABI, functionName, ...(args ? { args } : {}) } as never) as Promise<T>;

  console.log(`StocksIntegrator ${to}`);
  console.log(`Signer           ${account.address}`);
  console.log(`Chain            ${chainId}`);

  const owner = await read<string>("owner");
  if (owner.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error(`owner is ${owner}, not the signer — only the owner may configure`);
  }

  console.log(`\n── current state ─────────────────────────────────────────`);
  console.log(`  receiptMode      ${await read<boolean>("receiptMode")}`);
  console.log(`  bridgeReserve    ${await read<string>("bridgeReserveToken")}`);
  console.log(`  treasury ATA     ${await read<string>("treasuryUsdcAta")}`);
  console.log(`  txLimit          ${formatUnits(await read<bigint>("txLimit"), 6)} USDC`);
  console.log(`  dailyTxCount     ${await read<bigint>("dailyTxCountLimit")}`);

  // Fast Transfer needs BOTH values. Setting only the fee leaves every burn on
  // Standard (13-19 min) with no error anywhere — so assert, don't assume.
  const finality = Number(await read<number>("bridgeMinFinalityThreshold"));
  const feeBps = await read<bigint>("bridgeMaxFeeBps");
  const fastOn = finality === 1000 && feeBps > 0n;
  console.log(
    `  fast transfer    finality=${finality} maxFeeBps=${feeBps} ` +
      `${fastOn ? "✅" : "⚠️  NOT engaged — burns take 13-19 min"}`
  );
  console.log(`  unbridgedTotal   ${formatUnits(await read<bigint>("unbridgedTotal"), 6)} USDC`);

  console.log(`\n── stocks ────────────────────────────────────────────────`);
  const missing: typeof STOCKS[number][] = [];
  for (const s of STOCKS) {
    const on = await read<boolean>("stockEnabled", [s.id]);
    console.log(`  #${s.id} ${s.symbol.padEnd(7)} ${on ? "enabled" : "DISABLED"}`);
    if (!on) missing.push(s);
  }

  if (missing.length === 0) {
    console.log("\n✅ nothing to do");
    return;
  }
  if (CHECK_ONLY) {
    console.log(`\n${missing.length} stock(s) need enabling. Re-run without --check.`);
    process.exitCode = 1;
    return;
  }

  console.log(`\n── enabling ${missing.length} stock(s) ──────────────────────────`);
  for (const s of missing) {
    const hash = await wallet.writeContract({
      address: to,
      abi: ABI,
      functionName: "setStockEnabled",
      args: [s.id, true],
    });
    const receipt = await pub.waitForTransactionReceipt({ hash, confirmations: 1 });
    console.log(`  #${s.id} ${s.symbol.padEnd(7)} ${receipt.status} ${hash}`);
  }

  // Read back rather than trusting the receipts.
  console.log(`\n── verify ────────────────────────────────────────────────`);
  let ok = true;
  for (const s of STOCKS) {
    const on = await read<boolean>("stockEnabled", [s.id]);
    console.log(`  #${s.id} ${s.symbol.padEnd(7)} ${on ? "enabled ✅" : "STILL DISABLED ❌"}`);
    if (!on) ok = false;
  }
  if (!ok) process.exitCode = 1;
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
