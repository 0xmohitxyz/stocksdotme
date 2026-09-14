/**
 * The order lifecycle, and the only place legal transitions are declared.
 *
 * Two audiences are served by one enum, and keeping them separate matters:
 *
 *   - The OPERATOR needs to know exactly where an order is, including the four
 *     distinct ways a swap can be uncertain. Collapsing those into "failed"
 *     is how you double-pay.
 *   - The BUYER needs five steps and a progress bar. `lib/projection.ts` maps
 *     these onto that, so UI copy never has to know about nonces.
 *
 * The transition map below is enforced by `lib/transition.ts` on every write.
 * If a state change is not listed here it cannot happen, which means a bug in a
 * worker job surfaces as a refused transition rather than as a corrupted order.
 */

export const ORDER_STATES = [
  // ─── 1. Order created ────────────────────────────────────────────────
  "DRAFT",
  "PLACING_FIAT",
  "AWAITING_FIAT",

  // ─── 2. Pay ──────────────────────────────────────────────────────────
  "FIAT_ACCEPTED",
  "FIAT_PAID_UNCONFIRMED",

  // ─── 3. Payment confirmed, money is good ─────────────────────────────
  /** The fence. Verified from Base logs, never from the browser. */
  "FIAT_CONFIRMED",
  /** DepositForBurn seen in the settlement transaction. */
  "BURN_CONFIRMED",
  "ATTESTATION_PENDING",
  /** The burn reverted inside onOrderComplete; USDC is reserved on Base. */
  "BRIDGE_UNBRIDGED",

  // ─── 4. Buying the stock ─────────────────────────────────────────────
  "MINT_SUBMITTING",
  "MINT_RETRY",
  /** Native USDC is in the treasury account on Solana. */
  "MINT_CONFIRMED",
  "SWAP_QUOTED",
  "SWAP_RETRY",
  /** Signature written ahead of broadcast. Point of no return. */
  "SWAP_SIGNED",
  "SWAP_SUBMITTED",
  /** Executed and reverted. The nonce is spent, so replay is impossible. */
  "SWAP_LANDED_ERR",
  /** RPC cannot find it. It may still land. NEVER treat as failure. */
  "SWAP_IN_FLIGHT_STALE",
  "VERIFYING",

  // ─── 5. Terminal ─────────────────────────────────────────────────────
  "DELIVERED",
  "PARTIALLY_DELIVERED",
  "REFUND_PENDING",
  "REFUNDED_USDC",
  "FIAT_CANCELLED",
  "FIAT_EXPIRED",
  "PLACE_FAILED",
  "ABANDONED",
  /** Transaction succeeded, buyer's balance did not move. Page a human. */
  "DELIVERY_UNVERIFIED",
  "MANUAL_REVIEW",
] as const;

export type OrderState = (typeof ORDER_STATES)[number];

const STATE_SET = new Set<string>(ORDER_STATES);
export const isOrderState = (v: string): v is OrderState => STATE_SET.has(v);

/**
 * States from which nothing further happens automatically.
 *
 * `DELIVERY_UNVERIFIED` and `MANUAL_REVIEW` are terminal *for the worker* while
 * remaining open for a human — that is the point. `BRIDGE_UNBRIDGED` is
 * deliberately NOT terminal: `retryBridge` is permissionless and the worker
 * keeps trying.
 */
export const TERMINAL_STATES = new Set<OrderState>([
  "DELIVERED",
  "REFUNDED_USDC",
  "FIAT_CANCELLED",
  // FIAT_EXPIRED is deliberately NOT here. It looks terminal to the buyer and
  // the progress bar treats it as an ending, but the watcher keeps checking it
  // on a slow cadence — see the note on its transitions.
  "PLACE_FAILED",
  "ABANDONED",
  "DELIVERY_UNVERIFIED",
  "MANUAL_REVIEW",
  "PARTIALLY_DELIVERED",
]);

export const isTerminal = (s: OrderState): boolean => TERMINAL_STATES.has(s);

/**
 * States past which the buyer's money has left them irreversibly.
 *
 * Reaching any of these means an order can only end in DELIVERED, a USDC
 * refund, or a human — never in a silent cancel. The UI must never offer
 * "cancel" here, and `POST /api/orders/:id/cancel` refuses.
 */
export const MONEY_IS_GOOD = new Set<OrderState>([
  "FIAT_CONFIRMED",
  "BURN_CONFIRMED",
  "ATTESTATION_PENDING",
  "BRIDGE_UNBRIDGED",
  "MINT_SUBMITTING",
  "MINT_RETRY",
  "MINT_CONFIRMED",
  "SWAP_QUOTED",
  "SWAP_RETRY",
  "SWAP_SIGNED",
  "SWAP_SUBMITTED",
  "SWAP_LANDED_ERR",
  "SWAP_IN_FLIGHT_STALE",
  "VERIFYING",
  "DELIVERED",
  "PARTIALLY_DELIVERED",
  "REFUND_PENDING",
  "REFUNDED_USDC",
  "DELIVERY_UNVERIFIED",
  "MANUAL_REVIEW",
]);

export const moneyIsGood = (s: OrderState): boolean => MONEY_IS_GOOD.has(s);

/**
 * Legal transitions. Read as "from → the states it may become".
 *
 * Self-transitions are omitted on purpose: a job that re-runs and finds the
 * order already where it wants it gets zero rows from the guarded update, which
 * `transition.ts` reports as a no-op success. Idempotence comes from the guard,
 * not from permitting a self-edge.
 */
export const TRANSITIONS: Readonly<Record<OrderState, readonly OrderState[]>> = {
  DRAFT: ["PLACING_FIAT", "ABANDONED"],
  PLACING_FIAT: ["AWAITING_FIAT", "PLACE_FAILED"],
  // MANUAL_REVIEW is reachable from every pre-payment state: a settlement whose
  // amount or recipient disagrees with our record is discovered here, and the
  // only safe response is to stop rather than to guess which side is right.
  AWAITING_FIAT: [
    "FIAT_ACCEPTED",
    "FIAT_PAID_UNCONFIRMED",
    "FIAT_CONFIRMED",
    "FIAT_CANCELLED",
    "FIAT_EXPIRED",
    "ABANDONED",
    "MANUAL_REVIEW",
  ],

  FIAT_ACCEPTED: [
    "FIAT_PAID_UNCONFIRMED",
    "FIAT_CONFIRMED",
    "FIAT_CANCELLED",
    "FIAT_EXPIRED",
    "MANUAL_REVIEW",
  ],
  FIAT_PAID_UNCONFIRMED: ["FIAT_CONFIRMED", "FIAT_CANCELLED", "FIAT_EXPIRED", "MANUAL_REVIEW"],

  // Past here the buyer has paid and every path ends in stock, USDC, or a human.
  FIAT_CONFIRMED: ["BURN_CONFIRMED", "BRIDGE_UNBRIDGED", "MANUAL_REVIEW"],
  BRIDGE_UNBRIDGED: ["BURN_CONFIRMED", "MANUAL_REVIEW"],
  // A Fast transfer is attested in about thirteen seconds, so the very first
  // poll often finds it complete and ATTESTATION_PENDING is skipped entirely.
  // Forcing the intermediate hop would be a state change that records nothing.
  BURN_CONFIRMED: ["ATTESTATION_PENDING", "MINT_SUBMITTING", "MANUAL_REVIEW"],
  ATTESTATION_PENDING: ["MINT_SUBMITTING", "MINT_RETRY", "MANUAL_REVIEW"],

  MINT_SUBMITTING: ["MINT_CONFIRMED", "MINT_RETRY", "MANUAL_REVIEW"],
  MINT_RETRY: ["MINT_SUBMITTING", "MINT_CONFIRMED", "MANUAL_REVIEW"],
  // MINT_CONFIRMED may go straight to REFUND_PENDING: preflight can find the
  // asset paused or the buyer's account frozen before we ever quote.
  MINT_CONFIRMED: ["SWAP_QUOTED", "REFUND_PENDING", "MANUAL_REVIEW"],

  SWAP_QUOTED: ["SWAP_SIGNED", "SWAP_RETRY", "REFUND_PENDING", "MANUAL_REVIEW"],
  SWAP_RETRY: ["SWAP_QUOTED", "REFUND_PENDING", "MANUAL_REVIEW"],

  /*
   * Past SWAP_SIGNED a transaction exists and its outcome is a fact about the
   * chain, not about us. Verification can therefore CONCLUDE from any of the
   * four post-signing states, not only from VERIFYING: the hop into VERIFYING
   * is bookkeeping, it can lose a race, and a delivery that actually landed
   * must be recordable regardless of which state we were mid-writing.
   *
   * So each of these carries the three verdicts — delivered, short, or
   * delivered-nothing. Omitting them does not make anything safer; it makes a
   * confirmed on-chain delivery unrecordable, which is strictly worse.
   */
  SWAP_SIGNED: ["SWAP_SUBMITTED", "VERIFYING", "SWAP_IN_FLIGHT_STALE", "MANUAL_REVIEW"],
  SWAP_SUBMITTED: [
    "VERIFYING",
    "SWAP_LANDED_ERR",
    "SWAP_IN_FLIGHT_STALE",
    "DELIVERED",
    "PARTIALLY_DELIVERED",
    "DELIVERY_UNVERIFIED",
    "MANUAL_REVIEW",
  ],

  // Landed-and-reverted consumed the nonce, so those exact bytes can never
  // execute again and a fresh attempt is safe. SWAP_QUOTED is reachable
  // directly as well as via SWAP_RETRY: the delivery job re-claims straight
  // into quoting when it picks the order up itself, and going through RETRY
  // first would be a state change that means nothing.
  SWAP_LANDED_ERR: ["SWAP_QUOTED", "SWAP_RETRY", "REFUND_PENDING", "MANUAL_REVIEW"],
  // Stale means UNKNOWN, never failed. The ways out are: the transaction turns
  // up (→ VERIFYING or a verdict), it turns up reverted (→ LANDED_ERR), or a
  // fence consumes the nonce and proves it never can (→ RETRY). Rebroadcasting
  // the same bytes is also legal and goes back through SUBMITTED.
  SWAP_IN_FLIGHT_STALE: [
    "SWAP_SUBMITTED",
    "VERIFYING",
    "SWAP_LANDED_ERR",
    "SWAP_RETRY",
    "DELIVERED",
    "PARTIALLY_DELIVERED",
    "DELIVERY_UNVERIFIED",
    "MANUAL_REVIEW",
  ],

  VERIFYING: [
    "DELIVERED",
    "PARTIALLY_DELIVERED",
    "DELIVERY_UNVERIFIED",
    // Verification is where we LEARN the transaction reverted or cannot be
    // found, so both of those are conclusions of this state, not predecessors.
    "SWAP_LANDED_ERR",
    "SWAP_IN_FLIGHT_STALE",
    "SWAP_RETRY",
    "REFUND_PENDING",
    "MANUAL_REVIEW",
  ],

  REFUND_PENDING: ["REFUNDED_USDC", "MANUAL_REVIEW"],

  // Terminal.
  DELIVERED: [],
  PARTIALLY_DELIVERED: ["MANUAL_REVIEW"],
  REFUNDED_USDC: [],
  FIAT_CANCELLED: [],
  /*
   * NOT a dead end, and this is the one "terminal" state that must not be.
   *
   * Expiry is OUR timer, not the network's. A buyer whose merchant was slow, or
   * who walked away and came back, can still complete the payment after we have
   * given up watching closely — and if they do, the rupees are gone and the
   * settlement lands on Base regardless of what our database believes.
   *
   * Refusing to act on that would mean taking someone's money and delivering
   * nothing, on the strength of a timeout we chose. So the watcher keeps
   * checking expired orders on a slow cadence, and a late settlement pulls the
   * order back into the pipeline.
   */
  FIAT_EXPIRED: ["FIAT_CONFIRMED", "MANUAL_REVIEW"],
  PLACE_FAILED: [],
  ABANDONED: [],
  DELIVERY_UNVERIFIED: ["MANUAL_REVIEW"],
  MANUAL_REVIEW: [
    // Only an operator moves an order out of review, and never straight into
    // DELIVERED — a payout is earned by a ledger delta, not by a button.
    "SWAP_RETRY",
    "REFUND_PENDING",
    "ABANDONED",
  ],
};

export function canTransition(from: OrderState, to: OrderState): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Every state reachable from `from` in one step, for admin UIs and tests.
 */
export function nextStates(from: OrderState): readonly OrderState[] {
  return TRANSITIONS[from];
}

/** Why an order ended badly. Persisted on the order, shown to the operator. */
export type FailureCode =
  | "ASSET_PAUSED"
  | "TRANSFER_HOOK_SET"
  | "DEST_ATA_FROZEN"
  | "DEST_ATA_MISMATCH"
  | "PRICE_DISLOCATED"
  | "NO_REFERENCE_PRICE"
  | "REFERENCE_STALE"
  | "IMPACT_TOO_HIGH"
  | "BELOW_ORACLE_FLOOR"
  | "SWAP_EXHAUSTED"
  | "MINT_EXHAUSTED"
  | "BRIDGE_FAILED"
  | "PLACE_REVERTED"
  | "SIMULATION_FAILED"
  | "BREAKER_TRIPPED"
  | "DELIVERED_NOTHING"
  | "OPERATOR";
