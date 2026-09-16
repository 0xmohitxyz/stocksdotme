import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ThemeProvider, THEME_BOOTSTRAP } from "@/components/ThemeContext";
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
  width: "device-width",
  initialScale: 1,
  // Both, so the browser chrome matches whichever theme is in force.
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#07080b" },
    { media: "(prefers-color-scheme: light)", color: "#f6f7fa" },
  ],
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
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
          Sets the theme before the first paint. Deferring this means the
          browser paints the default first, and a white flash on a phone in a
          dark room is the most noticeable bug a theme system can have.
          `suppressHydrationWarning` above is because this script legitimately
          changes an attribute the server could not have known.
        */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="min-h-dvh antialiased">
        <ThemeProvider>
          <PrivyProvider>
            <WalletProvider>
              <AuthGate>{children}</AuthGate>
              <BottomNav />
            </WalletProvider>
          </PrivyProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
