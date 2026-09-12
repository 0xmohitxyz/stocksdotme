/**
 * Create the stocks.me Solana treasury and its USDC associated token account.
 *
 * This ATA is the CCTP `mintRecipient` and is **immutable in the deployed
 * contract**. CCTP reverts on the Solana side if the recipient token account
 * does not exist when `receiveMessage` is called — a burn naming a
 * non-existent account can never be minted, and the USDC is stranded. So the
 * account must exist BEFORE the integrator is deployed, which is why this
 * script runs first and prints the value the deploy script needs.
 *
 * USDC is a CLASSIC SPL Token (TokenkegQ…), not Token-2022 — verified on both
 * clusters. Only the xStocks are Token-2022. Deriving this ATA with the wrong
 * program id would produce a different, valid-looking address that CCTP could
 * never mint into.
 *
 *   npm run treasury:create          # devnet (default)
 *   CLUSTER=mainnet-beta npm run treasury:create
 *   npm run treasury:show            # print without changing anything
 */
import {
  Connection,
  Keypair,
  PublicKey,
  clusterApiUrl,
  LAMPORTS_PER_SOL,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  getAccount,
} from "@solana/spl-token";
import * as fs from "node:fs";
import * as path from "node:path";

const USDC_MINT: Record<string, string> = {
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  "mainnet-beta": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
};

const CLUSTER = (process.env.CLUSTER ?? "devnet") as keyof typeof USDC_MINT;
const SHOW_ONLY = process.argv.includes("--show");

const KEY_DIR = path.join(process.cwd(), "keys");
const KEY_PATH = path.join(KEY_DIR, `treasury-${CLUSTER}.json`);

/** Minimum SOL the treasury needs: ATA rent for buyers + tx fees. */
const MIN_SOL = 0.5;

function loadOrCreateKeypair(): { kp: Keypair; created: boolean } {
  if (fs.existsSync(KEY_PATH)) {
    const secret = JSON.parse(fs.readFileSync(KEY_PATH, "utf8"));
    return { kp: Keypair.fromSecretKey(Uint8Array.from(secret)), created: false };
  }
  if (SHOW_ONLY) throw new Error(`No keypair at ${KEY_PATH}. Run: npm run treasury:create`);

  const kp = Keypair.generate();
  fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY_PATH, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return { kp, created: true };
}

/** Solana addresses are base58 32-byte keys; CCTP wants raw bytes32. */
function toBytes32(pk: PublicKey): string {
  return "0x" + Buffer.from(pk.toBytes()).toString("hex");
}

async function main() {
  const mintStr = USDC_MINT[CLUSTER];
  if (!mintStr) throw new Error(`Unknown CLUSTER '${CLUSTER}' (devnet | mainnet-beta)`);
  const mint = new PublicKey(mintStr);

  const endpoint = process.env.SOLANA_RPC_URL ?? clusterApiUrl(CLUSTER as any);
  const conn = new Connection(endpoint, "confirmed");

  const { kp, created } = loadOrCreateKeypair();

  console.log("─".repeat(70));
  console.log(`Cluster:           ${CLUSTER}`);
  console.log(`RPC:               ${endpoint}`);
  console.log(`Treasury wallet:   ${kp.publicKey.toBase58()}${created ? "  (NEW)" : ""}`);
  console.log(`Keypair file:      ${KEY_PATH}`);
  console.log(`USDC mint:         ${mint.toBase58()}`);

  // Guard: USDC must be a classic SPL Token. If this ever changes, the ATA
  // derivation below is wrong and the burn would be unmintable.
  const mintInfo = await conn.getAccountInfo(mint);
  if (!mintInfo) throw new Error(`USDC mint ${mint.toBase58()} not found on ${CLUSTER}`);
  if (!mintInfo.owner.equals(TOKEN_PROGRAM_ID)) {
    throw new Error(
      `USDC mint is owned by ${mintInfo.owner.toBase58()}, expected the classic SPL Token ` +
        `program ${TOKEN_PROGRAM_ID.toBase58()}. Refusing to derive an ATA that CCTP could not mint into.`
    );
  }

  const ata = getAssociatedTokenAddressSync(
    mint,
    kp.publicKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  console.log(`Treasury USDC ATA: ${ata.toBase58()}`);
  console.log(`  as bytes32:      ${toBytes32(ata)}`);
  console.log("─".repeat(70));

  if (SHOW_ONLY) {
    const exists = await conn.getAccountInfo(ata);
    console.log(exists ? "ATA exists ✅" : "ATA does NOT exist yet ⚠️  — run without --show");
    return;
  }

  // ── Fund ────────────────────────────────────────────────────────────
  let balance = await conn.getBalance(kp.publicKey);
  console.log(`SOL balance:       ${(balance / LAMPORTS_PER_SOL).toFixed(4)}`);

  if (balance < MIN_SOL * LAMPORTS_PER_SOL) {
    if (CLUSTER !== "devnet") {
      throw new Error(
        `Treasury needs at least ${MIN_SOL} SOL for ATA rent and fees. Fund ${kp.publicKey.toBase58()} and re-run.`
      );
    }
    // The public devnet faucet is flaky and rate-limited: it fails far more
    // often than it succeeds, and usually with a generic "Internal error".
    // Retry a few times at decreasing amounts before asking for manual help.
    console.log("Requesting a devnet airdrop…");
    const amounts = [1, 0.5, 0.25] as const;
    for (let attempt = 0; attempt < 6 && balance < MIN_SOL * LAMPORTS_PER_SOL; attempt++) {
      const sol = amounts[Math.min(attempt, amounts.length - 1)] ?? 0.25;
      try {
        const sig = await conn.requestAirdrop(kp.publicKey, sol * LAMPORTS_PER_SOL);
        await conn.confirmTransaction(sig, "confirmed");
        balance = await conn.getBalance(kp.publicKey);
        console.log(`  +${sol} SOL → ${(balance / LAMPORTS_PER_SOL).toFixed(4)}`);
      } catch (e) {
        const msg = (e as Error).message.split("\n")[0];
        console.log(`  attempt ${attempt + 1} (${sol} SOL) failed: ${msg}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (balance < 0.003 * LAMPORTS_PER_SOL) {
      console.log(
        `\n⚠️  The public devnet faucet would not pay out. Fund the treasury manually:\n` +
          `      https://faucet.solana.com   →  ${kp.publicKey.toBase58()}\n` +
          `   or, with the Solana CLI:\n` +
          `      solana airdrop 1 ${kp.publicKey.toBase58()} --url devnet\n` +
          `   Then re-run: npm run treasury:create\n`
      );
    }
  }

  // ── Create the ATA (idempotent in effect: we check first) ───────────
  const existing = await conn.getAccountInfo(ata);
  if (existing) {
    const acct = await getAccount(conn, ata, "confirmed", TOKEN_PROGRAM_ID);
    console.log(`ATA already exists ✅  balance: ${Number(acct.amount) / 1e6} USDC`);
  } else {
    if (balance < 0.003 * LAMPORTS_PER_SOL) {
      throw new Error("Not enough SOL to pay ATA rent. Fund the treasury and re-run.");
    }
    console.log("Creating the USDC ATA…");
    const tx = new Transaction().add(
      createAssociatedTokenAccountInstruction(
        kp.publicKey, // payer
        ata,
        kp.publicKey, // owner
        mint,
        TOKEN_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      )
    );
    const sig = await sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" });
    console.log(`ATA created ✅  ${sig}`);
  }

  console.log("\n── Put this in the deploy environment ────────────────────────");
  console.log(`TREASURY_USDC_ATA=${ata.toBase58()}`);
  console.log(`SOLANA_TREASURY_PUBKEY=${kp.publicKey.toBase58()}`);
  console.log(
    `\nThe ATA address is IMMUTABLE in the deployed contract. Changing the\n` +
      `treasury later means redeploying the integrator and re-whitelisting it.`
  );
}

main().catch((e) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
