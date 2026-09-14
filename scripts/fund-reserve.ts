/**
 * Pre-fund the integrator's CCTP burn reserve.
 *
 * WHY THIS IS A SEPARATE STEP, AND EASY TO FORGET. On Base Sepolia the Diamond
 * settles in a mock token Circle will not burn, so the contract runs in receipt
 * mode: settlement is recorded as a receipt and an equal amount of REAL Circle
 * testnet USDC is burned from a reserve held by the integrator.
 *
 * Without that reserve, a settled order completes and then fails closed into
 * `BRIDGE_UNBRIDGED`. The buyer's money is not lost — it is reserved on Base and
 * `retryBridge` is permissionless — but nothing can move until someone funds
 * this, and `retryBridge` will keep failing for exactly the same reason. It is
 * a funding step, not a configuration step, which is why it does not show up as
 * a broken setting anywhere.
 *
 *   npm run fund:reserve                # 10 USDC
 *   npm run fund:reserve -- --usdc 5
 *   npm run fund:reserve -- --check     # report only, send nothing
 *
 * Reversible: `withdrawUsdc` is owner-only and can pull back anything above
 * `unbridgedTotal`, so an over-funded reserve is recoverable.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  getAddress,
  erc20Abi,
  formatUnits,
  parseUnits,
} from "viem";
import { baseSepolia, base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { optionalEnv, requireEnv, isMainnet } from "../lib/env.js";
import { baseExplorerUrl } from "../lib/solana.js";

const INTEGRATOR_ABI = [
  { name: "receiptMode", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { name: "bridgeReserveToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "unbridgedTotal", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "txLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const chain = isMainnet() ? base : baseSepolia;
  const transport = http(optionalEnv("BASE_RPC_URL") ?? chain.rpcUrls.default.http[0]);
  const client = createPublicClient({ chain, transport });

  const integrator = getAddress(requireEnv("STOCKS_INTEGRATOR_ADDRESS"));
  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "send the reserve");
  const account = privateKeyToAccount(
    (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
  );

  const read = <T>(functionName: string) =>
    client.readContract({ address: integrator, abi: INTEGRATOR_ABI, functionName } as never) as Promise<T>;

  const [receiptMode, reserveToken, unbridged, txLimit] = await Promise.all([
    read<boolean>("receiptMode"),
    read<`0x${string}`>("bridgeReserveToken"),
    read<bigint>("unbridgedTotal"),
    read<bigint>("txLimit"),
  ]);

  const [held, walletBalance, symbol] = await Promise.all([
    client.readContract({ address: reserveToken, abi: erc20Abi, functionName: "balanceOf", args: [integrator] }),
    client.readContract({ address: reserveToken, abi: erc20Abi, functionName: "balanceOf", args: [account.address] }),
    client.readContract({ address: reserveToken, abi: erc20Abi, functionName: "symbol" }),
  ]);

  console.log(`integrator ${integrator}`);
  console.log(`  receiptMode      ${receiptMode}`);
  console.log(`  reserve token    ${reserveToken}  ${symbol}`);
  console.log(`  reserve held     ${formatUnits(held, 6)}`);
  console.log(`  unbridgedTotal   ${formatUnits(unbridged, 6)}  (claimed by orders already settled)`);
  console.log(`  free reserve     ${formatUnits(held > unbridged ? held - unbridged : 0n, 6)}`);
  console.log(`  per-order cap    ${formatUnits(txLimit, 6)}`);
  console.log(`\nfunding wallet ${account.address}`);
  console.log(`  holds            ${formatUnits(walletBalance, 6)} ${symbol}`);

  if (!receiptMode) {
    console.log(
      `\nreceiptMode is false — the settlement token IS the burn token, so no\n` +
        `reserve is needed. Nothing to do.`
    );
    return;
  }

  // The reserve has to cover what is already owed before it covers anything new.
  const shortfall = unbridged > held ? unbridged - held : 0n;
  if (shortfall > 0n) {
    console.log(
      `\n⚠ The reserve is SHORT by ${formatUnits(shortfall, 6)} against orders that have\n` +
        `  already settled. Those orders cannot bridge until this is covered.`
    );
  }

  if (process.argv.includes("--check")) {
    console.log(`\n${describeCoverage(held - unbridged, txLimit)}`);
    return;
  }

  const amount = parseUnits(arg("usdc") ?? "10", 6);
  if (walletBalance < amount) {
    throw new Error(
      `Wallet holds ${formatUnits(walletBalance, 6)} ${symbol}, tried to send ` +
        `${formatUnits(amount, 6)}. Top up at https://faucet.circle.com (Base Sepolia).`
    );
  }

  const wallet = createWalletClient({ account, chain, transport });
  console.log(`\nsending ${formatUnits(amount, 6)} ${symbol} → ${integrator}…`);

  const hash = await wallet.writeContract({
    address: reserveToken,
    abi: erc20Abi,
    functionName: "transfer",
    args: [integrator, amount],
  });
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1 });
  if (receipt.status !== "success") throw new Error(`Transfer ${hash} reverted.`);

  // Confirm by reading the balance back, not by trusting the receipt.
  const after = await client.readContract({
    address: reserveToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [integrator],
  });

  console.log(`  ${baseExplorerUrl(hash)}`);
  console.log(`  reserve now ${formatUnits(after, 6)} ${symbol}`);
  console.log(`\n${describeCoverage(after - unbridged, txLimit)}`);
  console.log(`Recoverable via withdrawUsdc (owner only, surplus above unbridgedTotal).`);
}

/**
 * What the free reserve actually buys, in plain terms.
 *
 * Dividing the reserve by the per-order cap and printing the integer is
 * tempting and wrong: a 10 USDC reserve against a 50 USDC cap reports "covers
 * 0 orders", which reads as unfunded when it will in fact cover any order up
 * to 10 USDC. The cap is a CEILING on one order, not the size orders arrive at.
 */
function describeCoverage(free: bigint, txLimit: bigint): string {
  if (free <= 0n) {
    return `The reserve is EMPTY. Any settled order will fail closed into BRIDGE_UNBRIDGED.`;
  }
  const largest = free < txLimit ? free : txLimit;
  const tenDollarOrders = free / 10_000_000n;
  return (
    `Covers one order of up to $${formatUnits(largest, 6)} ` +
    `(per-order cap is $${formatUnits(txLimit, 6)}), or about ` +
    `${tenDollarOrders} order(s) of $10.`
  );
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
