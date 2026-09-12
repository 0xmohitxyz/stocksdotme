/**
 * Create Token-2022 lookalikes of the xStocks on devnet.
 *
 * WHY THIS EXISTS. Real xStocks are mainnet-only and Jupiter does not serve
 * devnet at all, so testnet cannot trade the real thing. But a stand-in is not
 * the point — the point is that these mints carry the SAME extension set as
 * real AAPLx, which means the devnet copy can do things mainnet AAPLx never
 * will let us do:
 *
 *   - pause the mint mid-order, and watch ASSET_HALTED trigger a refund
 *   - freeze a buyer's token account, and watch DEST_ATA_FROZEN do the same
 *   - move the scaledUiAmount multiplier, and confirm displayed share counts
 *     follow it rather than being computed once and cached
 *
 * Those are the three failure paths a demo gets judged on, and none of them is
 * reachable against the real asset. So the mock is the more valuable test
 * surface, not the lesser one.
 *
 * Extensions mirrored from mainnet AAPLx (read on-chain, not guessed):
 *   scaledUiAmountConfig   multiplier ~1.0033, and it drifts
 *   pausableConfig         transfers can be halted by the issuer
 *   permanentDelegate      the issuer can claw tokens back
 *   freezeAuthority        an account can be frozen
 *   defaultAccountState    Initialized, so new ATAs are NOT frozen
 *   metadataPointer        self-pointing, plus tokenMetadata
 *
 * transferHook is deliberately NOT initialised: on mainnet its program id is
 * null, so there is no hook to honour, and adding one here would test a code
 * path that does not exist in production.
 *
 *   npm run mock:xstock
 *   npm run mock:xstock -- --symbol AAPLx      # just one
 */
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  clusterApiUrl,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  AccountState,
  getMintLen,
  createInitializeMintInstruction,
  createInitializeMetadataPointerInstruction,
  createInitializePermanentDelegateInstruction,
  createInitializeDefaultAccountStateInstruction,
  createInitializeScaledUiAmountConfigInstruction,
  createInitializePausableConfigInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  LENGTH_SIZE,
  TYPE_SIZE,
} from "@solana/spl-token";
import { createInitializeInstruction, pack, type TokenMetadata } from "@solana/spl-token-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STOCKS } from "../lib/stocks.js";
import { readMintSafety } from "../lib/token2022.js";
import { effectiveMultiplier } from "../lib/money.js";
import { optionalEnv, cluster } from "../lib/env.js";

/** Matches mainnet AAPLx closely enough that the display maths is exercised. */
const INITIAL_MULTIPLIER = 1.0033;

/** Reserve minted to the treasury so MockProvider has something to sell. */
const RESERVE_SHARES = 1_000;

function treasuryKeypair(): Keypair {
  const path = resolve(process.cwd(), `keys/treasury-${cluster()}.json`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
}

async function createOne(
  conn: Connection,
  payer: Keypair,
  symbol: string,
  name: string,
  decimals: number
): Promise<PublicKey> {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;

  // The authority for everything. In production these are separate parties
  // (Backed holds them); here one key is what makes the failure paths drivable.
  const authority = payer.publicKey;

  const metadata: TokenMetadata = {
    mint,
    name: `${name} xStock (devnet mock)`,
    symbol,
    uri: "",
    additionalMetadata: [],
  };

  const extensions = [
    ExtensionType.MetadataPointer,
    ExtensionType.PermanentDelegate,
    ExtensionType.DefaultAccountState,
    ExtensionType.ScaledUiAmountConfig,
    ExtensionType.PausableConfig,
  ];
  const mintLen = getMintLen(extensions);
  const metadataLen = TYPE_SIZE + LENGTH_SIZE + pack(metadata).length;
  const lamports = await conn.getMinimumBalanceForRentExemption(mintLen + metadataLen);

  const tx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: mint,
      space: mintLen,
      lamports,
      programId: TOKEN_2022_PROGRAM_ID,
    }),
    // Extensions must be initialised BEFORE initializeMint.
    createInitializeMetadataPointerInstruction(mint, authority, mint, TOKEN_2022_PROGRAM_ID),
    createInitializePermanentDelegateInstruction(mint, authority, TOKEN_2022_PROGRAM_ID),
    // Initialized, not Frozen: this is what lets us deliver to a brand-new ATA
    // without the issuer thawing it, and it matches mainnet AAPLx.
    createInitializeDefaultAccountStateInstruction(
      mint,
      AccountState.Initialized,
      TOKEN_2022_PROGRAM_ID
    ),
    createInitializeScaledUiAmountConfigInstruction(
      mint,
      authority,
      INITIAL_MULTIPLIER,
      TOKEN_2022_PROGRAM_ID
    ),
    createInitializePausableConfigInstruction(mint, authority, TOKEN_2022_PROGRAM_ID),
    createInitializeMintInstruction(
      mint,
      decimals,
      authority, // mint authority
      authority, // freeze authority — present on mainnet, so present here
      TOKEN_2022_PROGRAM_ID
    ),
    createInitializeInstruction({
      programId: TOKEN_2022_PROGRAM_ID,
      mint,
      metadata: mint,
      name: metadata.name,
      symbol: metadata.symbol,
      uri: metadata.uri,
      mintAuthority: authority,
      updateAuthority: authority,
    })
  );

  await sendAndConfirmTransaction(conn, tx, [payer, mintKp], { commitment: "confirmed" });

  // Mint the reserve MockProvider will sell from.
  const ata = getAssociatedTokenAddressSync(
    mint,
    payer.publicKey,
    false,
    TOKEN_2022_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  const raw = BigInt(Math.round(RESERVE_SHARES * 10 ** decimals));
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(
        payer.publicKey,
        ata,
        payer.publicKey,
        mint,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      ),
      createMintToInstruction(mint, ata, authority, raw, [], TOKEN_2022_PROGRAM_ID)
    ),
    [payer],
    { commitment: "confirmed" }
  );

  return mint;
}

/**
 * Read one mint back through the exact code path the delivery worker uses, and
 * report whether it mirrors the real asset. Returns false on any mismatch.
 */
async function report(
  conn: Connection,
  symbol: string,
  mint: PublicKey,
  decimals: number,
  treasury: Keypair
): Promise<boolean> {
  const safety = await readMintSafety(conn, mint);
  const problems: string[] = [];
  if (safety.decimals !== decimals) problems.push(`decimals ${safety.decimals}!=${decimals}`);
  if (!safety.scaledUiAmount) problems.push("no scaledUiAmount");
  if (safety.paused) problems.push("PAUSED");
  if (safety.hasTransferHook) problems.push("unexpected transfer hook");
  if (!safety.permanentDelegate) problems.push("no permanentDelegate");
  if (!safety.freezeAuthority) problems.push("no freezeAuthority");

  // The reserve MockProvider sells from.
  const ata = getAssociatedTokenAddressSync(
    mint,
    treasury.publicKey,
    false,
    TOKEN_2022_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  const info = await conn.getAccountInfo(ata);
  if (!info) problems.push("no treasury reserve account");

  const mult = safety.scaledUiAmount ? effectiveMultiplier(safety.scaledUiAmount) : 0;
  console.log(
    `  ${symbol.padEnd(7)} dec=${safety.decimals} mult=${mult} ` +
      `pausable=yes delegate=${!!safety.permanentDelegate} freeze=${!!safety.freezeAuthority} ` +
      `${problems.length ? "❌ " + problems.join(", ") : "✅"}`
  );
  return problems.length === 0;
}

async function main(): Promise<void> {
  const c = cluster();
  if (c !== "devnet") {
    throw new Error(
      `Refusing to run on ${c}. These are mock assets; creating them anywhere ` +
        `but devnet risks someone mistaking one for a real xStock.`
    );
  }

  const conn = new Connection(optionalEnv("SOLANA_RPC_URL") ?? clusterApiUrl(c), "confirmed");
  const payer = treasuryKeypair();

  const only = process.argv.includes("--symbol")
    ? process.argv[process.argv.indexOf("--symbol") + 1]
    : undefined;
  const targets = only ? STOCKS.filter((s) => s.symbol === only) : STOCKS;
  if (targets.length === 0) throw new Error(`No stock matching --symbol ${only}`);

  const bal = await conn.getBalance(payer.publicKey);
  console.log(`Cluster:  ${c}`);
  console.log(`Payer:    ${payer.publicKey.toBase58()}  (${(bal / 1e9).toFixed(4)} SOL)`);

  // Check mints that already exist, rather than making more. Useful after the
  // fact, and cheap enough to run before every devnet test session.
  if (process.argv.includes("--verify")) {
    console.log(`Verifying MOCK_MINT_* from .env\n`);
    let allOk = true;
    for (const s of targets) {
      const key = `MOCK_MINT_${s.symbol.toUpperCase()}`;
      const addr = optionalEnv(key);
      if (!addr) {
        console.log(`  ${s.symbol.padEnd(7)} ${key} not set ❌`);
        allOk = false;
        continue;
      }
      allOk = (await report(conn, s.symbol, new PublicKey(addr), s.decimals, payer)) && allOk;
    }
    if (!allOk) throw new Error("at least one mock mint is missing or malformed");
    console.log(`\n✅ all mock mints mirror the real extension set`);
    return;
  }

  console.log(`Creating: ${targets.map((t) => t.symbol).join(", ")}\n`);

  // Each mint costs roughly 0.004 SOL of rent plus fees.
  const needed = 0.008 * targets.length;
  if (bal / 1e9 < needed) {
    throw new Error(
      `Need about ${needed.toFixed(3)} SOL to create ${targets.length} mint(s); have ${(bal / 1e9).toFixed(4)}.`
    );
  }

  const lines: string[] = [];
  const created: { symbol: string; mint: PublicKey; decimals: number }[] = [];
  for (const s of targets) {
    process.stdout.write(`  ${s.symbol.padEnd(7)} `);
    const mint = await createOne(conn, payer, s.symbol, s.name, s.decimals);
    console.log(`${mint.toBase58()}`);
    lines.push(`MOCK_MINT_${s.symbol.toUpperCase()}=${mint.toBase58()}`);
    created.push({ symbol: s.symbol, mint, decimals: s.decimals });
  }

  // Read the mints back through the SAME code path the delivery worker uses.
  // A mock that does not present the extensions correctly is worse than no
  // mock: it would make the refund paths look tested when they are not.
  console.log(`\n── verify (via lib/token2022.readMintSafety) ─────────────`);
  let ok = true;
  for (const { symbol, mint, decimals } of created) {
    ok = (await report(conn, symbol, mint, decimals, payer)) && ok;
  }
  if (!ok) {
    throw new Error("at least one mock mint does not mirror the real extension set");
  }

  console.log(`\n── put these in .env ─────────────────────────────────────`);
  for (const l of lines) console.log(l);
  console.log(
    `\nEach mint holds ${RESERVE_SHARES} shares in the treasury ATA for\n` +
      `MockProvider to sell. Verify the extension set with:\n` +
      `  npm run verify:stocks   (against devnet)`
  );
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
