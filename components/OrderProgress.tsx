"use client";

/**
 * The progress bar. The product's entire promise, rendered.
 *
 * Everything behind this — a Base order, a CCTP burn, an attestation, a
 * `receive_message`, a Token-2022 account creation, a swap — is invisible on
 * purpose. The buyer is told which of five things is happening and whether
 * their money is safe, and nothing else.
 *
 * Three rules it follows, each of which is a way this could mislead someone:
 *
 *   - THE STEP NEVER GOES BACKWARDS. Internal states loop (quote → retry →
 *     quote) and a bar that slid back would read as failure. The step is the
 *     high-water mark; only the sentence underneath changes.
 *   - "CHARGED" IS ALWAYS ANSWERED. It is the only question anyone actually has
 *     when something stalls, so it is stated rather than implied by the absence
 *     of an error.
 *   - A STALLED STEP STILL SAYS SOMETHING TRUE. "Finishing up" while a
 *     transaction's fate is unknown is accurate; "failed" would not be, and
 *     "almost there!" would be filler.
 */
import { useMemo } from "react";
import { useOrderStream, type OrderEvent } from "./useOrderStream";

const STEPS = [
  "Order created",
  "Pay",
  "Payment confirmed",
  "Buying your stock",
  "In your wallet",
] as const;

const TONE_TEXT: Record<OrderEvent["tone"], string> = {
  pending: "text-muted",
  active: "text-bright",
  good: "text-good",
  warn: "text-warn",
  bad: "text-bad",
};

const TONE_BAR: Record<OrderEvent["tone"], string> = {
  pending: "bg-muted",
  active: "bg-accent",
  good: "bg-good",
  warn: "bg-warn",
  bad: "bg-bad",
};

export function OrderProgress({
  orderId,
  symbol,
  rail,
}: {
  orderId: string;
  symbol: string;
  rail: string;
}) {
  const { events, latest, connected, polling } = useOrderStream(orderId);

  // The high-water mark, so a retry inside step 4 does not animate backwards.
  const step = useMemo(() => events.reduce((max, e) => Math.max(max, e.step), 1), [events]);
  const pct = useMemo(() => events.reduce((max, e) => Math.max(max, e.progressPct), 0), [events]);

  const tone = latest?.tone ?? "active";
  const message = latest?.message ?? "Setting up your order.";
  const terminal = latest?.terminal ?? false;
  const charged = latest?.charged ?? false;
  const failed = terminal && (tone === "bad" || tone === "warn");

  return (
    <div className="space-y-8">
      <div>
        <div className="mb-3 flex items-baseline justify-between">
          <h1 className="text-bright text-xl font-semibold tracking-tight">
            {terminal && tone === "good" ? `${symbol} delivered` : `Buying ${symbol}`}
          </h1>
          <span className="text-muted tabular text-xs">
            {STEPS[step - 1]} · {step}/5
          </span>
        </div>

        <div className="bg-raised h-1.5 w-full overflow-hidden rounded-full">
          <div
            className={`h-full rounded-full transition-[width] duration-700 ease-out ${TONE_BAR[tone]} ${
              !terminal ? "pulse" : ""
            }`}
            style={{ width: `${Math.max(pct, 3)}%` }}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${STEPS[step - 1]}: ${message}`}
          />
        </div>
      </div>

      <p className={`text-lg leading-relaxed ${TONE_TEXT[tone]}`} aria-live="polite">
        {message}
      </p>

      {/*
        The only question a stalled buyer actually has. Answered explicitly in
        both directions rather than left to be inferred.
      */}
      <div
        className={`rounded-xl border px-4 py-3 text-sm ${
          charged
            ? "border-[var(--color-accent-dim)] bg-[var(--color-accent-dim)]/15 text-body"
            : "border-line bg-surface text-muted"
        }`}
      >
        {charged ? (
          <>
            <strong className="text-bright">Your payment has gone through.</strong> If we cannot
            deliver the stock, we send your dollars to your wallet as USDC automatically — you do
            not need to ask.
          </>
        ) : (
          <>
            <strong className="text-body">You have not been charged.</strong> Nothing leaves your
            account until you complete the {rail} payment.
          </>
        )}
      </div>

      {failed && (
        <div className="border-line bg-surface rounded-xl border p-4 text-sm">
          <p className="text-muted">
            {latest?.needsHuman
              ? "We have stopped and flagged this for a person rather than guessing. Your funds are accounted for."
              : "Nothing further will happen automatically on this order."}
          </p>
        </div>
      )}

      <Timeline events={events} />

      {/*
        Honest about the transport. A polling fallback that pretends to be live
        is how you end up debugging a "frozen" bar that is working fine.
      */}
      <p className="text-muted text-xs">
        {terminal
          ? "Finished."
          : connected
            ? polling
              ? "Updating every few seconds."
              : "Live."
            : "Reconnecting…"}
      </p>
    </div>
  );
}

function Timeline({ events }: { events: OrderEvent[] }) {
  // Collapse consecutive events that say the same thing — a retry loop
  // produces several and a wall of identical lines reads as thrashing.
  const shown = events.filter((e, i) => i === 0 || e.message !== events[i - 1]!.message);
  if (shown.length < 2) return null;

  return (
    <ol className="border-line space-y-3 border-t pt-6">
      {shown.map((e) => (
        <li key={e.seq} className="flex gap-3 text-sm">
          <span className="text-muted tabular w-14 shrink-0 text-xs">
            {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </span>
          <span className={TONE_TEXT[e.tone]}>{e.message}</span>
        </li>
      ))}
    </ol>
  );
}
