/**
 * The sell endpoints.
 *
 * Three steps, because a sale needs the seller's signature in the middle:
 *
 *   POST { action: "quote" }    what is this worth right now
 *   POST { action: "prepare" }  build it, sign as fee payer, hand it over
 *   POST { action: "submit" }   broadcast the countersigned bytes, verify
 *
 * One route rather than three files because they are one conversation, and
 * splitting them would put the shared validation in a fourth place.
 *
 * No authentication. A prepared sale can only move tokens the SELLER signs for,
 * so the worst an attacker can do with someone else's address is generate a
 * transaction that nobody can sign. The dangerous direction — spending our
 * treasury — is bounded by the sale being atomic: our USDC only leaves in the
 * same transaction their stock arrives.
 */
import { NextResponse } from "next/server";
import { applyPragmas } from "@/lib/db";
import { prepareSale, quoteSell, submitSale, SellRejected } from "@/lib/sell";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  action?: string;
  seller?: string;
  stockId?: number;
  amountRaw?: string;
  id?: string;
  signedTx?: string;
}

export async function POST(req: Request): Promise<NextResponse> {
  await applyPragmas();

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  try {
    switch (body.action) {
      case "quote": {
        const stockId = Number(body.stockId);
        const amountRaw = BigInt(body.amountRaw ?? "0");
        return NextResponse.json(await quoteSell(stockId, amountRaw));
      }

      case "prepare": {
        if (!body.seller) {
          return NextResponse.json({ error: "Which wallet is selling?" }, { status: 400 });
        }
        return NextResponse.json(
          await prepareSale({
            seller: body.seller,
            stockId: Number(body.stockId),
            amountRaw: BigInt(body.amountRaw ?? "0"),
          })
        );
      }

      case "submit": {
        if (!body.id || !body.signedTx) {
          return NextResponse.json({ error: "Expected id and signedTx." }, { status: 400 });
        }
        return NextResponse.json(await submitSale(body.id, body.signedTx));
      }

      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (e) {
    if (e instanceof SellRejected) {
      // 422: the request was well formed, we are declining it. The message is
      // written for the seller, so it goes straight to the screen.
      return NextResponse.json({ error: e.message, code: e.code }, { status: 422 });
    }
    console.error("[api/sell]", body.action, e);
    return NextResponse.json(
      { error: "We could not complete that. Nothing has moved." },
      { status: 500 }
    );
  }
}
