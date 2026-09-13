/**
 * The operator surface. One route, an action field, and a shared secret.
 *
 * No auth framework this week: the comparison is `timingSafeEqual` against
 * `ADMIN_TOKEN`, which is the correct primitive for a fixed secret and is
 * honestly all this needs. What it is NOT is a substitute for real auth in
 * production, and the README says so.
 *
 * The important rule is a property, not a mechanism: THIS ROUTE CANNOT MOVE AN
 * ORDER INTO `DELIVERED`. A payout is earned by a ledger delta on the chain,
 * never by an operator's judgement, because an operator who can declare a
 * delivery can also declare it twice. Everything here is audited.
 */
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db, applyPragmas } from "@/lib/db";
import { optionalEnv } from "@/lib/env";
import { transition } from "@/lib/transition";
import { poolHealth, staleLeases } from "@/lib/nonce";
import { fenceStaleAttempt, startRefund } from "@/lib/deliver";
import { refundOrder } from "@/lib/refund";
import { retryBridge, checkSettlement } from "@/lib/watch";
import { setGloballyHalted, setStockHalted, isGloballyHalted } from "@/lib/guards";
import { isOrderState, type OrderState } from "@/lib/states";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorised(req: Request): boolean {
  const expected = optionalEnv("ADMIN_TOKEN");
  if (!expected) return false; // no token configured means no admin access
  const given = req.headers.get("x-admin-token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  // Lengths differing is itself a mismatch, and timingSafeEqual throws on it.
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<NextResponse> {
  if (!authorised(req)) return NextResponse.json({ error: "no" }, { status: 401 });
  await applyPragmas();

  const [byState, pool, stale, halted, recent, movements] = await Promise.all([
    db.order.groupBy({ by: ["state"], _count: { _all: true } }),
    poolHealth(),
    staleLeases(),
    isGloballyHalted(),
    db.order.findMany({
      orderBy: { updatedAt: "desc" },
      take: 40,
      select: {
        id: true,
        state: true,
        symbol: true,
        usdcAmountRaw: true,
        mintedRaw: true,
        deliveredRaw: true,
        refundedRaw: true,
        failureCode: true,
        failureDetail: true,
        solanaAddress: true,
        attempts: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    db.treasuryMovement.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { chain: true, asset: true, direction: true, amountRaw: true, kind: true, createdAt: true },
    }),
  ]);

  return NextResponse.json(
    {
      halted,
      byState: Object.fromEntries(byState.map((r) => [r.state, r._count._all])),
      noncePool: pool,
      staleLeases: stale,
      orders: recent.map((o) => ({
        ...o,
        usdcAmountRaw: o.usdcAmountRaw.toString(),
        mintedRaw: o.mintedRaw?.toString() ?? null,
        deliveredRaw: o.deliveredRaw.toString(),
        refundedRaw: o.refundedRaw.toString(),
      })),
      movements: movements.map((m) => ({ ...m, amountRaw: m.amountRaw.toString() })),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

interface Action {
  action?: string;
  orderId?: string;
  stockId?: number;
  reason?: string;
  toState?: string;
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!authorised(req)) return NextResponse.json({ error: "no" }, { status: 401 });
  await applyPragmas();

  const body = (await req.json().catch(() => ({}))) as Action;
  const { action, orderId } = body;
  if (!action) return NextResponse.json({ error: "Which action?" }, { status: 400 });

  await db.adminAudit.create({
    data: {
      actor: "admin",
      action,
      orderId: orderId ?? null,
      payload: JSON.stringify(body),
    },
  });

  try {
    switch (action) {
      // The most important button in the system. See lib/nonce.ts.
      case "fence": {
        requireOrder(orderId);
        return NextResponse.json({ result: await fenceStaleAttempt(orderId!) });
      }

      case "retry-bridge": {
        requireOrder(orderId);
        return NextResponse.json({ result: await retryBridge(orderId!) });
      }

      case "recheck-settlement": {
        requireOrder(orderId);
        return NextResponse.json({ result: await checkSettlement(orderId!) });
      }

      case "refund": {
        requireOrder(orderId);
        const queued = await startRefund(orderId!, "OPERATOR", body.reason ?? "operator refund");
        const sent = await refundOrder(orderId!);
        return NextResponse.json({ queued, sent });
      }

      case "retry-now": {
        requireOrder(orderId);
        await db.order.update({
          where: { id: orderId! },
          data: { nextAttemptAt: new Date(0), attempts: 0 },
        });
        return NextResponse.json({ result: "queued" });
      }

      case "force-state": {
        requireOrder(orderId);
        const to = String(body.toState ?? "");
        if (!isOrderState(to)) {
          return NextResponse.json({ error: `${to} is not a state.` }, { status: 400 });
        }
        // The rule this whole file exists to protect.
        if (to === "DELIVERED" || to === "REFUNDED_USDC" || to === "PARTIALLY_DELIVERED") {
          return NextResponse.json(
            {
              error:
                `Refusing to force ${to}. A payout state is earned by a ledger delta on ` +
                `the chain, not by an operator — otherwise it could be declared twice.`,
            },
            { status: 403 }
          );
        }
        const current = await db.order.findUnique({
          where: { id: orderId! },
          select: { state: true },
        });
        if (!current) return NextResponse.json({ error: "No such order." }, { status: 404 });

        const moved = await transition({
          orderId: orderId!,
          from: current.state as OrderState,
          to,
          kind: "admin.force-state",
          actor: "admin:force-state",
          dedupeKey: `force:${to}:${Date.now()}`,
          failureDetail: body.reason ?? "forced by operator",
        });
        return NextResponse.json({ moved });
      }

      case "halt-stock": {
        if (typeof body.stockId !== "number") {
          return NextResponse.json({ error: "Which stock?" }, { status: 400 });
        }
        await setStockHalted(body.stockId, body.reason ?? "halted by operator");
        return NextResponse.json({ halted: body.stockId });
      }

      case "resume-stock": {
        if (typeof body.stockId !== "number") {
          return NextResponse.json({ error: "Which stock?" }, { status: 400 });
        }
        await setStockHalted(body.stockId, null);
        return NextResponse.json({ resumed: body.stockId });
      }

      case "halt-all": {
        await setGloballyHalted(body.reason ?? "halted by operator");
        return NextResponse.json({ halted: true });
      }

      case "resume-all": {
        await setGloballyHalted(null);
        return NextResponse.json({ halted: false });
      }

      default:
        return NextResponse.json({ error: `Unknown action ${action}.` }, { status: 400 });
    }
  } catch (e) {
    console.error("[api/admin]", action, e);
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

function requireOrder(orderId: string | undefined): asserts orderId is string {
  if (!orderId) throw new Error("This action needs an orderId.");
}
