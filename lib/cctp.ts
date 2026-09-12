/**
 * The CCTP leg: Base burn → Circle attestation → Solana mint.
 *
 * `StocksIntegrator.onOrderComplete` burns USDC on Base and authorises an
 * equivalent mint to our treasury's USDC account on Solana. Nothing happens on
 * Solana until someone submits the message plus Circle's attestation to the
 * MessageTransmitter. That someone is us.
 *
 * Three properties of this leg are worth stating up front, because they shape
 * the whole design:
 *
 *   1. `receiveMessage` is PERMISSIONLESS. The burn sets `destinationCaller` to
 *      bytes32(0), so anyone may deliver the message, and the USDC is minted to
 *      the recipient encoded IN the message — never to the submitter. So
 *      submitting is a delivery service, not a claim: we cannot steal, and
 *      nobody can steal from us by front-running.
 *
 *   2. It is IDEMPOTENT FOR FREE. CCTP enforces nonce replay protection
 *      on-chain, so a second submission of the same message fails harmlessly.
 *      This leg therefore needs none of the durable-nonce machinery the swap
 *      leg requires — a retry is always safe.
 *
 *   3. Attestation is the slow part, not the chain. Fast Transfer is ~8-20s;
 *      Standard is ~13-19 minutes. The integrator ships Fast, and both the fee
 *      budget and the finality threshold must be set for it to engage.
 */

/** CCTP domain ids. Solana is 5 on both mainnet and devnet; Base is 6 on both. */
export const CCTP_DOMAIN = { base: 6, solana: 5 } as const;

/** Circle's attestation service. */
const IRIS_URL = process.env.IRIS_API_URL ?? "https://iris-api-sandbox.circle.com";

/**
 * `DepositForBurn` — emitted by TokenMessengerV2 inside our burn transaction.
 *
 * V2's `depositForBurn` returns nothing; the nonce is assigned off-chain by
 * Circle and surfaced here, so the log is the only place to read it.
 */
export const DEPOSIT_FOR_BURN_EVENT = {
  type: "event",
  name: "DepositForBurn",
  inputs: [
    { name: "burnToken", type: "address", indexed: true },
    { name: "amount", type: "uint256", indexed: false },
    { name: "depositor", type: "address", indexed: true },
    { name: "mintRecipient", type: "bytes32", indexed: false },
    { name: "destinationDomain", type: "uint32", indexed: false },
    { name: "destinationTokenMessenger", type: "bytes32", indexed: false },
    { name: "destinationCaller", type: "bytes32", indexed: false },
    { name: "maxFee", type: "uint256", indexed: false },
    { name: "minFinalityThreshold", type: "uint32", indexed: true },
    { name: "hookData", type: "bytes", indexed: false },
  ],
} as const;

export type AttestationStatus = "pending_confirmations" | "complete" | "failed" | "unknown";

export interface Attestation {
  status: AttestationStatus;
  /** The raw CCTP message, hex. Present once the burn is observed. */
  message: string | null;
  /** Circle's signature over the message, hex. Present only when complete. */
  attestation: string | null;
  /** Circle's event nonce, the on-chain replay-protection key. */
  eventNonce: string | null;
  /** Fee Circle took, in micro-USDC, if reported. */
  feeCollected: bigint | null;
  /** What Circle says it will mint, in micro-USDC. Authoritative over our own maths. */
  amount: bigint | null;
  /** Destination recipient as Circle sees it — verify against our treasury ATA. */
  mintRecipient: string | null;
}

/**
 * Iris response shape.
 *
 * Deliberately loose. The published schema could not be fetched while this was
 * written (Circle's API reference host was unreachable and the list endpoint
 * requires a tx or nonce, so there was no real payload to inspect), and the one
 * documented quirk — `message` comes back as the literal string "0x" before the
 * attestation exists — suggests placeholder values elsewhere too. So every
 * field is optional, alternative spellings are accepted, and readiness is
 * decided by inspecting the values rather than trusting `status`.
 *
 * FIRST REAL BURN: log the raw payload once and tighten this. `scripts/smoke-cctp.ts`
 * prints it.
 */
interface IrisMessage {
  status?: string;
  message?: string;
  attestation?: string;
  eventNonce?: string;
  nonce?: string;
  cctpVersion?: number;
  decodedMessage?: {
    mintRecipient?: string;
    decodedMessageBody?: {
      amount?: string;
      mintRecipient?: string;
      feeExecuted?: string;
      feeCollected?: string;
      burnToken?: string;
    };
  };
}

/** Iris uses placeholders, not absence, for "not ready yet". */
function realValue(v: string | undefined): string | null {
  if (!v) return null;
  const t = v.trim();
  if (t === "" || t === "0x" || t.toUpperCase() === "PENDING") return null;
  return t;
}

function firstBigInt(...vals: (string | undefined)[]): bigint | null {
  for (const v of vals) {
    const r = realValue(v);
    if (r === null) continue;
    try {
      return BigInt(r);
    } catch {
      /* not numeric; keep looking */
    }
  }
  return null;
}

/**
 * Ask Circle for the attestation covering a burn transaction.
 *
 * Returns `status: "unknown"` rather than throwing when Iris has not yet seen
 * the transaction — that is the normal state for the first few seconds and is
 * not an error worth logging loudly.
 *
 * @param sourceDomain CCTP domain the burn happened on (Base = 6)
 * @param burnTxHash   the Base transaction containing DepositForBurn
 */
export async function fetchAttestation(
  sourceDomain: number,
  burnTxHash: string
): Promise<Attestation> {
  const url = `${IRIS_URL}/v2/messages/${sourceDomain}?transactionHash=${burnTxHash}`;
  const res = await fetch(url);

  // Iris 404s until it has indexed the burn. Normal, briefly.
  if (res.status === 404) {
    return blank("unknown");
  }
  if (!res.ok) {
    throw new Error(`Iris ${res.status} for ${burnTxHash}: ${(await res.text()).slice(0, 200)}`);
  }

  const payload = (await res.json()) as { messages?: IrisMessage[] };
  const msg = payload.messages?.[0];
  if (!msg) return blank("unknown");

  const msgBody = msg.decodedMessage?.decodedMessageBody;

  // Readiness is derived from the VALUES, not from `status`. Submitting the
  // "0x" placeholder as a message, or "PENDING" as a signature, produces a
  // transaction that fails on-chain for no obvious reason.
  const message = realValue(msg.message);
  const attestation = realValue(msg.attestation);
  const reported = normaliseStatus(msg.status);
  const status: AttestationStatus =
    message && attestation ? "complete" : reported === "complete" ? "pending_confirmations" : reported;

  return {
    status,
    message,
    attestation,
    eventNonce: realValue(msg.eventNonce) ?? realValue(msg.nonce),
    feeCollected: firstBigInt(msgBody?.feeExecuted, msgBody?.feeCollected),
    amount: firstBigInt(msgBody?.amount),
    mintRecipient:
      realValue(msgBody?.mintRecipient) ?? realValue(msg.decodedMessage?.mintRecipient),
  };
}

function blank(status: AttestationStatus): Attestation {
  return {
    status,
    message: null,
    attestation: null,
    eventNonce: null,
    feeCollected: null,
    amount: null,
    mintRecipient: null,
  };
}

function normaliseStatus(s: string | undefined): AttestationStatus {
  switch (s) {
    case "complete":
      return "complete";
    case "pending_confirmations":
      return "pending_confirmations";
    case "failed":
      return "failed";
    default:
      return "unknown";
  }
}

/** An attestation that is ready to submit — both halves present. */
export interface ReadyAttestation extends Attestation {
  status: "complete";
  message: string;
  attestation: string;
}

export function isReady(a: Attestation): a is ReadyAttestation {
  return a.status === "complete" && !!a.message && !!a.attestation;
}

/**
 * Sanity-check an attestation against what we expect before acting on it.
 *
 * Circle is authoritative about how much will be minted and where — the fee it
 * takes is deducted from the burn, so `amount` here can be below what the
 * contract burned. Trust this figure over our own arithmetic, but verify the
 * DESTINATION, because minting to an account we do not control would be
 * catastrophic and silent.
 *
 * `expectedRecipientHex` is the treasury USDC ATA as 32 raw bytes, which is
 * exactly what the contract pinned at deploy time.
 */
export function assertAttestationMatches(
  a: Attestation,
  expectedRecipientHex: string
): void {
  if (!a.mintRecipient) return; // Iris has not decoded the body yet

  const got = a.mintRecipient.replace(/^0x/, "").toLowerCase();
  const want = expectedRecipientHex.replace(/^0x/, "").toLowerCase();
  if (got !== want) {
    throw new Error(
      `CCTP attestation names recipient 0x${got}, expected the treasury USDC ` +
        `account 0x${want}. Refusing to submit — this would mint to an account we ` +
        `do not control.`
    );
  }
}

/**
 * Poll until the attestation is ready, or give up.
 *
 * Fast Transfer settles in ~8-20s, so the default window is generous rather
 * than tight: giving up early does not lose the money (the burn stands and the
 * attestation keeps maturing), it just means a human looks sooner. The caller
 * should treat a timeout as "retry later", never as failure.
 */
export async function waitForAttestation(
  sourceDomain: number,
  burnTxHash: string,
  opts: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {}
): Promise<Attestation> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const intervalMs = opts.intervalMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;

  let last = blank("unknown");
  while (Date.now() < deadline) {
    if (opts.signal?.aborted) throw new Error("aborted");
    last = await fetchAttestation(sourceDomain, burnTxHash);
    if (isReady(last)) return last;
    if (last.status === "failed") return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}
