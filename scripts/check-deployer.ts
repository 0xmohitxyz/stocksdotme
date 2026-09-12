/**
 * Deploy preflight: confirm the environment is usable WITHOUT printing secrets.
 *
 * Reports the config summary (secret values reduced to a length), the address
 * derived from the deploy key, its balance, and whether that key is the Diamond
 * super-admin — which decides whether we can self-register the integrator or
 * must file a whitelist request.
 *
 *   npm run check:deployer
 */
import { createPublicClient, http, formatEther, getAddress } from "viem";
import { baseSepolia, base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import bs58 from "bs58";
import { requireEnv, optionalEnv, summarise, assertConsistent } from "../lib/env.js";

/**
 * Say what a rejected key actually is, so the fix is obvious. Reports only
 * shape — length, encoding, decoded size — never key material. For a Solana
 * keypair it reports the PUBLIC key, which is not a secret and is the quickest
 * way to recognise which account was pasted by mistake.
 */
function describeKeyFormat(v: string): string {
  const bits = [`It is ${v.length} characters.`];

  if (/^(0x)?[0-9a-fA-F]+$/.test(v)) {
    bits.push(`Read as hex it is ${v.replace(/^0x/, "").length / 2} bytes, not 32.`);
  } else if (/^[1-9A-HJ-NP-Za-km-z]+$/.test(v)) {
    try {
      const bytes = bs58.decode(v);
      bits.push(`It decodes as base58 to ${bytes.length} bytes.`);
      if (bytes.length === 64) {
        bits.push(
          `That is a SOLANA keypair, not an EVM key — its public key is ` +
            `${bs58.encode(bytes.slice(32))}.`
        );
      }
    } catch {
      bits.push("It looks like base58 but does not decode.");
    }
  } else if (/^[a-z]+(\s+[a-z]+){11,23}$/.test(v.trim())) {
    bits.push("That is a mnemonic phrase — put it in MNEMONIC_KEY instead.");
  } else {
    bits.push("The encoding is unrecognised.");
  }

  return bits.join(" ");
}

async function main(): Promise<void> {
  console.log("── configuration ─────────────────────────────────────────");
  for (const line of summarise()) console.log(`  ${line}`);

  assertConsistent();

  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "deploy and configure the integrator");
  let account;
  try {
    account = privateKeyToAccount(
      (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
    );
  } catch (e) {
    throw new Error(
      `DEPLOYER_PRIVATE_KEY is not a usable EVM key: ${(e as Error).message}\n` +
        `   ${describeKeyFormat(rawKey)}\n\n` +
        `   An EVM deploy key is 32 bytes of hex — 64 characters, or 66 with 0x.\n` +
        `   Export it from the wallet holding your Base Sepolia ETH.`
    );
  }

  const chainId = Number(optionalEnv("CHAIN_ID", "84532"));
  const chain = chainId === 8453 ? base : baseSepolia;
  const rpc =
    optionalEnv("BASE_SEPOLIA_RPC") ??
    optionalEnv("BASE_RPC_URL") ??
    chain.rpcUrls.default.http[0];
  const client = createPublicClient({ chain, transport: http(rpc) });

  console.log("\n── deployer ──────────────────────────────────────────────");
  console.log(`  RPC        ${rpc}`);
  const liveChain = await client.getChainId();
  console.log(
    `  chainId    ${liveChain}${liveChain === chainId ? "" : `  ⚠️  .env says ${chainId}`}`
  );
  console.log(`  address    ${account.address}`);

  const bal = await client.getBalance({ address: account.address });
  console.log(`  balance    ${formatEther(bal)} ETH`);

  // A deploy plus four setStockEnabled calls plus verification sits well under
  // this on Base Sepolia, where gas is a rounding error.
  const MIN = 3_000_000_000_000_000n; // 0.003 ETH
  if (bal < MIN) {
    console.log(
      `\n⚠️  Low balance. Fund ${account.address} with Base Sepolia ETH:\n` +
        `      https://www.alchemy.com/faucets/base-sepolia`
    );
  } else {
    console.log("  funded     ✅");
  }

  const diamond = optionalEnv("DIAMOND_ADDRESS");
  if (!diamond) return;

  console.log("\n── Diamond ───────────────────────────────────────────────");
  const at = getAddress(diamond);
  console.log(`  address    ${at}`);
  const code = await client.getCode({ address: at });
  console.log(`  has code   ${code && code !== "0x" ? "yes" : "NO ⚠️  wrong address?"}`);

  for (const fn of ["superAdmin", "owner", "contractOwner"]) {
    try {
      const admin = (await client.readContract({
        address: at,
        abi: [
          {
            name: fn,
            type: "function",
            stateMutability: "view",
            inputs: [],
            outputs: [{ type: "address" }],
          },
        ],
        functionName: fn,
      })) as string;
      const isUs = admin.toLowerCase() === account.address.toLowerCase();
      console.log(`  ${fn}()  ${admin}${isUs ? "  ← that's us ✅" : ""}`);
      console.log(
        isUs
          ? "  → we can self-register the integrator; no whitelist wait."
          : "  → not super-admin, so registration needs a whitelist request."
      );
      return;
    } catch {
      /* try the next accessor */
    }
  }
  console.log("  (no readable admin accessor — registration will need a whitelist request)");
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
