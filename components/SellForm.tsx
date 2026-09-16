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
 * AMOUNTS ARE IN SHARES, WITH PERCENTAGES BESIDE THEM. Buying is
 * dollar-denominated because that is how someone decides to invest. Selling is
 * position-denominated — people sell "half of it" or "all of it" against a
 * holding they can see — but a typed amount has to be possible too, because
 * "all of it" is the one case where a rounding error leaves dust behind. Max
 * fills the exact raw balance rather than a rounded display figure.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "./WalletContext";
import { usePrivySolanaSigner } from "./usePrivySolanaSigner";
import { TickerMark } from "./TickerMark";
import { ChangePill } from "./Sparkline";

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

interface Asset {
  id: number;
  change24hPct: number | null;
}

type Phase = "choose" | "quoting" | "signing" | "settling" | "done";

const FRACTIONS = [25, 50, 75, 100] as const;

export function SellForm() {
  const { address, authenticated } = useWallet();
  const { signTransaction, canSign } = usePrivySolanaSigner();

  const [holdings, setHoldings] = useState<Holding[] | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [picked, setPicked] = useState<Holding | null>(null);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [phase, setPhase] = useState<Phase>("choose");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ receivedUsdc: string; explorer: string } | null>(null);

  const quoteSeq = useRef(0);

  useEffect(() => {
    if (!address) return;
    void fetch(`/api/portfolio?wallet=${address}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { holdings?: Holding[] }) => {
        const list = b.holdings ?? [];
        setHoldings(list);
        // One holding is not a choice. Skipping the picker puts the amount
        // field in front of someone who has already decided.
        if (list.length === 1 && !list[0]!.frozen) setPicked(list[0]!);
      })
      .catch(() => setHoldings([]));
    void fetch("/api/stocks", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { stocks?: Asset[] }) => setAssets(b.stocks ?? []))
      .catch(() => undefined);
  }, [address]);

  // Default to the whole position when one is chosen.
  useEffect(() => {
    if (picked) setAmount(picked.shares.toFixed(6));
  }, [picked]);

  /**
   * Raw base units for what is typed.
   *
   * Selling everything uses the EXACT raw balance rather than re-deriving it
   * from the six-decimal display figure, which would leave dust behind and
   * make "sell all" quietly untrue.
   */
  const amountRaw = (() => {
    if (!picked) return 0n;
    const typed = Number(amount);
    if (!Number.isFinite(typed) || typed <= 0) return 0n;
    if (Math.abs(typed - picked.shares) < 1e-9) return BigInt(picked.raw);
    const ratio = typed / picked.shares;
    return (BigInt(picked.raw) * BigInt(Math.round(ratio * 1e9))) / 1_000_000_000n;
  })();

  const refreshQuote = useCallback(async () => {
    if (!picked || amountRaw <= 0n) {
      setQuote(null);
      return;
    }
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
    const t = setTimeout(() => void refreshQuote(), 300);
    return () => clearTimeout(t);
  }, [picked, amount, refreshQuote]);

  async function sell() {
    if (!picked || !address) return;
    setError(null);
    try {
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
      const prepared = (await prep.json()) as { id?: string; txBase64?: string; error?: string };
      if (!prep.ok || !prepared.id || !prepared.txBase64) {
        setError(prepared.error ?? "We could not prepare that sale.");
        setPhase("choose");
        return;
      }

      const signed = await signTransaction(prepared.txBase64);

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
      <div className="mx-auto max-w-md space-y-6 py-10 text-center">
        <h1 className="text-bright text-2xl font-semibold tracking-tight">Sold</h1>
        <div className="money text-good text-[3rem] leading-none font-semibold">
          +${result.receivedUsdc}
        </div>
        <p className="text-muted text-sm">USDC is in your wallet.</p>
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

  const busy = phase === "signing" || phase === "settling";
  const change = assets.find((a) => a.id === picked?.stockId)?.change24hPct ?? null;

  return (
    <div className="space-y-6 py-2 lg:py-4">
      <a
        href="/portfolio"
        className="text-muted hover:text-body inline-flex items-center gap-2 text-sm"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
          <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Back to portfolio
      </a>

      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">Sell</h1>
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

      {holdings && holdings.length > 0 && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
          {/* ── Position and amount ─────────────────────── */}
          <div className="space-y-4">
            {/* More than one holding is a choice; one is not. */}
            {holdings.length > 1 && (
              <div className="space-y-2">
                {holdings.map((h) => (
                  <button
                    key={h.stockId}
                    onClick={() => !h.frozen && setPicked(h)}
                    disabled={h.frozen}
                    className={`flex w-full items-center gap-3 rounded-2xl border p-4 text-left transition ${
                      h.frozen
                        ? "border-line bg-surface cursor-not-allowed opacity-50"
                        : picked?.stockId === h.stockId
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
                ))}
              </div>
            )}

            {picked && (
              <section className="border-line bg-surface rounded-2xl border p-5">
                <div className="flex items-center gap-3">
                  <TickerMark symbol={picked.symbol} size={44} />
                  <div className="min-w-0 flex-1">
                    <div className="text-bright font-medium">{picked.name}</div>
                    <div className="text-muted text-sm">{picked.symbol}</div>
                  </div>
                  <div className="text-right">
                    <div className="money text-bright font-medium">
                      {picked.valueUsd !== null ? `$${picked.valueUsd.toFixed(2)}` : "—"}
                    </div>
                    <ChangePill pct={change} />
                  </div>
                </div>

                <div className="border-line mt-4 flex items-baseline justify-between border-t pt-4 text-sm">
                  <span className="text-muted">You own</span>
                  <span className="money text-bright">
                    {picked.shares.toFixed(6)} {picked.symbol}
                  </span>
                </div>

                <label className="text-muted mt-4 block text-sm">Amount to sell</label>
                <div className="border-line bg-raised focus-within:border-accent mt-2 flex items-center gap-2 rounded-xl border px-4 py-3 transition">
                  <input
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
                    inputMode="decimal"
                    aria-label={`Amount of ${picked.symbol} to sell`}
                    className="money text-bright w-full bg-transparent text-lg outline-none"
                  />
                  <button
                    onClick={() => setAmount(picked.shares.toFixed(6))}
                    className="border-accent text-accent hover:bg-accent shrink-0 rounded-lg border px-3 py-1 text-xs font-medium transition hover:text-white"
                  >
                    Max
                  </button>
                </div>

                {quote && (
                  <p className="text-muted mt-2 text-xs">≈ ${quote.usdcDisplay} USDC</p>
                )}

                <div className="mt-4 grid grid-cols-4 gap-2">
                  {FRACTIONS.map((f) => (
                    <button
                      key={f}
                      onClick={() => setAmount(((picked.shares * f) / 100).toFixed(6))}
                      className="border-line bg-raised text-body hover:border-accent rounded-xl border py-2 text-sm transition"
                    >
                      {f}%
                    </button>
                  ))}
                </div>
              </section>
            )}

            {error && (
              <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3 text-sm leading-relaxed">
                {error}
              </p>
            )}

            {picked && !canSign && (
              <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-sm leading-relaxed">
                Selling needs a wallet that can sign. Sign in with email or phone and we create
                one for you.
              </p>
            )}
          </div>

          {/* ── What you get ────────────────────────────── */}
          <aside className="border-line bg-surface space-y-4 rounded-2xl border p-5">
            <div>
              <div className="text-muted text-sm">You will receive (est.)</div>
              <div className="mt-2 flex items-center gap-3">
                <TickerMark symbol="USDC" size={36} />
                <span className="money text-bright text-2xl font-semibold">
                  {quote ? quote.usdcDisplay : "—"}{" "}
                  <span className="text-muted text-base font-normal">USDC</span>
                </span>
              </div>
            </div>

            {quote && picked && (
              <dl className="border-line space-y-3 border-t pt-4 text-sm">
                <Row label="Asset">
                  <span className="inline-flex items-center gap-2">
                    <TickerMark symbol={picked.symbol} size={20} />
                    <span className="text-bright">
                      {picked.name} <span className="text-muted">({picked.symbol})</span>
                    </span>
                  </span>
                </Row>
                <Row label="Amount to sell">
                  <span className="money text-bright">
                    {quote.shares.toFixed(6)} {picked.symbol}
                  </span>
                </Row>
                <Row label="Price per unit">
                  <span className="money text-bright">${quote.referenceUsd.toFixed(2)}</span>
                </Row>
                <Row label="Minimum you get">
                  <span className="money text-bright">${quote.minUsdcDisplay} USDC</span>
                </Row>
              </dl>
            )}

            <button
              onClick={sell}
              disabled={!quote || !canSign || busy}
              className="bg-accent hover:bg-accent-deep w-full rounded-2xl px-4 py-3.5 font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40"
            >
              {phase === "signing"
                ? "Waiting for your signature"
                : phase === "settling"
                  ? "Settling"
                  : quote && picked
                    ? `Sell ${quote.shares.toFixed(6)} ${picked.symbol}`
                    : "Choose an amount"}
            </button>

            {/*
              Named, not hidden. Selling is the one action here that needs the
              user's authority, and saying why builds more trust than a silent
              prompt would.
            */}
            <p className="text-muted text-xs leading-relaxed">
              You will be asked to approve this. Selling moves your own asset, so it needs your
              signature — we cannot move it for you. We pay the network fee.
            </p>
          </aside>
        </div>
      )}

      {holdings && holdings.length > 0 && <TrustStrip />}
    </div>
  );
}

/**
 * Three standing facts about selling here.
 *
 * Each is checkable rather than a slogan: custody is a property of the
 * transaction, settlement time is measured, and the fee is genuinely ours.
 */
function TrustStrip() {
  return (
    <section className="border-line bg-surface grid gap-4 rounded-2xl border p-5 sm:grid-cols-3">
      <Fact
        icon={
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden>
            <path d="M9 1.5 15 4v5c0 4-2.6 6.6-6 7.5C5.6 15.6 3 13 3 9V4l6-2.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          </svg>
        }
        title="Secure and self-custodial"
        body="You stay in control of your assets. We never hold your funds."
      />
      <Fact
        icon={
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden>
            <path d="M10 1.5 4 10h4l-1 6.5L14 8h-4l1-6.5Z" fill="currentColor" />
          </svg>
        }
        title="Fast settlement"
        body="One transaction, confirmed in seconds."
      />
      <Fact
        icon={
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden>
            <ellipse cx="9" cy="4.5" rx="6" ry="2.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M3 4.5v9c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-9" stroke="currentColor" strokeWidth="1.5" />
            <path d="M3 9c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        }
        title="No network fees"
        body="We pay the Solana fee, so you need no SOL to sell."
      />
    </section>
  );
}

function Fact({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="flex gap-3">
      <span className="bg-accent-dim text-accent flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
        {icon}
      </span>
      <div>
        <div className="text-bright text-sm font-medium">{title}</div>
        <div className="text-muted mt-0.5 text-xs leading-relaxed">{body}</div>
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
