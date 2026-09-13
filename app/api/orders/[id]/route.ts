/**
 * GET /api/orders/:id — the public projection of one order.
 *
 * No authentication, because the id IS the credential: 32 bytes of randomness,
 * generated server-side and never sequential. That is the same trade every
 * "secret link" makes, and it is right here because the alternative — an
 * account — would put a signup between a buyer and the thing they just paid
 * for.
 *
 * What makes it safe is that the response is an allow-list built by
 * `toPublicOrder`, so holding the link reveals the order's progress and nothing
 * about our treasury, our signatures or our nonce accounts.
 */
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { db } from "@/lib/db";
import { toPublicOrder } from "@/lib/projection";
import { baseExplorerUrl, connection, explorerUrl } from "@/lib/solana";
import { readMintSafety } from "@/lib/token2022";
import { effectiveMultiplier } from "@/lib/money";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  const order = await db.order.findUnique({ where: { id } });
  if (!order) {
    return NextResponse.json({ error: "No such order." }, { status: 404 });
  }

  // Only look up the multiplier when there is something delivered to scale.
  // It is an RPC call, and this endpoint is polled.
  let multiplier = 1;
  if (order.deliveredRaw > 0n) {
    try {
      const safety = await readMintSafety(connection(), new PublicKey(order.mint));
      if (safety.scaledUiAmount) multiplier = effectiveMultiplier(safety.scaledUiAmount);
    } catch {
      // A missing multiplier makes the share count slightly stale, never wrong
      // by an order of magnitude, and must not fail the page.
    }
  }

  return NextResponse.json(
    toPublicOrder(
      order,
      { base: (h) => baseExplorerUrl(h), solana: (s) => explorerUrl(s) },
      multiplier
    ),
    { headers: { "Cache-Control": "no-store" } }
  );
}
