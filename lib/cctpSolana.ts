/**
 * The Solana half of CCTP: submitting `receive_message` so the burn on Base
 * actually mints USDC into our treasury account.
 *
 * Ported from circlefin/solana-cctp-contracts `examples/v2/` rather than
 * invented. Their reference uses Anchor; this builds the instruction by hand
 * because Anchor drags in a web3.js-v1 dependency tree that already broke once
 * in this project (`@pythnetwork/pyth-solana-receiver` could not even be
 * required). The encoding is trivial enough that the trade is worth it:
 *
 *     discriminator (8 bytes, from the IDL)
 *     message:     u32 LE length + bytes
 *     attestation: u32 LE length + bytes
 *
 * The discriminators and account ordering below come from the IDLs checked in
 * at lib/idl/*.json, so they can be re-derived rather than trusted. Every
 * derivation is verified against live accounts by `verifyCctpAccounts()` — the
 * derivations here are unguessable from first principles and a wrong one is
 * silent, so the check is not optional.
 */
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type Connection,
  type AccountMeta,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";

/** Solana's CCTP domain. 5 on both mainnet and devnet. */
export const CCTP_SOLANA_DOMAIN = 5;

/** Same program ids on mainnet and devnet — which is what makes testnet viable. */
export const MESSAGE_TRANSMITTER_PROGRAM = new PublicKey(
  "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC"
);
export const TOKEN_MESSENGER_MINTER_PROGRAM = new PublicKey(
  "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe"
);

/** message_transmitter_v2 IDL, instruction `receive_message`. */
const RECEIVE_MESSAGE_DISCRIMINATOR = Buffer.from([38, 144, 127, 225, 31, 225, 238, 25]);

/** token_messenger_minter_v2 IDL, account `TokenMessenger`. */
const TOKEN_MESSENGER_DISCRIMINATOR = Buffer.from([162, 4, 242, 52, 147, 243, 221, 96]);

/**
 * Byte offset of `fee_recipient` within the TokenMessenger account:
 * 8 discriminator + denylister(32) + owner(32) + pending_owner(32)
 * + message_body_version(4) + authority_bump(1) = 109.
 */
const FEE_RECIPIENT_OFFSET = 109;

function pda(label: string, programId: PublicKey, extra: (string | Buffer | PublicKey)[] = []) {
  const seeds: Buffer[] = [Buffer.from(label, "utf8")];
  for (const s of extra) {
    if (typeof s === "string") seeds.push(Buffer.from(s, "utf8"));
    else if (Buffer.isBuffer(s)) seeds.push(s);
    else seeds.push(s.toBuffer());
  }
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

/**
 * The CCTP event nonce, read out of the message itself.
 *
 * V2's `depositForBurn` returns nothing and Circle assigns the nonce off-chain,
 * so the message body is the only place to get it. Bytes 12..44.
 */
export function eventNonceFromMessage(messageHex: string): Buffer {
  const bytes = Buffer.from(messageHex.replace(/^0x/, ""), "hex");
  if (bytes.length < 44) {
    throw new Error(`CCTP message is only ${bytes.length} bytes; cannot contain a nonce`);
  }
  return bytes.subarray(12, 44);
}

/** An EVM address as the left-padded 32 bytes CCTP uses for token pairs. */
export function evmAddressToBytes32(address: string): Buffer {
  const hex = address.replace(/^0x/, "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error(`Not an EVM address: ${address}`);
  return Buffer.from(hex.padStart(64, "0"), "hex");
}

export interface ReceiveMessageAccounts {
  authorityPda: PublicKey;
  messageTransmitter: PublicKey;
  usedNonce: PublicKey;
  eventAuthority: PublicKey;
  tokenMessenger: PublicKey;
  remoteTokenMessenger: PublicKey;
  tokenMinter: PublicKey;
  localToken: PublicKey;
  tokenPair: PublicKey;
  custodyTokenAccount: PublicKey;
  tokenMessengerEventAuthority: PublicKey;
  feeRecipientTokenAccount: PublicKey;
}

/**
 * Derive every account `receive_message` needs.
 *
 * @param usdcMint        USDC on THIS cluster
 * @param remoteDomain    source CCTP domain, as a decimal string — it is used
 *                        as a UTF-8 seed, so "6" not 6
 * @param remoteTokenHex  the burned token's address on the source chain
 * @param nonce           32-byte event nonce from the message
 * @param feeRecipient    read from the on-chain TokenMessenger account
 */
export function deriveReceiveMessageAccounts(
  usdcMint: PublicKey,
  remoteDomain: string,
  remoteTokenHex: string,
  nonce: Buffer,
  feeRecipient: PublicKey
): ReceiveMessageAccounts {
  const mt = MESSAGE_TRANSMITTER_PROGRAM;
  const tmm = TOKEN_MESSENGER_MINTER_PROGRAM;
  const remoteToken = new PublicKey(evmAddressToBytes32(remoteTokenHex));

  return {
    authorityPda: pda("message_transmitter_authority", mt, [tmm]),
    messageTransmitter: pda("message_transmitter", mt),
    usedNonce: pda("used_nonce", mt, [nonce]),
    eventAuthority: pda("__event_authority", mt),
    tokenMessenger: pda("token_messenger", tmm),
    remoteTokenMessenger: pda("remote_token_messenger", tmm, [remoteDomain]),
    tokenMinter: pda("token_minter", tmm),
    localToken: pda("local_token", tmm, [usdcMint]),
    tokenPair: pda("token_pair", tmm, [remoteDomain, remoteToken]),
    custodyTokenAccount: pda("custody", tmm, [usdcMint]),
    tokenMessengerEventAuthority: pda("__event_authority", tmm),
    // USDC is a classic SPL token, so this is a classic ATA.
    feeRecipientTokenAccount: getAssociatedTokenAddressSync(
      usdcMint,
      feeRecipient,
      true, // the fee recipient may be a PDA
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    ),
  };
}

/** Read `fee_recipient` out of the live TokenMessenger account. */
export async function fetchFeeRecipient(conn: Connection): Promise<PublicKey> {
  const address = pda("token_messenger", TOKEN_MESSENGER_MINTER_PROGRAM);
  const info = await conn.getAccountInfo(address);
  if (!info) {
    throw new Error(
      `TokenMessenger account not found at ${address.toBase58()}. Either CCTP is ` +
        `not deployed on this cluster or the PDA derivation is wrong.`
    );
  }
  if (!info.data.subarray(0, 8).equals(TOKEN_MESSENGER_DISCRIMINATOR)) {
    throw new Error(
      `Account at ${address.toBase58()} is not a TokenMessenger (discriminator mismatch) — ` +
        `the layout assumption in this module is wrong.`
    );
  }
  return new PublicKey(info.data.subarray(FEE_RECIPIENT_OFFSET, FEE_RECIPIENT_OFFSET + 32));
}

/**
 * Build the `receive_message` instruction.
 *
 * Permissionless: the burn set `destinationCaller` to zero, so any payer may
 * submit this, and the USDC mints to the recipient encoded in the message —
 * never to the payer. We are a delivery service here, not a claimant.
 *
 * @param recipientTokenAccount the USDC token account the message names. Must
 *        ALREADY EXIST or the instruction reverts and the burn is unmintable.
 */
export function buildReceiveMessageInstruction(opts: {
  payer: PublicKey;
  message: string;
  attestation: string;
  accounts: ReceiveMessageAccounts;
  recipientTokenAccount: PublicKey;
}): TransactionInstruction {
  const message = Buffer.from(opts.message.replace(/^0x/, ""), "hex");
  const attestation = Buffer.from(opts.attestation.replace(/^0x/, ""), "hex");
  if (message.length === 0) throw new Error("empty CCTP message");
  if (attestation.length === 0) throw new Error("empty CCTP attestation");

  const len = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const data = Buffer.concat([
    RECEIVE_MESSAGE_DISCRIMINATOR,
    len(message.length),
    message,
    len(attestation.length),
    attestation,
  ]);

  const a = opts.accounts;
  const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
  const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });

  const keys: AccountMeta[] = [
    // The nine declared accounts, in IDL order.
    { pubkey: opts.payer, isSigner: true, isWritable: true }, // payer
    { pubkey: opts.payer, isSigner: true, isWritable: false }, // caller
    ro(a.authorityPda),
    ro(a.messageTransmitter),
    rw(a.usedNonce),
    ro(TOKEN_MESSENGER_MINTER_PROGRAM), // receiver
    ro(SystemProgram.programId),
    ro(a.eventAuthority),
    ro(MESSAGE_TRANSMITTER_PROGRAM), // program

    // Remaining accounts, forwarded by the transmitter to the minter. ORDER IS
    // PART OF THE INTERFACE — the minter reads them positionally.
    ro(a.tokenMessenger),
    ro(a.remoteTokenMessenger),
    rw(a.tokenMinter),
    rw(a.localToken),
    ro(a.tokenPair),
    rw(a.feeRecipientTokenAccount),
    rw(opts.recipientTokenAccount),
    rw(a.custodyTokenAccount),
    ro(TOKEN_PROGRAM_ID),
    ro(a.tokenMessengerEventAuthority),
    ro(TOKEN_MESSENGER_MINTER_PROGRAM),
  ];

  return new TransactionInstruction({
    programId: MESSAGE_TRANSMITTER_PROGRAM,
    keys,
    data,
  });
}

/**
 * The accounts that are identical for every `receive_message` on a given
 * cluster, for an Address Lookup Table.
 *
 * An ALT is not an optimisation here, it is a requirement. A CCTP V2 message is
 * ~377 bytes and the instruction touches 18 unique accounts, which puts a
 * legacy transaction at ~1264 bytes against Solana's 1232-byte limit. Measured,
 * not predicted: the first real submission failed with exactly that. Dropping
 * the compute-budget instruction saves about 9 bytes, so there is no way to
 * squeeze under — the account keys have to move into a lookup table, where each
 * costs 1 byte instead of 32.
 *
 * Deliberately excluded:
 *   - `payer`, which must stay in the static keys because it signs
 *   - `usedNonce`, which is derived from the message and so differs every time
 *   - the recipient token account, which varies per order in the general case
 *
 * The remaining 15 are fixed per (cluster, mint, source domain), so one table
 * serves every delivery forever.
 */
export function staticAccountsForLookupTable(a: ReceiveMessageAccounts): PublicKey[] {
  return [
    a.authorityPda,
    a.messageTransmitter,
    a.eventAuthority,
    a.tokenMessenger,
    a.remoteTokenMessenger,
    a.tokenMinter,
    a.localToken,
    a.tokenPair,
    a.custodyTokenAccount,
    a.tokenMessengerEventAuthority,
    a.feeRecipientTokenAccount,
    MESSAGE_TRANSMITTER_PROGRAM,
    TOKEN_MESSENGER_MINTER_PROGRAM,
    TOKEN_PROGRAM_ID,
    SystemProgram.programId,
  ];
}

export interface AccountCheck {
  name: string;
  address: string;
  exists: boolean;
  /** Whether the account is expected to exist BEFORE the message is submitted. */
  required: boolean;
}

/**
 * Verify the derivations against live accounts before relying on them.
 *
 * These PDAs are not guessable from first principles and a wrong seed produces
 * a valid-looking address that simply does not exist — which on Solana surfaces
 * as an opaque instruction failure, not a helpful error. Earlier in this
 * project a plausible-but-wrong Pyth derivation was only caught by checking a
 * control account, so the same discipline applies here.
 *
 * `usedNonce` is excluded: it is CREATED by the submission, so its absence
 * beforehand is correct and its presence means the message was already used.
 */
export async function verifyCctpAccounts(
  conn: Connection,
  usdcMint: PublicKey,
  remoteDomain: string,
  remoteTokenHex: string
): Promise<AccountCheck[]> {
  const feeRecipient = await fetchFeeRecipient(conn);
  const nonce = Buffer.alloc(32); // placeholder; usedNonce is not checked
  const a = deriveReceiveMessageAccounts(
    usdcMint,
    remoteDomain,
    remoteTokenHex,
    nonce,
    feeRecipient
  );

  const toCheck: [string, PublicKey, boolean][] = [
    ["messageTransmitter", a.messageTransmitter, true],
    ["tokenMessenger", a.tokenMessenger, true],
    ["tokenMinter", a.tokenMinter, true],
    ["localToken (USDC)", a.localToken, true],
    ["remoteTokenMessenger", a.remoteTokenMessenger, true],
    ["tokenPair", a.tokenPair, true],
    ["custodyTokenAccount", a.custodyTokenAccount, true],
    ["feeRecipientTokenAccount", a.feeRecipientTokenAccount, true],
    // These are program-owned PDAs with no data of their own; they are valid
    // whether or not they hold an account, so absence is not an error.
    ["authorityPda", a.authorityPda, false],
    ["eventAuthority (MT)", a.eventAuthority, false],
    ["eventAuthority (TMM)", a.tokenMessengerEventAuthority, false],
  ];

  const infos = await conn.getMultipleAccountsInfo(toCheck.map(([, pk]) => pk));
  return toCheck.map(([name, pk, required], i) => ({
    name,
    address: pk.toBase58(),
    exists: infos[i] !== null,
    required,
  }));
}
