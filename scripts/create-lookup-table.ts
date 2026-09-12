/**
 * Create the Address Lookup Table that makes `receive_message` fit.
 *
 * A CCTP V2 message is ~377 bytes and the instruction touches 18 unique
 * accounts, which puts a legacy transaction at ~1264 bytes against Solana's
 * 1232-byte cap. That is not a tuning problem — dropping the compute-budget
 * instruction saves about 9 bytes — so the account keys have to live in a
 * lookup table, where each costs 1 byte instead of 32.
 *
 * The 15 accounts in the table are fixed per (cluster, USDC mint, source
 * domain), so this runs ONCE and the address goes in .env. Creating it costs
 * about 0.0025 SOL of rent, paid by the treasury.
 *
 *   npm run lut:create        # create, or show the existing one
 *   npm run lut:create -- --show
 */
import {
  AddressLookupTableProgram,
  Connection,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  clusterApiUrl,
  type TransactionInstruction,
} from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { optionalEnv, requireEnv, cluster } from "../lib/env.js";
import { USDC_MINT } from "../lib/stocks.js";
import {
  CCTP_DOMAIN,
} from "../lib/cctp.js";
import {
  deriveReceiveMessageAccounts,
  fetchFeeRecipient,
  staticAccountsForLookupTable,
} from "../lib/cctpSolana.js";

const SHOW_ONLY = process.argv.includes("--show");

function treasuryKeypair(): Keypair {
  const path = resolve(process.cwd(), `keys/treasury-${cluster()}.json`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
}

async function main(): Promise<void> {
  const c = cluster();
  const conn = new Connection(optionalEnv("SOLANA_RPC_URL") ?? clusterApiUrl(c), "confirmed");
  const payer = treasuryKeypair();
  const usdcMint = new PublicKey(c === "mainnet-beta" ? USDC_MINT.mainnet : USDC_MINT.devnet);
  const remoteToken = requireEnv("BRIDGE_RESERVE_TOKEN", "derive the CCTP token pair");

  const feeRecipient = await fetchFeeRecipient(conn);
  const accounts = deriveReceiveMessageAccounts(
    usdcMint,
    String(CCTP_DOMAIN.base),
    remoteToken,
    Buffer.alloc(32), // usedNonce is excluded from the table
    feeRecipient
  );
  const addresses = staticAccountsForLookupTable(accounts);

  console.log(`Cluster:  ${c}`);
  console.log(`Payer:    ${payer.publicKey.toBase58()}`);
  console.log(`\n${addresses.length} static accounts:`);
  for (const a of addresses) console.log(`  ${a.toBase58()}`);

  const existing = optionalEnv("CCTP_LOOKUP_TABLE");
  if (existing) {
    const info = await conn.getAddressLookupTable(new PublicKey(existing));
    if (info.value) {
      const have = info.value.state.addresses.map((a) => a.toBase58());
      const missing = addresses.filter((a) => !have.includes(a.toBase58()));
      console.log(`\nExisting table ${existing}`);
      console.log(`  holds ${have.length} addresses, ${missing.length} of ours missing`);
      if (missing.length === 0) {
        console.log(`\n✅ already complete — nothing to do`);
        return;
      }
      console.log(`  missing: ${missing.map((m) => m.toBase58()).join(", ")}`);
    } else {
      console.log(`\n⚠️  CCTP_LOOKUP_TABLE=${existing} does not exist on ${c}`);
    }
  }

  if (SHOW_ONLY) {
    console.log(`\n--show given; nothing created.`);
    return;
  }

  const bal = await conn.getBalance(payer.publicKey);
  if (bal < 5_000_000) {
    throw new Error(
      `Treasury has ${bal / 1e9} SOL; creating a lookup table needs ~0.0025 SOL plus fees.`
    );
  }

  // ── Create ──────────────────────────────────────────────────────────
  const slot = await conn.getSlot("finalized");
  const [createIx, tableAddress] = AddressLookupTableProgram.createLookupTable({
    authority: payer.publicKey,
    payer: payer.publicKey,
    recentSlot: slot,
  });
  const extendIx = AddressLookupTableProgram.extendLookupTable({
    payer: payer.publicKey,
    authority: payer.publicKey,
    lookupTable: tableAddress,
    addresses,
  });

  const send = async (ixs: TransactionInstruction[]): Promise<string> => {
    const { blockhash } = await conn.getLatestBlockhash("finalized");
    const msg = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: ixs,
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    tx.sign([payer]);
    const sig = await conn.sendTransaction(tx, { skipPreflight: false });
    await conn.confirmTransaction(sig, "confirmed");
    return sig;
  };

  console.log(`\nCreating lookup table ${tableAddress.toBase58()}…`);
  console.log(`  create+extend: ${await send([createIx, extendIx])}`);

  // A table is only usable once it has been active for a slot, so confirm the
  // contents before handing the address over as ready to use.
  const info = await conn.getAddressLookupTable(tableAddress);
  const stored = info.value?.state.addresses.length ?? 0;
  console.log(`  stored ${stored}/${addresses.length} addresses`);
  if (stored !== addresses.length) {
    throw new Error(`table holds ${stored} addresses, expected ${addresses.length}`);
  }

  console.log(`\n✅ put this in .env:\n   CCTP_LOOKUP_TABLE=${tableAddress.toBase58()}`);
  console.log(
    `\n   A lookup table needs one slot to become usable. If the next\n` +
      `   transaction complains the table is not found, retry in a second.`
  );
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
