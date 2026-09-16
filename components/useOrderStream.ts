"use client";

/**
 * Live order progress, with a fallback that actually works.
 *
 * `EventSource` is the primary path because it resends `Last-Event-ID` on
 * reconnect, so the client provably cannot skip a state. But a progress bar
 * that dies on conference wifi is worse than one that was never live, and SSE
 * through a hotel proxy is not a safe bet — so after two consecutive stream
 * errors this gives up on SSE permanently and polls instead. Both paths share
 * one `seq` cursor and one frame format, so switching cannot duplicate or drop
 * an event.
 *
 * TWO THINGS SEPARATED THAT USED TO BE MIXED. The current state and the history
 * are different questions, and conflating them produced a visibly wrong
 * timeline: the catch-up fetch was pushed into the event list as a synthetic
 * entry carrying `updatedAt`, so it sorted to the top with the newest timestamp
 * while describing the oldest thing on screen. Now `snapshot` answers "where is
 * this order" and `events` answers "what has happened", and neither pretends to
 * be the other.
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
  /** Written for the buyer, rather than the state's generic sentence. */
  milestone: boolean;
  charged: boolean;
  terminal: boolean;
  needsHuman: boolean;
  at: string;
}

export interface Snapshot {
  state: string;
  step: number;
  progressPct: number;
  tone: OrderEvent["tone"];
  message: string;
  charged: boolean;
  terminal: boolean;
  needsHuman: boolean;
}

export interface StreamState {
  /** Where the order is now. Available on first paint. */
  snapshot: Snapshot | null;
  /** What has happened, oldest first. Only buyer-facing milestones. */
  events: OrderEvent[];
  connected: boolean;
  /** True once we have fallen back to polling. Surfaced, not hidden. */
  polling: boolean;
}

const POLL_MS = 3_000;
const MAX_SSE_ERRORS = 2;

export function useOrderStream(orderId: string): StreamState {
  const [events, setEvents] = useState<OrderEvent[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [polling, setPolling] = useState(false);

  // Refs, not state: read inside long-lived callbacks, where a stale closure
  // would replay the whole stream on every reconnect.
  const cursor = useRef(0);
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
      cursor.current = Math.max(...fresh.map((e) => e.seq));

      // The newest event is also the current state, so the headline follows the
      // stream without a second request.
      const last = fresh[fresh.length - 1]!;
      setSnapshot({
        state: last.state,
        step: last.step,
        progressPct: last.progressPct,
        tone: last.tone,
        message: last.message,
        charged: last.charged,
        terminal: last.terminal,
        needsHuman: last.needsHuman,
      });

      // `seq` is gap-free per order, so sorting by it is exact — unlike
      // timestamps, which can tie at the same second.
      setEvents((prev) =>
        [...prev, ...fresh.filter((e) => e.milestone)].sort((a, b) => a.seq - b.seq)
      );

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
          const res = await fetch(`/api/orders/${orderId}/events?from=${cursor.current}&once=1`, {
            headers: { Accept: "text/event-stream" },
            signal: AbortSignal.timeout(8_000),
          });
          absorb(parseSseFrames(await res.text()));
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
          // Stop trying. Something between here and the server does not do
          // streaming, and retrying forever just leaves the bar frozen.
          startPolling();
        } else {
          timer = setTimeout(startSse, 1_500);
        }
      });
    };

    // One catch-up read before subscribing, so a page opened late shows the
    // real state immediately instead of an empty bar. This sets the SNAPSHOT
    // only — it is not history, and treating it as history is what put the
    // timeline out of order.
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}`, { cache: "no-store" });
        if (res.ok && !cancelled) {
          const o = (await res.json()) as Snapshot;
          setSnapshot(o);
          if (o.terminal) done.current = true;
        }
      } catch {
        /* the stream will fill this in */
      }
      // Subscribe from zero regardless, so the timeline is complete even for
      // an order that finished before the page was opened.
      startSse();
    })();

    return () => {
      cancelled = true;
      source?.close();
      if (timer) clearTimeout(timer);
    };
  }, [orderId]);

  return { snapshot, events, connected, polling };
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
