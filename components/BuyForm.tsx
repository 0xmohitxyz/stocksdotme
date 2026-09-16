"use client";

/**
 * How much, and confirm.
 *
 * THE AMOUNT IS IN DOLLARS, NOT SHARES, and that is a product decision rather
 * than a convenience. Someone in Delhi thinks "I want two thousand rupees of
 * Apple", not "I want 0.0674 shares". Dollar-denominated buying matches that,
 * and it sidesteps the thing we genuinely cannot promise: a share count. Up to
 * five minutes pass between this screen and the fiat settling, and the
 * scaledUiAmount multiplier can move inside that window on top of the price. So
 * shares are an estimate with a floor, and the exact figure comes off the
 * ledger afterwards.
 *
 * THE WALLET IS NOT A FIELD. It used to be a paste box, which put the least
 * forgiving input in the product — a mistyped address is unrecoverable — in
 * front of people who do not own a wallet. Signing in creates one; this screen
 * reports where the stock is going and offers a way to change it.
 *
 * On a desktop the summary sits beside the form rather than below it, so the
 * thing being agreed to is visible while the amount is chosen. On a phone it
 * follows, because there is nowhere else for it to go.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "./WalletContext";
import { relayPublicKey } from "./relay";
import { TickerMark } from "./TickerMark";
import { CurrencyPicker, CURRENCY_OPTIONS } from "./CurrencyPicker";

interface Quote {
  usdAmount: string;
  approxFiat: string;
  fiatSymbol: string;
  rail: string;
  referenceUsd: number;
  estimatedShares: number;
  sharesLow: number;
  marketOpen: boolean | null;
  blocked: string | null;
  warnings: string[];
}

const PRESETS = ["5", "10", "20", "50"] as const;

export function BuyForm({
  stockId,
  symbol,
  name,
  slippageBps,
}: {
  stockId: number;
  symbol: string;
  name: string;
  slippageBps: number;
}) {
  const router = useRouter();
  const { address, authenticated, logout } = useWallet();

  const [usd, setUsd] = useState("10");
  const [currency, setCurrency] = useState("INR");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One key per form instance, not per click: a double tap on a slow phone
  // must reuse it, or it creates two on-chain orders.
  const idemKey = useRef(crypto.randomUUID());

  // A stablecoin is bought at face value, so several framings written for
  // equities do not apply to it.
  const isStable = symbol === "USDC";

  useEffect(() => {
    if (!/^\d+(\.\d{1,2})?$/.test(usd)) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    setQuoting(true);

    // Debounced: the quote endpoint fans out to a 1 RPS price API, and typing
    // "20" should not be three requests.
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/quote?stock=${stockId}&usd=${usd}&currency=${currency}`);
        const body = (await res.json()) as Quote & { error?: string };
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error ?? "We could not price that.");
          setQuote(null);
        } else {
          setError(null);
          setQuote(body);
        }
      } catch {
        if (!cancelled) setError("We could not reach the price feed.");
      } finally {
        if (!cancelled) setQuoting(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [usd, currency, stockId]);

  async function submit() {
    if (!address) return;
    setError(null);
    setSubmitting(true);
    try {
      // Must happen before placement: the merchant encrypts their payment
      // details to this key, and only this browser holds the other half.
      const relayPubkey = await relayPublicKey();

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey.current },
        body: JSON.stringify({
          stockId,
          usdAmount: usd,
          currency,
          solanaAddress: address,
          ...(relayPubkey ? { relayPubkey } : {}),
        }),
      });
      const body = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !body.id) {
        setError(body.error ?? "We could not create the order. You have not been charged.");
        // A fresh key: the failed attempt is settled, and reusing the old one
        // would replay its failure rather than genuinely retrying.
        idemKey.current = crypto.randomUUID();
        return;
      }
      router.push(`/order/${body.id}`);
    } catch {
      setError("Could not reach us. You have not been charged.");
    } finally {
      setSubmitting(false);
    }
  }

  const ready = !!quote && !quote.blocked && !!address && !submitting;
  const rail = CURRENCY_OPTIONS.find((c) => c.code === currency)?.rail ?? "UPI";

  return (
    <div className="space-y-6 py-2 lg:py-4">
      <a href="/buy" className="text-muted hover:text-body inline-flex items-center gap-2 text-sm">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
          <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Back to stocks
      </a>

      <div className="flex items-center gap-4">
        <TickerMark symbol={symbol} size={52} />
        <div>
          <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">
            {name} <span className="text-muted font-normal">{symbol}</span>
          </h1>
          <p className="text-muted text-sm">
            {isStable
              ? "Buy dollars onchain. Fast, simple and secure."
              : `Buy ${name} onchain. Fast, simple and secure.`}
          </p>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        {/* ── The form ─────────────────────────────────────── */}
        <div className="space-y-4">
          <section className="border-line bg-surface rounded-2xl border p-5">
            <div className="text-muted text-sm">Enter amount (USD)</div>

            <div className="mt-3 flex items-center justify-center gap-2">
              <span className="text-muted text-2xl leading-none">$</span>
              <input
                value={usd}
                onChange={(e) => setUsd(e.target.value.replace(/[^\d.]/g, ""))}
                inputMode="decimal"
                aria-label="Amount in US dollars"
                className="money text-bright w-full max-w-[5ch] bg-transparent text-center text-[2.75rem] leading-none font-semibold outline-none"
              />
            </div>

            {quote && (
              <p className="text-muted mt-2 text-center text-sm">
                ≈ {quote.fiatSymbol}
                {quote.approxFiat} with {rail}
              </p>
            )}

            <div className="mt-5 grid grid-cols-4 gap-2">
              {PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setUsd(p)}
                  className={`tabular rounded-xl border py-2.5 text-sm font-medium transition ${
                    usd === p
                      ? "border-accent bg-accent text-white"
                      : "border-line bg-raised text-body hover:border-[var(--color-accent-deep)]"
                  }`}
                >
                  ${p}
                </button>
              ))}
            </div>
          </section>

          <CurrencyPicker value={currency} onChange={setCurrency} />

          {/* Where it goes, and a way out of it. */}
          {address && (
            <div className="border-line bg-surface flex items-center gap-3 rounded-2xl border p-4">
              <span className="bg-raised text-muted flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
                <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden>
                  <rect x="2.5" y="4.5" width="13" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M12 9.5h1.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-muted text-xs">Going to your wallet</div>
                <div className="text-bright truncate font-mono text-xs">
                  {address.slice(0, 6)}…{address.slice(-6)}
                </div>
              </div>
              <button onClick={logout} className="text-accent shrink-0 text-sm hover:underline">
                Change
              </button>
            </div>
          )}

          {!authenticated && (
            <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-sm">
              Sign in first so we know where to send the stock.
            </p>
          )}

          {error && (
            <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3 text-sm leading-relaxed">
              {error}
            </p>
          )}

          <button
            type="button"
            disabled={!ready}
            onClick={submit}
            className="bg-accent hover:bg-accent-deep flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-4 font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting
              ? "Creating your order"
              : quote
                ? `Pay ${quote.fiatSymbol}${quote.approxFiat}`
                : "Continue"}
            {!submitting && quote && (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M3 8h9M9 4.5 12.5 8 9 11.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>

          <p className="text-muted text-center text-xs">
            Nothing is charged until you complete the payment on the next screen.
          </p>
        </div>

        {/* ── What is being agreed to ──────────────────────── */}
        <aside className="border-line bg-surface space-y-4 rounded-2xl border p-5">
          <h2 className="text-bright font-medium">Order summary</h2>

          {quoting && !quote && <p className="text-muted pulse text-sm">Pricing</p>}

          {quote && (
            <dl className="space-y-3 text-sm">
              <Row label="Asset">
                <span className="inline-flex items-center gap-2">
                  <TickerMark symbol={symbol} size={20} />
                  <span className="text-bright">
                    {name} <span className="text-muted">({symbol})</span>
                  </span>
                </span>
              </Row>
              {!isStable && (
                <Row label={`${symbol} price`}>
                  <span className="money text-bright">${quote.referenceUsd.toFixed(2)}</span>
                </Row>
              )}
              <Row label="You pay">
                <span className="money text-bright">
                  {quote.fiatSymbol}
                  {quote.approxFiat}
                </span>
              </Row>
              <Row label={isStable ? "You receive" : "You receive (est.)"}>
                <span className="money text-bright">
                  {isStable ? "" : "≈ "}
                  {quote.estimatedShares.toFixed(isStable ? 2 : 6)} {symbol}
                </span>
              </Row>
              {!isStable && (
                <Row label="Minimum you get">
                  <span className="money text-bright">≥ {quote.sharesLow.toFixed(6)} {symbol}</span>
                </Row>
              )}
            </dl>
          )}

          {quote?.blocked && <p className="text-bad text-xs leading-relaxed">{quote.blocked}</p>}

          {quote?.warnings.map((w) => (
            <p key={w} className="text-warn text-xs leading-relaxed">
              {w}
            </p>
          ))}

          {/*
            The guarantee, stated as a guarantee. The share-count caveat is true
            of a stock and false of a dollar; repeating it for USDC would be a
            warning about a risk that does not exist, which teaches people to
            ignore the ones that do.
          */}
          <div className="border-accent/30 bg-accent-dim/25 rounded-xl border p-4">
            <div className="text-bright flex items-center gap-2 text-sm font-medium">
              <svg width="15" height="15" viewBox="0 0 18 18" fill="none" className="text-accent" aria-hidden>
                <path d="M9 1.5 15 4v5c0 4-2.6 6.6-6 7.5C5.6 15.6 3 13 3 9V4l6-2.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
              {isStable ? "One dollar, every time" : "Guaranteed USD amount"}
            </div>
            <p className="text-muted mt-1.5 text-xs leading-relaxed">
              {isStable ? (
                <>
                  Nothing is swapped and there is no price to move, so the amount you see is the
                  amount that arrives.
                </>
              ) : (
                <>
                  We guarantee the dollar amount, not a share count — the price moves between now
                  and your payment settling. You will get at least{" "}
                  {quote ? quote.sharesLow.toFixed(6) : "—"} {symbol} ({(slippageBps / 100).toFixed(2)}%
                  tolerance), and the exact figure appears once it is in your wallet.
                </>
              )}
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-muted shrink-0">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}
