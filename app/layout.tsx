import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PrivyProvider } from "@/components/PrivyProvider";

export const metadata: Metadata = {
  title: "stocks.me — US stocks, paid for in rupees",
  description:
    "Buy tokenized US equities on Solana with UPI or PIX. The stock lands in your own wallet.",
};

export const viewport: Viewport = {
  themeColor: "#07080b",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        <PrivyProvider>
        <div className="mx-auto flex min-h-dvh max-w-2xl flex-col px-5 py-6 sm:px-6">
          <header className="mb-8 flex items-baseline justify-between gap-4">
            <a href="/" className="text-bright text-lg font-semibold tracking-tight">
              stocks<span className="text-accent">.me</span>
            </a>
            <nav className="flex items-baseline gap-4">
              <a href="/portfolio" className="text-muted hover:text-bright text-sm transition">
                Portfolio
              </a>
              <span className="text-muted text-xs">
                {process.env.ENVIRONMENT === "mainnet" ? "mainnet" : "testnet"}
              </span>
            </nav>
          </header>

          <main className="flex-1">{children}</main>

          {/*
            The disclosures are in the flow rather than in a footer nobody
            reads, but the standing ones live here so every page carries them.
            These tokens are not shares and pretending otherwise is the single
            most misleading thing this product could do.
          */}
          <footer className="text-muted mt-16 space-y-2 border-t border-[var(--color-line)] pt-6 text-xs leading-relaxed">
            <p>
              xStocks are issuer-backed tokens that track a share price. They are{" "}
              <strong className="text-body">not share ownership</strong>: no voting rights and no
              direct dividend entitlement. The mints carry a permanent delegate and a freeze
              authority, so the issuer can freeze an account or claw tokens back.
            </p>
            <p>
              Geo-restricted and not available to US persons. Issuer redemption is limited to
              KYC&rsquo;d qualified investors. On-chain trading runs 24/7 but issuance and
              redemption are 24/5, so off-hours prices are derived and spreads are wider.
            </p>
            <p>
              A demo built for a hackathon. Orders are capped at $50 and this is not a compliant
              production service.
            </p>
          </footer>
        </div>
        </PrivyProvider>
      </body>
    </html>
  );
}
