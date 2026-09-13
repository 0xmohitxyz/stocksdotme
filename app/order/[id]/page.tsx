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
import { OrderProgress } from "@/components/OrderProgress";
import { PaymentStep } from "@/components/PaymentStep";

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
