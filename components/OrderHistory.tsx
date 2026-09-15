"use client";

/**
 * Every order this wallet has made.
 *
 * Grouped by whether something is still happening, because those are two
 * different questions. "Is my money moving right now" is urgent and belongs at
 * the top; "what did I buy in March" is browsing.
 *
 * Failed orders are kept and labelled rather than hidden. An order that ended
 * in a refund is the strongest evidence this product behaves well when it
 * cannot deliver, and burying it would be both dishonest and a waste.
 */
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "./WalletContext";

interface OrderRow {
  id: string;
  symbol: string;
  state: string;
  step: number;
  message: string;
  tone: "pending" | "active" | "good" | "warn" | "bad";
  active: boolean;
  charged: boolean;
  usdcAmount: string;
  refundedUsdc: string | null;
  createdAt: string;
}

const TONE: Record<OrderRow["tone"], string> = {
  pending: "text-muted",
  active: "text-accent",
  good: "text-good",
  warn: "text-warn",
  bad: "text-bad",
};

export function OrderHistory() {
  const { address: solanaAddress, authenticated } = useWallet();
  const [orders, setOrders] = useState<OrderRow[] | null>(null);

  const load = useCallback(async (wallet: string) => {
    try {
      const res = await fetch(`/api/orders?wallet=${wallet}&limit=50`, { cache: "no-store" });
      const body = (await res.json()) as { orders?: OrderRow[] };
      setOrders(body.orders ?? []);
    } catch {
      setOrders([]);
    }
  }, []);

  useEffect(() => {
    if (!solanaAddress) return;
    void load(solanaAddress);
    const t = setInterval(() => void load(solanaAddress), 10_000);
    return () => clearInterval(t);
  }, [solanaAddress, load]);

  if (!authenticated) return null;

  const live = orders?.filter((o) => o.active) ?? [];
  const done = orders?.filter((o) => !o.active) ?? [];

  return (
    <div className="space-y-6">
      <h1 className="text-bright text-2xl font-semibold tracking-tight">Your orders</h1>

      {orders === null && <p className="text-muted pulse text-sm">Loading</p>}

      {orders?.length === 0 && (
        <div className="border-line bg-surface rounded-2xl border p-6 text-center">
          <p className="text-bright font-medium">No orders yet</p>
          <p className="text-muted mt-1 text-sm">Your purchases will appear here.</p>
          <a
            href="/buy"
            className="bg-accent hover:bg-accent-deep mt-4 inline-block rounded-xl px-5 py-2.5 text-sm font-medium text-white transition"
          >
            Buy a stock
          </a>
        </div>
      )}

      {live.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-bright text-sm font-medium">In progress</h2>
          {live.map((o) => (
            <OrderCard key={o.id} order={o} />
          ))}
        </section>
      )}

      {done.length > 0 && (
        <section className="space-y-2">
          {live.length > 0 && <h2 className="text-bright text-sm font-medium">Finished</h2>}
          {done.map((o) => (
            <OrderCard key={o.id} order={o} />
          ))}
        </section>
      )}
    </div>
  );
}

function OrderCard({ order }: { order: OrderRow }) {
  return (
    <a
      href={`/order/${order.id}`}
      className={`block rounded-2xl border p-4 transition ${
        order.active
          ? "border-accent/40 bg-accent-dim/25 hover:border-[var(--color-accent)]"
          : "border-line bg-surface hover:border-[var(--color-accent-deep)]"
      }`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-bright font-medium">{order.symbol}</span>
        <span className="money text-bright shrink-0 text-sm">${order.usdcAmount}</span>
      </div>

      <p className={`mt-1 text-sm leading-snug ${TONE[order.tone]}`}>{order.message}</p>

      <div className="text-muted mt-2 flex items-baseline justify-between text-xs">
        <span>
          {new Date(order.createdAt).toLocaleDateString(undefined, {
            day: "numeric",
            month: "short",
          })}
          {order.active && ` — step ${order.step} of 5`}
        </span>
        {order.refundedUsdc && (
          <span className="text-warn">refunded ${order.refundedUsdc}</span>
        )}
      </div>
    </a>
  );
}
