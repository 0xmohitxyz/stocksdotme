import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PrivyProvider } from "@/components/PrivyProvider";
import { WalletProvider } from "@/components/WalletContext";
import { AuthGate } from "@/components/AuthGate";
import { BottomNav } from "@/components/BottomNav";
import { AccountMenu } from "@/components/AccountMenu";

export const metadata: Metadata = {
  title: "stocks.me",
  description:
    "Buy tokenized US stocks on Solana with UPI or PIX. The stock lands in your own wallet.",
};

export const viewport: Viewport = {
  themeColor: "#07080b",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

/**
 * The shell: a phone-width column, centred at any screen size.
 *
 * Constrained to 460px on purpose rather than filling a desktop window. Every
 * screen here is a single vertical task — a balance, a list, a purchase — and
 * stretching those across 1400px would mean inventing a second, worse layout
 * for a viewport almost nobody buys from.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        <PrivyProvider>
        <WalletProvider>
          <div className="mx-auto flex min-h-dvh max-w-[460px] flex-col px-5">
            <header className="flex items-center justify-between py-5">
              <a href="/" className="text-bright text-lg font-semibold tracking-tight">
                stocks<span className="text-accent">.me</span>
              </a>
              <AccountMenu />
            </header>

            {/* Bottom padding clears the fixed nav bar. */}
            <main className="flex-1 pb-28">
              <AuthGate>{children}</AuthGate>
            </main>
          </div>

          <BottomNav />
        </WalletProvider>
        </PrivyProvider>
      </body>
    </html>
  );
}
