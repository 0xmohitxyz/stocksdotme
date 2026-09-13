/**
 * Who decides which token the Diamond settles in, and can we change it?
 *
 * The question comes up because our Base Sepolia deployment runs in receipt
 * mode: the Diamond pays us a mock token, and we burn real Circle USDC from a
 * reserve instead. That looks like a workaround we chose, so it is worth
 * establishing whether it is one we could simply stop needing.
 *
 * This reads the answer off the chain rather than off our own notes.
 *
 *   npx tsx scripts/check-settlement-token.ts
 */
import { createPublicClient, http, getAddress, erc20Abi, formatUnits } from "viem";
import { baseSepolia } from "viem/chains";
import { optionalEnv, requireEnv } from "../lib/env.js";

/** Circle's TokenMinter — the authority on what CCTP will and will not burn. */
const TOKEN_MINTER = getAddress("0xb43db544E2c27092c107639Ad201b3dEfAbcF192");
const BURN_LIMITS_ABI = [
  {
    name: "burnLimitsPerMessage",
    type: "function",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

/** Whatever getter the Diamond exposes for its settlement token. */
const DIAMOND_ABI = [
  { name: "usdc", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "getUsdc", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "usdcToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

const INTEGRATOR_ABI = [
  { name: "usdc", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "bridgeReserveToken", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "receiptMode", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
] as const;

async function main(): Promise<void> {
  const client = createPublicClient({
    chain: baseSepolia,
    transport: http(optionalEnv("BASE_RPC_URL") ?? "https://sepolia.base.org"),
  });

  const diamond = getAddress(requireEnv("DIAMOND_ADDRESS"));
  const integrator = getAddress(requireEnv("STOCKS_INTEGRATOR_ADDRESS"));

  console.log(`Base Sepolia\n`);

  // ── What does the Diamond settle in? ────────────────────────────────
  let diamondUsdc: string | null = null;
  for (const fn of ["usdc", "getUsdc", "usdcToken"] as const) {
    try {
      diamondUsdc = (await client.readContract({
        address: diamond,
        abi: DIAMOND_ABI,
        functionName: fn,
      })) as string;
      console.log(`Diamond ${diamond}`);
      console.log(`  settles in  ${diamondUsdc}   (read via ${fn}())`);
      break;
    } catch {
      /* try the next spelling */
    }
  }
  if (!diamondUsdc) {
    console.log(`Diamond ${diamond}`);
    console.log(`  settles in  <no public getter> — using our configured USDC_ADDRESS`);
    diamondUsdc = requireEnv("USDC_ADDRESS");
  }

  const label = async (addr: string) => {
    try {
      const [sym, dec] = await Promise.all([
        client.readContract({ address: getAddress(addr), abi: erc20Abi, functionName: "symbol" }),
        client.readContract({ address: getAddress(addr), abi: erc20Abi, functionName: "decimals" }),
      ]);
      return `${sym} (${dec}dp)`;
    } catch {
      return "unreadable";
    }
  };

  console.log(`  which is    ${await label(diamondUsdc)}`);

  // ── Will Circle burn it? ────────────────────────────────────────────
  // This is the whole question. A token CCTP refuses cannot be bridged, no
  // matter what our contract does with it.
  const burnable = async (addr: string) =>
    client.readContract({
      address: TOKEN_MINTER,
      abi: BURN_LIMITS_ABI,
      functionName: "burnLimitsPerMessage",
      args: [getAddress(addr)],
    });

  const settleLimit = await burnable(diamondUsdc);
  console.log(
    `  CCTP burn   ${settleLimit === 0n ? "REFUSED (burnLimitsPerMessage == 0)" : `up to ${formatUnits(settleLimit, 6)} per message`}`
  );

  // ── What our integrator is configured to do about it ────────────────
  const [ourUsdc, reserve, receipt] = await Promise.all([
    client.readContract({ address: integrator, abi: INTEGRATOR_ABI, functionName: "usdc" }),
    client.readContract({ address: integrator, abi: INTEGRATOR_ABI, functionName: "bridgeReserveToken" }),
    client.readContract({ address: integrator, abi: INTEGRATOR_ABI, functionName: "receiptMode" }),
  ]);
  const reserveLimit = await burnable(reserve);
  const held = await client.readContract({
    address: reserve,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [integrator],
  });

  console.log(`\nStocksIntegrator ${integrator}`);
  console.log(`  usdc (settlement)     ${ourUsdc}  ${await label(ourUsdc)}`);
  console.log(`  bridgeReserveToken    ${reserve}  ${await label(reserve)}`);
  console.log(
    `  reserve CCTP burn     ${reserveLimit === 0n ? "REFUSED" : `up to ${formatUnits(reserveLimit, 6)} per message`}`
  );
  console.log(`  reserve held here     ${formatUnits(held, 6)}`);
  console.log(`  receiptMode           ${receipt}  (derived: bridgeReserveToken != usdc)`);

  // ── The verdict ─────────────────────────────────────────────────────
  console.log(`\n${"═".repeat(60)}`);
  if (settleLimit === 0n) {
    console.log(
      `The settlement token is chosen by P2P.me's Diamond, not by us. This one\n` +
        `is a mock that Circle's TokenMinter will not burn, and no setting on our\n` +
        `contract can change what a contract we do not own pays out.\n\n` +
        `So on Base Sepolia there are exactly two options:\n\n` +
        `  a) burn the settlement token  → every bridge attempt fails closed,\n` +
        `                                  and CCTP is never exercised on testnet\n` +
        `  b) receipt mode               → settlement is recorded as a receipt and\n` +
        `                                  an equal amount of REAL Circle testnet\n` +
        `                                  USDC is burned from a reserve\n\n` +
        `We ship (b), which is why the bridge is proven rather than assumed.\n\n` +
        `ON MAINNET THE QUESTION DISAPPEARS. The Base Diamond settles in canonical\n` +
        `Circle USDC, so usdc == bridgeReserveToken, receiptMode is false, and no\n` +
        `reserve is needed. The deploy script REFUSES a mainnet deployment where\n` +
        `the two differ, so this cannot be carried across by accident.`
    );
  } else {
    console.log(
      `The settlement token IS CCTP-burnable. Receipt mode is unnecessary here —\n` +
        `redeploy with bridgeReserveToken == usdc and the reserve requirement goes\n` +
        `away entirely.`
    );
  }
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
