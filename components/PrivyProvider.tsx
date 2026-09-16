"use client";

/**
 * Privy: one login, two wallets.
 *
 * WHAT THIS IS FOR. A buyer in Delhi with no crypto at all needs a Solana
 * address to receive the stock, and nothing about "install Phantom, write down
 * twelve words" belongs in the middle of a purchase. Privy creates an embedded
 * Solana wallet from an email or a phone number, which is the difference
 * between a product for people who already hold crypto and one for people who
 * do not.
 *
 * THE SECOND WALLET MATTERS MORE THAN IT LOOKS. Privy also gives the same
 * identity an embedded EVM wallet on Base, and that quietly fixes a real
 * problem. `userBuyStock` counts orders per `msg.sender`:
 *
 *     userDailyCount[msg.sender][block.timestamp / 1 days]
 *
 * Today we place every order from our own hot wallet, so the contract's "ten
 * per user per day" is ten for EVERYONE COMBINED — we hit it twice in one
 * afternoon of testing. If the buyer's own Base wallet places the order, that
 * counter becomes per-buyer exactly as the contract intended, and the cap stops
 * being a platform limit. See lib/base.ts for the workaround it replaces.
 *
 * DEGRADES TO NOTHING. Without `NEXT_PUBLIC_PRIVY_APP_ID` this renders its
 * children untouched and every existing path — paste an address, connect
 * Phantom, place from our hot wallet — behaves exactly as before. That is
 * deliberate: an unconfigured optional dependency must not be able to take the
 * app down three days before a deadline.
 */
import { PrivyProvider as Privy } from "@privy-io/react-auth";
import { useTheme } from "./ThemeContext";

export const PRIVY_APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
export const privyEnabled = PRIVY_APP_ID.length > 0;

export function PrivyProvider({ children }: { children: React.ReactNode }) {
  // Safe above the early return: ThemeProvider sits outside this in the layout,
  // so the hook always has a provider whether or not Privy is configured.
  const { resolved } = useTheme();

  if (!privyEnabled) return <>{children}</>;

  return (
    <Privy
      appId={PRIVY_APP_ID}
      config={{
        // Email and SMS first. A wallet-connect button at the top of a page
        // aimed at people without wallets is a door marked "go away".
        loginMethods: ["email", "sms", "google", "wallet"],

        embeddedWallets: {
          // Both chains, created on login — the config is per-chain, not a
          // single top-level flag. The Solana wallet receives the stock; the
          // Base one can place the order, which is what makes the contract's
          // per-sender daily limit behave as intended.
          ethereum: { createOnLogin: "all-users" },
          solana: { createOnLogin: "all-users" },
          // The buyer never sees a signing prompt for a purchase they already
          // confirmed in our own UI. Every transaction is still simulated and
          // asserted server-side before it is signed.
          showWalletUIs: false,
        },

        appearance: {
          // Follows the app rather than being pinned. Privy renders its login
          // in a modal over our page, and a light modal over a dark app at the
          // moment someone is handing over an email reads as a different site.
          theme: resolved,
          accentColor: resolved === "light" ? "#5b3fd6" : "#7c5cff",
          walletChainType: "ethereum-and-solana",
        },
      }}
    >
      {children}
    </Privy>
  );
}
