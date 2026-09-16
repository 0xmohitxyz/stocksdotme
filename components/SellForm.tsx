"use client";

/**
 * Sell a holding for USDC.
 *
 * THE SELLER SIGNS, AND THE SCREEN SAYS SO. Buying is signature-free because
 * the buyer has nothing to authorise. Selling moves their asset, so their
 * signature is the point — doing it without would mean we could move anyone's
 * tokens, which is a power this product should not have. The copy names that
 * rather than hiding it behind a spinner.
 *
 * They still need no SOL: the treasury pays the fee, and the transaction is
 * built and signed by us first. The seller adds the one signature that
 * authorises their own transfer.
 *
 * AMOUNTS ARE IN SHARES HERE, NOT DOLLARS. Buying is dollar-denominated because
 * that is how someone decides to invest. Selling is position-denominated —
 * people sell "half of it" or "all of it", against a holding they can see — so
 * the presets are fractions and the field is shares.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "./WalletContext";
import { usePrivySolanaSigner } from "./usePrivySolanaSigner";
import { TickerMark } from "./TickerMark";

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

interface Quote {
  amountRaw: string;
  shares: number;
  usdcDisplay: string;
  minUsdcDisplay: string;
  referenceUsd: number;
}

type Phase = "choose" | "quoting" | "signing" | "settling" | "done";

const FRACTIONS = [
  { label: "25%", f: 0.25 },
  { label: "50%", f: 0.5 },
  { label: "All", f: 1 },
] as const;

export function SellForm() {
  const { address, authenticated } = useWallet();
  const { signTransaction, canSign } = usePrivySolanaSigner();

  const [holdings, setHoldings] = useState<Holding[] | null>(null);
  const [picked, setPicked] = useState<Holding | null>(null);
  const [fraction, setFraction] = useState(1);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [phase, setPhase] = useState<Phase>("choose");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ receivedUsdc: string; explorer: string } | null>(null);

  const quoteSeq = useRef(0);

  useEffect(() => {
    if (!address) return;
    void fetch(`/api/portfolio?wallet=${address}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { holdings?: Holding[] }) => setHoldings(b.holdings ?? []))
      .catch(() => setHoldings([]));
  }, [address]);

  /** Raw base units for the chosen fraction of the chosen holding. */
  const amountRaw = picked
    ? fraction === 1
      ? BigInt(picked.raw)
      : (BigInt(picked.raw) * BigInt(Math.round(fraction * 10_000))) / 10_000n
    : 0n;

  const refreshQuote = useCallback(async () => {
    if (!picked || amountRaw <= 0n) return;
    const seq = ++quoteSeq.current;
    setPhase("quoting");
    try {
      const res = await fetch("/api/sell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "quote",
          stockId: picked.stockId,
          amountRaw: amountRaw.toString(),
        }),
      });
      const body = (await res.json()) as Quote & { error?: string };
      if (seq !== quoteSeq.current) return; // a newer quote won
      if (!res.ok) {
        setError(body.error ?? "We could not price that.");
        setQuote(null);
      } else {
        setError(null);
        setQuote(body);
      }
    } catch {
      if (seq === quoteSeq.current) setError("We could not reach the price feed.");
    } finally {
      if (seq === quoteSeq.current) setPhase("choose");
    }
  }, [picked, amountRaw]);

  useEffect(() => {
    if (!picked) return;
    const t = setTimeout(() => void refreshQuote(), 250);
    return () => clearTimeout(t);
  }, [picked, fraction, refreshQuote]);

  async function sell() {
    if (!picked || !address) return;
    setError(null);

    try {
      // 1. Build it server-side, signed by the treasury as fee payer.
      setPhase("signing");
      const prep = await fetch("/api/sell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "prepare",
          seller: address,
          stockId: picked.stockId,
          amountRaw: amountRaw.toString(),
        }),
      });
      const prepared = (await prep.json()) as {
        id?: string;
        txBase64?: string;
        error?: string;
      };
      if (!prep.ok || !prepared.id || !prepared.txBase64) {
        setError(prepared.error ?? "We could not prepare that sale.");
        setPhase("choose");
        return;
      }

      // 2. The seller authorises their own transfer, and only that.
      const signed = await signTransaction(prepared.txBase64);

      // 3. We broadcast and confirm by ledger delta.
      setPhase("settling");
      const sub = await fetch("/api/sell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submit", id: prepared.id, signedTx: signed }),
      });
      const settled = (await sub.json()) as {
        receivedUsdc?: string;
        explorer?: string;
        error?: string;
      };
      if (!sub.ok || !settled.receivedUsdc) {
        setError(settled.error ?? "The sale did not complete.");
        setPhase("choose");
        return;
      }

      setResult({ receivedUsdc: settled.receivedUsdc, explorer: settled.explorer ?? "" });
      setPhase("done");
    } catch (e) {
      const message = (e as Error).message ?? "";
      setError(
        /reject|denied|cancel/i.test(message)
          ? "You cancelled the signature. Nothing has moved."
          : "Something went wrong signing that. Nothing has moved."
      );
      setPhase("choose");
    }
  }

  if (!authenticated) return null;

  if (phase === "done" && result) {
    return (
      <div className="space-y-6 text-center">
        <div>
          <h1 className="text-bright text-2xl font-semibold tracking-tight">Sold</h1>
          <p className="text-muted mt-1 text-sm">
            ${result.receivedUsdc} USDC is in your wallet.
          </p>
        </div>
        <div className="money text-good text-[2.5rem] leading-none font-semibold">
          +${result.receivedUsdc}
        </div>
        <div className="space-y-2 pt-2">
          <a
            href="/portfolio"
            className="bg-accent hover:bg-accent-deep block rounded-2xl px-4 py-3.5 font-medium text-white transition"
          >
            Back to portfolio
          </a>
          {result.explorer && (
            <a
              href={result.explorer}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted hover:text-body block text-sm"
            >
              Check it on Solana
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight">Sell</h1>
        <p className="text-muted mt-1 text-sm">
          Your stock becomes USDC in the same wallet, in one transaction.
        </p>
      </div>

      {holdings === null && <p className="text-muted pulse text-sm">Loading your holdings</p>}

      {holdings?.length === 0 && (
        <div className="border-line bg-surface rounded-2xl border p-6 text-center">
          <p className="text-bright font-medium">Nothing to sell yet</p>
          <a href="/buy" className="text-accent mt-2 inline-block text-sm hover:underline">
            Buy a stock first
          </a>
        </div>
      )}

      {/* Which holding. */}
      {holdings && holdings.length > 0 && (
        <section className="space-y-2">
          {holdings.map((h) => {
            const active = picked?.stockId === h.stockId;
            return (
              <button
                key={h.stockId}
                onClick={() => !h.frozen && setPicked(h)}
                disabled={h.frozen}
                className={`flex w-full items-center gap-3 rounded-2xl border p-4 text-left transition ${
                  h.frozen
                    ? "border-line bg-surface cursor-not-allowed opacity-50"
                    : active
                      ? "border-accent bg-accent-dim/25"
                      : "border-line bg-surface hover:border-[var(--color-accent-deep)]"
                }`}
              >
                <TickerMark symbol={h.symbol} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="text-bright text-sm font-medium">
                    {h.name}
                    {h.frozen && <span className="text-bad ml-2 text-xs">frozen</span>}
                  </div>
                  <div className="text-muted tabular text-xs">
                    {h.shares.toFixed(6)} {h.symbol}
                  </div>
                </div>
                <div className="money text-bright text-sm">
                  {h.valueUsd !== null ? `$${h.valueUsd.toFixed(2)}` : "—"}
                </div>
              </button>
            );
          })}
        </section>
      )}

      {/* How much. Fractions, because that is how people sell. */}
      {picked && (
        <section className="space-y-3">
          <div className="flex gap-2">
            {FRACTIONS.map((f) => (
              <button
                key={f.label}
                onClick={() => setFraction(f.f)}
                className={`flex-1 rounded-xl border py-2.5 text-sm font-medium transition ${
                  fraction === f.f
                    ? "border-accent bg-accent-dim/40 text-bright"
                    : "border-line bg-raised text-body hover:border-[var(--color-accent-deep)]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {quote && (
            <div className="border-line bg-surface space-y-2.5 rounded-2xl border p-4 text-sm">
              <Row label="Selling" value={`${quote.shares.toFixed(6)} ${picked.symbol}`} />
              <Row label={`${picked.symbol} price`} value={`$${quote.referenceUsd.toFixed(2)}`} />
              <Row label="You receive" value={`$${quote.usdcDisplay} USDC`} strong />
              <p className="text-muted text-xs leading-relaxed">
                At least ${quote.minUsdcDisplay} is guaranteed by the transaction itself. If it
                would settle for less, it fails and nothing moves.
              </p>
            </div>
          )}

          {phase === "quoting" && !quote && (
            <p className="text-muted pulse text-center text-sm">Pricing</p>
          )}
        </section>
      )}

      {error && (
        <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3 text-sm leading-relaxed">
          {error}
        </p>
      )}

      {picked && !canSign && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-sm leading-relaxed">
          Selling needs a wallet that can sign. Sign in with email or phone and we create one for
          you.
        </p>
      )}

      <button
        onClick={sell}
        disabled={!quote || !canSign || phase === "signing" || phase === "settling"}
        className="bg-accent hover:bg-accent-deep w-full rounded-2xl px-4 py-4 font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40"
      >
        {phase === "signing"
          ? "Waiting for your signature"
          : phase === "settling"
            ? "Settling"
            : quote
              ? `Sell for $${quote.usdcDisplay}`
              : "Choose an amount"}
      </button>

      {/*
        Named, not hidden. Selling is the one action here that needs the user's
        authority, and saying why builds more trust than a silent prompt.
      */}
      <p className="text-muted text-center text-xs leading-relaxed">
        You will be asked to approve this. Selling moves your own asset, so it needs your
        signature — we cannot move it for you. We pay the network fee.
      </p>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted">{label}</span>
      <span className={`money text-right ${strong ? "text-good font-medium" : "text-bright"}`}>
        {value}
      </span>
    </div>
  );
}
