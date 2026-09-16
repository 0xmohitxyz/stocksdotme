"use client";

/**
 * Home. One number, then what to do about it.
 *
 * The reference app this sits alongside leads with a currency balance, because
 * its job is swapping. Ours leads with PORTFOLIO VALUE, because the thing
 * someone opens a stock app to find out is what their holdings are worth now.
 * Everything else on the screen is subordinate to that number.
 *
 * The per-order limit is shown plainly rather than discovered at the point of
 * refusal. It is a real constraint — fifty dollars, in the contract's immutable
 * bytecode — and a buyer who finds out about it after choosing an amount has
 * been wasted.
 */
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "./WalletContext";

interface Holding {
  stockId: number;
  symbol: string;
  name: string;
  shares: number;
  priceUsd: number | null;
  valueUsd: number | null;
  frozen: boolean;
}

interface Portfolio {
  totalUsd: number;
  partial: boolean;
  holdings: Holding[];
  usdc: { display: string };
}

interface RecentOrder {
  id: string;
  symbol: string;
  state: string;
  step: number;
  message: string;
  tone: "pending" | "active" | "good" | "warn" | "bad";
  active: boolean;
  usdcAmount: string;
}

const HIDDEN_KEY = "stocksme.balanceHidden";

export function Dashboard() {
  const { address: solanaAddress, authenticated } = useWallet();
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [orders, setOrders] = useState<RecentOrder[]>([]);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDDEN_KEY) === "1");
    } catch {
      /* private window */
    }
  }, []);

  const load = useCallback(async (wallet: string) => {
    const [p, o] = await Promise.allSettled([
      fetch(`/api/portfolio?wallet=${wallet}`, { cache: "no-store" }).then((r) => r.json()),
      fetch(`/api/orders?wallet=${wallet}&limit=3`, { cache: "no-store" }).then((r) => r.json()),
    ]);
    if (p.status === "fulfilled" && !p.value.error) setPortfolio(p.value as Portfolio);
    if (o.status === "fulfilled" && Array.isArray(o.value.orders)) setOrders(o.value.orders);
  }, []);

  useEffect(() => {
    if (!solanaAddress) return;
    void load(solanaAddress);
    // An order in flight finishes in about thirty seconds. Polling keeps the
    // balance honest while someone watches it.
    const t = setInterval(() => void load(solanaAddress), 10_000);
    return () => clearInterval(t);
  }, [solanaAddress, load]);

  function toggle() {
    setHidden((h) => {
      try {
        localStorage.setItem(HIDDEN_KEY, h ? "0" : "1");
      } catch {
        /* convenience only */
      }
      return !h;
    });
  }

  if (!authenticated) return null;

  const inFlight = orders.filter((o) => o.active);

  return (
    <div className="space-y-6">
      {/* The number. */}
      <section className="pt-2 pb-1 text-center">
        <div className="flex items-center justify-center gap-2">
          <span className="text-muted text-sm">Portfolio value</span>
          <button
            onClick={toggle}
            aria-label={hidden ? "Show value" : "Hide value"}
            className="text-muted hover:text-body"
          >
            {hidden ? <EyeOff /> : <Eye />}
          </button>
        </div>

        <div className="money text-bright mt-2 text-[2.75rem] leading-none font-semibold">
          {hidden ? (
            <span className="text-muted tracking-[0.2em]">••••</span>
          ) : portfolio ? (
            `$${portfolio.totalUsd.toFixed(2)}`
          ) : (
            <span className="pulse text-muted">$0.00</span>
          )}
        </div>

        {portfolio && !hidden && (
          <p className="text-muted mt-2 text-xs">
            {portfolio.holdings.length === 0
              ? "Nothing yet"
              : `${portfolio.holdings.length} ${portfolio.holdings.length === 1 ? "holding" : "holdings"}`}
            {Number(portfolio.usdc.display) > 0 && `, plus $${portfolio.usdc.display} USDC`}
          </p>
        )}

        {portfolio?.partial && !hidden && (
          <p className="text-warn mt-1 text-xs">
            A holding could not be priced, so this is lower than your real total.
          </p>
        )}
      </section>

      {/* Something is happening right now — that outranks everything below. */}
      {inFlight.length > 0 && (
        <section className="space-y-2">
          {inFlight.map((o) => (
            <a
              key={o.id}
              href={`/order/${o.id}`}
              className="border-accent/40 bg-accent-dim/30 block rounded-2xl border p-4 transition hover:border-[var(--color-accent)]"
            >
              <div className="flex items-baseline justify-between">
                <span className="text-bright text-sm font-medium">Buying {o.symbol}</span>
                <span className="text-muted tabular text-xs">step {o.step} of 5</span>
              </div>
              <p className="text-body mt-1 text-sm">{o.message}</p>
            </a>
          ))}
        </section>
      )}

      <Actions />

      {/* Holdings preview. The full list has its own page. */}
      {portfolio && portfolio.holdings.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-bright text-sm font-medium">Your stocks</h2>
            <a href="/portfolio" className="text-muted hover:text-body text-xs">
              See all
            </a>
          </div>
          {portfolio.holdings.slice(0, 3).map((h) => (
            <div
              key={h.stockId}
              className="border-line bg-surface flex items-center justify-between rounded-2xl border p-4"
            >
              <div className="min-w-0">
                <div className="text-bright text-sm font-medium">
                  {h.name}
                  {h.frozen && <span className="text-bad ml-2 text-xs">frozen</span>}
                </div>
                <div className="text-muted tabular mt-0.5 text-xs">
                  {hidden ? "••••" : h.shares.toFixed(6)} {h.symbol}
                </div>
              </div>
              <div className="money text-bright shrink-0 text-sm font-medium">
                {hidden ? "••••" : h.valueUsd !== null ? `$${h.valueUsd.toFixed(2)}` : "—"}
              </div>
            </div>
          ))}
        </section>
      )}

      {portfolio && portfolio.holdings.length === 0 && inFlight.length === 0 && (
        <section className="border-line bg-surface rounded-2xl border p-6 text-center">
          <p className="text-bright font-medium">You do not own any stock yet</p>
          <p className="text-muted mt-1 text-sm">
            Start with five dollars of Apple. Pay with UPI, and it arrives in about a minute.
          </p>
          <a
            href="/buy"
            className="bg-accent hover:bg-accent-deep mt-4 inline-block rounded-xl px-5 py-2.5 text-sm font-medium text-white transition"
          >
            Buy your first stock
          </a>
        </section>
      )}

      <Limits />
    </div>
  );
}

/**
 * The four things you can do, as icons.
 *
 * The second line of explanatory text is gone. Four tiles reading "Buy / with
 * UPI", "Sell / for USDC" made the row a paragraph — a lot of words for
 * destinations that never change, on the screen someone sees most often. A
 * shape learned once is faster to hit than a label read every time.
 *
 * The label stays under each icon rather than being dropped for a tooltip:
 * these are not universally understood glyphs, and an icon-only row is a
 * memory test the first few times.
 */
function Actions() {
  const items = [
    { href: "/buy", label: "Buy", icon: <ArrowDown /> },
    { href: "/sell", label: "Sell", icon: <ArrowUp /> },
    { href: "/orders", label: "Orders", icon: <Receipt /> },
    { href: "/support", label: "Help", icon: <Question /> },
  ];
  return (
    <section className="grid grid-cols-4 gap-2">
      {items.map((a) => (
        <a
          key={a.href}
          href={a.href}
          className="border-line bg-surface hover:border-accent group flex flex-col items-center gap-2 rounded-2xl border px-2 py-4 text-center transition"
        >
          <span className="bg-accent-dim text-accent flex h-9 w-9 items-center justify-center rounded-full">
            {a.icon}
          </span>
          <span className="text-bright text-xs font-medium">{a.label}</span>
        </a>
      ))}
    </section>
  );
}

/* Direction is the whole distinction between buy and sell, so the two arrows
   are mirrored rather than being different pictures. */
function ArrowDown() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path d="M9 3.5v11M4.5 10 9 14.5 13.5 10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ArrowUp() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path d="M9 14.5v-11M4.5 8 9 3.5 13.5 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Receipt() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path d="M4 2.5h10v13l-2-1.3-1.7 1.3L9 14.2 7.3 15.5 5.6 14.2 4 15.5v-13Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M6.6 6.2h4.8M6.6 9.2h3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function Question() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden>
      <circle cx="9" cy="9" r="6.6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.2 7.1a1.9 1.9 0 1 1 2.4 1.9v1.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="9.1" cy="12.4" r="0.85" fill="currentColor" />
    </svg>
  );
}

/**
 * The per-order ceiling, shown before it is hit.
 *
 * Fifty dollars is in the contract's immutable bytecode — the owner can tighten
 * it but never raise it past that. Saying so is more reassuring than hiding it:
 * a cap that cannot be lifted by whoever runs the service is a safety property,
 * not a limitation to be embarrassed about.
 */
function Limits() {
  return (
    <section className="border-line bg-surface rounded-2xl border p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-bright text-sm font-medium">Limit per order</h2>
        <span className="money text-bright text-lg font-semibold">$50</span>
      </div>
      <p className="text-muted mt-1 text-xs leading-relaxed">
        Fixed in the contract and cannot be raised by anyone, including us. This is a demo built
        for a hackathon.
      </p>
    </section>
  );
}

function Eye() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function EyeOff() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M1.5 8S4 3.5 8 3.5c1 0 1.9.3 2.7.7M14.5 8s-1 1.8-2.7 3M2 2l12 12"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}
