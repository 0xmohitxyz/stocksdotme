"use client";

/**
 * The payment step, and the one slot in the product that is not finished.
 *
 * `@p2pdotme/widgets` `<Checkout>` mounts here and renders the merchant's QR.
 * It is not wired up yet for a reason that is not ours to fix: the P2P Diamond
 * refuses any integrator it has not whitelisted, so `userBuyStock` reverts and
 * no order can reach a payment channel at all. Mounting a widget against an
 * order that does not exist on the network would show a spinner and then a
 * cryptic error, which is worse than saying what is actually going on.
 *
 * So this component is honest about the gap and stays useful either side of it:
 * the hint button below is the real mechanism, it works today, and it is what
 * the widget's `onComplete` will call once the widget is here. Nothing
 * downstream changes when that happens.
 *
 * The hint cannot move the order by itself. It asks the settlement watcher to
 * look at Base sooner — the chain still decides. See the route's own comment.
 */
import { useState } from "react";

export function PaymentStep({
  orderId,
  fiatSymbol,
  fiatAmount,
  usdAmount,
  rail,
}: {
  orderId: string;
  fiatSymbol: string;
  fiatAmount: string;
  usdAmount: string;
  rail: string;
}) {
  const [hinted, setHinted] = useState(false);

  async function hint() {
    setHinted(true);
    // Fire and forget. A failed hint costs nine seconds of latency, not the
    // order, so there is nothing useful to tell the user about it.
    await fetch(`/api/orders/${orderId}/hints`, { method: "POST" }).catch(() => undefined);
  }

  return (
    <section className="border-line bg-surface space-y-4 rounded-2xl border p-5">
      <div className="flex items-baseline justify-between">
        <h2 className="text-bright font-medium">Pay with {rail}</h2>
        <span className="text-bright tabular text-lg">
          {fiatSymbol}
          {Number(fiatAmount).toLocaleString("en-IN")}
        </span>
      </div>
      <p className="text-muted text-xs">
        approximately, for ${usdAmount} — the network&rsquo;s peers set the final rate
      </p>

      {/*
        The widget's mount point. Left visible rather than hidden so the state
        of this integration is obvious to anyone reading the screen.
      */}
      <div
        id="p2p-checkout-slot"
        className="border-line flex min-h-40 items-center justify-center rounded-xl border border-dashed p-6 text-center"
      >
        <div className="space-y-2">
          <p className="text-muted text-sm">
            The merchant QR appears here once this integrator is whitelisted on the P2P network.
          </p>
          <p className="text-muted text-xs">
            Everything after the payment — the bridge, the swap, the delivery — is built and runs
            today. Use <span className="font-mono">npm run dev:order</span> to drive a real order
            through it.
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={hint}
        disabled={hinted}
        className="border-line bg-raised text-body hover:border-accent w-full rounded-xl border px-4 py-3 text-sm transition disabled:opacity-50"
      >
        {hinted ? "Checking with the network…" : "I have paid"}
      </button>
      <p className="text-muted text-xs leading-relaxed">
        This only asks us to check sooner. We confirm your payment by reading it on Base, never by
        taking the browser&rsquo;s word for it — which is also why nobody can trigger a delivery by
        clicking this.
      </p>
    </section>
  );
}
