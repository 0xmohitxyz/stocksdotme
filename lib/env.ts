/**
 * Typed access to configuration, and the one place `.env` is parsed.
 *
 * No dependency on dotenv's side effects: scripts and the worker both need this
 * before any framework has booted, and a silent "the variable wasn't loaded
 * yet" is the kind of bug that deploys to the wrong chain.
 *
 * Two rules:
 *   1. `requireEnv` throws with the variable's NAME and what it is for. A
 *      missing config value should never surface as `undefined` three frames
 *      deeper.
 *   2. Secret values are never returned by the summariser. `summarise()` is
 *      built for logs and prints lengths, not contents.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export type Environment = "testnet" | "mainnet";

/** Anything matching this is redacted from every log and summary. */
const SECRET_NAME = /PRIVATE_KEY|MNEMONIC|SECRET|API_KEY|ADMIN_TOKEN|PASSWORD|KEYPAIR/i;

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    out[key] = line
      .slice(eq + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

let cached: Record<string, string> | null = null;

/**
 * Everything from `.env` plus the real process environment, with the process
 * winning — so `FOO=bar npm run …` overrides the file, which is what anyone
 * would expect.
 */
export function env(): Record<string, string> {
  if (cached) return cached;
  let fromFile: Record<string, string> = {};
  try {
    fromFile = parseDotenv(readFileSync(resolve(PROJECT_ROOT, ".env"), "utf8"));
  } catch {
    // No .env is legitimate in CI or on a host with real environment variables.
  }
  const fromProcess: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) fromProcess[k] = v;
  cached = { ...fromFile, ...fromProcess };
  return cached;
}

export function optionalEnv(name: string, fallback?: string): string | undefined {
  const v = env()[name];
  return v && v.length > 0 ? v : fallback;
}

/**
 * @param purpose why this value is needed, shown in the error. Worth writing:
 *                the person hitting it is usually not the person who added it.
 */
export function requireEnv(name: string, purpose?: string): string {
  const v = env()[name];
  if (!v) {
    throw new Error(
      `${name} is not set${purpose ? ` — needed to ${purpose}` : ""}. ` +
        `See .env.example and copy it to .env.`
    );
  }
  return v;
}

export function requireNumber(name: string, purpose?: string): number {
  const raw = requireEnv(name, purpose);
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got ${JSON.stringify(raw)}`);
  return n;
}

/** "testnet" | "mainnet". Persisted on every order so records can never mix. */
export function environment(): Environment {
  const v = optionalEnv("ENVIRONMENT", "testnet");
  if (v !== "testnet" && v !== "mainnet") {
    throw new Error(`ENVIRONMENT must be "testnet" or "mainnet", got ${JSON.stringify(v)}`);
  }
  return v;
}

export const isMainnet = () => environment() === "mainnet";

/** Solana cluster implied by the environment, unless overridden. */
export function cluster(): "devnet" | "mainnet-beta" {
  const v = optionalEnv("CLUSTER", isMainnet() ? "mainnet-beta" : "devnet");
  if (v !== "devnet" && v !== "mainnet-beta") {
    throw new Error(`CLUSTER must be "devnet" or "mainnet-beta", got ${JSON.stringify(v)}`);
  }
  return v;
}

/**
 * Loud consistency checks. Cheap to run at startup, and each one is a mistake
 * that would otherwise show up as lost money rather than an error.
 */
export function assertConsistent(): void {
  const problems: string[] = [];

  if (isMainnet()) {
    if (cluster() !== "mainnet-beta") {
      problems.push(`ENVIRONMENT=mainnet but CLUSTER=${cluster()}`);
    }
    if (optionalEnv("CHAIN_ID") !== "8453") {
      problems.push(`ENVIRONMENT=mainnet but CHAIN_ID=${optionalEnv("CHAIN_ID")}, expected 8453`);
    }
    // Receipt mode exists only because the testnet Diamond settles in a token
    // Circle will not burn. On mainnet it must be off, and the contract is
    // deployed to enforce that — this catches a misconfigured .env earlier.
    const usdc = optionalEnv("USDC_ADDRESS")?.toLowerCase();
    const reserve = optionalEnv("BRIDGE_RESERVE_TOKEN")?.toLowerCase();
    if (usdc && reserve && usdc !== reserve) {
      problems.push("on mainnet BRIDGE_RESERVE_TOKEN must equal USDC_ADDRESS (no receipt mode)");
    }
    if (optionalEnv("IRIS_API_URL")?.includes("sandbox")) {
      problems.push("ENVIRONMENT=mainnet but IRIS_API_URL points at the sandbox");
    }
  } else {
    if (optionalEnv("CHAIN_ID") === "8453") {
      problems.push("CHAIN_ID=8453 (Base mainnet) with ENVIRONMENT=testnet");
    }
    if (cluster() === "mainnet-beta" && optionalEnv("ALLOW_MAINNET_SOLANA_ON_TESTNET") !== "1") {
      problems.push(
        "CLUSTER=mainnet-beta with ENVIRONMENT=testnet — real funds. " +
          "Set ALLOW_MAINNET_SOLANA_ON_TESTNET=1 if that is deliberate."
      );
    }
  }

  if (problems.length) {
    throw new Error(`Inconsistent configuration:\n  - ${problems.join("\n  - ")}`);
  }
}

/** Config as safe log lines: secrets reduced to a length. */
export function summarise(): string[] {
  const e = env();
  const interesting = Object.keys(e).filter(
    (k) =>
      /^(ENVIRONMENT|CHAIN_ID|CLUSTER|BASE_|DIAMOND|USDC|BRIDGE_|TOKEN_MESSENGER|STOCKS_|TREASURY_|SOLANA_|IRIS_|JUPITER_|PYTH_|MOCK_MINT_|DATABASE_URL|NEXT_PUBLIC_)/.test(
        k
      ) || SECRET_NAME.test(k)
  );
  return interesting.sort().map((k) => {
    const v = e[k] ?? "";
    return `${k.padEnd(30)} ${SECRET_NAME.test(k) ? `set (${v.length} chars, hidden)` : v}`;
  });
}
