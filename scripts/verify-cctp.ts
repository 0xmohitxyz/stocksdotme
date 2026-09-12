/**
 * Verify the Solana CCTP account derivations against a live cluster.
 *
 * Every PDA in lib/cctpSolana.ts is unguessable from first principles, and a
 * wrong seed yields a valid-looking address that simply does not exist — which
 * Solana reports as an opaque instruction failure, not a useful error. Earlier
 * in this project a plausible-but-wrong Pyth derivation was caught only by
 * checking a control account, so the same discipline applies here: prove the
 * derivations before building a transaction on them.
 *
 *   npm run verify:cctp
 */
import { Connection, PublicKey, clusterApiUrl } from "@solana/web3.js";
import {
  verifyCctpAccounts,
  fetchFeeRecipient,
  eventNonceFromMessage,
  evmAddressToBytes32,
  MESSAGE_TRANSMITTER_PROGRAM,
  TOKEN_MESSENGER_MINTER_PROGRAM,
  CCTP_SOLANA_DOMAIN,
} from "../lib/cctpSolana.js";
import { USDC_MINT } from "../lib/stocks.js";
import { optionalEnv, cluster } from "../lib/env.js";

/** Base's CCTP domain — the source side of our burns. */
const BASE_DOMAIN = "6";

async function main(): Promise<void> {
  const c = cluster();
  const rpc = optionalEnv("SOLANA_RPC_URL") ?? clusterApiUrl(c);
  const conn = new Connection(rpc, "confirmed");

  const usdcMint = new PublicKey(c === "mainnet-beta" ? USDC_MINT.mainnet : USDC_MINT.devnet);
  // The token being burned on Base: Circle USDC on Base Sepolia or mainnet.
  const remoteToken =
    optionalEnv("BRIDGE_RESERVE_TOKEN") ?? "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

  console.log(`Cluster:      ${c}`);
  console.log(`RPC:          ${rpc}`);
  console.log(`Solana domain ${CCTP_SOLANA_DOMAIN}   Base domain ${BASE_DOMAIN}`);
  console.log(`USDC mint:    ${usdcMint.toBase58()}`);
  console.log(`Remote token: ${remoteToken}`);

  // Both programs must exist before anything else is meaningful.
  console.log(`\n── programs ──────────────────────────────────────────────`);
  let programsOk = true;
  for (const [name, id] of [
    ["MessageTransmitterV2", MESSAGE_TRANSMITTER_PROGRAM],
    ["TokenMessengerMinterV2", TOKEN_MESSENGER_MINTER_PROGRAM],
  ] as const) {
    const info = await conn.getAccountInfo(id);
    const ok = !!info?.executable;
    console.log(`  ${name.padEnd(24)} ${id.toBase58()}  ${ok ? "✅" : "❌ not executable"}`);
    if (!ok) programsOk = false;
  }
  if (!programsOk) {
    throw new Error(`CCTP is not deployed on ${c}. Nothing below can work.`);
  }

  const feeRecipient = await fetchFeeRecipient(conn);
  console.log(`\n  fee recipient          ${feeRecipient.toBase58()}`);

  console.log(`\n── derived accounts ──────────────────────────────────────`);
  const checks = await verifyCctpAccounts(conn, usdcMint, BASE_DOMAIN, remoteToken);
  let failures = 0;
  for (const ch of checks) {
    const mark = ch.exists ? "✅" : ch.required ? "❌ MISSING" : "—  (derived only)";
    console.log(`  ${ch.name.padEnd(26)} ${ch.address}  ${mark}`);
    if (ch.required && !ch.exists) failures++;
  }

  // Nonce extraction, checked against its own invariant rather than a live call.
  console.log(`\n── nonce decoding ────────────────────────────────────────`);
  const fake = "0x" + "00".repeat(12) + "ab".repeat(32) + "cd".repeat(20);
  const nonce = eventNonceFromMessage(fake);
  const nonceOk = nonce.length === 32 && nonce.every((b) => b === 0xab);
  console.log(`  bytes 12..44 of a message  ${nonceOk ? "✅ extracted correctly" : "❌ wrong slice"}`);
  if (!nonceOk) failures++;

  const padded = evmAddressToBytes32(remoteToken);
  const paddedOk = padded.length === 32 && padded.subarray(0, 12).every((b) => b === 0);
  console.log(`  EVM address -> bytes32     ${paddedOk ? "✅ left-padded" : "❌ wrong padding"}`);
  if (!paddedOk) failures++;

  console.log("\n" + "═".repeat(58));
  if (failures === 0) {
    console.log(
      "✅ every required CCTP account resolves on-chain.\n" +
        "   The receive_message derivations are sound; a burn can be minted."
    );
  } else {
    console.log(
      `❌ ${failures} required account(s) missing.\n` +
        "   Do NOT submit a burn: the mint would fail and the USDC would sit\n" +
        "   unmintable until the derivation is fixed."
    );
    process.exitCode = 1;
  }
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
