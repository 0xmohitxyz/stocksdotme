/**
 * The order page.
 *
 * Server-renders the order so the page is correct on first paint — someone
 * reopening this link an hour later should see the outcome, not a spinner
 * waiting for a stream to connect. The live updates layer on top.
 *
 * Public by design: the id is thirty-two bytes of randomness, and this link is
 * how someone checks a purchase from another device or shows a friend.
 * Everything rendered comes from `toPublicOrder`, which is an allow-list.
 */
import { notFound } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { db } from "@/lib/db";
import { toPublicOrder } from "@/lib/projection";
import { baseExplorerUrl, connection, explorerUrl } from "@/lib/solana";
import { CURRENCIES, type CurrencyCode } from "@/lib/orders";
import { readMintSafety } from "@/lib/token2022";
import { effectiveMultiplier, uiSharesFromRaw } from "@/lib/money";
import { stockById } from "@/lib/stocks";
import { OrderProgress } from "@/components/OrderProgress";
import { PaymentStep } from "@/components/PaymentStep";
import { optionalEnv } from "@/lib/env";
import { baseAccount } from "@/lib/base";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The address our hot wallet places orders from.
 *
 * Derived from the key rather than configured, so it cannot drift from whoever
 * actually signed. Public information — it is the contract's deployer and
 * appears on every order on Basescan.
 */
function placerFromKey(): string | null {
  try {
    return baseAccount().address;
  } catch {
    return null;
  }
}

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const order = await db.order.findUnique({ where: { id } });
  if (!order) notFound();

  // The multiplier is display-only, and only needed when something arrived.
  let multiplier = 1;
  if (order.deliveredRaw > 0n && stockById(order.stockId)?.tokenProgram === "token-2022") {
    try {
      const safety = await readMintSafety(connection(), new PublicKey(order.mint));
      if (safety.scaledUiAmount) multiplier = effectiveMultiplier(safety.scaledUiAmount);
    } catch {
      // A missing multiplier makes the share count slightly stale, never wrong
      // by an order of magnitude, and must not fail the page.
    }
  }

  const view = toPublicOrder(
    order,
    { base: (h) => baseExplorerUrl(h), solana: (s) => explorerUrl(s) },
    multiplier
  );
  const rail = CURRENCIES[order.currency as CurrencyCode]?.rail ?? "UPI";

  return (
    <div className="space-y-6">
      <OrderProgress
        orderId={id}
        symbol={order.symbol}
        rail={rail}
        usdcAmount={view.usdcAmount}
        destination={order.solanaAddress}
        delivered={
          order.deliveredRaw > 0n
            ? uiSharesFromRaw(order.deliveredRaw, order.decimals, multiplier).toFixed(6)
            : null
        }
        refunded={view.refundedUsdc}
        links={view.links}
      />

      {/* Only while payment is actually owed. */}
      {!view.charged && !view.terminal && (
        <PaymentStep
          orderId={id}
          p2pOrderId={order.p2pOrderId}
          placerAddress={order.placerAddress ?? optionalEnv("PLACER_ADDRESS") ?? placerFromKey()}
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

      {view.needsHuman && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-xl border px-4 py-3 text-sm">
          This order is being looked at by a person. Quote order{" "}
          <span className="font-mono text-xs">{id.slice(0, 12)}</span> if you get in touch.
        </p>
      )}
    </div>
  );
}
