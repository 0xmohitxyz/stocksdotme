"use client";

/**
 * Every order this wallet has made.
 *
 * Split by whether something is still happening, because those are two
 * different questions. "Is my money moving right now" is urgent and belongs at
 * the top; "what did I buy in March" is browsing. The counts are on the filters
 * so the answer to the urgent one is visible without reading a list.
 *
 * FAILED ORDERS ARE KEPT AND LABELLED, not hidden. An order that ended in a
 * refund is the strongest evidence this product behaves well when it cannot
 * deliver, and burying it would be both dishonest and a waste. Every row says
 * whether the buyer was charged, because that is the only thing they actually
 * want to know about a failure.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "./WalletContext";
import { TickerMark } from "./TickerMark";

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

type Tab = "all" | "active" | "done";

/**
 * A short label for a state, for the status chip.
 *
 * Deliberately coarse. The operator needs twenty-odd states; a buyer needs to
 * know whether it worked, is working, or stopped — and which of those it is.
 */
function badge(o: OrderRow): { label: string; className: string } {
  if (o.state === "DELIVERED") {
    return { label: "Completed", className: "border-good/40 bg-good/10 text-good" };
  }
  if (o.state === "REFUNDED_USDC") {
    return { label: "Refunded", className: "border-warn/40 bg-warn/10 text-warn" };
  }
  if (o.state === "FIAT_EXPIRED") {
    return { label: "Expired", className: "border-bad/40 bg-bad/10 text-bad" };
  }
  if (o.state === "PLACE_FAILED" || o.state === "FIAT_CANCELLED" || o.state === "ABANDONED") {
    return { label: "Failed", className: "border-bad/40 bg-bad/10 text-bad" };
  }
  if (o.state === "MANUAL_REVIEW" || o.state === "DELIVERY_UNVERIFIED") {
    return { label: "Needs review", className: "border-warn/40 bg-warn/10 text-warn" };
  }
  if (o.state === "PARTIALLY_DELIVERED") {
    return { label: "Partial", className: "border-warn/40 bg-warn/10 text-warn" };
  }
  return { label: "In progress", className: "border-accent/40 bg-accent-dim/40 text-accent" };
}

const TONE: Record<OrderRow["tone"], string> = {
  pending: "text-muted",
  active: "text-accent",
  good: "text-good",
  warn: "text-warn",
  bad: "text-bad",
};

export function OrderHistory() {
  const { address, authenticated } = useWallet();
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [tab, setTab] = useState<Tab>("all");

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
    if (!address) return;
    void load(address);
    const t = setInterval(() => void load(address), 10_000);
    return () => clearInterval(t);
  }, [address, load]);

  const live = useMemo(() => orders?.filter((o) => o.active) ?? [], [orders]);
  const done = useMemo(() => orders?.filter((o) => !o.active) ?? [], [orders]);

  if (!authenticated) return null;

  return (
    <div className="space-y-5 py-2 lg:py-4">
      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">
          Your orders
        </h1>
        <p className="text-muted mt-1 text-sm">
          Track all your stock and ETF orders in one place.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Chip active={tab === "all"} onClick={() => setTab("all")} label="All" />
        <Chip
          active={tab === "active"}
          onClick={() => setTab("active")}
          label="In progress"
          count={live.length}
        />
        <Chip active={tab === "done"} onClick={() => setTab("done")} label="Finished" />
      </div>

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

      {tab !== "done" && live.length > 0 && (
        <Group title="In progress" count={live.length} orders={live} />
      )}
      {tab !== "active" && done.length > 0 && (
        <Group title="Finished" count={done.length} orders={done} />
      )}
    </div>
  );
}

function Chip({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count?: number;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm transition ${
        active
          ? "border-accent bg-accent text-white"
          : "border-line bg-surface text-body hover:border-[var(--color-accent-deep)]"
      }`}
    >
      {label}
      {count !== undefined && count > 0 && (
        <span
          className={`rounded-full px-1.5 text-[0.65rem] font-semibold ${
            active ? "bg-white/20" : "bg-bad text-white"
          }`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

function Group({
  title,
  count,
  orders,
}: {
  title: string;
  count: number;
  orders: OrderRow[];
}) {
  return (
    <section className="space-y-2">
      <h2 className="text-bright text-sm font-medium">
        {title} <span className="text-muted font-normal">({count})</span>
      </h2>

      <div className="border-line bg-surface overflow-hidden rounded-2xl border">
        <div className="text-muted border-line hidden grid-cols-[1.4fr_.6fr_.7fr_.9fr_2fr_.9fr_auto] gap-4 border-b px-5 py-2.5 text-xs lg:grid">
          <span>Asset</span>
          <span>Type</span>
          <span className="text-right">Amount</span>
          <span>Status</span>
          <span>Details</span>
          <span>Date</span>
          <span />
        </div>

        <ul className="divide-line divide-y">
          {orders.map((o) => {
            const b = badge(o);
            return (
              <li key={o.id}>
                <a
                  href={`/order/${o.id}`}
                  className="hover:bg-raised grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3.5 transition lg:grid-cols-[1.4fr_.6fr_.7fr_.9fr_2fr_.9fr_auto] lg:gap-4 lg:px-5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <TickerMark symbol={o.symbol} size={32} />
                    <div className="min-w-0">
                      <div className="text-bright truncate text-sm font-medium">{o.symbol}</div>
                      <div className="text-muted text-xs lg:hidden">
                        ${o.usdcAmount} &middot;{" "}
                        {new Date(o.createdAt).toLocaleDateString(undefined, {
                          day: "numeric",
                          month: "short",
                        })}
                      </div>
                    </div>
                  </div>

                  <span className="text-accent hidden text-sm lg:block">Buy</span>
                  <span className="money text-bright hidden text-right text-sm lg:block">
                    ${o.usdcAmount}
                  </span>

                  <span className="lg:order-none">
                    <span
                      className={`inline-block rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap ${b.className}`}
                    >
                      {b.label}
                    </span>
                  </span>

                  <p
                    className={`col-span-2 text-xs leading-snug lg:col-span-1 lg:text-sm ${TONE[o.tone]}`}
                  >
                    {o.message}
                    {o.refundedUsdc && (
                      <span className="text-warn"> Refunded ${o.refundedUsdc}.</span>
                    )}
                  </p>

                  <span className="text-muted hidden text-xs lg:block">
                    {new Date(o.createdAt).toLocaleDateString(undefined, {
                      day: "numeric",
                      month: "short",
                    })}
                    {o.active && (
                      <>
                        <br />
                        Step {o.step} of 5
                      </>
                    )}
                  </span>

                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="none"
                    className="text-muted hidden lg:block"
                    aria-hidden
                  >
                    <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
