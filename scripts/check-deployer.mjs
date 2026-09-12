/**
 * Confirm the deploy environment is usable WITHOUT ever printing a secret.
 *
 * Prints which .env keys are set (names and lengths only), the address derived
 * from the deploy key, its balance, and whether that key is the Diamond
 * super-admin — which decides whether we can self-register the integrator or
 * must wait on a whitelist request.
 */
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import { createPublicClient, http, formatEther, getAddress } from "viem";
import { baseSepolia, base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";

const ROOT = new URL("..", import.meta.url).pathname;

/** Names that must never be echoed, even partially. */
const SECRET = /PRIVATE_KEY|MNEMONIC|SECRET|API_KEY|ADMIN_TOKEN|PASSWORD/i;

function loadEnv(path) {
  const out = {};
  try {
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      out[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
    }
  } catch {
    return null;
  }
  return out;
}

const fileEnv = loadEnv(`${ROOT}.env`);
if (!fileEnv) {
  console.error(`❌ no .env at ${ROOT}.env — copy .env.example and fill it in`);
  process.exit(1);
}
const env = { ...fileEnv, ...process.env };

console.log("── .env ──────────────────────────────────────────────────");
for (const [k, v] of Object.entries(fileEnv)) {
  if (!v) continue;
  console.log(`  ${k.padEnd(28)} ${SECRET.test(k) ? `set (${v.length} chars, hidden)` : v}`);
}

const key = env.DEPLOYER_PRIVATE_KEY;
if (!key) {
  console.error("\n❌ DEPLOYER_PRIVATE_KEY is not set");
  process.exit(1);
}

let account;
try {
  account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
} catch (e) {
  console.error(`\n❌ DEPLOYER_PRIVATE_KEY is not a usable EVM key: ${e.shortMessage ?? e.message}`);
  console.error(`   ${describeKeyFormat(key)}`);
  console.error(
    "\n   An EVM deploy key is 32 bytes of hex — 64 characters, or 66 with 0x.\n" +
      "   Export it from the wallet that holds your Base Sepolia ETH."
  );
  process.exit(1);
}

/**
 * Say what a rejected key actually looks like, so the fix is obvious. Reports
 * only shape — length, encoding, decoded size — never key material. For a
 * Solana keypair it reports the PUBLIC key, which is not a secret and is the
 * fastest way to recognise which account was pasted.
 */
function describeKeyFormat(v) {
  const bits = [`It is ${v.length} characters.`];

  if (/^(0x)?[0-9a-fA-F]+$/.test(v)) {
    bits.push(`Read as hex that is ${v.replace(/^0x/, "").length / 2} bytes, not 32.`);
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

const chainId = Number(env.CHAIN_ID ?? 84532);
const chain = chainId === 8453 ? base : baseSepolia;
const rpc = env.BASE_SEPOLIA_RPC || env.BASE_RPC_URL || chain.rpcUrls.default.http[0];
const client = createPublicClient({ chain, transport: http(rpc) });

console.log("\n── deployer ──────────────────────────────────────────────");
console.log(`  RPC        ${rpc}`);
const liveChain = await client.getChainId();
console.log(`  chainId    ${liveChain}${liveChain === chainId ? "" : `  ⚠️  .env says ${chainId}`}`);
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

// Is this key the Diamond super-admin? If so we self-register and skip the
// whitelist wait entirely.
const diamond = env.DIAMOND_ADDRESS;
if (diamond) {
  console.log("\n── Diamond ───────────────────────────────────────────────");
  console.log(`  address    ${getAddress(diamond)}`);
  const code = await client.getCode({ address: getAddress(diamond) });
  console.log(`  has code   ${code && code !== "0x" ? "yes" : "NO ⚠️  wrong address?"}`);

  let found = false;
  for (const fn of ["superAdmin", "owner", "contractOwner"]) {
    try {
      const admin = await client.readContract({
        address: getAddress(diamond),
        abi: [
          { name: fn, type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
        ],
        functionName: fn,
      });
      const isUs = admin.toLowerCase() === account.address.toLowerCase();
      console.log(`  ${fn}()  ${admin}${isUs ? "  ← that's us ✅" : ""}`);
      if (isUs) {
        console.log("  → we can self-register the integrator; no whitelist wait.");
      } else {
        console.log("  → not super-admin, so registration needs a whitelist request.");
      }
      found = true;
      break;
    } catch {
      /* try the next accessor */
    }
  }
  if (!found) {
    console.log("  (no readable admin accessor — registration will need a whitelist request)");
  }
}
