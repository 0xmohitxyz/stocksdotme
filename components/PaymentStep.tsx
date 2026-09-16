"use client";

/**
 * The payment step: P2P.me's own `<Checkout>` widget, in TRACKING-ONLY mode.
 *
 * Tracking-only means we pass `orderId` and no `placeOrder`. The order already
 * exists on Base — our hot wallet put it there when the buyer pressed Continue,
 * because a buyer with no EVM wallet and no Base gas cannot place it themselves,
 * and removing that requirement is the entire product. So the widget's job here
 * is the half we should not reimplement: talking to the assigned merchant,
 * decrypting their UPI or PIX details, rendering the QR, and following the
 * accept → pay → complete handshake.
 *
 * Two things make this work, and both are easy to get subtly wrong.
 *
 * THE SIGNER IS OUR PLACER, NOT THE BUYER. The Diamond knows this order by the
 * address that placed it, which is our hot wallet. Passing the buyer's Solana
 * address, or an empty signer, gives a widget that mounts cleanly and then
 * finds no order. `sendTransaction` throws deliberately: in tracking-only mode
 * nothing should ever call it, and a silent no-op would hide the bug if
 * something did.
 *
 * THE RELAY KEY MUST ALREADY BE IN LOCALSTORAGE. The merchant encrypts their
 * payment details to the `pubKey` sent at placement. The widget reads the
 * matching private key from `createLocalStorageRelayStore()` — the same store
 * components/relay.ts writes to on the buy page, before the order is placed.
 * Get that ordering wrong and you get a widget that tracks the order perfectly
 * and shows no QR, with nothing in the console to say why.
 *
 * `onComplete` is a HINT, never proof. It posts to /api/orders/:id/hints, which
 * only reschedules the settlement watcher — the backend still reads Base itself
 * before a single thing moves. See that route's comment.
 */
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { ensureRelayIdentity } from "./relay";
import { useTheme } from "./ThemeContext";
import { checkoutTheme } from "./checkoutTheme";

// The widget touches `window` and `localStorage` at module scope, so it cannot
// be server-rendered.
const Checkout = dynamic(() => import("@p2pdotme/widgets/checkout").then((m) => m.Checkout), {
  ssr: false,
  loading: () => <p className="text-muted pulse py-8 text-center text-sm">Loading payment…</p>,
});

export function PaymentStep({
  orderId,
  p2pOrderId,
  placerAddress,
  diamondAddress,
  usdcAddress,
  chainId,
  rpcUrl,
  subgraphUrl,
  currency,
  fiatSymbol,
  fiatAmount,
  usdAmount,
  rail,
}: {
  orderId: string;
  p2pOrderId: string | null;
  placerAddress: string | null;
  diamondAddress: string | null;
  usdcAddress: string | null;
  chainId: number;
  rpcUrl: string | null;
  subgraphUrl: string | null;
  currency: string;
  fiatSymbol: string;
  fiatAmount: string;
  usdAmount: string;
  rail: string;
}) {
  const { resolved } = useTheme();
  const [relayReady, setRelayReady] = useState<boolean | null>(null);
  const [widgetError, setWidgetError] = useState<string | null>(null);

  // Make sure an identity exists before the widget reads the store. On the
  // normal path it already does — the buy page created it to send the pubKey —
  // but someone reopening this link in a different browser has no key, and
  // saying so beats rendering an empty QR box.
  useEffect(() => {
    ensureRelayIdentity()
      .then(() => setRelayReady(true))
      .catch(() => setRelayReady(false));
  }, []);

  /**
   * Ask the settlement watcher to look at Base now rather than on its next
   * pass. Fire-and-forget: a failed hint costs about nine seconds of latency,
   * never the order, so there is nothing useful to tell the buyer about it.
   */
  async function hint() {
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

      {!p2pOrderId || !placerAddress ? (
        <Notice tone="warn">
          This order has no P2P order id yet, so there is nothing to pay against. That usually
          means the Base placement is still confirming — give it a few seconds and reload.
        </Notice>
      ) : relayReady === false ? (
        <Notice tone="bad">
          This browser cannot store the key needed to read the merchant&rsquo;s payment details —
          most likely a private window or blocked site storage. Open this link in a normal window,
          or cancel and start again.
        </Notice>
      ) : relayReady === null ? (
        <p className="text-muted pulse py-8 text-center text-sm">Preparing secure payment…</p>
      ) : (
        <Checkout
          orderId={p2pOrderId}
          mode="inline"
          theme={checkoutTheme(resolved)}
          currency={currency}
          chainId={chainId}
          {...(diamondAddress ? { diamondAddress: diamondAddress as `0x${string}` } : {})}
          {...(usdcAddress ? { usdcAddress: usdcAddress as `0x${string}` } : {})}
          {...(rpcUrl ? { rpcUrl } : {})}
          {...(subgraphUrl ? { subgraphUrl } : {})}
          signer={{
            address: placerAddress as `0x${string}`,
            // Marking an order PAID is an on-chain call, and the Diamond only
            // accepts it from the address that placed the order — ours. So the
            // widget's confirm button routes through our relay, which forwards
            // it from the hot wallet after checking it is one of three allowed
            // calls against THIS order. See the route's comment for why that is
            // narrow enough to be safe.
            sendTransaction: async (tx) => {
              const res = await fetch(`/api/orders/${orderId}/relay`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ to: tx.to, data: tx.data }),
              });
              const body = (await res.json()) as { hash?: string; error?: string };
              if (!res.ok || !body.hash) {
                throw new Error(body.error ?? "We could not confirm that with the network.");
              }
              void hint();
              return { hash: body.hash as `0x${string}` };
            },
          }}
          onOrderPlaced={() => void hint()}
          onComplete={() => void hint()}
          onError={(e) => {
            console.error("[checkout]", e);
            setWidgetError(
              (e as { userMessage?: string }).userMessage ??
                e.message ??
                "Something went wrong with the payment step."
            );
          }}
        />
      )}

      {widgetError && <Notice tone="bad">{widgetError}</Notice>}

      {/*
        There is deliberately no second confirm button here. An earlier version
        had one — "I have paid" — sitting next to the widget's own, which is a
        genuinely bad idea: two buttons that look equivalent but are not (one
        submits an on-chain confirmation, the other only nudges our watcher),
        and the buyer cannot tell which one to press. It also had no way back
        out of its pending state, so pressing it left "Checking with the
        network…" on screen forever.

        The widget owns confirmation now. We hook its callbacks for the latency
        win instead, which is all the button was ever worth.
      */}
      <p className="text-muted text-xs leading-relaxed">
        Confirm the payment above once you have sent it. We verify it by reading the transaction
        on Base — never by taking the browser&rsquo;s word for it, which is why nobody can trigger
        a delivery just by clicking.
      </p>
    </section>
  );
}

function Notice({ tone, children }: { tone: "warn" | "bad"; children: React.ReactNode }) {
  const cls =
    tone === "bad"
      ? "border-bad/40 bg-bad/10 text-bad"
      : "border-warn/40 bg-warn/10 text-warn";
  return <p className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${cls}`}>{children}</p>;
}
