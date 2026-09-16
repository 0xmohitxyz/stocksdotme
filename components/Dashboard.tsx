"use client";

/**
 * Home. One number, then what to do about it.
 *
 * The reference app this sits alongside leads with a currency balance, because
 * its job is swapping. Ours leads with PORTFOLIO VALUE, because the thing
 * someone opens a stock app to find out is what their holdings are worth now.
 * Everything else is subordinate to that number.
 *
 * On a desktop the value, the actions and the holdings form one column with the
 * pitch and the limit beside them; on a phone it is one stack. Same components,
 * one grid definition, no viewport detection.
 *
 * The per-holding change is the asset's 24-hour move, from the price feed. It
 * is NOT the change in what that holding is worth to this buyer, which would
 * need the price they paid — we have that in the order rows and it is a
 * different, better number, and mislabelling one as the other would be worse
 * than showing neither.
 */
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "./WalletContext";
import { TickerMark } from "./TickerMark";
import { Sparkline, ChangePill } from "./Sparkline";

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

interface Asset {
  id: number;
  symbol: string;
  name: string;
  priceUsd: number | null;
  change24hPct: number | null;
  sparkline: number[];
  isStablecoin: boolean;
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
  const { address, authenticated } = useWallet();
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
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
    const [p, o, a] = await Promise.allSettled([
      fetch(`/api/portfolio?wallet=${wallet}`, { cache: "no-store" }).then((r) => r.json()),
      fetch(`/api/orders?wallet=${wallet}&limit=3`, { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/stocks", { cache: "no-store" }).then((r) => r.json()),
    ]);
    if (p.status === "fulfilled" && !p.value.error) setPortfolio(p.value as Portfolio);
    if (o.status === "fulfilled" && Array.isArray(o.value.orders)) setOrders(o.value.orders);
    if (a.status === "fulfilled" && Array.isArray(a.value.stocks)) setAssets(a.value.stocks);
  }, []);

  useEffect(() => {
    if (!address) return;
    void load(address);
    // An order in flight finishes in about thirty seconds. Polling keeps the
    // balance honest while someone watches it.
    const t = setInterval(() => void load(address), 10_000);
    return () => clearInterval(t);
  }, [address, load]);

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
  const byId = new Map(assets.map((a) => [a.id, a]));

  return (
    <div className="space-y-4 py-2 lg:py-4">
      {/* Something is happening right now — that outranks everything below. */}
      {inFlight.map((o) => (
        <a
          key={o.id}
          href={`/order/${o.id}`}
          className="border-accent/40 bg-accent-dim/30 hover:border-accent block rounded-2xl border p-4 transition"
        >
          <div className="flex items-baseline justify-between">
            <span className="text-bright text-sm font-medium">Buying {o.symbol}</span>
            <span className="text-muted tabular text-xs">step {o.step} of 5</span>
          </div>
          <p className="text-body mt-1 text-sm">{o.message}</p>
        </a>
      ))}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        {/* ── Left: value, actions, holdings ─────────────── */}
        <div className="space-y-4">
          <section className="border-line bg-surface rounded-2xl border p-5 lg:p-6">
            <div className="flex items-center gap-2">
              <span className="text-muted text-sm">Portfolio value</span>
              <button
                onClick={toggle}
                aria-label={hidden ? "Show value" : "Hide value"}
                className="text-muted hover:text-body"
              >
                {hidden ? <EyeOff /> : <Eye />}
              </button>
            </div>

            <div className="mt-2 flex items-end justify-between gap-6">
              <div>
                <div className="money text-bright text-[2.5rem] leading-none font-semibold lg:text-[3rem]">
                  {hidden ? (
                    <span className="text-muted tracking-[0.15em]">••••</span>
                  ) : portfolio ? (
                    `$${portfolio.totalUsd.toFixed(2)}`
                  ) : (
                    <span className="pulse text-muted">$0.00</span>
                  )}
                </div>
                {!hidden && portfolio && portfolio.holdings.length > 0 && (
                  <div className="mt-2">
                    <ChangePill pct={weightedChange(portfolio.holdings, byId)} suffix="today" />
                  </div>
                )}
              </div>

              {/* The largest holding's line, as the portfolio's shape. Empty
                  until we have observed enough prices to draw one. */}
              {!hidden && portfolio?.holdings[0] && (
                <Sparkline
                  points={byId.get(portfolio.holdings[0].stockId)?.sparkline ?? []}
                  positive={(byId.get(portfolio.holdings[0].stockId)?.change24hPct ?? 0) >= 0}
                  width={220}
                  height={64}
                  className="hidden max-w-[45%] flex-1 sm:block"
                />
              )}
            </div>

            {portfolio?.partial && !hidden && (
              <p className="text-warn mt-2 text-xs">
                A holding could not be priced, so this is lower than your real total.
              </p>
            )}
          </section>

          <Actions />

          {portfolio && portfolio.holdings.length > 0 && (
            <section className="border-line bg-surface rounded-2xl border p-5">
              <div className="flex items-baseline justify-between">
                <h2 className="text-bright font-medium">Your stocks</h2>
                <a href="/portfolio" className="text-accent text-sm hover:underline">
                  See all
                </a>
              </div>

              {/* A header row only where there is room for columns. */}
              <div className="text-muted border-line mt-4 hidden grid-cols-[2fr_1fr_1fr_1fr] gap-4 border-b pb-2 text-xs lg:grid">
                <span>Asset</span>
                <span className="text-right">Quantity</span>
                <span className="text-right">Value</span>
                <span className="text-right">Change</span>
              </div>

              <ul className="divide-line divide-y">
                {portfolio.holdings.slice(0, 4).map((h) => (
                  <li
                    key={h.stockId}
                    className="grid grid-cols-[1fr_auto] items-center gap-4 py-3 lg:grid-cols-[2fr_1fr_1fr_1fr]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <TickerMark symbol={h.symbol} size={32} />
                      <div className="min-w-0">
                        <div className="text-bright truncate text-sm font-medium">
                          {h.name}
                          {h.frozen && <span className="text-bad ml-2 text-xs">frozen</span>}
                        </div>
                        <div className="text-muted text-xs">{h.symbol}</div>
                      </div>
                    </div>

                    <span className="money text-body hidden text-right text-sm lg:block">
                      {hidden ? "••••" : h.shares.toFixed(6)}
                    </span>

                    <span className="money text-bright text-right text-sm font-medium">
                      {hidden ? "••••" : h.valueUsd !== null ? `$${h.valueUsd.toFixed(2)}` : "—"}
                    </span>

                    <span className="hidden text-right lg:block">
                      <ChangePill pct={byId.get(h.stockId)?.change24hPct ?? null} />
                    </span>
                  </li>
                ))}
              </ul>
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
        </div>

        {/* ── Right: the pitch, and the limit ─────────────── */}
        <div className="space-y-4">
          <PitchCard />
          <Limits />
        </div>
      </div>

      {assets.length > 0 && <MarketRow assets={assets} />}
    </div>
  );
}

/**
 * The portfolio's move, weighted by what each holding is worth.
 *
 * An unweighted average of the assets would describe a portfolio nobody holds.
 * Returns null when nothing can be priced, rather than zero — see ChangePill.
 */
function weightedChange(holdings: Holding[], assets: Map<number, Asset>): number | null {
  let value = 0;
  let weighted = 0;
  for (const h of holdings) {
    const pct = assets.get(h.stockId)?.change24hPct;
    if (h.valueUsd === null || pct === null || pct === undefined) continue;
    value += h.valueUsd;
    weighted += h.valueUsd * pct;
  }
  return value > 0 ? weighted / value : null;
}

function Actions() {
  const items = [
    { href: "/buy", label: "Buy", icon: <ArrowDown /> },
    { href: "/sell", label: "Sell", icon: <ArrowUp /> },
    { href: "/orders", label: "Orders", icon: <Receipt /> },
    { href: "/support", label: "Help", icon: <Question /> },
  ];
  return (
    <section className="grid grid-cols-4 gap-2 lg:gap-3">
      {items.map((a) => (
        <a
          key={a.href}
          href={a.href}
          className="border-line bg-surface hover:border-accent flex flex-col items-center gap-2 rounded-2xl border px-2 py-4 text-center transition lg:py-5"
        >
          <span className="bg-accent-dim text-accent flex h-9 w-9 items-center justify-center rounded-full">
            {a.icon}
          </span>
          <span className="text-bright text-xs font-medium lg:text-sm">{a.label}</span>
        </a>
      ))}
    </section>
  );
}

/**
 * What the market did, across everything we offer.
 *
 * Our four assets and not a broader index, because every row here is something
 * the reader can act on. A ticker showing Microsoft would be a list of things
 * we cannot sell them.
 */
function MarketRow({ assets }: { assets: Asset[] }) {
  return (
    <section className="border-line bg-surface rounded-2xl border p-5">
      <h2 className="text-bright font-medium">Market</h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {assets
          .filter((a) => !a.isStablecoin)
          .map((a) => (
            <a
              key={a.id}
              href={`/buy/${a.symbol.toLowerCase()}`}
              className="border-line bg-raised hover:border-accent flex items-center gap-3 rounded-xl border p-3 transition"
            >
              <TickerMark symbol={a.symbol} size={32} />
              <div className="min-w-0 flex-1">
                <div className="text-bright truncate text-sm font-medium">{a.name}</div>
                <div className="text-muted text-xs">{a.symbol}</div>
              </div>
              <div className="shrink-0 text-right">
                <div className="money text-bright text-sm">
                  {a.priceUsd !== null ? `$${a.priceUsd.toFixed(2)}` : "—"}
                </div>
                <ChangePill pct={a.change24hPct} />
              </div>
            </a>
          ))}
      </div>
    </section>
  );
}

function PitchCard() {
  return (
    <section className="border-accent/40 from-accent-dim/60 to-surface relative overflow-hidden rounded-2xl border bg-gradient-to-br p-6">
      <h2 className="text-bright text-lg leading-tight font-semibold">
        Own global stocks
        <br />
        onchain, simply.
      </h2>
      <p className="text-body mt-2 text-sm leading-relaxed">
        Invest in real-world assets with the money you already have.
      </p>
      <a
        href="/buy"
        className="bg-accent hover:bg-accent-deep mt-4 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-white transition"
      >
        Explore now
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
          <path d="M3 8h9M9 4.5 12.5 8 9 11.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </a>
    </section>
  );
}

/**
 * The per-order ceiling, shown before it is hit.
 *
 * Fifty dollars is in the contract's immutable bytecode — the owner can tighten
 * it but never raise it. Saying so is more reassuring than hiding it: a cap
 * that cannot be lifted by whoever runs the service is a safety property, not a
 * limitation to be embarrassed about.
 */
function Limits() {
  return (
    <section className="border-line bg-surface rounded-2xl border p-5">
      <div className="flex items-baseline justify-between">
        <h2 className="text-bright font-medium">Limit per order</h2>
        <span className="money text-bright text-xl font-semibold">$50</span>
      </div>
      <p className="text-muted mt-1.5 text-xs leading-relaxed">
        Fixed in the contract and cannot be raised by anyone, including us. This is a demo built
        for a hackathon.
      </p>
    </section>
  );
}

function Eye() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function EyeOff() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M1.5 8S4 3.5 8 3.5c1 0 1.9.3 2.7.7M14.5 8s-1 1.8-2.7 3M2 2l12 12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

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
