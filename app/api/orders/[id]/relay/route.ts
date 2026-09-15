/**
 * POST /api/orders/:id/relay — send ONE narrowly-allowed Diamond call from our
 * hot wallet on the buyer's behalf.
 *
 * WHY THIS HAS TO EXIST. The P2P flow is: merchant marks ACCEPTED → **the buyer
 * marks PAID** → merchant marks COMPLETED. That middle step is an on-chain
 * transaction, and the Diamond only accepts it from the address that placed the
 * order — which is our hot wallet, because the buyer has no EVM wallet and no
 * Base gas. Without this route the checkout widget's confirm button cannot
 * work, and an order sits at ACCEPTED forever with the buyer's rupees already
 * gone.
 *
 * WHY IT IS DANGEROUS, AND WHAT MAKES IT SAFE. "An endpoint that sends
 * transactions from our hot wallet" is exactly the shape of an own-goal. Four
 * checks, each of which must pass:
 *
 *   1. `to` MUST be the Diamond. Nothing else is reachable — not a token, not
 *      our own integrator, not an arbitrary contract.
 *   2. The 4-byte selector must be one of three we allow: paidBuyOrder,
 *      cancelOrder, raiseDispute. Everything else is refused, including calls
 *      that would be harmless — an allow-list only works if it is short.
 *   3. The `_orderId` encoded in the calldata must equal THIS order's P2P id.
 *      This is the important one: without it, anyone holding any order link
 *      could mark somebody else's order paid.
 *   4. The order must still be pre-payment. Once settlement is confirmed there
 *      is nothing legitimate left to relay.
 *
 * What remains after that is: someone who knows an order id can mark that one
 * order paid, or cancel it. Which is precisely what the buyer holding the link
 * is supposed to be able to do. The residual risk is a buyer marking paid
 * without paying — which costs them nothing and gains them nothing, because
 * the merchant still has to confirm, and OUR side never acts on anything but a
 * confirmed Base log.
 *
 * Every call is audited.
 */
import { NextResponse } from "next/server";
import { getAddress, isAddressEqual, toFunctionSelector, type Hex } from "viem";
import { db } from "@/lib/db";
import { basePublicClient, baseWalletClient, placerByAddress, chain } from "@/lib/base";
import { requireEnv } from "@/lib/env";
import { moneyIsGood, isTerminal, type OrderState } from "@/lib/states";
import { appendEvent } from "@/lib/transition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The only calls that may leave our hot wallet through this route.
 *
 * All three take `_orderId` as their first `uint256`, which is what lets check
 * (3) below read it the same way for every entry.
 */
const ALLOWED_SIGNATURES = [
  "paidBuyOrder(uint256)",
  "cancelOrder(uint256)",
  "raiseDispute(uint256,uint256)",
] as const;

/**
 * Selector → name, DERIVED rather than written down.
 *
 * Hardcoding the hex is how this goes wrong quietly: a wrong selector does not
 * fail loudly, it just refuses a call that should have worked, and the symptom
 * is a confirm button that does nothing. (Two of three hand-written selectors
 * here were wrong on the first pass.) Deriving them means the signature is the
 * single source of truth and a typo is a compile-time problem.
 */
const ALLOWED: Record<string, string> = Object.fromEntries(
  ALLOWED_SIGNATURES.map((sig) => [toFunctionSelector(sig), sig.slice(0, sig.indexOf("("))])
);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  const order = await db.order.findUnique({
    where: { id },
    select: { id: true, state: true, p2pOrderId: true, placerAddress: true },
  });
  if (!order) return NextResponse.json({ error: "No such order." }, { status: 404 });

  const state = order.state as OrderState;
  // Check 4. Past the money-good fence there is nothing to mark or cancel, and
  // relaying anything then could only confuse the Diamond's view of an order
  // we have already acted on.
  if (moneyIsGood(state) || isTerminal(state)) {
    return NextResponse.json(
      { error: `This order is ${state}; there is nothing left to confirm.` },
      { status: 409 }
    );
  }
  if (!order.p2pOrderId) {
    return NextResponse.json({ error: "This order has no P2P order id yet." }, { status: 409 });
  }

  let body: { to?: string; data?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  const to = body.to;
  const data = (body.data ?? "") as Hex;
  if (!to || !data.startsWith("0x") || data.length < 10) {
    return NextResponse.json({ error: "Expected { to, data }." }, { status: 400 });
  }

  // Check 1 — the Diamond, and only the Diamond.
  const diamond = getAddress(requireEnv("DIAMOND_ADDRESS"));
  if (!isAddressEqual(getAddress(to), diamond)) {
    return NextResponse.json(
      { error: "This relay only sends to the P2P Diamond." },
      { status: 403 }
    );
  }

  // Check 2 — a short allow-list of selectors.
  const selector = data.slice(0, 10).toLowerCase();
  const fnName = ALLOWED[selector];
  if (!fnName) {
    return NextResponse.json(
      { error: `Refusing to relay an unrecognised call (${selector}).` },
      { status: 403 }
    );
  }

  // Check 3 — the calldata's orderId must be THIS order's. Every allowed
  // function takes `_orderId` as its first uint256, so it is the 32 bytes
  // straight after the selector.
  const encodedOrderId = BigInt(`0x${data.slice(10, 74)}`);
  if (encodedOrderId !== BigInt(order.p2pOrderId)) {
    return NextResponse.json(
      {
        error:
          `That call targets P2P order ${encodedOrderId}, but this page is order ` +
          `${order.p2pOrderId}. Refusing.`,
      },
      { status: 403 }
    );
  }

  await db.adminAudit.create({
    data: {
      actor: "relay",
      action: `relay:${fnName}`,
      orderId: id,
      payload: JSON.stringify({ selector, p2pOrderId: order.p2pOrderId, to }),
    },
  });

  try {
    const client = basePublicClient();

    // MUST be the wallet that placed this order. The Diamond authorises
    // paidBuyOrder / cancelOrder against the placer, and we place from a pool,
    // so "whichever placer is first" would be refused on chain for most orders.
    const account = order.placerAddress ? placerByAddress(order.placerAddress) : null;
    if (!account) {
      return NextResponse.json(
        {
          error: order.placerAddress
            ? `This order was placed by ${order.placerAddress}, and that key is not ` +
              `loaded. Restore it in PLACER_PRIVATE_KEYS.`
            : `This order predates placer tracking, so it cannot be confirmed automatically.`,
        },
        { status: 409 }
      );
    }

    // Simulate first. A revert here costs nothing and names the reason, where a
    // blind send costs gas and returns a hash that failed — and the widget
    // would show the buyer a success it did not get.
    await client.call({ account, to: diamond, data });

    const hash = await baseWalletClient(account).sendTransaction({
      account,
      chain: chain(),
      to: diamond,
      data,
    });

    await db
      .$transaction((tx) =>
        appendEvent(tx, {
          orderId: id,
          toState: order.state,
          kind: `relay.${fnName}`,
          actor: "relay",
          dedupeKey: `relay:${fnName}:${hash}`,
          // Only the paid confirmation is worth showing the buyer; a cancel or
          // a dispute has its own copy elsewhere in the flow.
          ...(fnName === "paidBuyOrder"
            ? { publicMessage: "Payment submitted. Waiting for confirmation." }
            : {}),
          data: { hash, fn: fnName },
        })
      )
      .catch(() => undefined);

    // Marking paid means settlement is imminent — let the watcher look now
    // rather than on its next scheduled pass.
    await db.order.update({ where: { id }, data: { nextAttemptAt: new Date(0) } });

    return NextResponse.json({ hash });
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    console.error(`[relay:${fnName}]`, message);
    return NextResponse.json(
      { error: readableRevert(message) },
      { status: 400 }
    );
  }
}

/** Turn a Diamond revert into something the widget can show a person. */
function readableRevert(message: string): string {
  if (/OrderStatusInvalid|ORDER_STATUS_INVALID/i.test(message)) {
    return "The order is not in a state where that can be confirmed yet — the merchant may not have accepted it.";
  }
  if (/OrderNotPlaced|ORDER_NOT_PLACED/i.test(message)) return "That order is not on the network.";
  if (/OrderExpired|ORDER_EXPIRED/i.test(message)) return "That order has expired.";
  if (/NotAuthorized|NOT_AUTHORIZED/i.test(message)) {
    return "The network refused the confirmation from this account.";
  }
  if (/insufficient funds/i.test(message)) {
    return "Our gas wallet is empty. This is our problem, not yours — please try again shortly.";
  }
  return "The network refused that confirmation. Please try again in a moment.";
}
