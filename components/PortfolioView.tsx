"use client";

/**
 * What this wallet holds, read from the chain.
 *
 * Deliberately NOT built from our order rows. Our database knows what we
 * delivered; the chain knows what the buyer has. Those differ the moment
 * somebody sells, transfers, or buys the same token elsewhere — and a portfolio
 * that quietly meant "things you bought from us" would be wrong in a way the
 * user cannot see.
 *
 * Two rules, both of them ways a balance screen routinely lies:
 *
 *   - A TOTAL THAT EXCLUDES SOMETHING SAYS SO. An unpriceable holding is listed
 *     without a value and the total is marked short. Silently dropping it
 *     understates what someone owns, which is the one direction a balance must
 *     never be wrong in.
 *   - FROZEN IS SHOWN. These mints carry an issuer freeze authority, and
 *     finding out at sell time that you own something you cannot move would be
 *     worse than knowing now.
 *
 * The chart is current holdings valued at prices we RECORDED — not a history of
 * what the account was worth, which would need every past balance. It is empty
 * until enough prices have been observed, which is the honest rendering of "we
 * have not been watching long enough".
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
  wallet: string;
  totalUsd: number;
  partial: boolean;
  holdings: Holding[];
  usdc: { display: string };
  solLamports: string;
  series: number[];
  changeUsd: number | null;
  changePct: number | null;
}

interface Asset {
  id: number;
  change24hPct: number | null;
}

const RANGES = ["1D", "1W", "1M", "1Y", "ALL"] as const;
type Range = (typeof RANGES)[number];

const HIDDEN_KEY = "stocksme.balanceHidden";

export function PortfolioView() {
  const { address, authenticated } = useWallet();
  const [data, setData] = useState<Portfolio | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [range, setRange] = useState<Range>("1D");
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDDEN_KEY) === "1");
    } catch {
      /* private window */
    }
  }, []);

  const load = useCallback(async (wallet: string, r: Range) => {
    try {
      const res = await fetch(`/api/portfolio?wallet=${wallet}&range=${r}`, { cache: "no-store" });
      const body = (await res.json()) as Portfolio & { error?: string };
      if (!res.ok) setError(body.error ?? "Could not read your wallet.");
      else {
        setError(null);
        setData(body);
      }
    } catch {
      setError("Could not reach us.");
    }
  }, []);

  useEffect(() => {
    if (!address) return;
    void load(address, range);
    void fetch("/api/stocks", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { stocks?: Asset[] }) => setAssets(b.stocks ?? []))
      .catch(() => undefined);
    const t = setInterval(() => void load(address, range), 12_000);
    return () => clearInterval(t);
  }, [address, range, load]);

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

  const byId = new Map(assets.map((a) => [a.id, a]));
  const mask = (v: string) => (hidden ? "••••" : v);

  return (
    <div className="space-y-5 py-2 lg:py-4">
      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">Portfolio</h1>
        <p className="text-muted mt-1 text-sm">
          Your tokenized stocks, ETFs and assets in one place.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        {/* ── The chart ───────────────────────────────────── */}
        <section className="border-line bg-surface rounded-2xl border p-5">
          <div className="flex flex-wrap gap-2">
            {RANGES.map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                aria-pressed={range === r}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                  range === r ? "bg-accent text-white" : "bg-raised text-muted hover:text-bright"
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <div className="mt-5">
            {data && data.series.length > 1 && !hidden ? (
              <Sparkline
                points={data.series}
                positive={(data.changePct ?? 0) >= 0}
                width={640}
                height={180}
                className="w-full"
              />
            ) : (
              <div className="text-muted flex h-[180px] items-center justify-center px-4 text-center text-sm">
                {hidden ? (
                  "Hidden"
                ) : data && data.holdings.length === 0 ? (
                  "Nothing to chart yet."
                ) : (
                  /*
                   * Said plainly rather than drawn as a flat line. We record
                   * prices as we see them and have none from before that, so an
                   * empty chart is a true statement about what we know — not a
                   * broken component.
                   */
                  <span className="max-w-[34ch] leading-relaxed">
                    No price history for this range yet. The chart fills in as we record prices.
                  </span>
                )}
              </div>
            )}
          </div>
        </section>

        {/* ── The total ───────────────────────────────────── */}
        <aside className="border-line bg-surface space-y-4 rounded-2xl border p-5">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-muted text-sm">Total value</span>
              <button
                onClick={toggle}
                aria-label={hidden ? "Show value" : "Hide value"}
                className="text-muted hover:text-body text-xs"
              >
                {hidden ? "show" : "hide"}
              </button>
            </div>
            <div className="money text-bright mt-1.5 text-[2.25rem] leading-none font-semibold">
              {hidden ? (
                <span className="text-muted tracking-[0.15em]">••••</span>
              ) : data ? (
                `$${data.totalUsd.toFixed(2)}`
              ) : (
                <span className="pulse text-muted">$0.00</span>
              )}
            </div>
            {data && !hidden && data.changePct !== null && (
              <div className="mt-2 flex items-center gap-2">
                <ChangePill pct={data.changePct} />
                {data.changeUsd !== null && (
                  <span
                    className={`money text-xs ${data.changeUsd >= 0 ? "text-good" : "text-bad"}`}
                  >
                    {data.changeUsd >= 0 ? "+" : "−"}${Math.abs(data.changeUsd).toFixed(2)}
                  </span>
                )}
              </div>
            )}
            {data?.partial && !hidden && (
              <p className="text-warn mt-2 text-xs leading-relaxed">
                A holding could not be priced, so this is lower than your real total.
              </p>
            )}
          </div>

          {data && (
            <div className="grid grid-cols-2 gap-2">
              <Balance symbol="USDC" value={mask(`$${data.usdc.display}`)} label="USDC" />
              <Balance
                symbol="SOL"
                value={mask((Number(data.solLamports) / 1e9).toFixed(4))}
                label="SOL"
              />
            </div>
          )}
        </aside>
      </div>

      {error && (
        <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3 text-sm">
          {error}
        </p>
      )}

      {data?.holdings.length === 0 && (
        <div className="border-line bg-surface rounded-2xl border p-6 text-center">
          <p className="text-bright font-medium">Nothing here yet</p>
          <p className="text-muted mt-1 text-sm">
            Buy your first stock and it will show up within a minute.
          </p>
          <a
            href="/buy"
            className="bg-accent hover:bg-accent-deep mt-4 inline-block rounded-xl px-5 py-2.5 text-sm font-medium text-white transition"
          >
            Buy a stock
          </a>
        </div>
      )}

      {/* ── Holdings ────────────────────────────────────── */}
      {data && data.holdings.length > 0 && (
        <section className="border-line bg-surface rounded-2xl border p-5">
          <h2 className="text-bright font-medium">
            Your assets <span className="text-muted font-normal">({data.holdings.length})</span>
          </h2>

          <div className="text-muted border-line mt-4 hidden grid-cols-[2fr_1fr_1fr_1fr_1fr_auto] gap-4 border-b pb-2 text-xs lg:grid">
            <span>Asset</span>
            <span className="text-right">Amount</span>
            <span className="text-right">Price</span>
            <span className="text-right">Value</span>
            <span className="text-right">24h change</span>
            <span className="text-right">Actions</span>
          </div>

          <ul className="divide-line divide-y">
            {data.holdings.map((h) => (
              <li
                key={h.stockId}
                className="grid grid-cols-[1fr_auto] items-center gap-3 py-3.5 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto] lg:gap-4"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <TickerMark symbol={h.symbol} size={34} />
                  <div className="min-w-0">
                    <div className="text-bright truncate text-sm font-medium">
                      {h.name}
                      {h.frozen && <span className="text-bad ml-2 text-xs">frozen</span>}
                    </div>
                    <div className="text-muted text-xs">{h.symbol}</div>
                  </div>
                </div>

                <span className="money text-body hidden text-right text-sm lg:block">
                  {mask(h.shares.toFixed(6))}
                </span>
                <span className="money text-body hidden text-right text-sm lg:block">
                  {h.priceUsd !== null ? `$${h.priceUsd.toFixed(2)}` : "—"}
                </span>
                <span className="money text-bright text-right text-sm font-medium">
                  {mask(h.valueUsd !== null ? `$${h.valueUsd.toFixed(2)}` : "—")}
                </span>
                <span className="hidden text-right lg:block">
                  <ChangePill pct={byId.get(h.stockId)?.change24hPct ?? null} />
                </span>

                <div className="col-span-2 flex gap-2 lg:col-span-1 lg:justify-end">
                  <a
                    href={`/buy/${h.symbol.toLowerCase()}`}
                    className="bg-accent hover:bg-accent-deep flex-1 rounded-lg px-3 py-1.5 text-center text-xs font-medium text-white transition lg:flex-none"
                  >
                    Buy more
                  </a>
                  {!h.frozen && (
                    <a
                      href="/sell"
                      className="border-line bg-raised text-body hover:border-accent flex-1 rounded-lg border px-3 py-1.5 text-center text-xs font-medium transition lg:flex-none"
                    >
                      Sell
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data && data.holdings.some((h) => h.frozen) && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-xs leading-relaxed">
          A holding is frozen. These tokens carry an issuer freeze authority, so the issuer can
          stop an account transferring. You still own it, but you cannot move it right now.
        </p>
      )}

      <div className="border-line bg-surface flex gap-3 rounded-2xl border p-4">
        <svg
          width="16"
          height="16"
          viewBox="0 0 18 18"
          fill="none"
          className="text-accent mt-0.5 shrink-0"
          aria-hidden
        >
          <circle cx="9" cy="9" r="7" stroke="currentColor" strokeWidth="1.5" />
          <path d="M9 8.2v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="9" cy="5.8" r="0.9" fill="currentColor" />
        </svg>
        <p className="text-muted text-xs leading-relaxed">
          Read live from Solana, so this reflects the wallet itself, including anything bought or
          sold elsewhere. Prices are the issuer&rsquo;s reference price for the underlying share.
        </p>
      </div>
    </div>
  );
}

function Balance({ symbol, value, label }: { symbol: string; value: string; label: string }) {
  return (
    <div className="border-line bg-raised flex items-center gap-2.5 rounded-xl border p-3">
      <TickerMark symbol={symbol} size={28} />
      <div className="min-w-0">
        <div className="money text-bright truncate text-sm font-medium">{value}</div>
        <div className="text-muted text-xs">{label}</div>
      </div>
    </div>
  );
}
