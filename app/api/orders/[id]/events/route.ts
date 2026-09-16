/**
 * GET /api/orders/:id/events — the progress stream.
 *
 * WHY SSE AND NOT POLLING. The whole flow is about thirty seconds across eight
 * or so state changes, and each state carries different copy — "scan this QR"
 * is not "payment confirmed" is not "buying your stock". Poll at two seconds
 * and the bar lurches; poll faster and it is a busy loop. More importantly,
 * `EventSource` resends `Last-Event-ID` on reconnect, and we set `id:` to
 * `OrderEvent.seq`, so a client that drops off a train's wifi provably cannot
 * miss an intermediate state. Polling gives you the current state and silently
 * loses everything in between.
 *
 * AN HONEST LIMITATION. State changes happen in the WORKER process, so this
 * handler has no in-process bus to subscribe to and polls the event table every
 * 500ms instead. That is one indexed query on a tiny table per connected
 * client, which is fine at demo scale and not how you would run this at real
 * scale. The client contract is already correct, so Postgres LISTEN/NOTIFY or a
 * Redis channel drops in behind it without touching the browser.
 */
import { db } from "@/lib/db";
import { isTerminal, type OrderState } from "@/lib/states";
import { project } from "@/lib/projection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const POLL_MS = 500;
const PING_MS = 15_000;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params;

  const order = await db.order.findUnique({ where: { id }, select: { id: true } });
  if (!order) return new Response("No such order.", { status: 404 });

  // Resume from where the client left off. `Last-Event-ID` is sent by the
  // browser automatically on reconnect; the query parameter is for the polling
  // fallback, which has to do it by hand.
  const url = new URL(req.url);
  const resumeFrom = Number(
    req.headers.get("Last-Event-ID") ?? url.searchParams.get("from") ?? "0"
  );
  let cursor = Number.isFinite(resumeFrom) ? resumeFrom : 0;

  // `once=1` drains what is pending and closes, instead of holding the
  // connection open. That is what the polling fallback in useOrderStream uses,
  // so the client has ONE frame format to parse whichever transport it ends up
  // on — and the server has one implementation to keep correct.
  const once = url.searchParams.get("once") === "1";

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      req.signal.addEventListener("abort", () => {
        closed = true;
      });

      // Tell the client how long to wait before reconnecting, rather than
      // leaving it to the browser's default.
      send(`retry: 2000\n\n`);

      let lastPing = Date.now();

      while (!closed) {
        const events = await db.orderEvent.findMany({
          where: { orderId: id, seq: { gt: cursor } },
          orderBy: { seq: "asc" },
          take: 50,
          select: { seq: true, toState: true, kind: true, publicMessage: true, createdAt: true },
        });

        for (const e of events) {
          cursor = e.seq;
          const state = e.toState as OrderState;
          const p = project(state);

          // `data` is deliberately not forwarded: it carries signatures and
          // treasury addresses. The browser gets the projection and the one
          // sentence written for it.
          const payload = {
            seq: e.seq,
            state,
            kind: e.kind,
            step: p.step,
            progressPct: p.progressPct,
            tone: p.tone,
            message: e.publicMessage ?? p.message,
            // Whether this event was WRITTEN for the buyer, as opposed to
            // falling back to the state's generic sentence. Without the
            // distinction the timeline repeated "Scan the QR and pay" for
            // every internal note that happened to occur in that state.
            milestone: e.publicMessage !== null,
            charged: p.charged,
            terminal: p.terminal,
            needsHuman: p.needsHuman,
            at: e.createdAt.toISOString(),
          };

          send(`id: ${e.seq}\nevent: state\ndata: ${JSON.stringify(payload)}\n\n`);

          if (isTerminal(state)) {
            send(`event: done\ndata: ${JSON.stringify({ state })}\n\n`);
            closed = true;
            break;
          }
        }

        if (closed) break;
        if (once) break;

        // Comment-only keepalive. Proxies and phones drop idle connections,
        // and a progress bar that dies at second 40 is worse than none.
        if (Date.now() - lastPing > PING_MS) {
          send(`: ping\n\n`);
          lastPing = Date.now();
        }

        await new Promise((r) => setTimeout(r, POLL_MS));
      }

      try {
        controller.close();
      } catch {
        /* already closed by the client */
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      // nginx buffers text/event-stream by default, which turns a live stream
      // into one big response at the end.
      "X-Accel-Buffering": "no",
    },
  });
}
