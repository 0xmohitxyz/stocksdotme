"use client";

/**
 * The progress view. The product's whole promise, rendered.
 *
 * Everything behind this — a Base order, a CCTP burn, an attestation, a
 * `receive_message`, a Token-2022 account creation, a swap — is invisible on
 * purpose. The buyer is told which of five things is happening, and whether
 * their money is safe.
 *
 * WHY FIVE STEPS AND NOT A BAR. A bar gives one number and no idea what is
 * being waited for. This shows the whole journey at once, so the step that is
 * running is legible against the ones that are done and the ones still to come
 * — which is what someone staring at a phone for thirty seconds actually wants
 * to know.
 *
 * Three rules it follows, each a way this could mislead:
 *
 *   - STEPS NEVER GO BACKWARDS. Internal states loop (quote → retry → quote)
 *     and a step that slid back would read as failure. Completion is a
 *     high-water mark.
 *   - "CHARGED" IS ALWAYS ANSWERED. It is the only question anyone has when
 *     something stalls, so it is stated rather than implied by the absence of
 *     an error.
 *   - A STALLED STEP STILL SAYS SOMETHING TRUE. "Finishing up" while a
 *     transaction's fate is unknown is accurate. "Failed" would not be, and
 *     "almost there!" would be filler.
 */
import { useEffect, useRef, useState } from "react";
import { useOrderStream, type OrderEvent } from "./useOrderStream";

const STEPS = [
  { n: 1, label: "Order created", idle: "Setting up your order." },
  { n: 2, label: "Pay", idle: "Waiting for your payment." },
  { n: 3, label: "Payment confirmed", idle: "Confirming on Base." },
  { n: 4, label: "Buying your stock", idle: "Bridging and swapping." },
  { n: 5, label: "In your wallet", idle: "Delivering." },
] as const;

const TONE_TEXT: Record<OrderEvent["tone"], string> = {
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
}: {
  orderId: string;
  symbol: string;
  rail: string;
}) {
  const { snapshot, events, connected, polling } = useOrderStream(orderId);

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

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-bright text-xl font-semibold tracking-tight">
          {terminal && tone === "good" ? `${symbol} delivered` : `Buying ${symbol}`}
        </h1>
        <p className={`mt-1.5 text-sm leading-relaxed ${TONE_TEXT[tone]}`} aria-live="polite">
          {snapshot?.message ?? "Setting up your order."}
        </p>
      </div>

      {/* The five steps. */}
      <ol className="space-y-0">
        {STEPS.map((step, i) => {
          const done = terminal && tone === "good" ? true : step.n < reached;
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
              detail={isCurrent ? (snapshot?.message ?? step.idle) : undefined}
              state={state}
              tone={tone}
              last={i === STEPS.length - 1}
            />
          );
        })}
      </ol>

      {/*
        The only question a stalled buyer actually has, answered explicitly in
        both directions rather than left to be inferred.
      */}
      <div
        className={`rounded-2xl border px-4 py-3 text-sm leading-relaxed ${
          charged
            ? "border-accent/40 bg-accent-dim/25 text-body"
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

      {failed && snapshot?.needsHuman && (
        <p className="border-line bg-surface text-muted rounded-2xl border p-4 text-sm leading-relaxed">
          We have stopped and flagged this for a person rather than guessing. Your funds are
          accounted for.
        </p>
      )}

      <Timeline events={events} />

      {/*
        Honest about the transport. A polling fallback that pretends to be live
        is how you end up debugging a frozen bar that is working fine.
      */}
      <p className="text-muted text-xs">
        {terminal ? "Finished." : connected ? (polling ? "Updating every few seconds." : "Live.") : "Reconnecting."}
      </p>
    </div>
  );
}

type StepState = "done" | "running" | "waiting" | "stopped";

function Step({
  label,
  detail,
  state,
  tone,
  last,
}: {
  label: string;
  detail?: string | undefined;
  state: StepState;
  tone: OrderEvent["tone"];
  last: boolean;
}) {
  return (
    <li className="flex gap-3">
      {/* Marker and the line down to the next step. */}
      <div className="flex flex-col items-center">
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[0.7rem] transition ${
            state === "done"
              ? "border-good bg-good text-ink"
              : state === "running"
                ? "border-accent bg-accent text-white"
                : state === "stopped"
                  ? "border-bad bg-bad text-white"
                  : "border-line text-muted"
          }`}
        >
          {state === "done" ? <Check /> : state === "running" ? <Dot /> : ""}
        </span>
        {!last && (
          <span
            className={`w-px flex-1 ${state === "done" ? "bg-good/40" : "bg-line"}`}
            aria-hidden
          />
        )}
      </div>

      <div className={`pb-5 ${last ? "pb-0" : ""}`}>
        <div
          className={`text-sm font-medium ${
            state === "waiting" ? "text-muted" : "text-bright"
          }`}
        >
          {label}
        </div>
        {detail && (
          <p className={`mt-0.5 text-sm leading-snug ${TONE_TEXT[tone]}`}>{detail}</p>
        )}
      </div>
    </li>
  );
}

/**
 * What has happened, as it happens.
 *
 * Only events written FOR the buyer appear here. Internal notes — a hint from
 * the browser, a relay call — fall back to the state's generic sentence on the
 * server, and rendering those repeated "Scan the QR and pay" three times in a
 * row while nothing had changed.
 *
 * New entries fade in; existing ones do not re-animate, so an arriving update
 * draws the eye without the whole list flickering on every poll.
 */
function Timeline({ events }: { events: OrderEvent[] }) {
  const seen = useRef<Set<number>>(new Set());

  if (events.length === 0) return null;

  return (
    <ol className="border-line space-y-2.5 border-t pt-5">
      {events.map((e) => {
        const isNew = !seen.current.has(e.seq);
        seen.current.add(e.seq);
        return (
          <li
            key={e.seq}
            className={`flex gap-3 text-sm ${isNew ? "animate-[fadein_.45s_ease-out]" : ""}`}
          >
            <span className="text-muted tabular w-16 shrink-0 text-xs">
              {new Date(e.at).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
            </span>
            <span className={TONE_TEXT[e.tone]}>{e.message}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Check() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
      <path
        d="M2.5 6.2 4.8 8.5 9.5 3.8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Dot() {
  return <span className="pulse h-2 w-2 rounded-full bg-current" aria-hidden />;
}
