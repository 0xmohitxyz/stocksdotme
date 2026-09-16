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
 * Two rules it follows, both of them ways a balance screen routinely lies:
 *
 *   - A TOTAL THAT EXCLUDES SOMETHING SAYS SO. An unpriceable holding is listed
 *     without a value and the total is marked short. Silently dropping it
 *     understates what someone owns, which is the one direction a balance must
 *     never be wrong in.
 *   - FROZEN IS SHOWN. These mints carry an issuer freeze authority. Finding
 *     out at sell time that you own something you cannot move would be worse
 *     than knowing now.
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
  wallet: string;
  totalUsd: number;
  partial: boolean;
  holdings: Holding[];
  usdc: { display: string };
  solLamports: string;
}

const HIDDEN_KEY = "stocksme.balanceHidden";

export function PortfolioView() {
  const { address: solanaAddress, authenticated } = useWallet();
  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDDEN_KEY) === "1");
    } catch {
      /* private window */
    }
  }, []);

  const load = useCallback(async (wallet: string) => {
    try {
      const res = await fetch(`/api/portfolio?wallet=${wallet}`, { cache: "no-store" });
      const body = (await res.json()) as Portfolio & { error?: string };
      if (!res.ok) {
        setError(body.error ?? "Could not read your wallet.");
      } else {
        setError(null);
        setData(body);
      }
    } catch {
      setError("Could not reach us.");
    }
  }, []);

  useEffect(() => {
    if (!solanaAddress) return;
    void load(solanaAddress);
    const t = setInterval(() => void load(solanaAddress), 12_000);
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

  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between">
        <h1 className="text-bright text-2xl font-semibold tracking-tight">Portfolio</h1>
        <button onClick={toggle} className="text-muted hover:text-body text-xs">
          {hidden ? "Show" : "Hide"}
        </button>
      </div>

      <section className="border-line bg-surface rounded-2xl border p-6 text-center">
        <span className="text-muted text-sm">Total value</span>
        <div className="money text-bright mt-2 text-[2.5rem] leading-none font-semibold">
          {hidden ? (
            <span className="text-muted tracking-[0.2em]">••••</span>
          ) : data ? (
            `$${data.totalUsd.toFixed(2)}`
          ) : (
            <span className="pulse text-muted">$0.00</span>
          )}
        </div>

        {data?.partial && !hidden && (
          <p className="text-warn mt-2 text-xs leading-relaxed">
            A holding could not be priced, so this is lower than your real total.
          </p>
        )}

        {data && !hidden && (
          <p className="text-muted mt-2 text-xs">
            ${data.usdc.display} USDC and {(Number(data.solLamports) / 1e9).toFixed(4)} SOL
          </p>
        )}
      </section>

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

      <section className="space-y-2">
        {data?.holdings.map((h) => (
          <div
            key={h.stockId}
            className="border-line bg-surface flex items-center justify-between rounded-2xl border p-4"
          >
            <div className="min-w-0">
              <div className="text-bright font-medium">
                {h.name}
                {h.frozen && (
                  <span className="text-bad border-bad/40 ml-2 rounded border px-1.5 py-0.5 text-xs">
                    frozen
                  </span>
                )}
              </div>
              <div className="text-muted tabular mt-0.5 text-xs">
                {hidden ? "••••" : h.shares.toFixed(6)} {h.symbol}
                {h.priceUsd !== null && ` at $${h.priceUsd.toFixed(2)}`}
              </div>
            </div>
            <div className="money text-bright shrink-0 text-right font-medium">
              {hidden ? "••••" : h.valueUsd !== null ? `$${h.valueUsd.toFixed(2)}` : "—"}
            </div>
          </div>
        ))}
      </section>

      {data && data.holdings.length > 0 && (
        <div className="flex gap-2">
          <a
            href="/buy"
            className="bg-accent hover:bg-accent-deep flex-1 rounded-2xl px-4 py-3 text-center text-sm font-medium text-white transition"
          >
            Buy more
          </a>
          <a
            href="/sell"
            className="border-line bg-surface text-body hover:border-accent flex-1 rounded-2xl border px-4 py-3 text-center text-sm font-medium transition"
          >
            Sell
          </a>
        </div>
      )}

      {data && data.holdings.some((h) => h.frozen) && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-xs leading-relaxed">
          A holding is frozen. These tokens carry an issuer freeze authority, so the issuer can
          stop an account transferring. You still own it, but you cannot move it right now.
        </p>
      )}

      <p className="text-muted text-xs leading-relaxed">
        Read live from Solana, so this reflects the wallet itself, including anything bought or
        sold elsewhere. Prices are the issuer&rsquo;s reference price for the underlying share.
      </p>
    </div>
  );
}
