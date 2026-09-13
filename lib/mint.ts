/**
 * Leg B: turn Circle's attestation into USDC on Solana.
 *
 * This leg needs none of the exactly-once machinery the swap leg does, and it
 * is worth saying why rather than leaving it looking like an oversight. CCTP
 * enforces nonce replay protection ON-CHAIN: a `used_nonce` PDA is written when
 * a message is received, and a second `receiveMessage` for the same nonce fails
 * against it. So a duplicate submission costs a transaction fee and nothing
 * else. The mint leg is idempotent for free.
 *
 * It is also permissionless — the burn set `destinationCaller` to zero, and the
 * USDC mints to the recipient encoded inside the signed message, never to the
 * submitter. We are a delivery service here, not a claimant. If our worker
 * disappeared, anyone could push these messages through and the money would
 * still land in the same account.
 *
 * The one genuinely fiddly part is size: a CCTP V2 message is ~377 bytes and
 * the instruction touches 18 unique accounts, which comes to ~1264 bytes
 * against Solana's 1232-byte limit. Dropping the compute-budget instruction
 * saves about nine bytes, so there is no squeezing under — the account keys
 * must go into an Address Lookup Table, which brings the same transaction to
 * 866. The 15 tabled accounts are fixed per (cluster, mint, source domain), so
 * one table serves every delivery we will ever do.
 */
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAccount } from "@solana/spl-token";
import { db } from "./db.js";
import { connection, treasuryKeypair, treasuryUsdcAta, usdcMint, explorerUrl, cctpLookupTable } from "./solana.js";
import {
  CCTP_DOMAIN,
  assertAttestationMatches,
  fetchAttestation,
  isReady,
  type ReadyAttestation,
} from "./cctp.js";
import {
  buildReceiveMessageInstruction,
  deriveReceiveMessageAccounts,
  eventNonceFromMessage,
  fetchFeeRecipient,
} from "./cctpSolana.js";
import { transition, deferAttempt, MAX_ATTEMPTS } from "./transition.js";
import { bookMovement } from "./guards.js";
import { formatUsdc } from "./money.js";
import { requireEnv } from "./env.js";

export type MintOutcome = "minted" | "waiting" | "retry" | "review" | "noop";

/**
 * Ask Circle whether the burn has been attested yet.
 *
 * A timeout is not a failure: the burn stands and the attestation keeps
 * maturing, so the right response is always "look again later". Only a
 * genuinely `failed` status, or running out of patience entirely, escalates.
 */
export async function pollAttestation(orderId: string): Promise<MintOutcome> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order?.burnTxHash) return "noop";

  const att = await fetchAttestation(CCTP_DOMAIN.base, order.burnTxHash);

  if (att.status === "failed") {
    await transition({
      orderId,
      from: ["BURN_CONFIRMED", "ATTESTATION_PENDING"],
      to: "MANUAL_REVIEW",
      kind: "cctp.attestation-failed",
      actor: "worker:attest",
      dedupeKey: "cctp.failed",
      failureCode: "BRIDGE_FAILED",
      failureDetail: `Circle reports the attestation for ${order.burnTxHash} failed.`,
    });
    return "review";
  }

  if (!isReady(att)) {
    await transition({
      orderId,
      from: "BURN_CONFIRMED",
      to: "ATTESTATION_PENDING",
      kind: "cctp.attesting",
      actor: "worker:attest",
      dedupeKey: "cctp.attesting",
      publicMessage: "Waiting for Circle to sign off on the transfer.",
    }).catch(() => undefined);

    if (order.attempts + 1 >= MAX_ATTEMPTS * 3) {
      // Fast transfers settle in ~13s. Minutes of nothing means something is
      // wrong that polling will not fix.
      await transition({
        orderId,
        from: ["BURN_CONFIRMED", "ATTESTATION_PENDING"],
        to: "MANUAL_REVIEW",
        kind: "cctp.attestation-stuck",
        actor: "worker:attest",
        dedupeKey: "cctp.stuck",
        failureCode: "BRIDGE_FAILED",
        failureDetail:
          `No attestation for ${order.burnTxHash} after ${order.attempts} checks. ` +
          `The USDC is either provably minted or provably not — Iris will say which.`,
      });
      return "review";
    }
    await db.order.update({
      where: { id: orderId },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 3_000) },
    });
    return "waiting";
  }

  // Circle is authoritative about how much will be minted: its fee comes out of
  // the burn, so this is BELOW what the contract burned. Store it — everything
  // downstream spends this figure, not the order amount.
  assertAttestationMatches(att, expectedRecipientHex());

  await transition({
    orderId,
    from: ["BURN_CONFIRMED", "ATTESTATION_PENDING"],
    to: "MINT_SUBMITTING",
    kind: "cctp.attested",
    actor: "worker:attest",
    dedupeKey: "cctp.attested",
    publicMessage: "Delivering dollars to Solana.",
    set: {
      cctpMessage: att.message,
      cctpAttestation: att.attestation,
      ...(att.eventNonce ? { cctpNonce: att.eventNonce } : {}),
      ...(att.amount !== null ? { mintedRaw: att.amount } : {}),
      attempts: 0,
    },
    data: { eventNonce: att.eventNonce, amount: att.amount, fee: att.feeCollected },
  });
  return "retry"; // immediately eligible for submitMint
}

/** The treasury USDC account as 32 raw bytes — what the contract pinned. */
function expectedRecipientHex(): string {
  return Buffer.from(new PublicKey(requireEnv("TREASURY_USDC_ATA")).toBytes()).toString("hex");
}

/**
 * Submit `receive_message` and confirm the USDC actually arrived.
 *
 * Verified by LEDGER DELTA on the treasury account, not by the transaction
 * succeeding — the same rule as delivery, for the same reason.
 */
export async function submitMint(orderId: string): Promise<MintOutcome> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return "noop";
  if (!order.cctpMessage || !order.cctpAttestation) return "noop";

  const conn = connection();
  const treasury = treasuryKeypair();
  const recipient = treasuryUsdcAta();

  const before = await readTreasuryUsdc(recipient);

  try {
    const att: ReadyAttestation = {
      status: "complete",
      message: order.cctpMessage,
      attestation: order.cctpAttestation,
      eventNonce: order.cctpNonce,
      feeCollected: null,
      amount: order.mintedRaw,
      mintRecipient: null,
    };

    const nonce = eventNonceFromMessage(att.message);
    const feeRecipient = await fetchFeeRecipient(conn);
    const accounts = deriveReceiveMessageAccounts(
      usdcMint(),
      String(CCTP_DOMAIN.base), // a UTF-8 seed, so "6" not 6
      requireEnv("BRIDGE_RESERVE_TOKEN", "derive the CCTP token pair for the burned token"),
      nonce,
      feeRecipient
    );

    const ix = buildReceiveMessageInstruction({
      payer: treasury.publicKey,
      message: att.message,
      attestation: att.attestation,
      accounts,
      recipientTokenAccount: recipient,
    });

    const lutAddress = cctpLookupTable();
    if (!lutAddress) {
      throw new Error(
        `CCTP_LOOKUP_TABLE is not set. receive_message does not fit in a transaction ` +
          `without one — run \`npm run lut:create\`.`
      );
    }
    const lut = await conn.getAddressLookupTable(lutAddress);
    if (!lut.value) throw new Error(`Lookup table ${lutAddress.toBase58()} not found.`);

    const { blockhash } = await conn.getLatestBlockhash("finalized");
    const message = new TransactionMessage({
      payerKey: treasury.publicKey,
      recentBlockhash: blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix],
    }).compileToV0Message([lut.value]);

    const tx = new VersionedTransaction(message);
    tx.sign([treasury]);

    // A recent blockhash is fine here, unlike the swap leg: replaying this is
    // harmless because CCTP refuses a used nonce on-chain. So an expiry means
    // "build a fresh one", not "did it land?", and no durable nonce is needed.
    const sim = await conn.simulateTransaction(tx, { commitment: "confirmed" });
    if (sim.value.err) {
      // The nonce PDA already existing means a previous attempt succeeded —
      // which is a success, not an error. Check the balance before believing
      // the simulation.
      const after = await readTreasuryUsdc(recipient);
      if (after > before) return confirmMinted(orderId, after - before, "already-received");
      return retryMint(
        orderId,
        order.attempts,
        `receive_message would fail: ${JSON.stringify(sim.value.err)}. ` +
          `Logs: ${(sim.value.logs ?? []).slice(-6).join(" | ")}`
      );
    }

    const signature = await conn.sendTransaction(tx, { skipPreflight: false });
    await conn.confirmTransaction(signature, "confirmed");

    const after = await readTreasuryUsdc(recipient);
    const delta = after - before;
    if (delta <= 0n) {
      return retryMint(
        orderId,
        order.attempts,
        `receive_message ${signature} succeeded but the treasury balance did not move.`
      );
    }

    await bookMovement({
      chain: "solana",
      asset: "USDC",
      direction: "IN",
      amountRaw: delta,
      kind: "CCTP_MINT",
      orderId,
      externalRef: signature,
    });
    return confirmMinted(orderId, delta, signature);
  } catch (e) {
    // A late-arriving success looks like an exception to an impatient RPC.
    const after = await readTreasuryUsdc(recipient);
    if (after > before) return confirmMinted(orderId, after - before, "recovered");
    return retryMint(orderId, order.attempts, (e as Error).message ?? String(e));
  }
}

async function confirmMinted(
  orderId: string,
  delta: bigint,
  signature: string
): Promise<MintOutcome> {
  await transition({
    orderId,
    from: ["MINT_SUBMITTING", "MINT_RETRY"],
    to: "MINT_CONFIRMED",
    kind: "cctp.minted",
    actor: "worker:mint",
    dedupeKey: `cctp.minted:${signature}`,
    publicMessage: `$${formatUsdc(delta)} received on Solana.`,
    set: {
      mintedRaw: delta,
      attempts: 0,
      nextAttemptAt: new Date(),
      ...(signature.length > 60 ? { mintSignature: signature } : {}),
    },
    data: {
      signature,
      delta,
      ...(signature.length > 60 ? { url: explorerUrl(signature) } : {}),
    },
  });
  return "minted";
}

async function retryMint(
  orderId: string,
  attempt: number,
  detail: string
): Promise<MintOutcome> {
  if (attempt + 1 >= MAX_ATTEMPTS) {
    await transition({
      orderId,
      from: ["MINT_SUBMITTING", "MINT_RETRY"],
      to: "MANUAL_REVIEW",
      kind: "cctp.mint-exhausted",
      actor: "worker:mint",
      dedupeKey: "cctp.mint-exhausted",
      failureCode: "MINT_EXHAUSTED",
      failureDetail: detail,
    });
    return "review";
  }
  await transition({
    orderId,
    from: "MINT_SUBMITTING",
    to: "MINT_RETRY",
    kind: "cctp.mint-retry",
    actor: "worker:mint",
    dedupeKey: `cctp.mint-retry:${attempt}`,
    failureDetail: detail,
    set: { attempts: attempt + 1 },
    backoffMs: 5_000,
  }).catch(() => undefined);
  await deferAttempt(orderId, attempt);
  return "retry";
}

async function readTreasuryUsdc(ata: PublicKey): Promise<bigint> {
  try {
    return (await getAccount(connection(), ata, "confirmed", TOKEN_PROGRAM_ID)).amount;
  } catch {
    return 0n;
  }
}
