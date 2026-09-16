"use client";

/**
 * The signed-out page. A landing page, not an app screen.
 *
 * This is the only view that breaks out of the phone-width column, because it
 * is doing a different job: every other screen serves someone who has already
 * decided, and this one has to convince a stranger that handing over rupees for
 * a token is a sensible thing to do.
 *
 * THE DEVICE PREVIEW SHOWS REAL PRICES. It would have been easier to draw four
 * plausible numbers, and nobody would have checked. But the four stocks are
 * already priced server-side for the buy flow, so the preview reads from the
 * same feed the product does. A mocked screenshot on a page asking for money is
 * a small lie that costs nothing to avoid.
 *
 * The portfolio figure above it is the one illustrative number, because a
 * signed-out visitor has no portfolio to show.
 */
import { useEffect, useState } from "react";
import { TickerMark } from "./TickerMark";
import { useTheme } from "./ThemeContext";

interface StockRow {
  id: number;
  symbol: string;
  name: string;
  priceUsd: number | null;
  gapBps: number | null;
}

const FALLBACK: StockRow[] = [
  { id: 1, symbol: "AAPLx", name: "Apple", priceUsd: null, gapBps: null },
  { id: 2, symbol: "TSLAx", name: "Tesla", priceUsd: null, gapBps: null },
  { id: 3, symbol: "NVDAx", name: "NVIDIA", priceUsd: null, gapBps: null },
  { id: 4, symbol: "SPYx", name: "S&P 500", priceUsd: null, gapBps: null },
];

export function Landing({ onLogin, canSignIn }: { onLogin: () => void; canSignIn: boolean }) {
  const [stocks, setStocks] = useState<StockRow[]>(FALLBACK);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/stocks", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { stocks?: StockRow[] }) => {
        if (!cancelled && b.stocks?.length) setStocks(b.stocks);
      })
      .catch(() => {
        // Names without prices is a worse page, not a broken one.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mx-auto w-full max-w-[1100px] px-5 pb-16 sm:px-8">
      <header className="flex items-center justify-between py-6">
        <span className="text-bright text-2xl font-semibold tracking-tight">
          stocks<span className="text-accent">.me</span>
        </span>
        <div className="flex items-center gap-4">
          {/* Signed-out visitors cannot reach the account menu, so the theme
              control has to exist here too. */}
          <ThemeToggle />
          <span className="text-muted flex items-center gap-2 text-sm">
            {process.env.NEXT_PUBLIC_ENVIRONMENT === "mainnet" ? "mainnet" : "testnet"}
            <span className="bg-good h-2 w-2 rounded-full" />
          </span>
        </div>
      </header>

      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)] lg:items-start lg:gap-8">
        {/* ── Left: the argument ─────────────────────────────────── */}
        <div className="pt-4 lg:pt-10">
          <span className="border-accent/50 text-accent inline-block rounded-full border px-4 py-1.5 text-xs font-medium tracking-[0.15em]">
            ONCHAIN STOCKS
          </span>

          <h1 className="text-bright mt-6 text-[2.75rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">
            Own Apple.
            <br />
            Pay in rupees.
          </h1>

          <p className="text-body mt-5 max-w-[42ch] text-lg leading-relaxed">
            Buy tokenized US stocks with UPI or PIX. The stock lands in a wallet that belongs to
            you, and you sign nothing.
          </p>

          <ul className="mt-10 space-y-6">
            <Feature
              icon={<Bolt />}
              title="Fast and simple"
              body="Pay the way you already do. It arrives in about a minute."
            />
            <Feature
              icon={<Shield />}
              title="Yours to hold"
              body="Delivered straight to your own wallet, not an account we control."
            />
            <Feature
              icon={<Globe />}
              title="No broker, no dollars first"
              body="No US brokerage account and no crypto needed to start."
            />
          </ul>
        </div>

        {/* ── Right: what it looks like ──────────────────────────── */}
        <div className="relative hidden lg:block">
          <Annotation />
          <DevicePreview stocks={stocks} />
        </div>
      </div>

      {/* ── The catalogue ──────────────────────────────────────── */}
      <section className="mt-14 grid gap-3 sm:grid-cols-2">
        {stocks.map((s) => (
          <div
            key={s.id}
            className="border-line bg-surface flex items-center gap-4 rounded-2xl border p-4"
          >
            <TickerMark symbol={s.symbol} />
            <div className="min-w-0 flex-1">
              <div className="text-bright font-medium">{s.name}</div>
              <div className="text-muted text-sm">{s.symbol}</div>
            </div>
            {s.priceUsd !== null && (
              <div className="money text-bright text-right font-medium">
                ${s.priceUsd.toFixed(2)}
              </div>
            )}
          </div>
        ))}
      </section>

      {/* ── The one action ─────────────────────────────────────── */}
      <section className="mt-10">
        {canSignIn ? (
          <button
            onClick={onLogin}
            className="bg-accent hover:bg-accent-deep w-full rounded-2xl px-6 py-5 text-lg font-medium text-white transition"
          >
            Continue with email or phone
          </button>
        ) : (
          <p className="border-warn/40 bg-warn/10 text-warn rounded-2xl border px-5 py-4 text-sm">
            Sign-in is not configured on this deployment. Set NEXT_PUBLIC_PRIVY_APP_ID to enable
            it.
          </p>
        )}
        <p className="text-muted mx-auto mt-4 max-w-[52ch] text-center text-sm leading-relaxed">
          We create a Solana wallet for you. No seed phrase to write down, and no crypto needed
          to start.
        </p>
      </section>

      {/* ── Payment rails ──────────────────────────────────────── */}
      <section className="mt-14">
        <div className="flex items-center gap-4">
          <span className="bg-line h-px flex-1" />
          <span className="text-muted text-xs tracking-[0.15em]">PAY WITH</span>
          <span className="bg-line h-px flex-1" />
        </div>

        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Rail name="UPI" place="India" mark={<UpiMark />} />
          <Rail name="PIX" place="Brazil" mark={<PixMark />} />
        </div>
      </section>

      {/* ── Standing promises ──────────────────────────────────── */}
      <section className="border-line mt-14 grid gap-6 border-t pt-8 sm:grid-cols-3">
        <Promise title="Your assets, your control">
          Delivered to a wallet only you can spend from.
        </Promise>
        <Promise title="Refunded if we cannot deliver">
          If the purchase fails after you have paid, your dollars come back as USDC automatically.
        </Promise>
        <Promise title="Capped at $50 an order">
          Fixed in the contract and not raisable by us. This is a hackathon demo.
        </Promise>
      </section>

      <p className="text-muted mt-10 text-xs leading-relaxed">
        xStocks are issuer-backed tokens that track a share price. They are not share ownership:
        no voting rights and no direct dividend entitlement. The issuer can freeze an account or
        take tokens back. Geo-restricted and not available to US persons. Not affiliated with
        Apple, Tesla, NVIDIA or S&amp;P.
      </p>
    </div>
  );
}

/**
 * A two-way flip here rather than the three-way control in the account menu.
 *
 * A stranger on a landing page wants the lights changed, not a preferences
 * panel. Choosing either side still pins it, so "auto" is never lost — it is
 * just not offered at the moment it would be noise.
 */
function ThemeToggle() {
  const { resolved, toggle } = useTheme();
  return (
    <button
      onClick={toggle}
      aria-label={resolved === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      className="text-muted hover:text-bright transition"
    >
      {resolved === "dark" ? (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
          <circle cx="9" cy="9" r="3.6" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M9 1.5v2M9 14.5v2M1.5 9h2M14.5 9h2M3.7 3.7l1.4 1.4M12.9 12.9l1.4 1.4M14.3 3.7l-1.4 1.4M5.1 12.9l-1.4 1.4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
          <path
            d="M15 11.2A6.5 6.5 0 0 1 6.8 3a6.5 6.5 0 1 0 8.2 8.2Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}

function Feature({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <li className="flex gap-4">
      <span className="bg-accent-dim text-accent flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
        {icon}
      </span>
      <div>
        <div className="text-bright font-medium">{title}</div>
        <div className="text-muted mt-0.5 text-sm leading-relaxed">{body}</div>
      </div>
    </li>
  );
}

/**
 * The product, in a phone.
 *
 * Prices are live. The portfolio total is illustrative, which is unavoidable on
 * a page shown to someone who does not have one — so it is the single invented
 * number here rather than one of five.
 */
function DevicePreview({ stocks }: { stocks: StockRow[] }) {
  return (
    <div className="border-line bg-surface relative rounded-[2rem] border p-3 shadow-2xl shadow-black/60">
      <div className="bg-ink rounded-[1.6rem] p-5">
        <div className="flex items-center justify-between">
          <span className="text-bright text-sm font-semibold tracking-tight">
            stocks<span className="text-accent">.me</span>
          </span>
          <span className="text-muted text-xs">Portfolio</span>
        </div>

        <div className="mt-5">
          <div className="text-muted text-xs">Total value</div>
          <div className="money text-bright mt-1 text-3xl font-semibold">$1,284.20</div>
          <div className="text-muted mt-1 text-xs">a sample portfolio</div>
        </div>

        <Sparkline />

        <div className="mt-4 space-y-2">
          {stocks.slice(0, 4).map((s) => (
            <div key={s.id} className="flex items-center gap-3">
              <TickerMark symbol={s.symbol} size={28} />
              <div className="min-w-0 flex-1">
                <div className="text-bright truncate text-xs font-medium">{s.name}</div>
                <div className="text-muted text-[0.65rem]">{s.symbol}</div>
              </div>
              <div className="money text-bright text-xs">
                {s.priceUsd !== null ? `$${s.priceUsd.toFixed(2)}` : "—"}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A shape, not a claim — no axis, no figures, nothing to read a number off. */
function Sparkline() {
  return (
    <svg viewBox="0 0 280 60" className="mt-4 w-full" aria-hidden>
      <defs>
        <linearGradient id="spark" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7c5cff" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#7c5cff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M0 46 L28 42 L56 48 L84 34 L112 38 L140 26 L168 30 L196 18 L224 22 L252 10 L280 6"
        fill="none"
        stroke="#7c5cff"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M0 46 L28 42 L56 48 L84 34 L112 38 L140 26 L168 30 L196 18 L224 22 L252 10 L280 6 L280 60 L0 60 Z"
        fill="url(#spark)"
      />
    </svg>
  );
}

function Annotation() {
  return (
    <div className="text-muted mb-3 flex items-end justify-end gap-2 pr-6">
      <p
        className="text-right text-sm leading-tight"
        style={{ fontFamily: "'Segoe Script', 'Bradley Hand', 'Apple Chancery', cursive" }}
      >
        Global stocks.
        <br />
        In your wallet.
      </p>
      <svg width="40" height="30" viewBox="0 0 52 34" fill="none" className="mb-1" aria-hidden>
        <path
          d="M2 2c14 4 26 12 34 26"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M30 28l7 1 -1-7"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function Rail({ name, place, mark }: { name: string; place: string; mark: React.ReactNode }) {
  return (
    <div className="border-line bg-surface flex items-center gap-3 rounded-2xl border px-5 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden>
        {mark}
      </span>
      <div>
        <div className="text-bright text-sm font-medium">{name}</div>
        <div className="text-muted text-xs">{place}</div>
      </div>
    </div>
  );
}

function Promise({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-bright text-sm font-medium">{title}</div>
      <p className="text-muted mt-1 text-sm leading-relaxed">{children}</p>
    </div>
  );
}

/*
 * Marks for the two payment rails, drawn rather than borrowed.
 *
 * Both are national payment systems with protected marks, and this product is
 * not endorsed by either. A recognisable shape in the right colour says which
 * rail without claiming a relationship.
 */
function UpiMark() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden>
      <rect width="34" height="34" rx="9" fill="#0b1f18" />
      <path d="M11 9v9a6 6 0 0 0 12 0V9" stroke="#0b8a5f" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M17 26v-4" stroke="#f0a020" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

function PixMark() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden>
      <rect width="34" height="34" rx="9" fill="#0a2320" />
      <path
        d="M17 7.5 26.5 17 17 26.5 7.5 17 17 7.5Z"
        stroke="#32bcad"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path d="M13 13l8 8M21 13l-8 8" stroke="#32bcad" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function Bolt() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M10 1.5 4 10h4l-1 6.5L14 8h-4l1-6.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

function Shield() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M9 1.5 15 4v5c0 4-2.6 6.6-6 7.5C5.6 15.6 3 13 3 9V4l6-2.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Globe() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <circle cx="9" cy="9" r="7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2 9h14M9 2c2 2.4 2 11.6 0 14M9 2C7 4.4 7 13.6 9 16" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
