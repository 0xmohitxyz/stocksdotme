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
 * THE WALLET IS NO LONGER A FIELD. It used to be a paste box, which put the
 * least forgiving input in the product — a mistyped address is unrecoverable —
 * in front of people who do not own a wallet. Signing in creates one, and this
 * screen just reports where the stock is going.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "./WalletContext";
import { relayPublicKey } from "./relay";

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
const CURRENCIES = [
  { code: "INR", label: "India", rail: "UPI" },
  { code: "BRL", label: "Brazil", rail: "PIX" },
] as const;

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
  const { address: solanaAddress, authenticated } = useWallet();

  const [usd, setUsd] = useState("10");
  const [currency, setCurrency] = useState<"INR" | "BRL">("INR");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One key per form instance, not per click: a double tap on a slow phone
  // must reuse it, or it creates two on-chain orders.
  const idemKey = useRef(crypto.randomUUID());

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
    if (!solanaAddress) return;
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
          solanaAddress,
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

  // A stablecoin is bought at face value, so several of the warnings and
  // framings written for equities do not apply to it.
  const isStable = symbol === "USDC";
  const ready = !!quote && !quote.blocked && !!solanaAddress && !submitting;

  return (
    <div className="space-y-6">
      <div>
        <a href="/buy" className="text-muted hover:text-body text-xs">
          Back to stocks
        </a>
        <h1 className="text-bright mt-2 text-2xl font-semibold tracking-tight">
          {name} <span className="text-muted font-normal">{symbol}</span>
        </h1>
      </div>

      {/* The amount, as the largest thing on the screen. */}
      <section className="border-line bg-surface rounded-2xl border p-5">
        <div className="flex items-baseline justify-center gap-1">
          <span className="text-muted text-2xl">$</span>
          <input
            value={usd}
            onChange={(e) => setUsd(e.target.value.replace(/[^\d.]/g, ""))}
            inputMode="decimal"
            aria-label="Amount in US dollars"
            className="money text-bright w-full max-w-[6ch] bg-transparent text-center text-[2.5rem] leading-none font-semibold outline-none"
          />
        </div>

        {quote && (
          <p className="text-muted mt-2 text-center text-sm">
            about {quote.fiatSymbol}
            {quote.approxFiat} with {quote.rail}
          </p>
        )}

        <div className="mt-5 flex gap-2">
          {PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setUsd(p)}
              className={`tabular flex-1 rounded-xl border py-2.5 text-sm font-medium transition ${
                usd === p
                  ? "border-accent bg-accent-dim/40 text-bright"
                  : "border-line bg-raised text-body hover:border-[var(--color-accent-deep)]"
              }`}
            >
              ${p}
            </button>
          ))}
        </div>
      </section>

      <section className="flex gap-2">
        {CURRENCIES.map((c) => (
          <button
            key={c.code}
            type="button"
            onClick={() => setCurrency(c.code)}
            className={`flex-1 rounded-xl border py-2.5 text-sm transition ${
              currency === c.code
                ? "border-accent text-bright"
                : "border-line text-muted hover:text-body"
            }`}
          >
            {c.label} <span className="text-xs opacity-70">{c.rail}</span>
          </button>
        ))}
      </section>

      {quote && (
        <section className="border-line bg-surface space-y-3 rounded-2xl border p-4 text-sm">
          {/* "USDC price: $1.00" is a row that tells nobody anything. */}
          {!isStable && (
            <Row label={`${symbol} price`} value={`$${quote.referenceUsd.toFixed(2)}`} />
          )}
          <Row
            label="You receive"
            value={
              isStable
                ? `${quote.estimatedShares.toFixed(2)} ${symbol}`
                : `about ${quote.estimatedShares.toFixed(6)} ${symbol}`
            }
          />
          <p className="text-muted text-xs leading-relaxed">
            {/*
              The share-count caveat is true of a stock and false of a dollar.
              Repeating it for USDC would be a warning about a risk that does
              not exist, which teaches people to ignore the ones that do.
            */}
            {isStable ? (
              <>
                One dollar, every time. Nothing is swapped and there is no price to move, so
                the amount you see is the amount that arrives.
              </>
            ) : (
              <>
                We guarantee the dollar amount, not a share count — the price moves between now
                and your payment settling. You will get at least{" "}
                <span className="text-body tabular">{quote.sharesLow.toFixed(6)}</span> {symbol},
                and the exact figure appears once it is in your wallet.
              </>
            )}
          </p>

          {quote.warnings.map((w) => (
            <p key={w} className="text-warn text-xs leading-relaxed">
              {w}
            </p>
          ))}
          {quote.blocked && <p className="text-bad text-xs">{quote.blocked}</p>}
        </section>
      )}

      {quoting && !quote && <p className="text-muted pulse text-center text-sm">Pricing</p>}

      {solanaAddress && (
        <p className="text-muted text-center text-xs">
          Going to your wallet {solanaAddress.slice(0, 6)}…{solanaAddress.slice(-6)}
        </p>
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
        className="bg-accent hover:bg-accent-deep w-full rounded-2xl px-4 py-4 font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40"
      >
        {submitting
          ? "Creating your order"
          : quote
            ? `Pay ${quote.fiatSymbol}${quote.approxFiat}`
            : "Continue"}
      </button>

      <p className="text-muted text-center text-xs">
        Nothing is charged until you complete the payment on the next screen.
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted">{label}</span>
      <span className="money text-bright text-right">{value}</span>
    </div>
  );
}
