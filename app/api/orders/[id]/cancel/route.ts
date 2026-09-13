/**
 * POST /api/orders/:id/cancel — abandon an order before paying.
 *
 * Only reachable while the buyer's money is still theirs. Past `FIAT_CONFIRMED`
 * the rupees have left as a UPI push, which nobody can reverse programmatically
 * — so "cancel" there would be a button that lies. The honest path after that
 * point is delivery or an automatic USDC refund, and `moneyIsGood()` is what
 * separates the two.
 */
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { transition } from "@/lib/transition";
import { moneyIsGood, isTerminal, type OrderState } from "@/lib/states";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  const order = await db.order.findUnique({ where: { id }, select: { state: true } });
  if (!order) return NextResponse.json({ error: "No such order." }, { status: 404 });

  const state = order.state as OrderState;

  if (isTerminal(state)) {
    return NextResponse.json({ cancelled: false, state, reason: "This order is already finished." });
  }
  if (moneyIsGood(state)) {
    return NextResponse.json(
      {
        cancelled: false,
        state,
        reason:
          "Your payment has already gone through, so this cannot be cancelled. " +
          "If we cannot deliver the stock we will send your dollars back as USDC automatically.",
      },
      { status: 409 }
    );
  }

  // An in-flight placement is not cancellable. `PLACING_FIAT` means a Base
  // transaction has been sent and we do not yet know whether it created an
  // order; cancelling on top of that would leave a live on-chain order with no
  // row watching it. It resolves itself within a block either way.
  if (state === "PLACING_FIAT") {
    return NextResponse.json(
      {
        cancelled: false,
        state,
        reason: "We are still creating the order. Give it a moment and try again.",
      },
      { status: 409 }
    );
  }

  // Spelled out per state rather than computed, so check-transitions.ts can
  // verify both edges. A ternary here hid two undeclared transitions.
  const moved =
    state === "DRAFT"
      ? await transition({
          orderId: id,
          from: "DRAFT",
          to: "ABANDONED",
          kind: "order.cancelled",
          actor: "client",
          publicMessage: "Order cancelled. You were not charged.",
        })
      : await transition({
          orderId: id,
          from: ["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"],
          to: "FIAT_CANCELLED",
          kind: "order.cancelled",
          actor: "client",
          publicMessage: "Order cancelled. You were not charged.",
        });

  // Losing the race means the order moved on while we were deciding — most
  // likely the payment landed. Report where it actually is.
  if (!moved.moved) {
    return NextResponse.json({ cancelled: false, state: moved.state, reason: "It moved on." });
  }
  return NextResponse.json({ cancelled: true, state: moved.state });
}
