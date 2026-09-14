"use client";

/**
 * Amount, wallet, buy.
 *
 * THE AMOUNT IS IN DOLLARS, NOT SHARES, and that is a product decision rather
 * than a convenience. Someone in Delhi thinks "I want to put two thousand
 * rupees into Apple", not "I want 0.0674 shares". Dollar-denominated buying
 * falls straight out of that, and it sidesteps the thing we genuinely cannot
 * promise: a share count. Up to five minutes pass between this screen and the
 * fiat settling, and the scaledUiAmount multiplier can move inside that window
 * on top of the price — so shares are shown as an estimate with a range, and
 * the exact figure comes off the ledger afterwards.
 *
 * The rupee figure is labelled approximate everywhere it appears. The P2P
 * network's own peers set the real rate when an order is matched; rendering a
 * precise-looking number here would be a lie by formatting.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { WalletInput } from "./WalletInput";
import { relayPublicKey } from "./relay";

interface Quote {
  usdAmount: string;
  approxFiat: string;
  fiatSymbol: string;
  rail: string;
  currency: string;
  referenceUsd: number;
  gapBps: number;
  estimatedShares: number;
  sharesLow: number;
  sharesHigh: number;
  marketOpen: boolean | null;
  blocked: string | null;
  warnings: string[];
}

const PRESETS = ["5", "10", "20", "50"] as const;
const CURRENCIES = [
  { code: "INR", label: "India · UPI" },
  { code: "BRL", label: "Brazil · PIX" },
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
  const [usd, setUsd] = useState("20");
  const [currency, setCurrency] = useState<"INR" | "BRL">("INR");
  const [address, setAddress] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One idempotency key per form instance, not per click. A double-tap on a
  // slow phone must reuse the same key or it creates two on-chain orders.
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
    setError(null);
    setSubmitting(true);
    try {
      // MUST happen before placement. The merchant encrypts their UPI details
      // to this key, and the key is generated here, in the buyer's browser —
      // we never hold the private half. Sending the order without it produces
      // a checkout that tracks correctly and can never show a QR.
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
        // A new key: the failed attempt is settled, and reusing the key would
        // replay its failure rather than genuinely retrying.
        idemKey.current = crypto.randomUUID();
        return;
      }
      router.push(`/order/${body.id}`);
    } catch {
      setError("Could not reach us. Check your connection — you have not been charged.");
    } finally {
      setSubmitting(false);
    }
  }

  const ready = !!quote && !quote.blocked && address.length > 30 && !submitting;

  return (
    <div className="space-y-8">
      <div>
        <a href="/" className="text-muted hover:text-body text-xs">
          ← all stocks
        </a>
        <h1 className="text-bright mt-2 text-2xl font-semibold tracking-tight">
          Buy {name} <span className="text-muted font-normal">{symbol}</span>
        </h1>
      </div>

      <section className="space-y-3">
        <label className="text-muted block text-sm">How much?</label>
        <div className="flex gap-2">
          {PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setUsd(p)}
              className={`tabular flex-1 rounded-xl border px-3 py-3 text-sm font-medium transition ${
                usd === p
                  ? "border-accent bg-[var(--color-accent-dim)]/25 text-bright"
                  : "border-line bg-surface text-body hover:border-[var(--color-accent-dim)]"
              }`}
            >
              ${p}
            </button>
          ))}
        </div>
        <div className="border-line bg-surface flex items-center rounded-xl border px-4">
          <span className="text-muted text-lg">$</span>
          <input
            value={usd}
            onChange={(e) => setUsd(e.target.value.replace(/[^\d.]/g, ""))}
            inputMode="decimal"
            className="text-bright tabular w-full bg-transparent py-3 pl-1 text-lg outline-none"
            aria-label="Amount in US dollars"
          />
          {quote && (
            <span className="text-muted tabular shrink-0 text-sm">
              ≈ {quote.fiatSymbol}
              {quote.approxFiat}
            </span>
          )}
        </div>

        <div className="flex gap-2">
          {CURRENCIES.map((c) => (
            <button
              key={c.code}
              type="button"
              onClick={() => setCurrency(c.code)}
              className={`flex-1 rounded-xl border px-3 py-2 text-xs transition ${
                currency === c.code
                  ? "border-accent text-bright"
                  : "border-line text-muted hover:text-body"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </section>

      {quote && (
        <section className="border-line bg-surface space-y-3 rounded-2xl border p-4 text-sm">
          <Row label={`${symbol} price`} value={`$${quote.referenceUsd.toFixed(2)}`} />
          <Row
            label="You should receive"
            value={`≈ ${quote.estimatedShares.toFixed(6)} ${symbol}`}
          />
          {/*
            The range is the promise; the point estimate above it is not. Saying
            so plainly is better than a precise number we would have to walk
            back.
          */}
          <p className="text-muted text-xs leading-relaxed">
            An estimate. We guarantee the dollar amount, not a share count — between now and
            your payment settling, the price moves. You will get at least{" "}
            <span className="text-body tabular">{quote.sharesLow.toFixed(6)}</span> {symbol} (
            {(slippageBps / 100).toFixed(2)}% tolerance), and the exact figure is shown once it is
            in your wallet.
          </p>

          {quote.warnings.map((w) => (
            <p key={w} className="text-warn text-xs leading-relaxed">
              {w}
            </p>
          ))}
          {quote.blocked && <p className="text-bad text-xs">{quote.blocked}</p>}
        </section>
      )}

      {quoting && !quote && <p className="text-muted pulse text-sm">Pricing…</p>}

      <section>
        <WalletInput value={address} onChange={setAddress} />
      </section>

      {error && (
        <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3 text-sm">
          {error}
        </p>
      )}

      <button
        type="button"
        disabled={!ready}
        onClick={submit}
        className="bg-accent w-full rounded-xl px-4 py-4 font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40"
      >
        {submitting
          ? "Creating your order…"
          : quote
            ? `Pay ${quote.fiatSymbol}${quote.approxFiat} with ${quote.rail}`
            : "Continue"}
      </button>

      <p className="text-muted text-center text-xs">
        You are not charged until you complete the payment on the next screen.
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-muted">{label}</span>
      <span className="text-bright tabular">{value}</span>
    </div>
  );
}
