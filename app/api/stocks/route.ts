/**
 * GET /api/stocks — the catalogue with live prices.
 *
 * Exists so the signed-out landing page can show real numbers. The phone
 * mockup there could have been filled with invented prices — that is what a
 * mockup usually is — but the four are already priced server-side for the buy
 * flow, and showing the actual market is both more honest and more convincing
 * than a designed screenshot.
 *
 * Public and cached: it is the same data the picker shows, and there is nothing
 * here that is not already on a public price feed.
 */
import { NextResponse } from "next/server";
import { listStocksWithPrices } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_MS = 30_000;
let cache: { at: number; body: unknown } | null = null;

export async function GET(): Promise<NextResponse> {
  if (cache && Date.now() - cache.at < CACHE_MS) {
    return NextResponse.json(cache.body, { headers: { "x-cache": "hit" } });
  }

  try {
    const stocks = await listStocksWithPrices();
    const body = { stocks };
    cache = { at: Date.now(), body };
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // The landing page is fine without prices — it falls back to names only.
    // Failing the request would blank a section of the page for no good reason.
    return NextResponse.json({ stocks: [] }, { status: 200 });
  }
}
