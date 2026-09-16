/**
 * What happens to your money, in order.
 *
 * Written as the answer to the question people actually have — where did my
 * rupees go — rather than as a feature list. The four steps are genuinely a
 * sequence, which is the only reason they are numbered; numbering content that
 * is merely a list is decoration pretending to be structure.
 *
 * The disclosures live here in full rather than in small type under every
 * screen. They are not fine print: "these are not shares" is the single most
 * important thing to understand before buying one, and burying it in a footer
 * would be a way of technically having said it.
 */
export const runtime = "nodejs";
export const metadata = { title: "How it works" };

const STEPS = [
  {
    title: "You pay a local merchant",
    body:
      "Over UPI or PIX, in rupees or reais. The money goes to a person on the P2P network, " +
      "never to us.",
    icon: <Shop />,
  },
  {
    title: "That settles as dollars",
    body:
      "The network releases USDC on Base once the merchant confirms your payment. We read that " +
      "from the blockchain ourselves rather than taking anyone's word for it.",
    icon: <Dollar />,
  },
  {
    title: "The dollars move to Solana",
    body:
      "Through Circle's Cross-Chain Transfer Protocol. It takes about thirteen seconds and costs " +
      "around a hundredth of a percent.",
    icon: <Bridge />,
  },
  {
    title: "We buy the stock and send it",
    body:
      "In a single transaction, so there is no moment where we are holding your stock. It lands " +
      "in the wallet created when you signed in.",
    icon: <Chart />,
  },
];

const DISCLOSURES = [
  {
    title: "You are not a shareholder",
    body:
      "These are issuer-backed tokens that track a share price. Not share ownership: no voting " +
      "rights, and no direct dividend entitlement. The issuer can freeze an account or take " +
      "tokens back.",
    icon: <People />,
  },
  {
    title: "Geo-restricted",
    body:
      "Not available to US persons. Redemption with the issuer is limited to qualified investors " +
      "who have passed identity checks.",
    icon: <Globe />,
  },
  {
    title: "Built for a hackathon",
    body:
      "A demo, capped at fifty dollars an order. It is not a compliant production service, and " +
      "the cap is fixed in the contract rather than by us.",
    icon: <Clock />,
  },
];

export default function SupportPage() {
  return (
    <div className="space-y-6 py-2 lg:py-4">
      <div>
        <h1 className="text-bright text-2xl font-semibold tracking-tight lg:text-3xl">
          How it works
        </h1>
        <p className="text-muted mt-1 text-sm">
          A faster, safer way to buy real-world stocks from anywhere.
        </p>
      </div>

      {/* The sequence. Arrows on desktop, where they fit between columns. */}
      <ol className="grid gap-3 lg:grid-cols-4 lg:gap-0">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex items-stretch gap-0">
            <div className="border-line bg-surface flex-1 rounded-2xl border p-5">
              <div className="flex items-center gap-3">
                <span className="bg-accent text-ink flex h-7 w-7 items-center justify-center rounded-lg text-sm font-semibold">
                  {i + 1}
                </span>
                <span className="bg-accent-dim text-accent flex h-10 w-10 items-center justify-center rounded-xl">
                  {s.icon}
                </span>
              </div>
              <h2 className="text-bright mt-4 text-sm leading-snug font-medium">{s.title}</h2>
              <p className="text-muted mt-1.5 text-xs leading-relaxed">{s.body}</p>
            </div>

            {i < STEPS.length - 1 && (
              <span
                className="text-muted hidden w-8 shrink-0 items-center justify-center lg:flex"
                aria-hidden
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M3 8h9M9 4.5 12.5 8 9 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            )}
          </li>
        ))}
      </ol>

      {/*
        The answer to the question every buyer asks, given its own card because
        it is the one that decides whether this is trustworthy.
      */}
      <section className="border-accent/40 bg-accent-dim/30 flex gap-4 rounded-2xl border p-5">
        <span className="bg-accent/20 text-accent flex h-10 w-10 shrink-0 items-center justify-center rounded-full">
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
            <path d="M9 1.5 15 4v5c0 4-2.6 6.6-6 7.5C5.6 15.6 3 13 3 9V4l6-2.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="m6.4 8.8 1.9 1.9 3.4-3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <div>
          <h2 className="text-bright font-medium">If something goes wrong</h2>
          <p className="text-body mt-1.5 text-sm leading-relaxed">
            If we cannot buy the stock after your payment has gone through, we send the dollars to
            your wallet as USDC automatically. You do not need to ask, and it happens within
            minutes. An order can end in stock or in USDC, never in neither.
          </p>
        </div>
      </section>

      <section className="grid gap-3 lg:grid-cols-3">
        {DISCLOSURES.map((d) => (
          <div key={d.title} className="border-line bg-surface rounded-2xl border p-5">
            <div className="flex items-center gap-3">
              <span className="text-muted">{d.icon}</span>
              <h2 className="text-bright text-sm font-medium">{d.title}</h2>
            </div>
            <p className="text-muted mt-2 text-xs leading-relaxed">{d.body}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

function Shop() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M3 8h14v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M3.6 3h12.8l1.1 5H2.5L3.6 3Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M8 17v-4h4v4" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function Dollar() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M12.4 7.4A2.6 2.6 0 0 0 10 6c-1.4 0-2.5.8-2.5 1.9 0 2.6 5 1.4 5 4 0 1.2-1.1 2.1-2.5 2.1a2.6 2.6 0 0 1-2.4-1.4M10 4.6v10.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function Bridge() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M4 6.5h9.5a2 2 0 0 1 0 4H6.5a2 2 0 0 0 0 4H16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13.5 4 16 6.5 13.5 9M6.5 11 4 13.5 6.5 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Chart() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M3 17h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="4.5" y="9" width="3" height="5" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <rect x="9.5" y="5" width="3" height="9" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <rect x="14.5" y="11" width="3" height="3" rx="1" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function People() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <circle cx="6.8" cy="6.4" r="2.6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2.5 14.5c0-2.2 1.9-3.6 4.3-3.6s4.3 1.4 4.3 3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M12.2 4.2a2.4 2.4 0 0 1 0 4.5M13.2 11.3c1.4.4 2.3 1.5 2.3 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function Globe() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <circle cx="9" cy="9" r="7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2 9h14M9 2c2 2.4 2 11.6 0 14M9 2C7 4.4 7 13.6 9 16" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function Clock() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
      <circle cx="9" cy="9" r="7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M9 5v4.3l2.6 1.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
