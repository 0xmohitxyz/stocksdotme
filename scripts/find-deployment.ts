/**
 * Recover a deployed integrator's address when the deploy script lost it.
 *
 * A CREATE address is fully determined by (deployer, nonce), so we can walk
 * back from the deployer's current nonce and find the contract without an
 * explorer or a saved receipt. Each candidate is verified by reading
 * StocksIntegrator-specific state and checking we own it, so it cannot mistake
 * another contract for ours.
 *
 * This exists because it actually happened: the first Base Sepolia deploy
 * succeeded and then died reading `proxyImpl()` through a lagging public RPC.
 * Redeploying would have been the wrong move — the address is what gets
 * whitelisted.
 *
 *   npm run find:deployment
 */
import { createPublicClient, http, getContractAddress, formatUnits } from "viem";
import { baseSepolia, base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { requireEnv, optionalEnv } from "../lib/env.js";
import { STOCKS } from "../lib/stocks.js";

const ABI = [
  { name: "proxyImpl", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "diamond", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "treasuryUsdcAta", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  { name: "receiptMode", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { name: "txLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "bridgeMinFinalityThreshold", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint32" }] },
  { name: "bridgeMaxFeeBps", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "bridgeReserveToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    name: "stockEnabled",
    type: "function",
    stateMutability: "view",
    inputs: [{ type: "uint16" }],
    outputs: [{ type: "bool" }],
  },
] as const;

/** How far back to look. A deploy is always the most recent tx or close to it. */
const LOOKBACK = 12;

async function main(): Promise<void> {
  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "derive the deployer address");
  const account = privateKeyToAccount(
    (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
  );

  const chainId = Number(optionalEnv("CHAIN_ID", "84532"));
  const chain = chainId === 8453 ? base : baseSepolia;
  const client = createPublicClient({
    chain,
    transport: http(
      optionalEnv("BASE_SEPOLIA_RPC") ??
        optionalEnv("BASE_RPC_URL") ??
        chain.rpcUrls.default.http[0]
    ),
  });

  const nonce = await client.getTransactionCount({ address: account.address });
  console.log(`Deployer ${account.address}, nonce ${nonce} on chain ${chainId}`);

  const read = <T>(address: `0x${string}`, functionName: string, args?: readonly unknown[]) =>
    client.readContract({ address, abi: ABI, functionName, ...(args ? { args } : {}) } as never) as Promise<T>;

  for (let n = nonce - 1; n >= 0 && n > nonce - 1 - LOOKBACK; n--) {
    const addr = getContractAddress({ from: account.address, nonce: BigInt(n) });
    const code = await client.getCode({ address: addr });
    if (!code || code === "0x") continue;

    let owner: string;
    try {
      owner = await read<string>(addr, "owner");
    } catch {
      continue; // has code, but not our contract
    }
    if (owner.toLowerCase() !== account.address.toLowerCase()) continue;

    // The UserProxy the integrator deploys in its constructor is a CREATE from
    // the INTEGRATOR, not from us, so it never appears among these candidates.
    console.log(`\n✅ StocksIntegrator found at deployer nonce ${n}`);
    console.log(`   address        ${addr}`);
    console.log(`   proxyImpl      ${await read<string>(addr, "proxyImpl")}`);
    console.log(`   owner          ${owner}`);
    console.log(`   diamond        ${await read<string>(addr, "diamond")}`);
    console.log(`   reserve token  ${await read<string>(addr, "bridgeReserveToken")}`);
    console.log(`   receiptMode    ${await read<boolean>(addr, "receiptMode")}`);

    const onchainAta = await read<string>(addr, "treasuryUsdcAta");
    console.log(`   treasury ATA   ${onchainAta}`);

    console.log(`   txLimit        ${formatUnits(await read<bigint>(addr, "txLimit"), 6)} USDC`);

    const finality = Number(await read<number>(addr, "bridgeMinFinalityThreshold"));
    const feeBps = await read<bigint>(addr, "bridgeMaxFeeBps");
    console.log(
      `   fast transfer  finality=${finality} maxFeeBps=${feeBps} ` +
        `${finality === 1000 && feeBps > 0n ? "✅" : "⚠️  NOT engaged"}`
    );

    const enabled: number[] = [];
    for (const s of STOCKS) {
      if (await read<boolean>(addr, "stockEnabled", [s.id])) enabled.push(s.id);
    }
    console.log(
      `   stocks enabled ${enabled.length ? enabled.join(", ") : "NONE ⚠️  run npm run configure"}`
    );

    const explorer = chainId === 8453 ? "basescan.org" : "sepolia.basescan.org";
    console.log(`\n   .env:      STOCKS_INTEGRATOR_ADDRESS=${addr}`);
    console.log(`   explorer:  https://${explorer}/address/${addr}`);
    return;
  }

  throw new Error(
    `No StocksIntegrator owned by ${account.address} in the last ${LOOKBACK} nonces. ` +
      `If the deploy is older than that, raise LOOKBACK.`
  );
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
