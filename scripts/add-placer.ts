/**
 * Add a placer wallet, and with it another ten orders a day.
 *
 * THE PROBLEM THIS WORKS AROUND. `userBuyStock` counts orders per `msg.sender`:
 *
 *     userDailyCount[msg.sender][block.timestamp / 1 days]
 *
 * That is a sensible per-buyer limit for an integrator where the BUYER sends
 * the transaction. Ours does not — removing that requirement is the entire
 * product — so every order in the system shares one `msg.sender`, and the
 * contract's "ten per user per day" is ten for EVERYONE COMBINED. One person
 * making ten small purchases locks out the whole platform until midnight UTC.
 *
 * The ceiling is `MAX_DAILY_TX_COUNT`, a constant in the deployed bytecode, so
 * it cannot be raised. `userBuyStock` is permissionless, though, so a second
 * funded address simply has its own counter. N placers, 10N orders a day, no
 * contract change and no re-whitelisting.
 *
 * THIS IS A WORKAROUND, NOT A CORRECTION. The modelling error stands: the limit
 * is meant to be per-buyer, and here it is per-hot-wallet. The real fix is to
 * place from the buyer's own Base wallet — Privy already creates one for every
 * account — which makes the counter behave exactly as the contract intends and
 * removes the cap entirely. That needs gas sponsorship, so it is the next piece
 * of work rather than this one.
 *
 * The generated key is written straight into `.env` and never printed. A
 * private key in terminal scrollback outlives the terminal.
 *
 *   npm run placer:add                 # one wallet, funded with 0.01 ETH
 *   npm run placer:add -- --count 3
 *   npm run placer:add -- --show       # report capacity, create nothing
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, formatEther, parseEther } from "viem";
import { base, baseSepolia } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { optionalEnv, requireEnv, isMainnet } from "../lib/env.js";
import { placerAccounts, remainingDailyCount, integratorAddress, INTEGRATOR_ABI } from "../lib/base.js";
import { baseExplorerUrl } from "../lib/solana.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = resolve(PROJECT_ROOT, ".env");

/** Enough for well over a day of placements at Base Sepolia gas prices. */
const FUND_ETH = "0.01";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const chain = isMainnet() ? base : baseSepolia;
  const transport = http(optionalEnv("BASE_RPC_URL") ?? chain.rpcUrls.default.http[0]);
  const client = createPublicClient({ chain, transport });

  // ── Where we stand ──────────────────────────────────────────────────
  const existing = placerAccounts();
  console.log(`placers: ${existing.length}`);

  let totalRemaining = 0n;
  for (const a of existing) {
    const [remaining, gas] = await Promise.all([
      remainingDailyCount(a.address),
      client.getBalance({ address: a.address }),
    ]);
    totalRemaining += remaining;

    // Prove it can actually place, rather than assuming. This is the claim
    // that matters: whitelisting registers the CONTRACT, not its callers, so a
    // brand-new wallet should be accepted by the Diamond with no further
    // registration. `userBuyStock` is permissionless and derives a per-caller
    // CREATE2 proxy from the already-registered proxyImpl — but that is a
    // statement about someone else's contract, and worth checking.
    const canPlace = await simulatePlacement(a.address);

    console.log(
      `  ${a.address}  ${remaining} left today, ` +
        `${Number(formatEther(gas)).toFixed(4)} ETH, ` +
        `${canPlace === true ? "can place ✅" : `CANNOT PLACE — ${canPlace}`}`
    );
  }
  console.log(`\ncapacity today: ${totalRemaining} order(s) across the whole platform`);

  if (process.argv.includes("--show")) {
    console.log(
      `\nEach additional placer adds 10 a day. The ceiling is per-sender and\n` +
        `immutable, so more senders is the only lever without a redeploy.`
    );
    return;
  }

  // ── Fund from the deployer ──────────────────────────────────────────
  const count = Math.max(1, Math.min(Number(arg("count") ?? 1), 10));
  const funderKey = requireEnv("DEPLOYER_PRIVATE_KEY", "fund a new placer");
  const funder = privateKeyToAccount(
    (funderKey.startsWith("0x") ? funderKey : `0x${funderKey}`) as `0x${string}`
  );
  const wallet = createWalletClient({ account: funder, chain, transport });

  const perWallet = parseEther(FUND_ETH);
  const funderBalance = await client.getBalance({ address: funder.address });
  // Leave the funder enough to keep placing and to pay for these transfers.
  const needed = perWallet * BigInt(count) + parseEther("0.005");
  if (funderBalance < needed) {
    throw new Error(
      `Funding wallet holds ${formatEther(funderBalance)} ETH, needs about ` +
        `${formatEther(needed)} to create ${count}. Top up at ` +
        `https://www.alchemy.com/faucets/base-sepolia`
    );
  }

  const created: string[] = [];
  for (let i = 0; i < count; i++) {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);

    const hash = await wallet.sendTransaction({
      account: funder,
      chain,
      to: account.address,
      value: perWallet,
    });
    await client.waitForTransactionReceipt({ hash, confirmations: 1 });

    created.push(key);
    console.log(`\n  + ${account.address}`);
    console.log(`    funded ${FUND_ETH} ETH  ${baseExplorerUrl(hash)}`);
  }

  // ── Persist, without printing ───────────────────────────────────────
  appendPlacerKeys(created);

  console.log(
    `\n${"═".repeat(56)}\n` +
      `Added ${created.length} placer(s) to PLACER_PRIVATE_KEYS in .env.\n` +
      `The keys were not printed — a private key in scrollback outlives the\n` +
      `terminal. They are in .env, which is gitignored.\n\n` +
      `Capacity is now about ${totalRemaining + BigInt(created.length * 10)} orders today.\n` +
      `RESTART the web app so it picks up the new keys.`
  );
}

/**
 * Append to `PLACER_PRIVATE_KEYS`, preserving whatever is already there.
 *
 * Reads and rewrites the file rather than appending a second line, because a
 * duplicate key in `.env` silently wins or loses depending on the parser and
 * the failure would look like the new placers doing nothing.
 */
function appendPlacerKeys(keys: string[]): void {
  let text = "";
  try {
    text = readFileSync(ENV_PATH, "utf8");
  } catch {
    throw new Error(`No .env at ${ENV_PATH}. Copy .env.example first.`);
  }

  const line = /^PLACER_PRIVATE_KEYS=(.*)$/m;
  const match = line.exec(text);

  // The deployer is the implicit first placer when the variable is unset, so it
  // has to be carried across explicitly or adding a second placer would REMOVE
  // the original.
  const existing = match?.[1]?.trim()
    ? match[1].trim().split(",").map((k) => k.trim()).filter(Boolean)
    : [requireEnv("DEPLOYER_PRIVATE_KEY")];

  const merged = [...existing, ...keys].join(",");

  const next = match
    ? text.replace(line, `PLACER_PRIVATE_KEYS=${merged}`)
    : `${text.trimEnd()}\n\n# Wallets that place orders on Base.\n` +
      `# The contract's daily limit is per-sender, so each wallet here adds ten\n` +
      `# orders a day. See scripts/add-placer.ts for why this exists.\n` +
      `PLACER_PRIVATE_KEYS=${merged}\n`;

  writeFileSync(ENV_PATH, next, { mode: 0o600 });
}

/**
 * Would a placement from this address succeed right now?
 *
 * Simulated, so it costs nothing and moves nothing. Returns `true`, or the
 * reason it would fail — decoded where our ABI knows the error, and as a bare
 * selector where it does not, which is itself the signal that the revert came
 * from the Diamond rather than from us.
 */
async function simulatePlacement(placer: `0x${string}`): Promise<true | string> {
  const client = createPublicClient({
    chain: isMainnet() ? base : baseSepolia,
    transport: http(optionalEnv("BASE_RPC_URL") ?? baseSepolia.rpcUrls.default.http[0]),
  });

  const inr = `0x${Buffer.from("INR").toString("hex").padEnd(64, "0")}` as `0x${string}`;
  try {
    await client.simulateContract({
      address: integratorAddress(),
      abi: INTEGRATOR_ABI,
      functionName: "userBuyStock",
      account: placer,
      args: [
        2_000_000n,
        1,
        inr,
        `0x${"a7".repeat(32)}`,
        `0x${"11".repeat(32)}`,
        1n,
        "",
        0n,
        0n,
      ] as never,
    });
    return true;
  } catch (e) {
    const raw = ((e as Error).message ?? "").replace(/\s+/g, " ");
    const named = /Error: (\w+)\(/.exec(raw)?.[1];
    const selector = /0x[0-9a-fA-F]{8}\b/.exec(raw)?.[0];
    return named ?? selector ?? raw.slice(0, 60);
  }
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
