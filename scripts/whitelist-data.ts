/**
 * Gather every value the P2P.me "Whitelist request" issue template asks for.
 *
 * Reads them off-chain and on-chain rather than from notes, because reviewers
 * independently recompile the merged commit and compare the bytecode hash — a
 * transcription error here wastes a review round trip.
 *
 *   npm run whitelist:data
 */
import {
  createPublicClient,
  http,
  getAddress,
  keccak256,
  formatUnits,
  type Hex,
} from "viem";
import { baseSepolia, base } from "viem/chains";
import { optionalEnv, requireEnv } from "../lib/env.js";

const ABI = [
  { name: "proxyImpl", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "diamond", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "usdc", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "tokenMessenger", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "bridgeReserveToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "treasuryUsdcAta", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  { name: "solanaDomain", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint32" }] },
  { name: "txLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "dailyTxCountLimit", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "receiptMode", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
] as const;

async function main(): Promise<void> {
  const addr = getAddress(requireEnv("STOCKS_INTEGRATOR_ADDRESS", "fill the whitelist request"));
  const chainId = Number(optionalEnv("CHAIN_ID", "84532"));
  const isMainnet = chainId === 8453;
  const chain = isMainnet ? base : baseSepolia;
  const client = createPublicClient({
    chain,
    transport: http(optionalEnv("BASE_RPC_URL") ?? chain.rpcUrls.default.http[0]),
  });

  const read = <T>(fn: string) =>
    client.readContract({ address: addr, abi: ABI, functionName: fn } as never) as Promise<T>;

  // The hash reviewers recompute. keccak256 of the RUNTIME bytecode, which is
  // what `cast code <addr> | cast keccak` produces.
  const code = (await client.getCode({ address: addr })) as Hex;
  if (!code || code === "0x") throw new Error(`no code at ${addr} on chain ${chainId}`);
  const bytecodeHash = keccak256(code);

  const [proxyImpl, owner, diamond, usdc, tokenMessenger, reserve, ata, domain, txLimit, daily, receipt] =
    await Promise.all([
      read<string>("proxyImpl"),
      read<string>("owner"),
      read<string>("diamond"),
      read<string>("usdc"),
      read<string>("tokenMessenger"),
      read<string>("bridgeReserveToken"),
      read<string>("treasuryUsdcAta"),
      read<number>("solanaDomain"),
      read<bigint>("txLimit"),
      read<bigint>("dailyTxCountLimit"),
      read<boolean>("receiptMode"),
    ]);

  const explorer = isMainnet ? "basescan.org" : "sepolia.basescan.org";
  const network = isMainnet ? "base" : "baseSepolia";

  console.log(`## Integrator

- **Name**: StocksIntegrator (stocks.me)
- **Source path**: \`contracts/integrators/stocksme/StocksIntegrator.sol\`
- **Merged commit SHA**: <FILL AFTER THE PR IS MERGED UPSTREAM>

## Deployment

- **Network**: \`${network}\`
- **Deployed address**: \`${addr}\`
- **Deployer address**: \`${owner}\`
- **Constructor args used**:
  1. diamond              \`${diamond}\`
  2. usdc (settlement)    \`${usdc}\`
  3. tokenMessenger       \`${tokenMessenger}\`
  4. bridgeReserveToken   \`${reserve}\`
  5. treasuryUsdcAta      \`${ata}\`
  6. solanaDomain         \`${domain}\`
  7. txLimit              \`${txLimit}\` (${formatUnits(txLimit, 6)} USDC)
  8. dailyTxCountLimit    \`${daily}\`
- **Block / tx hash of deployment**: <FILL — see note below>

## Verification

- **Etherscan / Basescan link**: https://${explorer}/address/${addr}#code  <!-- must show VERIFIED source -->
- **Sourcify link** (optional):
- **Runtime bytecode hash**: \`${bytecodeHash}\`
- **Pinned proxyImpl**: \`${proxyImpl}\`

## Operational params

- **Expected \`circleId\`(s)**: <FILL — the circle(s) this integrator will pass to placeB2BOrder>
- **Owner address** (integrator owner): \`${owner}\`
- **Maintainer contact** (for incident response): <FILL>

## Pre-flight

- [ ] Bytecode hash matches the merged commit
- [ ] Etherscan source verified
- [ ] (mainnet only) Sepolia version has been live with successful E2E orders
- [ ] Any upstream allowlists have been set up  <!-- n/a: no external allowlist -->

## Notes

\`usdcThroughIntegrator\` should be registered as **\`false\`**. The onramp pins
\`recipientAddr = address(this)\` inside \`placeB2BOrder\`, so completion already
routes the purchased USDC to the integrator without the flag — the same
arrangement as ShowdownCheckoutIntegrator.

This integrator burns the settled USDC to Solana via CCTP V2 (domain ${domain},
Fast Transfer) to a fixed treasury token account pinned immutably at deploy. An
off-chain worker then swaps that USDC into a tokenized equity and delivers it to
the buyer's own Solana wallet.

\`receiptMode\` is **${receipt}** on this deployment. On Base Sepolia the Diamond
settles in a mock token that Circle's TokenMinter will not burn
(\`burnLimitsPerMessage == 0\`), so the contract burns an equal amount from a
pre-funded reserve of real Circle testnet USDC instead. It is derived, not
configurable (\`receiptMode = bridgeReserveToken != usdc\`), and the deploy
script refuses it on mainnet.

Base -> Solana CCTP has been demonstrated end to end on this configuration:
burn on Base Sepolia, Circle attestation in ~13s, \`receive_message\` on Solana
devnet, USDC received in the treasury account.
`);

  console.error(
    `\n[stderr] Still to fill in:\n` +
      `  - Merged commit SHA: the PR must be merged into p2pdotme/payment-integrators main first.\n` +
      `  - Deployment tx hash: find it on https://${explorer}/address/${owner} (the contract-creation tx).\n` +
      `  - circleId(s): ask P2P which circle to use on ${network}.\n` +
      `  - Maintainer contact.\n` +
      `  - Basescan verification: needs BASESCAN_API_KEY, then\n` +
      `      npx hardhat verify --network ${network} ${addr} \\\n` +
      `        ${diamond} ${usdc} ${tokenMessenger} ${reserve} ${ata} ${domain} ${txLimit} ${daily}\n`
  );
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
