/**
 * Prove the whole Base → Solana CCTP leg, end to end, with real money.
 *
 *   approve → depositForBurn on Base Sepolia
 *           → Circle attests
 *           → receive_message on Solana devnet
 *           → USDC lands in the treasury account
 *
 * This burns DIRECTLY from the deployer wallet rather than through
 * StocksIntegrator, which is the point: the integrator's burn can only be
 * triggered by the Diamond, and we are not registered yet. Going direct
 * exercises everything downstream of the burn — attestation, the Solana
 * instruction, the account derivations — without that dependency. The
 * integrator's own burn path is already covered by the contract tests.
 *
 * It also dumps the raw Iris payload once, which is what lets us tighten the
 * deliberately-loose parser in lib/cctp.ts against reality.
 *
 *   npm run smoke:cctp              # 2 USDC
 *   SMOKE_USDC=5 npm run smoke:cctp
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  getAddress,
  parseEventLogs,
  formatUnits,
  erc20Abi,
} from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  clusterApiUrl,

  ComputeBudgetProgram,
} from "@solana/web3.js";
import { getAccount, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { requireEnv, optionalEnv, cluster } from "../lib/env.js";
import { USDC_MINT } from "../lib/stocks.js";
import {
  CCTP_DOMAIN,
  DEPOSIT_FOR_BURN_EVENT,
  waitForAttestation,
  isReady,
  assertAttestationMatches,
} from "../lib/cctp.js";
import {
  CCTP_SOLANA_DOMAIN,
  deriveReceiveMessageAccounts,
  fetchFeeRecipient,
  eventNonceFromMessage,
  buildReceiveMessageInstruction,
  MESSAGE_TRANSMITTER_PROGRAM,
} from "../lib/cctpSolana.js";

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

const FINALITY_FAST = 1000;
/** Generous in bps, negligible in absolute terms on a 2 USDC burn. */
const MAX_FEE_BPS = 25n;

function treasuryKeypair(): Keypair {
  const path = resolve(process.cwd(), `keys/treasury-${cluster()}.json`);
  const secret = JSON.parse(readFileSync(path, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

/** base58 Solana address → the raw bytes32 CCTP wants as mintRecipient. */
function toBytes32(pk: PublicKey): `0x${string}` {
  return `0x${Buffer.from(pk.toBytes()).toString("hex")}`;
}

async function main(): Promise<void> {
  // ── Base side ───────────────────────────────────────────────────────
  const rawKey = requireEnv("DEPLOYER_PRIVATE_KEY", "sign the burn on Base");
  const account = privateKeyToAccount(
    (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`
  );
  const burnToken = getAddress(
    requireEnv("BRIDGE_RESERVE_TOKEN", "know which token CCTP should burn")
  );
  const tokenMessenger = getAddress(
    requireEnv("TOKEN_MESSENGER", "call depositForBurn")
  );
  const rpc = optionalEnv("BASE_SEPOLIA_RPC") ?? optionalEnv("BASE_RPC_URL") ?? "https://sepolia.base.org";

  const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
  const wallet = createWalletClient({ account, chain: baseSepolia, transport: http(rpc) });

  // ── Solana side ─────────────────────────────────────────────────────
  const solRpc = optionalEnv("SOLANA_RPC_URL") ?? clusterApiUrl(cluster());
  const conn = new Connection(solRpc, "confirmed");
  const treasury = treasuryKeypair();
  const usdcMint = new PublicKey(
    cluster() === "mainnet-beta" ? USDC_MINT.mainnet : USDC_MINT.devnet
  );
  const recipientAta = new PublicKey(
    requireEnv("TREASURY_USDC_ATA", "receive the minted USDC")
  );

  const amount = BigInt(Math.round(Number(optionalEnv("SMOKE_USDC", "2")) * 1e6));
  const maxFee = (amount * MAX_FEE_BPS) / 10_000n;

  console.log("─".repeat(70));
  console.log(`Burn        ${formatUnits(amount, 6)} USDC  (maxFee ${formatUnits(maxFee, 6)})`);
  console.log(`From        ${account.address}  (Base Sepolia, domain ${CCTP_DOMAIN.base})`);
  console.log(`Token       ${burnToken}`);
  console.log(`To          ${recipientAta.toBase58()}  (Solana ${cluster()}, domain ${CCTP_SOLANA_DOMAIN})`);
  console.log(`Finality    ${FINALITY_FAST} (Fast)`);
  console.log("─".repeat(70));

  // The recipient token account MUST exist, or the mint can never execute and
  // the burned USDC is stranded. Check before burning, not after.
  const before = await getAccount(conn, recipientAta, "confirmed", TOKEN_PROGRAM_ID);
  if (!before.mint.equals(usdcMint)) {
    throw new Error(`${recipientAta.toBase58()} holds ${before.mint.toBase58()}, not USDC`);
  }
  console.log(`Recipient exists ✅  balance ${Number(before.amount) / 1e6} USDC`);

  const balance = await pub.readContract({
    address: burnToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });
  console.log(`Deployer holds   ${formatUnits(balance, 6)} USDC`);
  if (balance < amount) {
    throw new Error(
      `Need ${formatUnits(amount, 6)} USDC on ${account.address}. Get testnet ` +
        `USDC at https://faucet.circle.com (Base Sepolia).`
    );
  }

  // A burn already made can be resumed rather than repeated. The attestation
  // keeps maturing whatever we do, so a failure after the burn should never
  // cost another burn to investigate — and this is also how the real worker
  // behaves, since it persists the burn tx and picks the order back up.
  const resumeFrom = optionalEnv("SMOKE_BURN_TX");
  let burnHash: `0x${string}`;

  if (resumeFrom) {
    console.log(`\n[1-2/4] resuming from burn ${resumeFrom} — no new burn`);
    burnHash = resumeFrom as `0x${string}`;
  } else {
    // ── 1. Approve ────────────────────────────────────────────────────
    const allowance = await pub.readContract({
      address: burnToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account.address, tokenMessenger],
    });
    if (allowance < amount) {
      console.log(`\n[1/4] approving TokenMessenger…`);
      const hash = await wallet.writeContract({
        address: burnToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [tokenMessenger, amount],
      });
      await pub.waitForTransactionReceipt({ hash, confirmations: 1 });
      console.log(`      ${hash}`);
    } else {
      console.log(`\n[1/4] allowance already sufficient`);
    }

    // ── 2. Burn ───────────────────────────────────────────────────────
    console.log(`[2/4] depositForBurn…`);
    burnHash = await wallet.writeContract({
      address: tokenMessenger,
      abi: TOKEN_MESSENGER_ABI,
      functionName: "depositForBurn",
      args: [
        amount,
        CCTP_DOMAIN.solana,
        toBytes32(recipientAta),
        burnToken,
        `0x${"00".repeat(32)}`, // destinationCaller = anyone may deliver
        maxFee,
        FINALITY_FAST,
      ],
    });
    const receipt = await pub.waitForTransactionReceipt({
      hash: burnHash,
      confirmations: 1,
    });
    console.log(`      ${burnHash}  (${receipt.status})`);
    if (receipt.status !== "success") throw new Error("burn reverted");

    const events = parseEventLogs({ abi: TOKEN_MESSENGER_ABI, logs: receipt.logs });
    const burned = events.find((e) => e.eventName === "DepositForBurn");
    if (!burned) {
      throw new Error("no DepositForBurn event — wrong TokenMessenger address?");
    }
    const args = burned.args as unknown as Record<string, unknown>;
    console.log(
      `      amount=${formatUnits(args.amount as bigint, 6)} domain=${args.destinationDomain}`
    );
    console.log(`      mintRecipient=${args.mintRecipient}`);
    if ((args.mintRecipient as string).toLowerCase() !== toBytes32(recipientAta).toLowerCase()) {
      throw new Error("mintRecipient in the event does not match our treasury account");
    }
    console.log(`\n      resume with: SMOKE_BURN_TX=${burnHash} npm run smoke:cctp`);
  }

  // ── 3. Attestation ──────────────────────────────────────────────────
  console.log(`[3/4] waiting for Circle's attestation (Fast: ~8-20s)…`);
  const started = Date.now();
  const att = await waitForAttestation(CCTP_DOMAIN.base, burnHash, { timeoutMs: 300_000 });
  console.log(`      status=${att.status} after ${((Date.now() - started) / 1000).toFixed(1)}s`);

  // Dump once so the loose parser in lib/cctp.ts can be tightened against the
  // real shape rather than against guesses.
  console.log(
    `      raw: ${JSON.stringify({
      status: att.status,
      eventNonce: att.eventNonce,
      amount: att.amount?.toString(),
      feeCollected: att.feeCollected?.toString(),
      mintRecipient: att.mintRecipient,
      messageLen: att.message?.length,
      attestationLen: att.attestation?.length,
    })}`
  );

  if (!isReady(att)) {
    throw new Error(
      `attestation not ready (status=${att.status}). The burn stands and the ` +
        `attestation keeps maturing — re-run with the same burn tx to continue.`
    );
  }
  // Never submit a message that mints somewhere we do not control.
  assertAttestationMatches(att, toBytes32(recipientAta));
  if (att.feeCollected !== null) {
    console.log(`      Circle fee: ${formatUnits(att.feeCollected, 6)} USDC`);
  }

  // ── 4. Mint on Solana ───────────────────────────────────────────────
  console.log(`[4/4] receive_message on Solana…`);
  const nonce = eventNonceFromMessage(att.message);
  const feeRecipient = await fetchFeeRecipient(conn);
  const accounts = deriveReceiveMessageAccounts(
    usdcMint,
    String(CCTP_DOMAIN.base),
    burnToken,
    nonce,
    feeRecipient
  );

  // If usedNonce already exists the message was delivered — by us on an earlier
  // run, or by anyone, since delivery is permissionless. That is success, not
  // an error.
  const alreadyUsed = await conn.getAccountInfo(accounts.usedNonce);
  if (alreadyUsed) {
    console.log(`      already delivered (usedNonce exists) — nothing to do`);
  } else {
    const ix = buildReceiveMessageInstruction({
      payer: treasury.publicKey,
      message: att.message,
      attestation: att.attestation,
      accounts,
      recipientTokenAccount: recipientAta,
    });

    // A legacy transaction does not fit: ~377 bytes of message plus 18 account
    // keys comes to ~1264 against the 1232-byte limit. The lookup table turns
    // 15 of those keys into 1 byte each.
    const lutAddress = requireEnv(
      "CCTP_LOOKUP_TABLE",
      "fit receive_message under Solana's transaction size limit — run npm run lut:create"
    );
    const lut = await conn.getAddressLookupTable(new PublicKey(lutAddress));
    if (!lut.value) {
      throw new Error(`lookup table ${lutAddress} not found on ${cluster()}`);
    }

    const { blockhash } = await conn.getLatestBlockhash("finalized");
    const msg = new TransactionMessage({
      payerKey: treasury.publicKey,
      recentBlockhash: blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix],
    }).compileToV0Message([lut.value]);

    const tx = new VersionedTransaction(msg);
    tx.sign([treasury]);
    console.log(`      tx size ${tx.serialize().length} bytes (limit 1232)`);

    // Simulate before sending: a failure here is free, and the logs name the
    // offending account, which a bare send does not.
    const sim = await conn.simulateTransaction(tx, { commitment: "confirmed" });
    if (sim.value.err) {
      console.error(`      simulation failed: ${JSON.stringify(sim.value.err)}`);
      for (const line of sim.value.logs ?? []) console.error(`        ${line}`);
      throw new Error("receive_message would fail on-chain");
    }

    const sig = await conn.sendTransaction(tx, { skipPreflight: false });
    await conn.confirmTransaction(sig, "confirmed");
    console.log(`      ${sig}`);
  }

  // Confirm by LEDGER DELTA, never by "the transaction succeeded".
  const after = await getAccount(conn, recipientAta, "confirmed", TOKEN_PROGRAM_ID);
  const delta = after.amount - before.amount;
  console.log(
    `\n── result ────────────────────────────────────────────────────────`
  );
  console.log(`  treasury USDC  ${Number(before.amount) / 1e6} → ${Number(after.amount) / 1e6}`);
  console.log(`  delta          ${Number(delta) / 1e6} USDC`);

  if (delta <= 0n) {
    throw new Error(
      "treasury balance did not increase. The message may have been delivered " +
        "to a different account, or an earlier run already consumed it."
    );
  }
  console.log(
    `\n✅ Base Sepolia → Solana ${cluster()} CCTP works end to end.\n` +
      `   Burned ${formatUnits(amount, 6)}, received ${Number(delta) / 1e6} ` +
      `(difference is Circle's Fast Transfer fee).`
  );
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
