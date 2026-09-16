import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PrivyProvider } from "@/components/PrivyProvider";
import { WalletProvider } from "@/components/WalletContext";
import { AuthGate } from "@/components/AuthGate";
import { BottomNav } from "@/components/BottomNav";

export const metadata: Metadata = {
  title: "stocks.me",
  description:
    "Buy tokenized US stocks on Solana with UPI or PIX. The stock lands in your own wallet.",
};

export const viewport: Viewport = {
  themeColor: "#07080b",
  width: "device-width",
  initialScale: 1,
};

/**
 * The shell is chosen by `AuthGate`, not fixed here.
 *
 * Signed out gets a full-width landing page; signed in gets a phone-width
 * column. Both need the same providers, so the layout supplies those and stays
 * out of the layout decision.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        <PrivyProvider>
          <WalletProvider>
            <AuthGate>{children}</AuthGate>
            <BottomNav />
          </WalletProvider>
        </PrivyProvider>
      </body>
    </html>
  );
}
