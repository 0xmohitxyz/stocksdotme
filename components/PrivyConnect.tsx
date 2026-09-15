"use client";

/**
 * Sign in with an email or a phone number, and get two wallets.
 *
 * This is the ONLY component that calls Privy's hooks, and it is rendered only
 * when `privyEnabled` — which is what keeps those hooks from throwing on every
 * page for anyone who has not configured Privy. See usePrivyWallets.ts.
 *
 * It reports BOTH addresses upward. The Solana one is where the stock goes.
 * The Base one is the more interesting half: an order placed from the buyer's
 * own Base wallet has their address as `msg.sender`, which makes the contract's
 * per-sender daily limit behave as a per-buyer limit instead of a cap on the
 * whole platform.
 */
import { useEffect } from "react";
import { usePrivyWallets } from "./usePrivyWallets";

export function PrivyConnect({
  onWallets,
}: {
  onWallets: (w: { solana: string | null; base: string | null }) => void;
}) {
  const { available, authenticated, identity, solanaAddress, baseAddress, login, logout } =
    usePrivyWallets();

  // Report upward whenever either address changes. Privy creates the embedded
  // wallets asynchronously after login, so they arrive a beat later than
  // `authenticated` does — reading them once on click would usually see null.
  useEffect(() => {
    onWallets({ solana: solanaAddress, base: baseAddress });
  }, [solanaAddress, baseAddress, onWallets]);

  if (!available) {
    return <div className="text-muted pulse py-3 text-center text-sm">Loading sign-in…</div>;
  }

  if (!authenticated) {
    return (
      <button
        type="button"
        onClick={login}
        className="bg-accent w-full rounded-xl px-4 py-3 text-sm font-medium text-white transition hover:opacity-90"
      >
        Continue with email or phone
      </button>
    );
  }

  return (
    <div className="border-line bg-surface space-y-2 rounded-xl border p-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-bright truncate text-sm">{identity ?? "Signed in"}</span>
        <button
          onClick={logout}
          className="text-muted hover:text-body shrink-0 text-xs underline-offset-2 hover:underline"
        >
          sign out
        </button>
      </div>

      {solanaAddress ? (
        <p className="text-muted font-mono text-xs break-all">
          Solana {solanaAddress.slice(0, 8)}…{solanaAddress.slice(-8)}
        </p>
      ) : (
        <p className="text-muted pulse text-xs">Creating your Solana wallet…</p>
      )}

      {/*
        Shown because it is not cosmetic: when the buyer has a Base wallet the
        order is placed from it, and their own daily allowance applies rather
        than the platform's shared one.
      */}
      {baseAddress && (
        <p className="text-muted font-mono text-xs break-all">
          Base {baseAddress.slice(0, 8)}…{baseAddress.slice(-6)}
        </p>
      )}
    </div>
  );
}
