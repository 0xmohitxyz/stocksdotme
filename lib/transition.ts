/**
 * The only function permitted to change `Order.state`. No exceptions.
 *
 * Everything about not paying twice rests on this being a single, guarded,
 * conditional update:
 *
 *     UPDATE Order SET state = $to, version = version + 1
 *      WHERE id = $id AND version = $expected AND state IN ($allowedFrom)
 *
 * Zero rows affected is NOT an error. It means someone else already did this —
 * a concurrent worker, a retry of the same job, a redelivered webhook — and the
 * caller should simply stop. Reporting it as a failure is what drives people to
 * add "just retry it" loops, which is how the same order gets paid twice.
 *
 * So `transition()` returns a discriminated result rather than throwing, and
 * the two outcomes a caller must handle are "I moved it" and "somebody beat me
 * to it, do nothing".
 */
import { Prisma } from "@prisma/client";
import { db } from "./db.js";
import { canTransition, isOrderState, isTerminal, type FailureCode, type OrderState } from "./states.js";

export interface TransitionInput {
  orderId: string;
  /** The state(s) this transition is valid from. All must be legal edges. */
  from: OrderState | readonly OrderState[];
  to: OrderState;
  /** Version read alongside `from`. Omit to match on state alone. */
  expectedVersion?: number;

  /** Short machine-readable label for the event row, e.g. "mint.confirmed". */
  kind: string;
  /** Who did this: "worker:deliver", "api:orders", "admin:refund", "chain". */
  actor: string;
  /**
   * Safe for the buyer to read. Null/omitted means operator-only, and the
   * public projection will not show it.
   */
  publicMessage?: string;
  /** Operator detail. May contain signatures — never sent to a browser. */
  data?: Record<string, unknown>;
  /**
   * Makes the EVENT idempotent independently of the state guard. Defaults to
   * `${kind}:${to}`, which is right when a transition happens at most once.
   * Pass something attempt-scoped for anything that legitimately repeats.
   */
  dedupeKey?: string;

  /** Extra order columns to set in the same atomic write. */
  set?: Prisma.OrderUpdateInput;
  failureCode?: FailureCode;
  failureDetail?: string;
  /** Push the next automatic attempt out by this many milliseconds. */
  backoffMs?: number;
}

export type TransitionResult =
  | { moved: true; state: OrderState; version: number; seq: number }
  /** Somebody else already moved it, or the guard did not match. Do nothing. */
  | { moved: false; reason: "raced" | "not-allowed" | "missing"; state: OrderState | null };

/**
 * Move an order, atomically, or discover that you lost the race.
 *
 * The order row, its event, and any column updates commit together — an order
 * in state X always has the event that put it there.
 */
export async function transition(input: TransitionInput): Promise<TransitionResult> {
  const fromList = (Array.isArray(input.from) ? input.from : [input.from]) as readonly OrderState[];

  // A transition not declared in states.ts is a programming error, and a loud
  // one: it means a job believes in an edge the model does not have.
  for (const f of fromList) {
    if (f !== input.to && !canTransition(f, input.to)) {
      throw new Error(
        `Illegal transition ${f} → ${input.to} (${input.kind}). ` +
          `Add it to TRANSITIONS in lib/states.ts if it is genuinely legal.`
      );
    }
  }

  return db.$transaction(async (tx) => {
    const current = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { state: true, version: true },
    });
    if (!current) return { moved: false, reason: "missing", state: null };

    const currentState = current.state;
    if (!isOrderState(currentState)) {
      throw new Error(`Order ${input.orderId} has unknown state ${JSON.stringify(currentState)}`);
    }

    if (!fromList.includes(currentState)) {
      // The common, benign case: a retry arriving after the work was done.
      return { moved: false, reason: "raced", state: currentState };
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      return { moved: false, reason: "raced", state: currentState };
    }

    // The guard. `version` in the WHERE is what makes this safe under
    // concurrency: two workers reading the same version, both passing the
    // checks above, cannot both match here.
    const changed = await tx.order.updateMany({
      where: { id: input.orderId, version: current.version, state: currentState },
      data: {
        state: input.to,
        version: { increment: 1 },
        ...(input.failureCode ? { failureCode: input.failureCode } : {}),
        ...(input.failureDetail ? { failureDetail: input.failureDetail.slice(0, 2000) } : {}),
        ...(isTerminal(input.to) ? { terminalAt: new Date() } : {}),
        ...(input.backoffMs !== undefined
          ? { nextAttemptAt: new Date(Date.now() + input.backoffMs) }
          : {}),
        ...(input.set ?? {}),
      },
    });
    if (changed.count === 0) return { moved: false, reason: "raced", state: currentState };

    const seq = await appendEvent(tx, {
      orderId: input.orderId,
      fromState: currentState,
      toState: input.to,
      kind: input.kind,
      actor: input.actor,
      dedupeKey: input.dedupeKey ?? `${input.kind}:${input.to}`,
      ...(input.publicMessage !== undefined ? { publicMessage: input.publicMessage } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
    });

    return { moved: true, state: input.to, version: current.version + 1, seq };
  });
}

type Tx = Prisma.TransactionClient;

export interface AppendEventInput {
  orderId: string;
  fromState?: string | null;
  toState: string;
  kind: string;
  actor: string;
  dedupeKey: string;
  publicMessage?: string;
  data?: Record<string, unknown>;
}

/**
 * Append to the order's log, assigning the next sequence number.
 *
 * `seq` is allocated inside the enclosing transaction, so it is gap-free per
 * order — which is what lets the SSE client use it as a Last-Event-ID and know
 * it missed nothing. A duplicate `dedupeKey` is swallowed: the event already
 * exists, and its sequence number is returned.
 */
export async function appendEvent(tx: Tx, input: AppendEventInput): Promise<number> {
  const last = await tx.orderEvent.findFirst({
    where: { orderId: input.orderId },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  const seq = (last?.seq ?? 0) + 1;

  try {
    await tx.orderEvent.create({
      data: {
        orderId: input.orderId,
        seq,
        fromState: input.fromState ?? null,
        toState: input.toState,
        kind: input.kind,
        dedupeKey: input.dedupeKey,
        publicMessage: input.publicMessage ?? null,
        data: input.data ? JSON.stringify(input.data, jsonSafe) : null,
        actor: input.actor,
      },
    });
    return seq;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const existing = await tx.orderEvent.findFirst({
        where: { orderId: input.orderId, dedupeKey: input.dedupeKey },
        select: { seq: true },
      });
      if (existing) return existing.seq;
    }
    throw e;
  }
}

/** Log an event without changing state — progress notes inside a long step. */
export async function note(input: AppendEventInput): Promise<number> {
  return db.$transaction((tx) => appendEvent(tx, input));
}

/** bigint is not JSON-serialisable, and half our amounts are bigint. */
function jsonSafe(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/**
 * Claim a batch of orders for a job.
 *
 * Deliberately NOT a lock. The claim is the conditional update the job does
 * first; this only decides who bothers to look. Two workers picking the same
 * row is fine and expected — one of them gets `moved: false`.
 */
export async function dueOrders(
  states: readonly OrderState[],
  limit = 20
): Promise<{ id: string; state: string; version: number; attempts: number }[]> {
  return db.order.findMany({
    where: { state: { in: states as string[] }, nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
    select: { id: true, state: true, version: true, attempts: true },
  });
}

/** Bounded exponential backoff: 2s, 8s, 30s, 2m, 5m, then stay at 5m. */
const BACKOFF_MS = [2_000, 8_000, 30_000, 120_000, 300_000] as const;
export function backoffFor(attempt: number): number {
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 300_000;
}

/** How many attempts before a job gives up and asks for a human. */
export const MAX_ATTEMPTS = BACKOFF_MS.length;

/**
 * Record an attempt and push the next one out, WITHOUT changing state.
 *
 * Used by jobs that stay in the same state across retries (attestation
 * polling, rebroadcast). Keeps `attempts` honest so the give-up threshold means
 * something.
 */
export async function deferAttempt(orderId: string, attempt: number): Promise<void> {
  await db.order.update({
    where: { id: orderId },
    data: { attempts: attempt + 1, nextAttemptAt: new Date(Date.now() + backoffFor(attempt)) },
  });
}
