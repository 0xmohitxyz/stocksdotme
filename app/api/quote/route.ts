/**
 * GET /api/quote?stock=1&usd=20&currency=INR
 *
 * Public and unauthenticated, so it is rate-limited and cached. The cache is
 * keyed on a ROUNDED amount rather than the exact one: quoting $19.99 and
 * $20.00 separately would multiply calls to Jupiter's 1 RPS free tier for no
 * user-visible benefit, and the price is the same either way.
 */
import { NextResponse } from "next/server";
import { buildQuote, isCurrency, OrderRejected } from "@/lib/orders";
import { stockById } from "@/lib/stocks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_MS = 10_000;
const cache = new Map<string, { at: number; body: unknown }>();

/** Crude per-IP limiter. Enough for a demo; a real one belongs at the edge. */
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_LIMIT;
}

export async function GET(req: Request): Promise<NextResponse> {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? req.headers.get("x-real-ip") ?? "local";
  if (rateLimited(ip)) {
    return NextResponse.json({ error: "Too many quotes. Slow down a moment." }, { status: 429 });
  }

  const url = new URL(req.url);
  const stockId = Number(url.searchParams.get("stock"));
  const usd = url.searchParams.get("usd") ?? "20";
  const currency = url.searchParams.get("currency") ?? "INR";

  if (!stockById(stockId)) {
    return NextResponse.json({ error: `Unknown stock ${stockId}.` }, { status: 400 });
  }
  if (!isCurrency(currency)) {
    return NextResponse.json({ error: `We do not support ${currency}.` }, { status: 400 });
  }
  if (!/^\d+(\.\d{1,6})?$/.test(usd)) {
    return NextResponse.json({ error: `${usd} is not an amount.` }, { status: 400 });
  }

  const bucket = Math.round(Number(usd));
  const key = `${stockId}:${bucket}:${currency}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json(hit.body, { headers: { "x-cache": "hit" } });
  }

  try {
    const quote = await buildQuote(stockId, usd, currency);
    // Only cache the shared part. `blocked` can depend on the exact amount
    // (over the cap, under the minimum), so caching it across a bucket would
    // block a legitimate order or allow an oversized one.
    if (!quote.blocked) cache.set(key, { at: Date.now(), body: quote });
    return NextResponse.json(quote, { headers: { "Cache-Control": "no-store", "x-cache": "miss" } });
  } catch (e) {
    if (e instanceof OrderRejected) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 400 });
    }
    console.error("[api/quote]", e);
    return NextResponse.json(
      { error: "We could not price that right now. Try again in a moment." },
      { status: 503 }
    );
  }
}
