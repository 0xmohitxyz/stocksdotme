/**
 * Token-2022 handling. THE ONLY PLACE ASSOCIATED TOKEN ACCOUNTS MAY BE DERIVED.
 *
 * xStocks are SPL Token-2022 (TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb), not
 * classic SPL Token. `getAssociatedTokenAddressSync` defaults to the CLASSIC
 * program, so calling it without the Token-2022 program id returns a different,
 * perfectly valid-looking address that nobody owns and nothing can spend. A
 * swap whose `destinationTokenAccount` is that address delivers into the void,
 * with a successful transaction and a happy log line.
 *
 * That is the single most likely catastrophic bug in this codebase, so every
 * derivation goes through `stockAta()` here, and `assertToken2022Ata()` checks
 * the owning program whenever the account actually exists.
 *
 * The other half of this file is the preflight. These mints can be paused, can
 * freeze an account, can sprout a transfer hook, and carry a permanent delegate.
 * Preflight runs before EVERY delivery attempt, not once at startup — an asset
 * can be paused between two retries of the same order.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  getMint,
  getAccount,
  getScaledUiAmountConfig,
  getPausableConfig,
  getTransferHook,
  getPermanentDelegate,
  type Mint,
} from "@solana/spl-token";
import type { ScaledUiAmountConfig } from "./money.js";

export { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID };

/** Why a stock is not deliverable right now. */
export type AssetHaltReason =
  | "ASSET_PAUSED"
  | "TRANSFER_HOOK_SET"
  | "DEST_ATA_FROZEN"
  | "DEST_ATA_MISMATCH";

export class AssetHalted extends Error {
  constructor(
    readonly reason: AssetHaltReason,
    message: string
  ) {
    super(message);
    this.name = "AssetHalted";
  }
}

/**
 * The Token-2022 associated token account for `owner` holding `mint`.
 *
 * Both program ids are passed explicitly. Do not "simplify" this by dropping
 * them — see the file header.
 */
export function stockAta(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(
    mint,
    owner,
    false, // allowOwnerOffCurve: a real wallet is always on-curve
    TOKEN_2022_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
}

/** The CLASSIC-SPL associated token account, for USDC. */
export function usdcAta(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(
    mint,
    owner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
}

/** Which program owns an asset's mint. */
export type TokenProgramKind = "token-2022" | "token";

export function programIdFor(kind: TokenProgramKind): PublicKey {
  return kind === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

/**
 * The associated token account for an asset, under ITS program.
 *
 * Since USDC became deliverable alongside the stocks, the delivery path can no
 * longer assume Token-2022. The two programs derive DIFFERENT addresses for the
 * same owner and mint, and the wrong one is a perfectly valid address that
 * nobody owns — so the program is carried on the asset and read from there
 * rather than defaulted anywhere.
 */
export function assetAta(
  kind: TokenProgramKind,
  mint: PublicKey,
  owner: PublicKey
): PublicKey {
  return getAssociatedTokenAddressSync(
    mint,
    owner,
    false,
    programIdFor(kind),
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
}

/**
 * A recipient must be a WALLET, not a token account.
 *
 * Users paste addresses, and an ATA pasted into a wallet field is a plausible
 * mistake that would strand the delivery. A token account is owned by a token
 * program, so reject anything whose owner is one. An account that does not
 * exist yet is fine — most fresh wallets do not.
 */
export async function assertIsWalletNotTokenAccount(
  conn: Connection,
  owner: PublicKey
): Promise<void> {
  if (!PublicKey.isOnCurve(owner.toBytes())) {
    throw new Error(
      `${owner.toBase58()} is not on the ed25519 curve — it is a program-derived ` +
        `address, not a wallet we can deliver to.`
    );
  }
  const info = await conn.getAccountInfo(owner);
  if (!info) return; // unfunded wallet — normal
  if (info.owner.equals(TOKEN_PROGRAM_ID) || info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new Error(
      `${owner.toBase58()} is a token account, not a wallet. Paste your wallet ` +
        `address — we create the token account for you.`
    );
  }
}

/**
 * Assert that a derived ATA really is a Token-2022 account.
 *
 * Only meaningful once the account exists; a correct derivation for a
 * non-existent account is unverifiable on-chain, which is exactly why the
 * derivation lives in one place.
 */
export async function assertToken2022Ata(conn: Connection, ata: PublicKey): Promise<void> {
  const info = await conn.getAccountInfo(ata);
  if (!info) return;
  if (!info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new Error(
      `${ata.toBase58()} is owned by ${info.owner.toBase58()}, not Token-2022. ` +
        `The ATA was derived with the wrong program id.`
    );
  }
}

export interface MintSafety {
  mint: Mint;
  decimals: number;
  /** null when the mint has no scaledUiAmount extension. */
  scaledUiAmount: ScaledUiAmountConfig | null;
  paused: boolean;
  /** A transfer-hook program is set (a null program id does not count). */
  hasTransferHook: boolean;
  /** The issuer can move tokens out of any account. Disclose, cannot mitigate. */
  permanentDelegate: string | null;
  freezeAuthority: string | null;
}

/**
 * Read a stock mint and everything about it that can stop a delivery.
 *
 * Call before every quote. Cheap (one account read) relative to what it
 * prevents: quoting and signing a swap into a mint that is paused, or whose
 * hook we would not construct accounts for.
 */
export async function readMintSafety(conn: Connection, mint: PublicKey): Promise<MintSafety> {
  const m = await getMint(conn, mint, "confirmed", TOKEN_2022_PROGRAM_ID);

  const scaled = getScaledUiAmountConfig(m);
  const pausable = getPausableConfig(m);
  const hook = getTransferHook(m);
  const permanent = getPermanentDelegate(m);

  // A transfer hook whose programId is the default pubkey is "no hook". The
  // authority can set one later, so this is read fresh every time rather than
  // assumed at startup.
  const hookProgram = hook?.programId;
  const hasTransferHook = !!hookProgram && !hookProgram.equals(PublicKey.default);

  return {
    mint: m,
    decimals: m.decimals,
    scaledUiAmount: scaled
      ? {
          multiplier: Number(scaled.multiplier),
          newMultiplier: Number(scaled.newMultiplier),
          newMultiplierEffectiveTimestamp: Number(scaled.newMultiplierEffectiveTimestamp),
        }
      : null,
    paused: pausable?.paused ?? false,
    hasTransferHook,
    permanentDelegate: permanent?.delegate?.toBase58() ?? null,
    freezeAuthority: m.freezeAuthority?.toBase58() ?? null,
  };
}

/**
 * Throw if this mint cannot be delivered right now.
 *
 * Order matters: a paused mint is the common, recoverable case and should be
 * reported as such; a transfer hook appearing is a "stop and think" event,
 * because filling one requires resolving extra accounts we do not construct.
 */
export function assertDeliverable(safety: MintSafety, symbol: string): void {
  if (safety.paused) {
    throw new AssetHalted("ASSET_PAUSED", `${symbol} transfers are paused by the issuer.`);
  }
  if (safety.hasTransferHook) {
    throw new AssetHalted(
      "TRANSFER_HOOK_SET",
      `${symbol} now has a transfer-hook program. Deliveries are stopped until the ` +
        `hook's extra account metas are handled — guessing them would fail on-chain.`
    );
  }
}

/**
 * Check the buyer's destination account, if it exists.
 *
 * A frozen or mismatched ATA means we cannot deliver and must refund, so this
 * runs before we spend anything.
 */
export async function assertDestinationUsable(
  conn: Connection,
  ata: PublicKey,
  expectedMint: PublicKey,
  expectedOwner: PublicKey
): Promise<void> {
  const info = await conn.getAccountInfo(ata);
  if (!info) return; // will be created idempotently in the delivery transaction

  const acct = await getAccount(conn, ata, "confirmed", TOKEN_2022_PROGRAM_ID);
  if (acct.isFrozen) {
    throw new AssetHalted("DEST_ATA_FROZEN", `Destination account ${ata.toBase58()} is frozen.`);
  }
  if (!acct.mint.equals(expectedMint) || !acct.owner.equals(expectedOwner)) {
    throw new AssetHalted(
      "DEST_ATA_MISMATCH",
      `Destination ${ata.toBase58()} holds ${acct.mint.toBase58()} for ` +
        `${acct.owner.toBase58()}, expected ${expectedMint.toBase58()} for ${expectedOwner.toBase58()}.`
    );
  }
}

/**
 * How much of `mint` landed in `owner`'s account in this transaction.
 *
 * Delivery is confirmed by a LEDGER BALANCE DELTA, never by "the transaction
 * succeeded" — a successful transaction that moved nothing is precisely the
 * wrong-ATA bug this module exists to prevent, and it must not read as success.
 *
 * Uses `uiTokenAmount.amount`, the RAW string. Never `uiAmount`: RPC handling of
 * scaledUiAmount mints has been inconsistent across versions, and the scaling
 * belongs at the display boundary anyway.
 */
export function tokenDeltaRaw(
  meta: {
    preTokenBalances?: readonly TokenBalance[] | null;
    postTokenBalances?: readonly TokenBalance[] | null;
  },
  owner: string,
  mint: string
): bigint {
  const pick = (rows: readonly TokenBalance[] | null | undefined) =>
    (rows ?? [])
      .filter((b) => b.owner === owner && b.mint === mint)
      .reduce((sum, b) => sum + BigInt(b.uiTokenAmount.amount), 0n);

  return pick(meta.postTokenBalances) - pick(meta.preTokenBalances);
}

interface TokenBalance {
  owner?: string | undefined;
  mint: string;
  uiTokenAmount: { amount: string };
}
