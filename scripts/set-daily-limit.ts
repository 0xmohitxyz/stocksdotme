/**
 * Raise the integrator's daily order limit to the immutable ceiling.
 *
 * WHY THIS IS NEEDED, AND WHAT IT REVEALS. `userBuyStock` counts orders per
 * `msg.sender`:
 *
 *     userDailyCount[msg.sender][block.timestamp / 1 days]
 *
 * That is a sensible per-user limit for an integrator where the BUYER sends the
 * transaction. Ours does not: we place server-side from a hot wallet, precisely
 * so a buyer needs no EVM wallet and no Base gas. So `msg.sender` is the same
 * address for every buyer, and what the contract believes is "orders per user
 * per day" is in fact "orders per PLATFORM per day".
 *
 * With the shipped value of 5, the whole product stops after five orders in a
 * UTC day — which is exactly how it was discovered, mid-test, as a bare
 * `0x194bd314` revert.
 *
 * Raising it to `MAX_DAILY_TX_COUNT` (10) is all that can be done without a
 * redeploy, and a redeploy means re-whitelisting. It buys headroom; it does not
 * fix the modelling error. A future version should key the limit on the Solana
 * recipient (which really is per-buyer) or drop it in favour of the per-tx cap,
 * which is the control that actually binds.
 *
 *   npm run limit:raise            # to the ceiling
 *   npm run limit:raise -- --show  # report only
 */
import { createPublicClient, createWalletClient, http, getAddress } from "viem";
import { base, baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { optionalEnv, requireEnv, isMainnet } from "../lib/env.js";
import { baseExplorerUrl } from "../lib/solana.js";

const ABI = [
  { name: "dailyTxCountLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "MAX_DAILY_TX_COUNT", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "txLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    name: "getRemainingDailyCount",
    type: "function",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "setDailyTxCountLimit",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ type: "uint256" }],
    outputs: [],
  },
] as const;

async function main(): Promise<void> {
  const chain = isMainnet() ? base : baseSepolia;
  const transport = http(optionalEnv("BASE_RPC_URL") ?? chain.rpcUrls.default.http[0]);
  const client = createPublicClient({ chain, transport });

  const address = getAddress(requireEnv("STOCKS_INTEGRATOR_ADDRESS"));
  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "call an owner-only setter");
  const account = privateKeyToAccount(
    (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
  );

  const read = <T>(functionName: string, args?: unknown[]) =>
    client.readContract({ address, abi: ABI, functionName, ...(args ? { args } : {}) } as never) as Promise<T>;

  const [current, ceiling, owner, remaining] = await Promise.all([
    read<bigint>("dailyTxCountLimit"),
    read<bigint>("MAX_DAILY_TX_COUNT"),
    read<string>("owner"),
    read<bigint>("getRemainingDailyCount", [account.address]),
  ]);

  console.log(`integrator ${address}`);
  console.log(`  daily limit      ${current} (immutable ceiling ${ceiling})`);
  console.log(`  placer           ${account.address}`);
  console.log(`  remaining today  ${remaining}`);
  console.log(
    `\nNote: this counter is keyed on the PLACER, and we place every order from\n` +
      `one hot wallet — so it is a platform-wide daily cap, not a per-buyer one.`
  );

  if (process.argv.includes("--show")) return;

  if (getAddress(owner) !== getAddress(account.address)) {
    throw new Error(
      `Only the owner can change this. Owner is ${owner}, the loaded key is ` +
        `${account.address}.`
    );
  }
  if (current >= ceiling) {
    console.log(`\nAlready at the ceiling. Nothing to do.`);
    console.log(
      `\nIf you are hitting the limit, the only remaining options are to wait for\n` +
        `the UTC day to roll over, or to redeploy with the counter keyed on the\n` +
        `buyer's Solana wallet — which means re-whitelisting.`
    );
    return;
  }

  const wallet = createWalletClient({ account, chain, transport });
  console.log(`\nraising ${current} → ${ceiling}…`);

  const { request } = await client.simulateContract({
    address,
    abi: ABI,
    functionName: "setDailyTxCountLimit",
    account,
    args: [ceiling],
  });
  const hash = await wallet.writeContract(request as never);
  await client.waitForTransactionReceipt({ hash, confirmations: 1 });

  console.log(`  ${baseExplorerUrl(hash)}`);
  console.log(`  daily limit now ${await read<bigint>("dailyTxCountLimit")}`);
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
