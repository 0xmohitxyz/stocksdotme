/**
 * POST /api/orders — create an order and place it on Base.
 *
 * Idempotency-Key is honoured because this endpoint spends gas and creates an
 * on-chain order. A browser retrying on a flaky connection must not produce two
 * orders, and "the user double-tapped" is not a hypothetical on a phone.
 */
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { db, applyPragmas } from "@/lib/db";
import { createOrder, isCurrency, OrderRejected } from "@/lib/orders";
import { stockById } from "@/lib/stocks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  stockId?: number;
  usdAmount?: string;
  currency?: string;
  solanaAddress?: string;
  relayPubkey?: string;
  circleId?: string;
}

export async function POST(req: Request): Promise<NextResponse> {
  await applyPragmas();

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  const stockId = Number(body.stockId);
  const usdAmount = String(body.usdAmount ?? "");
  const currency = String(body.currency ?? "");
  const solanaAddress = String(body.solanaAddress ?? "").trim();

  if (!stockById(stockId)) {
    return NextResponse.json({ error: `Unknown stock ${body.stockId}.` }, { status: 400 });
  }
  if (!isCurrency(currency)) {
    return NextResponse.json({ error: `We do not support ${currency}.` }, { status: 400 });
  }
  if (!/^\d+(\.\d{1,6})?$/.test(usdAmount)) {
    return NextResponse.json({ error: `${usdAmount} is not an amount.` }, { status: 400 });
  }
  if (!solanaAddress) {
    return NextResponse.json({ error: "Where should we send the stock?" }, { status: 400 });
  }

  const idemKey = req.headers.get("Idempotency-Key");
  const requestHash = createHash("sha256")
    .update(JSON.stringify({ stockId, usdAmount, currency, solanaAddress }))
    .digest("hex");

  if (idemKey) {
    const seen = await db.idempotencyKey.findUnique({ where: { key: idemKey } });
    if (seen) {
      // Same key, different request. Almost always a client bug, and replaying
      // the first response would hide it.
      if (seen.requestHash !== requestHash) {
        return NextResponse.json(
          { error: "That idempotency key was used for a different order." },
          { status: 409 }
        );
      }
      return NextResponse.json(JSON.parse(seen.responseJson), { headers: { "x-idempotent": "replay" } });
    }
  }

  try {
    const created = await createOrder({
      stockId,
      usdAmount,
      currency,
      solanaAddress,
      ...(body.relayPubkey ? { relayPubkey: body.relayPubkey } : {}),
      ...(body.circleId ? { circleId: BigInt(body.circleId) } : {}),
    });

    if (idemKey) {
      await db.idempotencyKey
        .create({
          data: {
            key: idemKey,
            route: "POST /api/orders",
            requestHash,
            responseJson: JSON.stringify(created),
          },
        })
        .catch(() => undefined); // a race here means someone else stored it
    }

    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    if (e instanceof OrderRejected) {
      // 422 rather than 400: the request was well-formed, we are declining it.
      return NextResponse.json({ error: e.message, code: e.code }, { status: 422 });
    }
    console.error("[api/orders]", e);
    return NextResponse.json(
      { error: "We could not create the order. You have not been charged." },
      { status: 500 }
    );
  }
}
