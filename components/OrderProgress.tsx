"use client";

/**
 * The progress view. The product's whole promise, rendered.
 *
 * Everything behind this — a Base order, a CCTP burn, an attestation, a
 * `receive_message`, a Token-2022 account creation, a swap — is invisible on
 * purpose. The buyer is told which of five things is happening and whether
 * their money is safe.
 *
 * WHY FIVE STEPS AND NOT A BAR. A bar gives one number and no idea what is
 * being waited for. The steps show the whole journey at once, so the running
 * one is legible against what is done and what is left — which is what someone
 * staring at a phone for thirty seconds actually wants to know. Each completed
 * step keeps its timestamp, because "when did the payment clear" is the first
 * thing anyone asks afterwards.
 *
 * Three rules, each a way this could mislead:
 *
 *   - STEPS NEVER GO BACKWARDS. Internal states loop (quote → retry → quote)
 *     and a step that slid back would read as failure. Completion is a
 *     high-water mark.
 *   - "CHARGED" IS ALWAYS ANSWERED. It is the only question anyone has when
 *     something stalls, so it is stated rather than implied by the absence of
 *     an error.
 *   - A STALLED STEP STILL SAYS SOMETHING TRUE. "Finishing up" while a
 *     transaction's fate is unknown is accurate. "Failed" would not be.
 */
import { useEffect, useState } from "react";
import { useOrderStream, type OrderEvent } from "./useOrderStream";
import { TickerMark } from "./TickerMark";

const STEPS = [
  { n: 1, label: "Order created" },
  { n: 2, label: "Pay" },
  { n: 3, label: "Payment confirmed" },
  { n: 4, label: "Buying your stock" },
  { n: 5, label: "In your wallet" },
] as const;

const TONE: Record<OrderEvent["tone"], string> = {
  pending: "text-muted",
  active: "text-bright",
  good: "text-good",
  warn: "text-warn",
  bad: "text-bad",
};

export function OrderProgress({
  orderId,
  symbol,
  rail,
  usdcAmount,
  destination,
  delivered,
  refunded,
  links,
}: {
  orderId: string;
  symbol: string;
  rail: string;
  usdcAmount: string;
  destination: string;
  delivered: string | null;
  refunded: string | null;
  links: { label: string; url: string }[];
}) {
  const { snapshot, events, connected, polling } = useOrderStream(orderId);
  const [copied, setCopied] = useState(false);

  // High-water mark, so a retry inside step 4 does not animate backwards.
  const [reached, setReached] = useState(1);
  useEffect(() => {
    if (snapshot) setReached((r) => Math.max(r, snapshot.step));
  }, [snapshot]);

  const tone = snapshot?.tone ?? "active";
  const terminal = snapshot?.terminal ?? false;
  const charged = snapshot?.charged ?? false;
  const failed = terminal && (tone === "bad" || tone === "warn");
  const current = snapshot?.step ?? 1;
  const succeeded = terminal && tone === "good";

  // When each step was first reached, from the event log.
  const stepTimes = new Map<number, string>();
  for (const e of events) if (!stepTimes.has(e.step)) stepTimes.set(e.step, e.at);

  async function copy() {
    try {
      await navigator.clipboard.writeText(destination);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Blocked in some embedded browsers; the address is on screen anyway.
    }
  }

  return (
    <div className="space-y-5 py-2 lg:py-4">
      <a href="/orders" className="text-muted hover:text-body inline-flex items-center gap-2 text-sm">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
          <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Back to orders
      </a>

      <div className="flex items-center gap-4">
        <TickerMark symbol={symbol} size={52} />
        <div>
          <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">
            {succeeded ? `${symbol} delivered` : `Buying ${symbol}`}
          </h1>
          <p className={`text-sm ${TONE[tone]}`} aria-live="polite">
            {snapshot?.message ?? "Setting up your order."}
          </p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
        {/* ── The journey ─────────────────────────────────── */}
        <section className="border-line bg-surface rounded-2xl border p-5 lg:p-6">
          <ol>
            {STEPS.map((step, i) => {
              const done = succeeded ? true : step.n < reached;
              const isCurrent = !done && step.n === current && !terminal;
              const state: StepState = done
                ? "done"
                : isCurrent
                  ? failed
                    ? "stopped"
                    : "running"
                  : "waiting";
              return (
                <Step
                  key={step.n}
                  label={step.label}
                  at={stepTimes.get(step.n)}
                  detail={isCurrent ? snapshot?.message : undefined}
                  state={state}
                  tone={tone}
                  last={i === STEPS.length - 1}
                />
              );
            })}
          </ol>
        </section>

        {/* ── The facts ───────────────────────────────────── */}
        <div className="space-y-4">
          {/*
            The only question a stalled buyer actually has, answered explicitly
            in both directions rather than left to be inferred.
          */}
          <div
            className={`rounded-2xl border p-4 text-sm leading-relaxed ${
              charged
                ? "border-accent/40 bg-accent-dim/30 text-body"
                : "border-line bg-surface text-muted"
            }`}
          >
            {charged ? (
              <>
                <strong className="text-bright">Your payment has gone through.</strong> If we
                cannot deliver the stock, we send your dollars to your wallet as USDC
                automatically — you do not need to ask.
              </>
            ) : (
              <>
                <strong className="text-body">You have not been charged.</strong> Nothing leaves
                your account until you complete the {rail} payment.
              </>
            )}
          </div>

          <dl className="border-line bg-surface space-y-3 rounded-2xl border p-5 text-sm">
            <Row label="Order">
              <span className="money text-bright">
                ${usdcAmount} of {symbol}
              </span>
            </Row>
            <Row label="Going to">
              <button onClick={copy} className="text-bright inline-flex items-center gap-2 font-mono text-xs">
                {copied ? "Copied" : `${destination.slice(0, 8)}…${destination.slice(-6)}`}
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" className="text-muted" aria-hidden>
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M10.5 5.5v-1a1.8 1.8 0 0 0-1.8-1.8H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h1" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              </button>
            </Row>
            {delivered && (
              <Row label="Delivered">
                <span className="money text-good">
                  {delivered} {symbol}
                </span>
              </Row>
            )}
            {refunded && (
              <Row label="Refunded">
                <span className="money text-warn">${refunded} USDC</span>
              </Row>
            )}
            <Row label="Status">
              <StatusBadge terminal={terminal} tone={tone} />
            </Row>
          </dl>

          {links.length > 0 && (
            <section>
              <h2 className="text-bright text-sm font-medium">Check it yourself</h2>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {links.map((l) => (
                  <a
                    key={l.url}
                    href={l.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border-line bg-surface text-accent hover:border-accent flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm transition"
                  >
                    {l.label}
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                      <path d="M6 3h7v7M13 3 4 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </a>
                ))}
              </div>
            </section>
          )}

          {failed && snapshot?.needsHuman && (
            <p className="border-line bg-surface text-muted rounded-2xl border p-4 text-sm leading-relaxed">
              We have stopped and flagged this for a person rather than guessing. Your funds are
              accounted for.
            </p>
          )}

          {/*
            Honest about the transport. A polling fallback that pretends to be
            live is how you end up debugging a frozen bar that works fine.
          */}
          <p className="text-muted text-xs">
            {terminal
              ? "Finished."
              : connected
                ? polling
                  ? "Updating every few seconds."
                  : "Live."
                : "Reconnecting."}
          </p>
        </div>
      </div>
    </div>
  );
}

type StepState = "done" | "running" | "waiting" | "stopped";

function Step({
  label,
  at,
  detail,
  state,
  tone,
  last,
}: {
  label: string;
  at?: string | undefined;
  detail?: string | undefined;
  state: StepState;
  tone: OrderEvent["tone"];
  last: boolean;
}) {
  return (
    <li className="flex gap-3">
      <div className="flex flex-col items-center">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition ${
            state === "done"
              ? "border-good bg-good text-ink"
              : state === "running"
                ? "border-accent bg-accent text-white"
                : state === "stopped"
                  ? "border-bad bg-bad text-white"
                  : "border-line text-muted"
          }`}
        >
          {state === "done" ? <Check /> : state === "running" ? <Dot /> : null}
        </span>
        {!last && (
          <span className={`w-px flex-1 ${state === "done" ? "bg-good/40" : "bg-line"}`} aria-hidden />
        )}
      </div>

      <div className={last ? "pb-0" : "pb-6"}>
        <div className={`text-sm font-medium ${state === "waiting" ? "text-muted" : "text-bright"}`}>
          {label}
        </div>
        {at && (
          <div className="text-muted mt-0.5 text-xs">
            {new Date(at).toLocaleString(undefined, {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
        )}
        {detail && <p className={`mt-1 text-sm leading-snug ${TONE[tone]}`}>{detail}</p>}
      </div>
    </li>
  );
}

function StatusBadge({ terminal, tone }: { terminal: boolean; tone: OrderEvent["tone"] }) {
  const [label, cls] = !terminal
    ? ["In progress", "border-accent/40 bg-accent-dim/40 text-accent"]
    : tone === "good"
      ? ["Completed", "border-good/40 bg-good/10 text-good"]
      : tone === "warn"
        ? ["Needs review", "border-warn/40 bg-warn/10 text-warn"]
        : ["Stopped", "border-bad/40 bg-bad/10 text-bad"];

  return <span className={`rounded-full border px-2.5 py-0.5 text-xs ${cls}`}>{label}</span>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-muted shrink-0">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function Check() {
  return (
    <svg width="13" height="13" viewBox="0 0 12 12" fill="none" aria-hidden>
      <path d="M2.5 6.2 4.8 8.5 9.5 3.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Dot() {
  return <span className="pulse h-2 w-2 rounded-full bg-current" aria-hidden />;
}
