"use client";

/**
 * Pick a stock.
 *
 * Four names, priced. No search, no filters, no sectors — four is a list you
 * read, not a database you query, and building search chrome over it would
 * imply a catalogue that does not exist.
 *
 * The gap between the pool price and the issuer's reference price is shown when
 * it is wide, because that gap IS the off-hours risk: these tokens trade
 * around the clock but the issuer only mints and redeems on weekdays, so
 * nothing holds the pool to the share price at 3am on a Sunday. Surfacing it
 * where someone is choosing is more use than a warning at checkout.
 */
interface StockRow {
  id: number;
  symbol: string;
  name: string;
  priceUsd: number | null;
  gapBps: number | null;
  liquidityUsd: number;
  maxOrderUsd: string;
  halted: string | null;
}

export function StockPicker({ stocks }: { stocks: StockRow[] }) {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight">Buy a stock</h1>
        <p className="text-muted mt-1 text-sm">
          Pay in rupees or reais. It arrives in your wallet in about a minute.
        </p>
      </div>

      {stocks.length === 0 && (
        <p className="border-line bg-surface text-muted rounded-2xl border p-5 text-sm">
          We cannot reach the price feed, so we are not showing a list we cannot price. Try again
          shortly.
        </p>
      )}

      <ul className="space-y-2">
        {stocks.map((s) => {
          const disabled = !!s.halted;
          const Row = (
            <>
              <div className="min-w-0">
                <div className="text-bright font-medium">{s.name}</div>
                <div className="text-muted mt-0.5 text-xs">
                  {s.halted ? `Paused: ${s.halted}` : s.symbol}
                </div>
              </div>
              <div className="shrink-0 pl-4 text-right">
                <div className="money text-bright font-medium">
                  {s.priceUsd ? `$${s.priceUsd.toFixed(2)}` : "—"}
                </div>
                {s.gapBps !== null && Math.abs(s.gapBps) > 50 && (
                  <div className="text-warn tabular text-xs">
                    {(s.gapBps / 100).toFixed(2)}% on-chain
                  </div>
                )}
              </div>
            </>
          );

          return (
            <li key={s.id}>
              {disabled ? (
                <div className="border-line bg-surface flex cursor-not-allowed items-center justify-between rounded-2xl border p-4 opacity-50">
                  {Row}
                </div>
              ) : (
                <a
                  href={`/buy/${s.symbol.toLowerCase()}`}
                  className="border-line bg-surface hover:border-accent flex items-center justify-between rounded-2xl border p-4 transition"
                >
                  {Row}
                </a>
              )}
            </li>
          );
        })}
      </ul>

      <p className="text-muted text-xs leading-relaxed">
        Prices are the issuer&rsquo;s reference price for the underlying share. Where the on-chain
        pool has drifted from it, that difference is shown.
      </p>
    </div>
  );
}
