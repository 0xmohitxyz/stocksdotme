"use client";

/**
 * The portfolio: one number, then the positions behind it.
 *
 * The number is the point. Someone who has bought a stock wants to know what
 * it is worth now, and everything else on the screen is subordinate to that —
 * hence the size, and hence the holdings being a quiet list underneath rather
 * than a table competing with it.
 *
 * Three things this is careful about, all of them ways a portfolio screen
 * routinely lies:
 *
 *   - A TOTAL THAT EXCLUDES SOMETHING SAYS SO. If a holding cannot be priced it
 *     is listed with no value and the total is marked partial. Silently
 *     dropping an unpriceable position understates what someone owns, which is
 *     the one direction a balance must never be wrong in.
 *   - IT READS THE CHAIN, NOT OUR RECORDS. A wallet that bought elsewhere, or
 *     sold, shows the truth. See lib/portfolio.ts.
 *   - FROZEN IS SHOWN. These mints carry a freeze authority. A holder whose
 *     account has been frozen owns something they cannot move, and finding that
 *     out at sell time would be worse than knowing now.
 *
 * The hide toggle exists because people check balances in public. It is
 * per-browser and remembered, which is the only part of this worth persisting.
 */
import { useCallback, useEffect, useState } from "react";
import { WalletInput } from "./WalletInput";

interface Holding {
  stockId: number;
  symbol: string;
  name: string;
  raw: string;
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
  readAt: string;
}

const WALLET_KEY = "stocksme.wallet";
const HIDDEN_KEY = "stocksme.balanceHidden";

export function PortfolioView() {
  const [wallet, setWallet] = useState("");
  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    try {
      setWallet(localStorage.getItem(WALLET_KEY) ?? "");
      setHidden(localStorage.getItem(HIDDEN_KEY) === "1");
    } catch {
      /* private window; defaults are fine */
    }
  }, []);

  const load = useCallback(async (address: string) => {
    if (address.length < 32) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/portfolio?wallet=${address}`, { cache: "no-store" });
      const body = (await res.json()) as Portfolio & { error?: string };
      if (!res.ok) {
        setError(body.error ?? "Could not read that wallet.");
        setData(null);
      } else {
        setError(null);
        setData(body);
        try {
          localStorage.setItem(WALLET_KEY, address);
        } catch {
          /* nothing depends on remembering it */
        }
      }
    } catch {
      setError("Could not reach us. Check your connection.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!wallet) return;
    void load(wallet);
    // Poll while the tab is open, so a delivery lands on screen without a
    // refresh. The endpoint caches, so this is cheaper than it looks.
    const t = setInterval(() => void load(wallet), 12_000);
    return () => clearInterval(t);
  }, [wallet, load]);

  function toggleHidden() {
    setHidden((h) => {
      try {
        localStorage.setItem(HIDDEN_KEY, h ? "0" : "1");
      } catch {
        /* per-browser convenience only */
      }
      return !h;
    });
  }

  if (!wallet) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-bright text-2xl font-semibold tracking-tight">Your portfolio</h1>
          <p className="text-muted mt-1 text-sm">
            Any Solana wallet. We read the chain, so this works whether or not you bought here.
          </p>
        </div>
        <WalletInput value={wallet} onChange={setWallet} />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-bright text-2xl font-semibold tracking-tight">Your portfolio</h1>
        <button
          onClick={() => {
            setWallet("");
            setData(null);
            try {
              localStorage.removeItem(WALLET_KEY);
            } catch {
              /* ignore */
            }
          }}
          className="text-muted hover:text-body shrink-0 text-xs underline-offset-2 hover:underline"
        >
          change wallet
        </button>
      </div>

      {/* The number. */}
      <section className="border-line bg-surface rounded-2xl border p-6 text-center">
        <div className="mb-2 flex items-center justify-center gap-2">
          <span className="text-muted text-xs tracking-wider uppercase">Total value</span>
          <button
            onClick={toggleHidden}
            aria-label={hidden ? "Show balance" : "Hide balance"}
            className="text-muted hover:text-body text-xs"
          >
            {hidden ? "show" : "hide"}
          </button>
        </div>

        <div className="text-bright tabular text-4xl font-semibold sm:text-5xl">
          {hidden ? (
            <span className="text-muted tracking-widest">••••••</span>
          ) : data ? (
            `$${data.totalUsd.toFixed(2)}`
          ) : (
            <span className="pulse text-muted">—</span>
          )}
        </div>

        {/*
          A total that leaves something out must say so, rather than quietly
          understating what someone owns.
        */}
        {data?.partial && !hidden && (
          <p className="text-warn mt-2 text-xs">
            One or more holdings could not be priced, so this is lower than your true total.
          </p>
        )}

        {data && !hidden && (
          <p className="text-muted mt-2 text-xs">
            plus ${data.usdc.display} USDC ·{" "}
            {(Number(data.solLamports) / 1e9).toFixed(4)} SOL
          </p>
        )}
      </section>

      {error && (
        <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3 text-sm">
          {error}
        </p>
      )}

      <section className="space-y-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-muted text-xs tracking-wider uppercase">Holdings</h2>
          {loading && <span className="text-muted pulse text-xs">refreshing</span>}
        </div>

        {data && data.holdings.length === 0 && (
          <div className="border-line bg-surface rounded-2xl border p-5 text-center">
            <p className="text-muted text-sm">Nothing in this wallet yet.</p>
            <a
              href="/"
              className="text-accent mt-2 inline-block text-sm hover:underline"
            >
              Buy your first stock →
            </a>
          </div>
        )}

        {data?.holdings.map((h) => (
          <div
            key={h.stockId}
            className="border-line bg-surface flex items-center justify-between rounded-2xl border p-4"
          >
            <div className="min-w-0">
              <div className="text-bright font-medium">
                {h.name}
                <span className="text-muted ml-2 text-sm font-normal">{h.symbol}</span>
                {h.frozen && (
                  <span className="text-bad border-bad/40 ml-2 rounded border px-1.5 py-0.5 text-xs">
                    frozen
                  </span>
                )}
              </div>
              <div className="text-muted tabular mt-0.5 text-xs">
                {hidden ? "••••" : h.shares.toFixed(6)} shares
                {h.priceUsd !== null && ` · $${h.priceUsd.toFixed(2)} each`}
              </div>
            </div>
            <div className="text-bright tabular shrink-0 text-right font-medium">
              {hidden ? "••••" : h.valueUsd !== null ? `$${h.valueUsd.toFixed(2)}` : "—"}
            </div>
          </div>
        ))}
      </section>

      {data && data.holdings.some((h) => h.frozen) && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-xs leading-relaxed">
          A holding is frozen. These tokens carry an issuer freeze authority, so the issuer can
          stop an account transferring. You still own it; you cannot currently move it.
        </p>
      )}

      <p className="text-muted text-xs leading-relaxed">
        Read live from Solana, so it reflects the wallet itself — including anything bought or
        sold elsewhere. Prices are the issuer&rsquo;s reference price for the underlying share,
        not the on-chain pool price.
      </p>
    </div>
  );
}
