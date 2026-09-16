"use client";

/**
 * Pick something to buy.
 *
 * Two layouts for one list. On a phone it is rows — a scannable column where
 * the only decision is which line to tap. On a desktop it is cards with a price
 * line each, because the space exists and a chart is the thing that makes an
 * asset feel like an asset rather than a menu item.
 *
 * THE CATEGORY FILTER EARNS ITS PLACE, BARELY. Five assets do not need
 * filtering. It is here because "Stablecoins" is a genuinely different kind of
 * thing from "US Stocks" — someone arriving to buy dollars should not have to
 * read past four equities to find them — and because the list is built to grow.
 *
 * The sparkline is absent until we have observed enough prices to draw one.
 * See lib/priceHistory.ts for why that is the honest rendering.
 */
import { useMemo, useState } from "react";
import { TickerMark } from "./TickerMark";
import { Sparkline, ChangePill } from "./Sparkline";

export interface StockRow {
  id: number;
  symbol: string;
  name: string;
  priceUsd: number | null;
  gapBps: number | null;
  change24hPct: number | null;
  sparkline: number[];
  liquidityUsd: number;
  maxOrderUsd: string;
  isStablecoin: boolean;
  halted: string | null;
}

type Filter = "all" | "stocks" | "etfs" | "stable";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "stocks", label: "US Stocks" },
  { key: "etfs", label: "ETFs" },
  { key: "stable", label: "Stablecoins" },
];

/** SPYx is the only fund we list; everything else is a single company. */
const isEtf = (s: StockRow) => s.symbol === "SPYx";

export function StockPicker({ stocks }: { stocks: StockRow[] }) {
  const [filter, setFilter] = useState<Filter>("all");

  const shown = useMemo(
    () =>
      stocks.filter((s) => {
        if (filter === "all") return true;
        if (filter === "stable") return s.isStablecoin;
        if (filter === "etfs") return isEtf(s);
        return !s.isStablecoin && !isEtf(s);
      }),
    [stocks, filter]
  );

  return (
    <div className="space-y-5 py-2 lg:py-4">
      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">
          Buy a stock
        </h1>
        <p className="text-muted mt-1 text-sm">
          Pay in rupees or reais. It arrives in your wallet in about a minute.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            aria-pressed={filter === f.key}
            className={`rounded-full border px-4 py-1.5 text-sm transition ${
              filter === f.key
                ? "border-accent bg-accent text-white"
                : "border-line bg-surface text-body hover:border-[var(--color-accent-deep)]"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {stocks.length === 0 && (
        <p className="border-line bg-surface text-muted rounded-2xl border p-5 text-sm">
          We cannot reach the price feed, so we are not showing a list we cannot price. Try again
          shortly.
        </p>
      )}

      {shown.length === 0 && stocks.length > 0 && (
        <p className="text-muted text-sm">Nothing in that category yet.</p>
      )}

      {/* ── Phone: rows ─────────────────────────────────────── */}
      <ul className="space-y-2 lg:hidden">
        {shown.map((s) => (
          <li key={s.id}>
            <AssetRow stock={s} />
          </li>
        ))}
      </ul>

      {/* ── Desktop: cards, with the pitch occupying the last slot ── */}
      <div className="hidden gap-4 lg:grid lg:grid-cols-3">
        {shown.map((s) => (
          <AssetCard key={s.id} stock={s} />
        ))}
        {filter === "all" && <PitchCard />}
      </div>

      <p className="text-muted pt-2 text-xs leading-relaxed">
        Prices are the issuer&rsquo;s reference price for the underlying share. Where the on-chain
        pool has drifted from it, that difference is shown.
      </p>
    </div>
  );
}

function AssetRow({ stock }: { stock: StockRow }) {
  const disabled = !!stock.halted;
  const body = (
    <>
      <TickerMark symbol={stock.symbol} size={38} />
      <div className="min-w-0 flex-1">
        <div className="text-bright text-sm font-medium">{stock.name}</div>
        <div className="text-muted text-xs">{stock.halted ? stock.halted : stock.symbol}</div>
      </div>
      <div className="shrink-0 text-right">
        <div className="money text-bright text-sm font-medium">
          {stock.priceUsd !== null ? `$${stock.priceUsd.toFixed(2)}` : "—"}
        </div>
        <ChangePill pct={stock.change24hPct} />
      </div>
    </>
  );

  return disabled ? (
    <div className="border-line bg-surface flex cursor-not-allowed items-center gap-3 rounded-2xl border p-3.5 opacity-50">
      {body}
    </div>
  ) : (
    <a
      href={`/buy/${stock.symbol.toLowerCase()}`}
      className="border-line bg-surface hover:border-accent flex items-center gap-3 rounded-2xl border p-3.5 transition"
    >
      {body}
    </a>
  );
}

function AssetCard({ stock }: { stock: StockRow }) {
  const disabled = !!stock.halted;
  const up = stock.change24hPct === null ? null : stock.change24hPct >= 0;

  return (
    <div
      className={`border-line bg-surface flex flex-col rounded-2xl border p-5 transition ${
        disabled ? "opacity-50" : "hover:border-[var(--color-accent-deep)]"
      }`}
    >
      <div className="flex items-start gap-3">
        <TickerMark symbol={stock.symbol} size={44} />
        <div className="min-w-0">
          <div className="text-bright font-medium">{stock.name}</div>
          <div className="text-muted text-sm">{stock.symbol}</div>
        </div>
      </div>

      <div className="mt-5 flex items-end justify-between gap-3">
        <div>
          <div className="money text-bright text-2xl font-semibold">
            {stock.priceUsd !== null ? `$${stock.priceUsd.toFixed(2)}` : "—"}
          </div>
          <ChangePill pct={stock.change24hPct} className="mt-1" />
        </div>
        <Sparkline points={stock.sparkline} positive={up} width={110} height={40} />
      </div>

      {disabled ? (
        <p className="text-warn mt-4 text-xs">{stock.halted}</p>
      ) : (
        <a
          href={`/buy/${stock.symbol.toLowerCase()}`}
          className="border-accent text-accent hover:bg-accent mt-4 rounded-xl border py-2 text-center text-sm font-medium transition hover:text-white"
        >
          Buy
        </a>
      )}
    </div>
  );
}

/**
 * The pitch, in the grid's spare slot.
 *
 * A card rather than a banner because it is not an announcement — it is the
 * answer to "what is this" for someone who arrived at the list first, and it
 * sits where the eye already is.
 */
function PitchCard() {
  return (
    <div className="border-accent/40 from-accent-dim/60 to-surface relative overflow-hidden rounded-2xl border bg-gradient-to-br p-6">
      <h2 className="text-bright text-lg leading-tight font-semibold">
        Global stocks.
        <br />
        Onchain. Simply.
      </h2>
      <p className="text-body mt-2 text-sm leading-relaxed">
        Own real-world assets using your local currency. No brokerage account, and no crypto to
        start.
      </p>
      <a href="/support" className="text-accent mt-4 inline-block text-sm font-medium">
        How it works
      </a>

      {/* A globe, suggested rather than drawn. Decoration, so it is hidden from
          assistive technology and cannot be mistaken for data. */}
      <svg
        viewBox="0 0 120 120"
        className="text-accent pointer-events-none absolute -right-6 -bottom-8 h-32 w-32 opacity-25"
        aria-hidden
      >
        <circle cx="60" cy="60" r="44" stroke="currentColor" strokeWidth="1.5" fill="none" />
        <ellipse cx="60" cy="60" rx="44" ry="18" stroke="currentColor" strokeWidth="1.5" fill="none" />
        <ellipse cx="60" cy="60" rx="18" ry="44" stroke="currentColor" strokeWidth="1.5" fill="none" />
        <path d="M16 60h88" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </div>
  );
}
