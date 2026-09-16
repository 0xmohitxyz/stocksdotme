/**
 * Operator states → what the buyer sees.
 *
 * Twenty-odd states exist because the operator needs to tell four kinds of
 * uncertainty apart. The buyer needs five steps and an honest sentence. This
 * file is the whole of that mapping, so UI copy never has to know what a
 * durable nonce is, and so a new state cannot silently render as nothing.
 *
 * Rules this encodes:
 *   - Never say "failed" for something that might still succeed. An in-flight
 *     transaction the RPC cannot see is still "finishing up", because it is.
 *   - Never show a step going backwards. A retry stays on its step; progress
 *     is monotonic per step even when the internal state loops.
 *   - Say plainly whether the buyer has been charged. It is the only question
 *     they actually have when something goes wrong.
 */
import { isTerminal, moneyIsGood, type OrderState } from "./states.js";
import { formatUsdc, uiSharesFromRaw } from "./money.js";

export interface StepView {
  /** 1-5. The dots in the UI. */
  step: number;
  label: string;
}

export const STEPS: readonly StepView[] = [
  { step: 1, label: "Order created" },
  { step: 2, label: "Pay with UPI" },
  { step: 3, label: "Payment confirmed" },
  { step: 4, label: "Buying your stock" },
  { step: 5, label: "In your wallet" },
] as const;

export type Tone = "pending" | "active" | "good" | "warn" | "bad";

export interface Projection {
  step: number;
  /** 0-100. Monotonic for a given order under normal progress. */
  progressPct: number;
  /** One sentence, written for the buyer. */
  message: string;
  tone: Tone;
  /** Whether anything is still moving. Drives the spinner and SSE close. */
  active: boolean;
  terminal: boolean;
  /** Has the buyer's money left them? The question they actually ask. */
  charged: boolean;
  /** May the buyer still cancel without paying? */
  cancellable: boolean;
  /** Something needs a human. Show a contact route, not a retry button. */
  needsHuman: boolean;
}

interface Row {
  step: number;
  pct: number;
  message: string;
  tone: Tone;
  needsHuman?: boolean;
}

const VIEW: Record<OrderState, Row> = {
  DRAFT: { step: 1, pct: 2, message: "Setting up your order.", tone: "active" },
  PLACING_FIAT: { step: 1, pct: 8, message: "Reserving your order on Base.", tone: "active" },
  AWAITING_FIAT: {
    step: 2,
    pct: 15,
    message: "Scan the QR and pay. You have not been charged yet.",
    tone: "active",
  },

  FIAT_ACCEPTED: {
    step: 2,
    pct: 22,
    message: "A payment partner has accepted your order. Complete the payment to continue.",
    tone: "active",
  },
  FIAT_PAID_UNCONFIRMED: {
    step: 2,
    pct: 30,
    message: "Checking your payment. This usually takes a few seconds.",
    tone: "active",
  },

  FIAT_CONFIRMED: { step: 3, pct: 40, message: "Payment confirmed.", tone: "good" },
  BURN_CONFIRMED: {
    step: 3,
    pct: 48,
    message: "Your dollars are on their way to Solana.",
    tone: "active",
  },
  ATTESTATION_PENDING: {
    step: 3,
    pct: 54,
    message: "Waiting for Circle to sign off on the transfer.",
    tone: "active",
  },
  // Money is safe, it just has not moved. Say so — this is the state where a
  // vague message would make someone think they had been robbed.
  BRIDGE_UNBRIDGED: {
    step: 3,
    pct: 45,
    message:
      "Your payment arrived but the transfer to Solana has not gone through yet. " +
      "Your funds are held safely and we are retrying.",
    tone: "warn",
  },

  MINT_SUBMITTING: { step: 4, pct: 62, message: "Delivering dollars to Solana.", tone: "active" },
  MINT_RETRY: { step: 4, pct: 60, message: "Delivering dollars to Solana.", tone: "active" },
  MINT_CONFIRMED: { step: 4, pct: 70, message: "Dollars received on Solana.", tone: "good" },

  SWAP_QUOTED: { step: 4, pct: 76, message: "Finding you the best price.", tone: "active" },
  SWAP_RETRY: { step: 4, pct: 74, message: "Re-checking the price.", tone: "active" },
  SWAP_SIGNED: { step: 4, pct: 84, message: "Buying your stock.", tone: "active" },
  SWAP_SUBMITTED: { step: 4, pct: 88, message: "Buying your stock.", tone: "active" },
  SWAP_LANDED_ERR: {
    step: 4,
    pct: 80,
    message: "The price moved while we were buying. Trying again at a fresh price.",
    tone: "warn",
  },
  // Deliberately NOT "failed". The transaction can still land.
  SWAP_IN_FLIGHT_STALE: {
    step: 4,
    pct: 88,
    message: "Finishing up. Confirming with the network.",
    tone: "active",
  },
  VERIFYING: { step: 4, pct: 94, message: "Confirming it reached your wallet.", tone: "active" },

  DELIVERED: { step: 5, pct: 100, message: "Done. The stock is in your wallet.", tone: "good" },
  PARTIALLY_DELIVERED: {
    step: 5,
    pct: 100,
    message: "Your stock arrived, but for less than we quoted. We are looking into the difference.",
    tone: "warn",
    needsHuman: true,
  },

  REFUND_PENDING: {
    step: 4,
    pct: 90,
    message: "We could not complete the purchase, so we are sending your dollars back as USDC.",
    tone: "warn",
  },
  REFUNDED_USDC: {
    step: 5,
    pct: 100,
    message: "We could not buy the stock, so we sent USDC to your wallet instead.",
    tone: "warn",
  },

  FIAT_CANCELLED: { step: 2, pct: 0, message: "Order cancelled. You were not charged.", tone: "bad" },
  FIAT_EXPIRED: {
    step: 2,
    pct: 0,
    message: "This order expired before payment. You were not charged.",
    tone: "bad",
  },
  PLACE_FAILED: {
    step: 1,
    pct: 0,
    message: "We could not create the order. You were not charged.",
    tone: "bad",
  },
  ABANDONED: { step: 1, pct: 0, message: "Order abandoned. You were not charged.", tone: "bad" },

  DELIVERY_UNVERIFIED: {
    step: 4,
    pct: 95,
    message:
      "Something went wrong on our side and we have stopped to check it by hand " +
      "rather than risk sending twice. Your funds are accounted for.",
    tone: "bad",
    needsHuman: true,
  },
  MANUAL_REVIEW: {
    step: 4,
    pct: 90,
    message: "This order needs a person to look at it. Your funds are accounted for.",
    tone: "bad",
    needsHuman: true,
  },
};

/**
 * Is this over, as far as the BUYER is concerned?
 *
 * Not the same question as `isTerminal`, which asks whether the WORKER is still
 * driving the order. The two came apart when `FIAT_EXPIRED` stopped being
 * terminal: we keep checking expired orders on a slow rota, because expiry is
 * our timer and a buyer who pays late still pays. But the worker quietly
 * watching is not something the buyer is waiting on, and treating it as
 * "active" listed abandoned orders under "In progress" — which is both wrong
 * and slightly alarming, since it implies their money is somewhere.
 *
 * So the buyer's view is the operator's view plus the states where nothing
 * will happen without the buyer doing something first.
 */
function isFinishedForBuyer(state: OrderState): boolean {
  return isTerminal(state) || state === "FIAT_EXPIRED";
}

export function project(state: OrderState): Projection {
  const row = VIEW[state];
  return {
    step: row.step,
    progressPct: row.pct,
    message: row.message,
    tone: row.tone,
    active: !isFinishedForBuyer(state),
    terminal: isFinishedForBuyer(state),
    charged: moneyIsGood(state),
    cancellable: !moneyIsGood(state) && !isTerminal(state),
    needsHuman: row.needsHuman ?? false,
  };
}

/**
 * The public shape of an order. THE ONLY THING AN API ROUTE MAY RETURN.
 *
 * Constructed by listing what goes out rather than by deleting what must not,
 * because the delete-list approach silently leaks whatever gets added later.
 * Signatures, nonce accounts and treasury addresses are not here on purpose.
 */
export interface PublicOrder {
  id: string;
  state: OrderState;
  step: number;
  progressPct: number;
  message: string;
  tone: Tone;
  active: boolean;
  terminal: boolean;
  charged: boolean;
  cancellable: boolean;
  needsHuman: boolean;

  symbol: string;
  stockId: number;
  currency: string;
  fiatAmount: string;
  usdcAmount: string;
  solanaAddress: string;

  /** Only once delivered, and read off the ledger — never from a quote. */
  deliveredShares: number | null;
  deliveredRaw: string | null;
  refundedUsdc: string | null;

  /** Explorer links the buyer can check for themselves. */
  links: { label: string; url: string }[];

  createdAt: string;
  updatedAt: string;
}

/** The subset of an order row this projection is allowed to see. */
export interface ProjectableOrder {
  id: string;
  state: string;
  symbol: string;
  stockId: number;
  decimals: number;
  currency: string;
  fiatAmount: string;
  usdcAmountRaw: bigint;
  solanaAddress: string;
  deliveredRaw: bigint;
  refundedRaw: bigint;
  burnTxHash: string | null;
  mintSignature: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExplorerLinks {
  base: (hash: string) => string;
  solana: (sig: string) => string;
}

/**
 * Build the public view of an order.
 *
 * This is the ONLY function an API route may use to render an order, and it is
 * written as an allow-list. A deny-list — take the row, delete the secrets —
 * leaks every column added afterwards, and the columns being added to this
 * table are signatures and treasury addresses.
 *
 * @param multiplier the live scaledUiAmount multiplier, for display only. The
 *        delivered RAW figure is also returned, because that is the number that
 *        can be checked against the chain and the multiplier cannot.
 */
export function toPublicOrder(
  order: ProjectableOrder,
  links: ExplorerLinks,
  multiplier = 1
): PublicOrder {
  const state = order.state as OrderState;
  const p = project(state);

  const explorerLinks: { label: string; url: string }[] = [];
  if (order.burnTxHash) {
    explorerLinks.push({ label: "Payment on Base", url: links.base(order.burnTxHash) });
  }
  if (order.mintSignature) {
    explorerLinks.push({ label: "Dollars on Solana", url: links.solana(order.mintSignature) });
  }

  return {
    id: order.id,
    state,
    step: p.step,
    progressPct: p.progressPct,
    message: p.message,
    tone: p.tone,
    active: p.active,
    terminal: p.terminal,
    charged: p.charged,
    cancellable: p.cancellable,
    needsHuman: p.needsHuman,

    symbol: order.symbol,
    stockId: order.stockId,
    currency: order.currency,
    fiatAmount: order.fiatAmount,
    usdcAmount: formatUsdc(order.usdcAmountRaw),
    solanaAddress: order.solanaAddress,

    deliveredShares:
      order.deliveredRaw > 0n
        ? uiSharesFromRaw(order.deliveredRaw, order.decimals, multiplier)
        : null,
    deliveredRaw: order.deliveredRaw > 0n ? order.deliveredRaw.toString() : null,
    refundedUsdc: order.refundedRaw > 0n ? formatUsdc(order.refundedRaw) : null,

    links: explorerLinks,

    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}
