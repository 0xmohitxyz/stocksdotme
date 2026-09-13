/**
 * POST /api/orders/:id/hints — "I think my payment went through."
 *
 * This route CANNOT CHANGE STATE, and that is the whole design. The browser is
 * the first to know the buyer finished paying, and that knowledge is worth
 * about nine seconds of latency. But a browser is also the last thing that
 * should be able to trigger a payout: anyone holding an order id could say
 * "paid" and, if we believed it, get a stock delivered.
 *
 * So the hint does exactly one thing — it moves the order to the front of the
 * settlement watcher's queue by clearing `nextAttemptAt`. The watcher then goes
 * and reads Base, as it always would, and reaches its own conclusion. A lying
 * client wastes one RPC call.
 */
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { appendEvent } from "@/lib/transition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** States where hurrying the watcher along is useful. */
const WORTH_HURRYING = ["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"];

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  const order = await db.order.findUnique({ where: { id }, select: { id: true, state: true } });
  if (!order) return NextResponse.json({ error: "No such order." }, { status: 404 });

  if (!WORTH_HURRYING.includes(order.state)) {
    // Not an error. The order has already moved on, which is the outcome the
    // hint was hoping for.
    return NextResponse.json({ accepted: false, state: order.state });
  }

  await db.order.update({ where: { id }, data: { nextAttemptAt: new Date(0) } });

  // Logged as an untrusted claim, so the timeline shows what the client said
  // alongside what the chain later confirmed. Those two disagreeing is worth
  // being able to see.
  await db
    .$transaction((tx) =>
      appendEvent(tx, {
        orderId: id,
        toState: order.state,
        kind: "hint.paid",
        actor: "client",
        dedupeKey: `hint:${Math.floor(Date.now() / 10_000)}`,
        data: { note: "client claims payment completed; unverified" },
      })
    )
    .catch(() => undefined);

  return NextResponse.json({ accepted: true, state: order.state });
}
