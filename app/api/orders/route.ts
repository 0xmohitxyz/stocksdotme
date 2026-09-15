/**
 * POST /api/orders — create an order and place it on Base.
 *
 * Idempotency-Key is honoured because this endpoint spends gas and creates an
 * on-chain order. A browser retrying on a flaky connection must not produce two
 * orders, and "the user double-tapped" is not a hypothetical on a phone.
 */
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { db, applyPragmas } from "@/lib/db";
import { createOrder, isCurrency, OrderRejected } from "@/lib/orders";
import { stockById } from "@/lib/stocks";
import { project } from "@/lib/projection";
import { formatUsdc } from "@/lib/money";
import type { OrderState } from "@/lib/states";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/orders?wallet=<address> — this wallet's order history.
 *
 * Keyed on the DELIVERY ADDRESS rather than on an account id, because the
 * wallet is the account: it is what the buyer signed in to obtain, what the
 * chain records, and the only identifier that still means something if our
 * database is restored from a backup.
 *
 * Returns the same allow-listed projection as the single-order endpoint, minus
 * the fields a list does not need. Knowing a wallet address reveals only that
 * wallet's orders, which is public on-chain information anyway.
 */
export async function GET(req: Request): Promise<NextResponse> {
  await applyPragmas();

  const url = new URL(req.url);
  const wallet = url.searchParams.get("wallet")?.trim();
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 25), 100);

  if (!wallet) return NextResponse.json({ error: "Which wallet?" }, { status: 400 });
  try {
    new PublicKey(wallet);
  } catch {
    return NextResponse.json({ error: `${wallet} is not a Solana address.` }, { status: 400 });
  }

  const rows = await db.order.findMany({
    where: { solanaAddress: wallet },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      symbol: true,
      stockId: true,
      state: true,
      usdcAmountRaw: true,
      deliveredRaw: true,
      refundedRaw: true,
      decimals: true,
      currency: true,
      fiatAmount: true,
      createdAt: true,
    },
  });

  return NextResponse.json(
    {
      orders: rows.map((o) => {
        const p = project(o.state as OrderState);
        return {
          id: o.id,
          symbol: o.symbol,
          stockId: o.stockId,
          state: o.state,
          step: p.step,
          message: p.message,
          tone: p.tone,
          active: p.active,
          terminal: p.terminal,
          charged: p.charged,
          usdcAmount: formatUsdc(o.usdcAmountRaw),
          currency: o.currency,
          fiatAmount: o.fiatAmount,
          deliveredRaw: o.deliveredRaw > 0n ? o.deliveredRaw.toString() : null,
          refundedUsdc: o.refundedRaw > 0n ? formatUsdc(o.refundedRaw) : null,
          createdAt: o.createdAt.toISOString(),
        };
      }),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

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
