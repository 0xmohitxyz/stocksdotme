"use client";

/**
 * Where the stock should go.
 *
 * NO WALLET ADAPTER, AND THAT IS THE POINT. The buyer never signs anything on
 * Solana — we pay the fees, we create their token account, we deliver into it.
 * All we need is a 32-byte address to send to. Pulling in a signing adapter for
 * a read would add a pile of dependencies and SSR friction to obtain something
 * a browser extension hands over in one call, and it would imply to the user
 * that they are about to authorise something. They are not.
 *
 * So: one click for Phantom or Solflare if either is installed, and a paste
 * box otherwise. The paste box is not a fallback nobody uses — it is how
 * someone on a desktop sends stock to the wallet on their phone.
 *
 * A PRIVY EMBEDDED WALLET SLOTS IN HERE for people with no wallet at all. It is
 * not wired up because it needs an app id we do not have yet; the interface
 * this component exposes — "give me an address" — does not change when it is.
 */
import { useCallback, useEffect, useState } from "react";
import { PrivyConnect } from "./PrivyConnect";
import { privyEnabled } from "./PrivyProvider";

interface InjectedProvider {
  isPhantom?: boolean;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: { toString(): string } }>;
}

declare global {
  interface Window {
    solana?: InjectedProvider;
    solflare?: InjectedProvider;
  }
}

export function WalletInput({
  value,
  onChange,
  onBaseWallet,
}: {
  value: string;
  onChange: (address: string) => void;
  /**
   * The buyer's Base wallet, when Privy gave them one.
   *
   * Passed up because an order placed from the buyer's own Base address has
   * their address as `msg.sender`, which turns the contract's per-sender daily
   * limit into a genuine per-buyer limit instead of a cap on everyone at once.
   */
  onBaseWallet?: (address: string | null) => void;
}) {
  const [available, setAvailable] = useState<{ phantom: boolean; solflare: boolean }>({
    phantom: false,
    solflare: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);

  useEffect(() => {
    // Extensions inject asynchronously, so a single check on mount misses them
    // about half the time on a cold load.
    const check = () =>
      setAvailable({ phantom: !!window.solana?.isPhantom, solflare: !!window.solflare });
    check();
    const t = setTimeout(check, 600);
    return () => clearTimeout(t);
  }, []);

  async function connect(which: "phantom" | "solflare") {
    setError(null);
    setBusy(true);
    try {
      const provider = which === "phantom" ? window.solana : window.solflare;
      if (!provider) throw new Error("That wallet is not installed.");
      const { publicKey } = await provider.connect();
      onChange(publicKey.toString());
    } catch (e) {
      const message = (e as Error).message ?? "";
      setError(
        /reject|denied|cancel/i.test(message)
          ? "You closed the wallet without connecting."
          : "Could not read your address. Paste it instead."
      );
      setManual(true);
    } finally {
      setBusy(false);
    }
  }

  const hasWallet = available.phantom || available.solflare;
  const looksValid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.trim());

  return (
    <div className="space-y-3">
      <label className="text-muted block text-sm">Where should the stock go?</label>

      {/*
        Offered FIRST, and only when configured. The buyer this product is for
        does not have a wallet — telling them to install one is the barrier we
        exist to remove, so "continue with email" goes above "connect Phantom"
        rather than below it as an afterthought.
      */}
      {privyEnabled && !value && (
        <>
          <PrivyConnect
            onWallets={useCallback(
              (w: { solana: string | null; base: string | null }) => {
                if (w.solana) onChange(w.solana);
                onBaseWallet?.(w.base);
              },
              [onChange, onBaseWallet]
            )}
          />
          <div className="text-muted flex items-center gap-3 text-xs">
            <span className="bg-line h-px flex-1" />
            or use your own wallet
            <span className="bg-line h-px flex-1" />
          </div>
        </>
      )}

      {hasWallet && !manual && !value && (
        <div className="flex flex-wrap gap-2">
          {available.phantom && (
            <button
              type="button"
              disabled={busy}
              onClick={() => connect("phantom")}
              className="border-line bg-raised text-bright hover:border-accent flex-1 rounded-xl border px-4 py-3 text-sm font-medium transition disabled:opacity-50"
            >
              {busy ? "Connecting…" : "Connect Phantom"}
            </button>
          )}
          {available.solflare && (
            <button
              type="button"
              disabled={busy}
              onClick={() => connect("solflare")}
              className="border-line bg-raised text-bright hover:border-accent flex-1 rounded-xl border px-4 py-3 text-sm font-medium transition disabled:opacity-50"
            >
              {busy ? "Connecting…" : "Connect Solflare"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setManual(true)}
            className="text-muted hover:text-body w-full py-1 text-xs underline-offset-2 hover:underline"
          >
            or paste an address
          </button>
        </div>
      )}

      {(manual || !hasWallet || value) && (
        <div>
          <input
            value={value}
            onChange={(e) => onChange(e.target.value.trim())}
            placeholder="Your Solana wallet address"
            spellCheck={false}
            autoComplete="off"
            className={`border-line bg-surface text-bright placeholder:text-muted focus:border-accent w-full rounded-xl border px-4 py-3 font-mono text-sm outline-none transition ${
              value && !looksValid ? "border-bad" : ""
            }`}
          />
          {value && !looksValid && (
            <p className="text-bad mt-2 text-xs">That is not a Solana address.</p>
          )}
          {/*
            An associated token account pasted into a wallet field is a
            plausible mistake with an unrecoverable outcome, so the server
            rejects it explicitly. Saying so up front is cheaper than the
            error.
          */}
          {looksValid && (
            <p className="text-muted mt-2 text-xs">
              This must be your wallet address, not a token account. We create the token account
              for you and pay the rent.
            </p>
          )}
        </div>
      )}

      {error && <p className="text-warn text-xs">{error}</p>}

      {!hasWallet && !manual && (
        <p className="text-muted text-xs">
          No Solana wallet detected in this browser. Paste an address above — Phantom, Solflare,
          Backpack and exchange-withdrawal addresses all work.
        </p>
      )}
    </div>
  );
}
