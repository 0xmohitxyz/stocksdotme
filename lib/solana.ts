/**
 * Solana connection and the treasury key.
 *
 * The treasury is a HOT key. It pays for `receiveMessage`, holds the bridged
 * USDC between the mint and the swap, and signs every delivery. Production
 * wants KMS or a Squads multisig; the mitigations we actually ship are the $50
 * per-order cap, the hourly spend breaker, and an output-mint allowlist.
 *
 * The key is read from a file under keys/ (gitignored) or from an env var, and
 * is never logged — not even its length, because a length narrows a search.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey, clusterApiUrl } from "@solana/web3.js";
import bs58 from "bs58";
import { cluster, optionalEnv, requireEnv } from "./env.js";
import { USDC_MINT } from "./stocks.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

let conn: Connection | null = null;

export function connection(): Connection {
  if (conn) return conn;
  const url = optionalEnv("SOLANA_RPC_URL") ?? clusterApiUrl(cluster());
  conn = new Connection(url, {
    commitment: "confirmed",
    // Deliveries are built, signed and broadcast by us, so a slow RPC shows up
    // as a stale transaction rather than an error. Fail fast and retry instead.
    confirmTransactionInitialTimeout: 30_000,
  });
  return conn;
}

/** USDC on the cluster we are configured for. */
export function usdcMint(): PublicKey {
  return new PublicKey(cluster() === "mainnet-beta" ? USDC_MINT.mainnet : USDC_MINT.devnet);
}

/** The treasury's USDC associated token account — the CCTP `mintRecipient`. */
export function treasuryUsdcAta(): PublicKey {
  return new PublicKey(
    requireEnv("TREASURY_USDC_ATA", "receive bridged USDC — it is pinned in the contract")
  );
}

let treasury: Keypair | null = null;

/**
 * The treasury keypair.
 *
 * Accepts the three shapes a Solana key is found in, because getting this wrong
 * at 2am costs more than the twelve lines it takes to handle all of them:
 * a JSON byte array (what `solana-keygen` writes), a base58 secret key (what
 * Phantom exports), or a path to either.
 */
export function treasuryKeypair(): Keypair {
  if (treasury) return treasury;

  const inline = optionalEnv("SOLANA_TREASURY_SECRET");
  if (inline) {
    treasury = parseSecret(inline, "SOLANA_TREASURY_SECRET");
  } else {
    const path =
      optionalEnv("SOLANA_TREASURY_KEYPAIR") ??
      resolve(PROJECT_ROOT, "keys", `treasury-${cluster()}.json`);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      throw new Error(
        `No treasury key. Expected a keypair file at ${path}, or SOLANA_TREASURY_SECRET ` +
          `in the environment. Create one with \`npm run treasury:create\`.`
      );
    }
    treasury = parseSecret(text, path);
  }

  // A mismatch here means we would sign with one key and expect balances on
  // another. Catch it at startup, not mid-delivery.
  const declared = optionalEnv("SOLANA_TREASURY_PUBKEY");
  if (declared && declared !== treasury.publicKey.toBase58()) {
    throw new Error(
      `Treasury key mismatch: the loaded key is ${treasury.publicKey.toBase58()} but ` +
        `SOLANA_TREASURY_PUBKEY says ${declared}. Refusing to run against the wrong account.`
    );
  }
  return treasury;
}

function parseSecret(raw: string, source: string): Keypair {
  const text = raw.trim();
  try {
    if (text.startsWith("[")) {
      const bytes = Uint8Array.from(JSON.parse(text) as number[]);
      return Keypair.fromSecretKey(bytes);
    }
    return Keypair.fromSecretKey(bs58.decode(text));
  } catch (e) {
    // Deliberately does not echo any part of the value.
    throw new Error(
      `Could not read a Solana keypair from ${source}: ${(e as Error).message}. ` +
        `Expected a JSON byte array or a base58 secret key.`
    );
  }
}

/** Address Lookup Table holding CCTP's fixed accounts — receiveMessage needs it. */
export function cctpLookupTable(): PublicKey | null {
  const v = optionalEnv("CCTP_LOOKUP_TABLE");
  return v ? new PublicKey(v) : null;
}

export function explorerUrl(signatureOrAddress: string, kind: "tx" | "address" = "tx"): string {
  const c = cluster();
  const suffix = c === "mainnet-beta" ? "" : `?cluster=${c}`;
  return `https://explorer.solana.com/${kind}/${signatureOrAddress}${suffix}`;
}

export function baseExplorerUrl(hashOrAddress: string, kind: "tx" | "address" = "tx"): string {
  const host = optionalEnv("CHAIN_ID") === "8453" ? "basescan.org" : "sepolia.basescan.org";
  return `https://${host}/${kind}/${hashOrAddress}`;
}
