"use client";

/**
 * Live order progress, with a fallback that actually works.
 *
 * `EventSource` is the primary path because it resends `Last-Event-ID` on
 * reconnect, so the client provably cannot skip a state. But a progress bar
 * that dies on conference wifi is worse than one that was never live, and SSE
 * through a hotel proxy is not a safe bet — so after two consecutive stream
 * errors this gives up on SSE permanently and polls instead.
 *
 * Both paths converge on the same `seq` cursor, so switching between them
 * cannot duplicate or drop an event. The twenty lines that implement the
 * fallback are the difference between a working demo and a dead one.
 */
import { useEffect, useRef, useState } from "react";

export interface OrderEvent {
  seq: number;
  state: string;
  kind: string;
  step: number;
  progressPct: number;
  tone: "pending" | "active" | "good" | "warn" | "bad";
  message: string;
  charged: boolean;
  terminal: boolean;
  needsHuman: boolean;
  at: string;
}

export interface StreamState {
  events: OrderEvent[];
  latest: OrderEvent | null;
  connected: boolean;
  /** True once we have fallen back to polling. Surfaced for the operator. */
  polling: boolean;
}

const POLL_MS = 3_000;
const MAX_SSE_ERRORS = 2;

export function useOrderStream(orderId: string, initial?: OrderEvent[]): StreamState {
  const [events, setEvents] = useState<OrderEvent[]>(initial ?? []);
  const [connected, setConnected] = useState(false);
  const [polling, setPolling] = useState(false);

  // Refs, not state: the cursor is read inside long-lived callbacks and a
  // stale closure here would replay the whole stream on every reconnect.
  const cursor = useRef(initial?.at(-1)?.seq ?? 0);
  const done = useRef(false);

  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    let errors = 0;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const absorb = (incoming: OrderEvent[]) => {
      if (cancelled || incoming.length === 0) return;
      const fresh = incoming.filter((e) => e.seq > cursor.current);
      if (fresh.length === 0) return;
      cursor.current = fresh[fresh.length - 1]!.seq;
      setEvents((prev) => [...prev, ...fresh]);
      if (fresh.some((e) => e.terminal)) {
        done.current = true;
        source?.close();
      }
    };

    const startPolling = () => {
      if (cancelled || done.current) return;
      setPolling(true);
      setConnected(false);

      const poll = async () => {
        if (cancelled || done.current) return;
        try {
          // The same endpoint. Reading it as text and parsing the SSE frames
          // means there is one server-side format to keep correct, not two.
          const res = await fetch(`/api/orders/${orderId}/events?from=${cursor.current}&once=1`, {
            headers: { Accept: "text/event-stream" },
            signal: AbortSignal.timeout(8_000),
          });
          const text = await res.text();
          absorb(parseSseFrames(text));
          setConnected(true);
        } catch {
          setConnected(false);
        }
        if (!cancelled && !done.current) timer = setTimeout(poll, POLL_MS);
      };
      void poll();
    };

    const startSse = () => {
      if (cancelled || done.current) return;
      source = new EventSource(`/api/orders/${orderId}/events?from=${cursor.current}`);

      source.addEventListener("open", () => {
        errors = 0;
        setConnected(true);
      });

      source.addEventListener("state", (e) => {
        try {
          absorb([JSON.parse((e as MessageEvent<string>).data) as OrderEvent]);
        } catch {
          /* a malformed frame must not kill the stream */
        }
      });

      source.addEventListener("done", () => {
        done.current = true;
        source?.close();
        setConnected(false);
      });

      source.addEventListener("error", () => {
        setConnected(false);
        if (done.current || cancelled) return;
        errors++;
        source?.close();
        if (errors >= MAX_SSE_ERRORS) {
          // Stop trying. Somewhere between here and the server, something does
          // not do streaming, and retrying forever just leaves the bar frozen.
          startPolling();
        } else {
          timer = setTimeout(startSse, 1_500);
        }
      });
    };

    // One catch-up fetch before subscribing, so a page opened late shows the
    // real state immediately instead of an empty bar until the next event.
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}`, { cache: "no-store" });
        if (res.ok && !cancelled) {
          const o = (await res.json()) as {
            state: string;
            step: number;
            progressPct: number;
            tone: OrderEvent["tone"];
            message: string;
            charged: boolean;
            terminal: boolean;
            needsHuman: boolean;
            updatedAt: string;
          };
          if (cursor.current === 0) {
            setEvents([{ seq: 0, kind: "snapshot", at: o.updatedAt, ...o }]);
            if (o.terminal) done.current = true;
          }
        }
      } catch {
        /* the stream will fill this in */
      }
      if (!done.current) startSse();
    })();

    return () => {
      cancelled = true;
      source?.close();
      if (timer) clearTimeout(timer);
    };
  }, [orderId]);

  return { events, latest: events.at(-1) ?? null, connected, polling };
}

/** Pull `data:` payloads out of a chunk of SSE text. */
function parseSseFrames(text: string): OrderEvent[] {
  const out: OrderEvent[] = [];
  for (const frame of text.split("\n\n")) {
    const line = frame.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    try {
      const parsed = JSON.parse(line.slice(6)) as OrderEvent;
      if (typeof parsed.seq === "number") out.push(parsed);
    } catch {
      /* keepalives and `done` frames land here; both are fine to skip */
    }
  }
  return out;
}
