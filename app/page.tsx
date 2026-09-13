/**
 * The stock picker, and the pitch.
 *
 * Server-rendered with live prices, because the first screen deciding whether
 * someone trusts this is not the place for four loading skeletons. A price
 * lookup failure degrades to "—" rather than an error page: the catalogue is
 * still useful without it.
 */
import { listStocksWithPrices, CURRENCIES } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function Home() {
  const stocks = await listStocksWithPrices().catch(() => []);

  return (
    <div className="space-y-10">
      <section className="space-y-3">
        <h1 className="text-bright text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
          US stocks, paid for in rupees.
        </h1>
        <p className="text-body max-w-lg text-base leading-relaxed">
          Pick a stock, pay with {CURRENCIES.INR.rail} or {CURRENCIES.BRL.rail}, and the token
          lands in your own Solana wallet. No exchange account, no dollars first, and you sign
          nothing.
        </p>
      </section>

      <section>
        <h2 className="text-muted mb-3 text-xs tracking-wider uppercase">Choose a stock</h2>
        <ul className="space-y-2">
          {stocks.map((s) => (
            <li key={s.id}>
              <a
                href={s.halted ? "#" : `/buy/${s.symbol.toLowerCase()}`}
                aria-disabled={!!s.halted}
                className={`border-line bg-surface group flex items-center justify-between rounded-2xl border p-4 transition ${
                  s.halted ? "cursor-not-allowed opacity-50" : "hover:border-accent"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-bright font-medium">
                    {s.name}
                    <span className="text-muted ml-2 text-sm font-normal">{s.symbol}</span>
                  </div>
                  <div className="text-muted mt-0.5 truncate text-xs">
                    {s.halted
                      ? `Paused: ${s.halted}`
                      : `Up to $${s.maxOrderUsd} per order · $${(s.liquidityUsd / 1e6).toFixed(1)}M on-chain liquidity`}
                  </div>
                </div>
                <div className="pl-4 text-right">
                  <div className="text-bright tabular font-medium">
                    {s.priceUsd ? `$${s.priceUsd.toFixed(2)}` : "—"}
                  </div>
                  {/*
                    The gap between the pool price and the issuer's reference
                    price is the off-hours risk, and it belongs on the screen
                    where someone is choosing, not buried in a confirmation.
                  */}
                  {s.gapBps !== null && Math.abs(s.gapBps) > 50 && (
                    <div className="text-warn tabular text-xs">
                      {s.gapBps > 0 ? "+" : ""}
                      {(s.gapBps / 100).toFixed(2)}% on-chain
                    </div>
                  )}
                </div>
              </a>
            </li>
          ))}
        </ul>

        {stocks.length === 0 && (
          <p className="text-muted border-line bg-surface rounded-2xl border p-4 text-sm">
            We cannot reach the price feed right now, so we are not showing a catalogue we
            cannot price. Try again shortly.
          </p>
        )}
      </section>

      <section className="border-line bg-surface space-y-3 rounded-2xl border p-5">
        <h2 className="text-bright text-sm font-medium">What actually happens</h2>
        <ol className="text-muted space-y-2 text-sm leading-relaxed">
          <li>
            <span className="text-body">1.</span> You pay a local merchant over UPI or PIX. The
            rupees never touch us.
          </li>
          <li>
            <span className="text-body">2.</span> That settles as dollars on Base, which we bridge
            to Solana through Circle&rsquo;s CCTP — about thirteen seconds.
          </li>
          <li>
            <span className="text-body">3.</span> We buy the stock and deliver it to your wallet in
            a single transaction, so there is no moment where we are holding it.
          </li>
          <li>
            <span className="text-body">4.</span> If the purchase cannot complete, you get the
            dollars back as USDC automatically.
          </li>
        </ol>
      </section>
    </div>
  );
}
