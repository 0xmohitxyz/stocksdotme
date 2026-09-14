/**
 * The order page. One progress bar, and the payment step when it is due.
 *
 * Server-renders the order so the page is correct on first paint — someone
 * reopening this link an hour later should see the outcome, not a spinner
 * waiting for a stream to connect. The live updates layer on top.
 */
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { toPublicOrder } from "@/lib/projection";
import { baseExplorerUrl, explorerUrl } from "@/lib/solana";
import { CURRENCIES, type CurrencyCode } from "@/lib/orders";
import { optionalEnv } from "@/lib/env";
import { baseAccount } from "@/lib/base";
import { OrderProgress } from "@/components/OrderProgress";
import { PaymentStep } from "@/components/PaymentStep";

/**
 * The address our hot wallet places orders from.
 *
 * Derived from the key rather than configured, so it cannot drift from whoever
 * actually signed. Public information — it is the contract's deployer and
 * appears on every order on Basescan — but it is derived server-side and passed
 * down explicitly rather than exposed through the order API, because the public
 * projection is an allow-list and this is not the buyer's business.
 */
function placerFromKey(): string | null {
  try {
    return baseAccount().address;
  } catch {
    return null;
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const order = await db.order.findUnique({ where: { id } });
  if (!order) notFound();

  const view = toPublicOrder(order, {
    base: (h) => baseExplorerUrl(h),
    solana: (s) => explorerUrl(s),
  });
  const rail = CURRENCIES[order.currency as CurrencyCode]?.rail ?? "UPI";

  return (
    <div className="space-y-10">
      <OrderProgress orderId={id} symbol={order.symbol} rail={rail} />

      {/* Only while payment is actually owed. */}
      {!view.charged && !view.terminal && (
        <PaymentStep
          orderId={id}
          p2pOrderId={order.p2pOrderId}
          // The address the Diamond knows this order by — our placer, not the
          // buyer. See the note in PaymentStep.
          placerAddress={optionalEnv("PLACER_ADDRESS") ?? placerFromKey()}
          diamondAddress={optionalEnv("DIAMOND_ADDRESS") ?? null}
          usdcAddress={optionalEnv("USDC_ADDRESS") ?? null}
          chainId={Number(optionalEnv("CHAIN_ID", "84532"))}
          rpcUrl={optionalEnv("BASE_RPC_URL") ?? null}
          subgraphUrl={optionalEnv("NEXT_PUBLIC_SUBGRAPH_URL") ?? null}
          currency={order.currency}
          fiatSymbol={CURRENCIES[order.currency as CurrencyCode]?.symbol ?? "₹"}
          fiatAmount={order.fiatAmount}
          usdAmount={view.usdcAmount}
          rail={rail}
        />
      )}

      <section className="border-line space-y-3 border-t pt-6 text-sm">
        <Row label="Order" value={`$${view.usdcAmount} of ${order.symbol}`} />
        <Row label="Going to" value={truncate(order.solanaAddress)} mono />
        {view.deliveredShares !== null && (
          <Row
            label="Delivered"
            value={`${view.deliveredShares.toFixed(6)} ${order.symbol}`}
            highlight
          />
        )}
        {view.refundedUsdc && (
          <Row label="Refunded" value={`$${view.refundedUsdc} USDC`} highlight />
        )}
      </section>

      {view.links.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-muted text-xs tracking-wider uppercase">Check it yourself</h2>
          {view.links.map((l) => (
            <a
              key={l.url}
              href={l.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent block text-sm hover:underline"
            >
              {l.label} ↗
            </a>
          ))}
        </section>
      )}

      {view.needsHuman && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-sm">
          This order is being looked at by a person. Quote order{" "}
          <span className="font-mono text-xs">{id.slice(0, 12)}</span> if you get in touch.
        </p>
      )}
    </div>
  );
}

function Row({
  label,
  value,
  mono,
  highlight,
}: {
  label: string;
  value: string;
  mono?: boolean;
  highlight?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted shrink-0">{label}</span>
      <span
        className={`tabular truncate text-right ${mono ? "font-mono text-xs" : ""} ${
          highlight ? "text-good" : "text-bright"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

const truncate = (s: string) => (s.length > 20 ? `${s.slice(0, 8)}…${s.slice(-8)}` : s);
