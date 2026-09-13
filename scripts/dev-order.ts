/**
 * Drive a real order end to end without the fiat leg.
 *
 * WHY THIS EXISTS. `userBuyStock` reverts today: the P2P Diamond refuses any
 * integrator it has not whitelisted, and whitelisting is a human process with
 * an unbounded lead time. Waiting on it would block the four legs that DO work
 * — which is most of the product — so this script substitutes for the fiat leg
 * and nothing else.
 *
 * What it deliberately does NOT do is fake the money. The default path performs
 * a real CCTP burn on Base Sepolia, waits for Circle's real attestation, and
 * lets the worker submit a real `receive_message` and a real Token-2022
 * delivery. The only simulated step is "a stranger paid rupees to a merchant",
 * which is the one step no amount of local code can perform anyway.
 *
 *   npm run dev:order -- --to <solana-wallet>
 *   npm run dev:order -- --to <wallet> --stock TSLAx --usd 3
 *   npm run dev:order -- --to <wallet> --skip-burn    # spend treasury USDC directly
 *
 * `--skip-burn` jumps to MINT_CONFIRMED using USDC the treasury already holds.
 * It exercises the delivery leg in seconds instead of waiting ~15s for CCTP,
 * which is what you want when iterating on the swap; use the default when you
 * want to prove the bridge.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  getAddress,
  erc20Abi,
  parseEventLogs,
  formatUnits,
} from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAccount } from "@solana/spl-token";
import { db, applyPragmas } from "../lib/db.js";
import { assertConsistent, environment, optionalEnv, requireEnv } from "../lib/env.js";
import { connection, treasuryUsdcAta, usdcMint, baseExplorerUrl } from "../lib/solana.js";
import { buildQuote, type CurrencyCode } from "../lib/orders.js";
import { stockBySymbol, mintFor } from "../lib/stocks.js";
import { stockAta, assertIsWalletNotTokenAccount } from "../lib/token2022.js";
import { parseUsdc, formatUsdc } from "../lib/money.js";
import { transition, appendEvent } from "../lib/transition.js";
import { DEPOSIT_FOR_BURN_EVENT } from "../lib/cctp.js";
import { randomRef } from "../lib/base.js";

const TOKEN_MESSENGER_ABI = [
  {
    name: "depositForBurn",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "destinationDomain", type: "uint32" },
      { name: "mintRecipient", type: "bytes32" },
      { name: "burnToken", type: "address" },
      { name: "destinationCaller", type: "bytes32" },
      { name: "maxFee", type: "uint256" },
      { name: "minFinalityThreshold", type: "uint32" },
    ],
    outputs: [],
  },
  DEPOSIT_FOR_BURN_EVENT,
] as const;

const SOLANA_DOMAIN = 5;
const FINALITY_FAST = 1000;
const MAX_FEE_BPS = 25n;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  assertConsistent();
  await applyPragmas();

  if (environment() === "mainnet") {
    throw new Error(
      `This script substitutes for the fiat leg and must never run against mainnet. ` +
        `ENVIRONMENT=mainnet.`
    );
  }

  const to = arg("to");
  if (!to) {
    throw new Error(
      `Pass the buyer's Solana wallet: npm run dev:order -- --to <address>\n` +
        `It must be a WALLET, not a token account — we create the token account.`
    );
  }
  const symbol = arg("stock") ?? "AAPLx";
  const usd = arg("usd") ?? "2";
  const currency = (arg("currency") ?? "INR") as CurrencyCode;

  const stock = stockBySymbol(symbol);
  if (!stock) throw new Error(`Unknown stock ${symbol}.`);

  const conn = connection();
  const buyer = new PublicKey(to);
  await assertIsWalletNotTokenAccount(conn, buyer);

  const mint = new PublicKey(mintFor(stock, "testnet"));
  const destAta = stockAta(mint, buyer);
  const usdcAmountRaw = parseUsdc(usd);

  console.log(`dev order — ${environment()}`);
  console.log(`  buyer    ${buyer.toBase58()}`);
  console.log(`  stock    ${stock.symbol} (${mint.toBase58()})`);
  console.log(`  dest ATA ${destAta.toBase58()}  ← Token-2022, derived once, in one place`);
  console.log(`  amount   $${formatUsdc(usdcAmountRaw)}`);

  const quote = await buildQuote(stock.id, usd, currency);
  if (quote.blocked) throw new Error(`Refusing to create the order: ${quote.blocked}`);
  console.log(
    `  quote    ~${quote.estimatedShares.toFixed(6)} ${stock.symbol} ` +
      `@ $${quote.referenceUsd.toFixed(2)} (estimate)`
  );
  for (const w of quote.warnings) console.log(`  ⚠ ${w}`);

  // ── The order row ──────────────────────────────────────────────────
  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const ref = randomRef();

  await db.order.create({
    data: {
      id,
      ref,
      state: "DRAFT",
      environment: environment(),
      stockId: stock.id,
      symbol: stock.symbol,
      mint: mint.toBase58(),
      decimals: stock.decimals,
      currency,
      fiatAmount: quote.approxFiat.replace(/,/g, ""),
      usdcAmountRaw,
      solanaAddress: buyer.toBase58(),
      destAta: destAta.toBase58(),
      quoteSnapshot: JSON.stringify(quote),
    },
  });
  await db.$transaction((tx) =>
    appendEvent(tx, {
      orderId: id,
      toState: "DRAFT",
      kind: "order.created",
      actor: "script:dev-order",
      dedupeKey: "order.created",
      publicMessage: `Order for $${formatUsdc(usdcAmountRaw)} of ${stock.symbol}.`,
      data: { dev: true, reason: "fiat leg substituted — integrator not whitelisted yet" },
    })
  );

  console.log(`\n  order    ${id}`);
  console.log(`  watch    http://localhost:3000/order/${id}`);

  await transition({
    orderId: id,
    from: "DRAFT",
    to: "PLACING_FIAT",
    kind: "order.placing",
    actor: "script:dev-order",
  });
  await transition({
    orderId: id,
    from: "PLACING_FIAT",
    to: "AWAITING_FIAT",
    kind: "order.placed",
    actor: "script:dev-order",
    publicMessage: "Scan the QR and pay. You have not been charged yet.",
  });

  if (flag("skip-burn")) {
    await skipBurn(id, usdcAmountRaw);
  } else {
    await realBurn(id, usdcAmountRaw);
  }

  console.log(`\nNow start the worker if it is not already running:\n  npm run worker\n`);
}

/**
 * The honest path: a real CCTP burn, so the worker's attestation and mint legs
 * do real work against Circle.
 *
 * Burns from the deployer wallet rather than through the integrator, because
 * the integrator's burn can only be triggered by the Diamond and we are not
 * registered. Everything downstream of the burn is identical either way — the
 * integrator's own burn path is covered by the contract tests.
 */
async function realBurn(orderId: string, amountRaw: bigint): Promise<void> {
  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "sign the burn on Base");
  const account = privateKeyToAccount(
    (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
  );
  const burnToken = getAddress(requireEnv("BRIDGE_RESERVE_TOKEN"));
  const tokenMessenger = getAddress(requireEnv("TOKEN_MESSENGER"));

  const client = createPublicClient({
    chain: baseSepolia,
    transport: http(optionalEnv("BASE_RPC_URL") ?? "https://sepolia.base.org"),
  });
  const wallet = createWalletClient({
    account,
    chain: baseSepolia,
    transport: http(optionalEnv("BASE_RPC_URL") ?? "https://sepolia.base.org"),
  });

  const balance = await client.readContract({
    address: burnToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (balance < amountRaw) {
    throw new Error(
      `The burn wallet holds ${formatUnits(balance, 6)} USDC, needs ${formatUnits(amountRaw, 6)}. ` +
        `Top up at https://faucet.circle.com (Base Sepolia).`
    );
  }

  const allowance = await client.readContract({
    address: burnToken,
    abi: erc20Abi,
    functionName: "allowance",
    args: [account.address, tokenMessenger],
  });
  if (allowance < amountRaw) {
    console.log(`\n[1/2] approve…`);
    const hash = await wallet.writeContract({
      address: burnToken,
      abi: erc20Abi,
      functionName: "approve",
      args: [tokenMessenger, amountRaw * 100n],
    });
    await client.waitForTransactionReceipt({ hash });
  }

  console.log(`[2/2] depositForBurn ${formatUnits(amountRaw, 6)} USDC → Solana (Fast)…`);
  const recipient = `0x${Buffer.from(treasuryUsdcAta().toBytes()).toString("hex")}` as `0x${string}`;
  const hash = await wallet.writeContract({
    address: tokenMessenger,
    abi: TOKEN_MESSENGER_ABI,
    functionName: "depositForBurn",
    args: [
      amountRaw,
      SOLANA_DOMAIN,
      recipient,
      burnToken,
      `0x${"00".repeat(32)}`, // destinationCaller zero ⇒ receiveMessage is permissionless
      (amountRaw * MAX_FEE_BPS) / 10_000n,
      FINALITY_FAST,
    ],
  });
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1 });
  if (receipt.status !== "success") throw new Error(`Burn ${hash} reverted.`);

  const events = parseEventLogs({ abi: TOKEN_MESSENGER_ABI, logs: receipt.logs });
  const burn = events.find((e) => e.eventName === "DepositForBurn");
  console.log(`      ${baseExplorerUrl(hash)}`);
  if (burn) console.log(`      burned ${formatUnits(burn.args.amount, 6)} USDC`);

  // Straight to BURN_CONFIRMED: the burn is what FIAT_CONFIRMED exists to
  // establish, and here we established it by performing it.
  await transition({
    orderId,
    from: "AWAITING_FIAT",
    to: "FIAT_CONFIRMED",
    kind: "fiat.confirmed",
    actor: "script:dev-order",
    publicMessage: "Payment confirmed.",
    set: { burnTxHash: hash, attempts: 0, nextAttemptAt: new Date() },
    data: { dev: true, txHash: hash },
  });
  await transition({
    orderId,
    from: "FIAT_CONFIRMED",
    to: "BURN_CONFIRMED",
    kind: "cctp.burned",
    actor: "script:dev-order",
    publicMessage: "Your dollars are on their way to Solana.",
    set: { attempts: 0, nextAttemptAt: new Date() },
  });

  console.log(`\n  → the worker will now poll Circle, submit receive_message, and deliver.`);
}

/**
 * The fast path: spend USDC the treasury already holds.
 *
 * Skips the bridge entirely, so it proves nothing about CCTP — use it only when
 * iterating on the delivery leg. It checks the balance first, because an order
 * that reaches MINT_CONFIRMED with no dollars behind it fails later and more
 * confusingly than it would here.
 */
async function skipBurn(orderId: string, amountRaw: bigint): Promise<void> {
  const held = await getAccount(connection(), treasuryUsdcAta(), "confirmed", TOKEN_PROGRAM_ID)
    .then((a) => a.amount)
    .catch(() => 0n);

  if (held < amountRaw) {
    throw new Error(
      `--skip-burn spends USDC the treasury already holds, and it has ${formatUsdc(held)} ` +
        `against an order of ${formatUsdc(amountRaw)}. Drop the flag to bridge fresh USDC, ` +
        `or lower --usd.`
    );
  }

  console.log(
    `\n  --skip-burn: treating ${formatUsdc(amountRaw)} of the treasury's existing ` +
      `${formatUsdc(held)} USDC as already bridged. THE CCTP LEG IS NOT EXERCISED.`
  );

  for (const step of [
    { from: "AWAITING_FIAT", to: "FIAT_CONFIRMED", kind: "fiat.confirmed" },
    { from: "FIAT_CONFIRMED", to: "BURN_CONFIRMED", kind: "cctp.burned" },
    { from: "BURN_CONFIRMED", to: "ATTESTATION_PENDING", kind: "cctp.attesting" },
    { from: "ATTESTATION_PENDING", to: "MINT_SUBMITTING", kind: "cctp.attested" },
    { from: "MINT_SUBMITTING", to: "MINT_CONFIRMED", kind: "cctp.minted" },
  ] as const) {
    await transition({
      orderId,
      from: step.from,
      to: step.to,
      kind: step.kind,
      actor: "script:dev-order",
      dedupeKey: `${step.kind}:skip-burn`,
      data: { dev: true, skippedBridge: true },
      ...(step.to === "MINT_CONFIRMED"
        ? { set: { mintedRaw: amountRaw, attempts: 0, nextAttemptAt: new Date() } }
        : {}),
    });
  }

  console.log(`  → the worker will now quote, sign and deliver.`);
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
