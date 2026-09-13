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
]);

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
 * The hot wallet that places orders.
 *
 * Separate from the Solana treasury by design: a compromise of one does not
 * reach the other, and this key can only ever create orders — it cannot move
 * settled USDC, which the contract routes to itself.
 */
export function baseAccount(): PrivateKeyAccount {
  const raw = requireEnv("DEPLOYER_PRIVATE_KEY", "place orders on Base");
  return privateKeyToAccount((raw.startsWith("0x") ? raw : `0x${raw}`) as Hex);
}

export function baseWalletClient(): WalletClient {
  return createWalletClient({
    account: baseAccount(),
    chain: chain(),
    transport: http(optionalEnv("BASE_RPC_URL") ?? chain().rpcUrls.default.http[0]),
  });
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
