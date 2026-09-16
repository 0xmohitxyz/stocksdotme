/**
 * GET /api/portfolio?wallet=<address>
 *
 * Reads the chain, not our database — see lib/portfolio.ts for why. That also
 * makes this endpoint harmless to expose: every byte it returns is public
 * on-chain state that anyone could read for themselves with an RPC call. There
 * is nothing here to authenticate.
 */
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { readPortfolio } from "@/lib/portfolio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_MS = 8_000;
const cache = new Map<string, { at: number; body: unknown }>();

export async function GET(req: Request): Promise<NextResponse> {
  const params = new URL(req.url).searchParams;
  const wallet = params.get("wallet")?.trim();

  // Chart range. Clamped to what we could plausibly hold: the retention window
  // in lib/priceHistory.ts is a week, so a longer range returns what exists
  // rather than pretending to reach further back.
  const RANGES: Record<string, number> = {
    "1D": 24 * 60 * 60 * 1000,
    "1W": 7 * 24 * 60 * 60 * 1000,
    "1M": 30 * 24 * 60 * 60 * 1000,
    "1Y": 365 * 24 * 60 * 60 * 1000,
    ALL: 10 * 365 * 24 * 60 * 60 * 1000,
  };
  const windowMs = RANGES[params.get("range") ?? "1D"] ?? RANGES["1D"]!;
  if (!wallet) {
    return NextResponse.json({ error: "Which wallet?" }, { status: 400 });
  }

  let owner: PublicKey;
  try {
    owner = new PublicKey(wallet);
  } catch {
    return NextResponse.json({ error: `${wallet} is not a Solana address.` }, { status: 400 });
  }

  // The page polls, and each read is several RPC calls plus a price lookup
  // against a rate-limited tier. Eight seconds is short enough that a delivery
  // appears while the buyer is still looking at the screen.
  const key = owner.toBase58() + ":" + windowMs;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json(hit.body, { headers: { "x-cache": "hit" } });
  }

  try {
    const portfolio = await readPortfolio(owner.toBase58(), windowMs);
    cache.set(key, { at: Date.now(), body: portfolio });
    return NextResponse.json(portfolio, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[api/portfolio]", e);
    return NextResponse.json(
      { error: "We could not read that wallet right now. Try again in a moment." },
      { status: 503 }
    );
  }
}
