/**
 * Base (EVM): clients, the integrator ABI, and log reading.
 *
 * THE CHAIN IS THE ONLY SOURCE OF TRUTH FOR THE FIAT LEG. The checkout widget's
 * `onComplete` callback is a UI hint from a browser we do not control; acting on
 * it would let anyone with an order id trigger a payout. Everything downstream
 * of "the buyer paid" is gated on `StockDeliveryRequested` appearing in a Base
 * log at a confirmed block, with the amount and `ref` matching what we stored.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  getAddress,
  parseAbi,
  erc20Abi,
  parseEventLogs,
  stringToHex,
  hexToString,
  type Hex,
  type Log,
  type PublicClient,
  type WalletClient,
} from "viem";
import { base, baseSepolia } from "viem/chains";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import bs58 from "bs58";
import { optionalEnv, requireEnv } from "./env.js";

/** How many confirmations before a settlement is treated as money-good. */
export const REQUIRED_CONFIRMATIONS = 2n;

export const INTEGRATOR_ABI = parseAbi([
  // Placement.
  "function userBuyStock(uint256 amount, uint16 stockId, bytes32 currency, bytes32 solanaWallet, bytes32 ref, uint256 circleId, string pubKey, uint256 preferredPaymentChannelConfigId, uint256 fiatAmountLimit) returns (uint256 orderId)",
  // Recovery, both permissionless.
  "function retryBridge(uint256 orderId)",
  "function userRescueStuckBridge(uint256 orderId)",
  // Reads.
  "function getSession(uint256 orderId) view returns ((address user, uint16 stockId, bool fulfilled, bool bridged, bool cancelled, bool rescued, uint32 placementDay, uint32 completedAt, uint256 amount, bytes32 solanaWallet, bytes32 ref))",
  "function getRemainingDailyCount(address user) view returns (uint256)",
  "function stockEnabled(uint16) view returns (bool)",
  "function txLimit() view returns (uint256)",
  "function dailyTxCountLimit() view returns (uint256)",
  "function unbridgedTotal() view returns (uint256)",
  "function bridgeReserveToken() view returns (address)",
  "function treasuryUsdcAta() view returns (bytes32)",
  "function receiptMode() view returns (bool)",
  "function owner() view returns (address)",
  // Events.
  "event StockDeliveryRequested(uint256 indexed orderId, bytes32 indexed ref, address indexed user, bytes32 solanaWallet, uint16 stockId, uint256 usdcAmount)",
  "event OrderPlaced(uint256 indexed orderId, bytes32 indexed ref, address indexed user, uint16 stockId, uint256 amount, bytes32 currency)",
  "event BridgedToSolana(uint256 indexed orderId, uint256 amount, bytes32 mintRecipient, uint256 maxFee)",
  "event BridgeFailed(uint256 indexed orderId, bytes reason)",
  "event OrderCancelled(uint256 indexed orderId, address indexed user)",
  // Errors. Without these viem cannot name a revert and reports a bare
  // selector — which is how `0x194bd314` (DailyLimitExceeded) cost an
  // afternoon. An ABI that decodes only the happy path is half an ABI.
  "error OnlyDiamond()",
  "error OnlyOwner()",
  "error OnlySelf()",
  "error InvalidAddress()",
  "error InvalidAmount()",
  "error InvalidSolanaRecipient()",
  "error InvalidRef()",
  "error StockNotEnabled()",
  "error OrderAlreadyFulfilled()",
  "error UnexpectedRecipient()",
  "error AlreadyBridged()",
  "error NotFulfilled()",
  "error RescueTooEarly()",
  "error TxLimitExceeded()",
  "error DailyLimitExceeded()",
  "error AboveCeiling()",
  "error InvalidFinalityThreshold()",
  "error InsufficientUnreserved()",
]);

/**
 * How much the integrator can still bridge, in micro-USDC.
 *
 * WHY THIS HAS TO BE CHECKED BEFORE TAKING MONEY. In receipt mode the burn
 * comes from a pre-funded reserve of real Circle USDC, and `onOrderComplete`
 * CLAMPS the delivered amount to what the reserve can back:
 *
 *     delivered = min(amount, session.amount, reserve − unbridgedTotal)
 *
 * Clamping rather than reverting is right on-chain — money has already arrived
 * and reverting would strand it — but it means an exhausted reserve produces a
 * settlement of ZERO. The buyer's rupees are gone, the Diamond has settled, and
 * nothing bridges. There is no refund path either, because a refund pays out
 * USDC on Solana and none ever arrived.
 *
 * That happened: one $10 order drained the reserve, and the next four orders
 * settled against nothing. The only real defence is upstream — refuse to CREATE
 * an order we cannot back. A failed checkout costs a buyer nothing; a settled
 * one that delivers zero costs them everything they paid.
 */
export async function freeBurnReserve(): Promise<bigint> {
  const client = basePublicClient();
  const address = integratorAddress();

  const [receiptMode, reserveToken, unbridged] = await Promise.all([
    client.readContract({ address, abi: INTEGRATOR_ABI, functionName: "receiptMode" }),
    client.readContract({ address, abi: INTEGRATOR_ABI, functionName: "bridgeReserveToken" }),
    client.readContract({ address, abi: INTEGRATOR_ABI, functionName: "unbridgedTotal" }),
  ]);

  const held = await client.readContract({
    address: reserveToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  });

  // Off mainnet-style deployments the settlement token IS the burn token, so
  // what the Diamond just settled backs the burn and there is no separate
  // reserve to run dry. Report the balance anyway — it is still the ceiling.
  void receiptMode;

  return held > unbridged ? held - unbridged : 0n;
}

/** Remaining orders this address may place today, per the contract's counter. */
export async function remainingDailyCount(placer: `0x${string}`): Promise<bigint> {
  return basePublicClient().readContract({
    address: integratorAddress(),
    abi: INTEGRATOR_ABI,
    functionName: "getRemainingDailyCount",
    args: [placer],
  });
}

export function chain() {
  return optionalEnv("CHAIN_ID") === "8453" ? base : baseSepolia;
}

let publicClient: PublicClient | null = null;

export function basePublicClient(): PublicClient {
  if (publicClient) return publicClient;
  const c = chain();
  publicClient = createPublicClient({
    chain: c,
    transport: http(optionalEnv("BASE_RPC_URL") ?? c.rpcUrls.default.http[0]),
  }) as PublicClient;
  return publicClient;
}

export function integratorAddress(): `0x${string}` {
  return getAddress(requireEnv("STOCKS_INTEGRATOR_ADDRESS", "read and place orders on Base"));
}

/**
 * The hot wallets that place orders.
 *
 * Separate from the Solana treasury by design: a compromise of one does not
 * reach the other, and these keys can only ever create orders — they cannot
 * move settled USDC, which the contract routes to itself.
 *
 * WHY A POOL AND NOT ONE KEY. `userBuyStock` counts orders per `msg.sender`:
 *
 *     userDailyCount[msg.sender][block.timestamp / 1 days]
 *
 * That is a per-buyer limit for an integrator where the BUYER sends the
 * transaction. Ours does not — removing that requirement is the whole product —
 * so every order shares one `msg.sender` and the contract's "10 per user per
 * day" becomes ten per DAY for everyone combined. We hit it twice in an
 * afternoon of testing, the second time as a bare `0x194bd314`.
 *
 * The ceiling is immutable, so the only fixes are a redeploy (which means
 * re-whitelisting) or more senders. `userBuyStock` is permissionless, so a
 * second funded address simply has its own counter. N placers, 10N orders a
 * day, no contract change.
 *
 * This is a workaround, not a correction. The modelling error stands: a real
 * version keys the limit on the buyer's Solana wallet, which is the thing that
 * actually identifies a buyer here.
 */
function placerKeys(): Hex[] {
  const pool = optionalEnv("PLACER_PRIVATE_KEYS");
  const raw = pool
    ? pool.split(",").map((k) => k.trim()).filter(Boolean)
    : [requireEnv("DEPLOYER_PRIVATE_KEY", "place orders on Base")];
  return raw.map((k) => (k.startsWith("0x") ? k : `0x${k}`) as Hex);
}

export function placerAccounts(): PrivateKeyAccount[] {
  return placerKeys().map((k) => privateKeyToAccount(k));
}

/** The first placer. Used where any placer will do — reads, address display. */
export function baseAccount(): PrivateKeyAccount {
  const first = placerAccounts()[0];
  if (!first) throw new Error("No placer key configured. Set DEPLOYER_PRIVATE_KEY.");
  return first;
}

export class NoPlacerCapacity extends Error {
  constructor(
    readonly placers: number,
    message: string
  ) {
    super(message);
    this.name = "NoPlacerCapacity";
  }
}

/**
 * A placer with daily capacity left, and enough gas to use it.
 *
 * Asks the contract rather than tracking counts ourselves — the contract is
 * authoritative, our own tally would drift the moment a placement reverted
 * after incrementing, and the read is one call against a warm RPC.
 */
export async function availablePlacer(): Promise<PrivateKeyAccount> {
  const accounts = placerAccounts();
  const client = basePublicClient();

  const report: string[] = [];
  for (const account of accounts) {
    const [remaining, gas] = await Promise.all([
      remainingDailyCount(account.address),
      client.getBalance({ address: account.address }),
    ]);

    // A placer with orders left but no gas is worse than none: it would be
    // chosen and then fail at send time, burning a slot in the retry budget.
    if (remaining > 0n && gas > 200_000_000_000_000n) return account;

    report.push(
      `${account.address.slice(0, 10)}… ${remaining} left, ` +
        `${(Number(gas) / 1e18).toFixed(4)} ETH`
    );
  }

  throw new NoPlacerCapacity(
    accounts.length,
    `All ${accounts.length} placer wallet(s) are out of daily capacity or gas ` +
      `(${report.join("; ")}). The contract's per-sender limit resets at 00:00 UTC. ` +
      `Add another placer with \`npm run placer:add\` for +10 orders a day.`
  );
}

/**
 * A wallet client for a specific placer.
 *
 * Takes the account explicitly because with a pool there is no such thing as
 * "the" wallet: a confirmation has to go out from the SAME address that placed
 * the order, or the Diamond refuses it.
 */
export function baseWalletClient(account: PrivateKeyAccount = baseAccount()): WalletClient {
  return createWalletClient({
    account,
    chain: chain(),
    transport: http(optionalEnv("BASE_RPC_URL") ?? chain().rpcUrls.default.http[0]),
  });
}

/**
 * The configured placer with this address, or null.
 *
 * Returns null rather than throwing when an order names a placer we no longer
 * hold a key for — that is a recoverable operational state (a rotated pool),
 * and the caller can say so usefully where a stack trace could not.
 */
export function placerByAddress(address: string): PrivateKeyAccount | null {
  const wanted = address.toLowerCase();
  return placerAccounts().find((a) => a.address.toLowerCase() === wanted) ?? null;
}

// ─── bytes32 conversions ─────────────────────────────────────────────────

/** A currency code as the contract wants it: left-aligned, zero-padded. */
export function currencyToBytes32(code: string): Hex {
  return stringToHex(code, { size: 32 });
}

export function bytes32ToCurrency(value: Hex): string {
  return hexToString(value, { size: 32 }).replace(/\0+$/, "");
}

/**
 * A Solana wallet as bytes32.
 *
 * Not an associated token account — the WALLET. The contract carries this
 * through to `StockDeliveryRequested` and our worker derives the Token-2022
 * account from it. Putting an ATA here would pin delivery to an account whose
 * mint may not be the one ordered.
 */
export function solanaAddressToBytes32(address: string): Hex {
  const bytes = bs58.decode(address);
  if (bytes.length !== 32) {
    throw new Error(`${address} decodes to ${bytes.length} bytes; a Solana address is 32.`);
  }
  return `0x${Buffer.from(bytes).toString("hex")}` as Hex;
}

export function bytes32ToSolanaAddress(value: Hex): string {
  return bs58.encode(Buffer.from(value.replace(/^0x/, ""), "hex"));
}

/** 32 bytes of randomness, as the order's `ref`. Must be non-zero. */
export function randomRef(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  bytes[0] = bytes[0]! || 1; // vanishingly unlikely, but bytes32(0) reverts
  return `0x${Buffer.from(bytes).toString("hex")}` as Hex;
}

// ─── Reading settlements ─────────────────────────────────────────────────

export interface DeliveryRequest {
  orderId: bigint;
  ref: Hex;
  user: `0x${string}`;
  solanaWallet: string;
  stockId: number;
  usdcAmountRaw: bigint;
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
}

/**
 * Find the settlement for one `ref`, if it has happened and is confirmed.
 *
 * Returns null rather than throwing when it has not — that is the normal state
 * for most of an order's life, and a job that polls this should not be logging
 * errors while it waits.
 *
 * @param fromBlock where to start scanning. Pass the block the order was placed
 *                  in; scanning from genesis is both slow and, on public RPCs,
 *                  range-limited.
 */
export async function findDeliveryRequest(
  ref: Hex,
  fromBlock: bigint
): Promise<DeliveryRequest | null> {
  const client = basePublicClient();
  const latest = await client.getBlockNumber();

  const logs = await client.getLogs({
    address: integratorAddress(),
    event: INTEGRATOR_ABI.find(
      (a) => a.type === "event" && a.name === "StockDeliveryRequested"
    ) as never,
    args: { ref } as never,
    fromBlock,
    toBlock: latest,
  });
  if (logs.length === 0) return null;

  const parsed = parseEventLogs({
    abi: INTEGRATOR_ABI,
    eventName: "StockDeliveryRequested",
    logs: logs as Log[],
  });
  const hit = parsed[0];
  if (!hit) return null;

  // Reorgs are rare on Base but not impossible, and this is the one place where
  // acting early means spending money against a block that may disappear.
  if (hit.blockNumber === null || latest - hit.blockNumber < REQUIRED_CONFIRMATIONS) return null;

  const args = hit.args;
  return {
    orderId: args.orderId,
    ref: args.ref,
    user: args.user,
    solanaWallet: bytes32ToSolanaAddress(args.solanaWallet),
    stockId: Number(args.stockId),
    usdcAmountRaw: args.usdcAmount,
    txHash: hit.transactionHash,
    logIndex: hit.logIndex,
    blockNumber: hit.blockNumber,
  };
}

/**
 * Whether the CCTP burn actually happened in the settlement transaction.
 *
 * `StockDeliveryRequested` is emitted BEFORE the burn is attempted, so its
 * presence proves the buyer paid but says nothing about the bridge. The two are
 * separated on purpose: the worker must be driven even when the burn fails
 * closed, and delivery must never be gated on that event alone.
 */
export async function readBridgeOutcome(
  txHash: Hex
): Promise<{ bridged: boolean; failureReason: string | null }> {
  const receipt = await basePublicClient().getTransactionReceipt({ hash: txHash });
  const logs = parseEventLogs({ abi: INTEGRATOR_ABI, logs: receipt.logs });

  for (const log of logs) {
    if (log.eventName === "BridgedToSolana") return { bridged: true, failureReason: null };
    if (log.eventName === "BridgeFailed") {
      return { bridged: false, failureReason: decodeRevert(log.args.reason) };
    }
  }
  return { bridged: false, failureReason: null };
}

/** Best-effort prose from a captured revert blob, for the operator's log. */
function decodeRevert(reason: Hex): string {
  const hex = reason.replace(/^0x/, "");
  if (hex.length === 0) return "empty revert";
  // Error(string) — selector 08c379a0, then an ABI-encoded string.
  if (hex.startsWith("08c379a0")) {
    try {
      const len = parseInt(hex.slice(8 + 64, 8 + 128), 16);
      return Buffer.from(hex.slice(8 + 128, 8 + 128 + len * 2), "hex").toString("utf8");
    } catch {
      /* fall through to the selector */
    }
  }
  return `custom error 0x${hex.slice(0, 8)}`;
}
