export const runtime = "nodejs";
export const metadata = { title: "How it works" };

/**
 * What happens to your money, in order.
 *
 * Written as the answer to the question people actually have — where did my
 * rupees go — rather than as a feature list. The disclosures live here too,
 * in full, instead of being repeated in small type under every screen.
 */
export default function SupportPage() {
  return (
    <div className="space-y-8">
      <h1 className="text-bright text-2xl font-semibold tracking-tight">How it works</h1>

      <ol className="space-y-4">
        {[
          {
            t: "You pay a local merchant",
            d: "Over UPI or PIX, in rupees or reais. The money goes to a person on the P2P network, never to us.",
          },
          {
            t: "That settles as dollars",
            d: "The network releases USDC on Base once the merchant confirms your payment. We read that from the blockchain ourselves rather than taking anyone's word for it.",
          },
          {
            t: "The dollars move to Solana",
            d: "Through Circle Cross-Chain Transfer Protocol. It takes about thirteen seconds and costs around a hundredth of a percent.",
          },
          {
            t: "We buy the stock and send it",
            d: "In a single transaction, so there is no moment where we are holding your stock. It lands in the wallet created when you signed in.",
          },
        ].map((s, i) => (
          <li key={s.t} className="border-line bg-surface rounded-2xl border p-4">
            <div className="text-bright text-sm font-medium">
              <span className="text-accent mr-2">{i + 1}</span>
              {s.t}
            </div>
            <p className="text-muted mt-1 text-sm leading-relaxed">{s.d}</p>
          </li>
        ))}
      </ol>

      <section className="space-y-2">
        <h2 className="text-bright text-sm font-medium">If something goes wrong</h2>
        <p className="text-muted text-sm leading-relaxed">
          If we cannot buy the stock after your payment has gone through, we send the dollars to
          your wallet as USDC automatically. You do not need to ask, and it happens within
          minutes. An order can end in stock or in USDC, never in nothing.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-bright text-sm font-medium">What you are buying</h2>
        <p className="text-muted text-sm leading-relaxed">
          These are issuer-backed tokens that track a share price. They are not share ownership:
          no voting rights, and no direct dividend entitlement. The tokens carry a permanent
          delegate and a freeze authority, so the issuer can freeze an account or take tokens
          back.
        </p>
        <p className="text-muted text-sm leading-relaxed">
          They are geo-restricted and not available to US persons. Redemption with the issuer is
          limited to qualified investors who have passed identity checks. Trading on-chain runs
          all day and night, but the issuer only creates and redeems on weekdays, so prices
          outside market hours are derived and spreads are wider.
        </p>
        <p className="text-muted text-sm leading-relaxed">
          This is a demo built for a hackathon, capped at fifty dollars an order. It is not a
          compliant production service.
        </p>
      </section>
    </div>
  );
}
