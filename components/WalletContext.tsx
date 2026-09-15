"use client";

/**
 * One wallet identity for the whole app, however it was obtained.
 *
 * WHY THIS EXISTS. Privy's hooks throw when no provider is mounted, and the
 * provider only mounts when `NEXT_PUBLIC_PRIVY_APP_ID` is set. Every screen
 * that needs the buyer's address was calling those hooks directly, which meant
 * a deployment without an app id crashed on the home page — a configuration
 * gap turning into a blank screen.
 *
 * Hooks cannot be called conditionally, so the condition lives in WHICH
 * PROVIDER IS RENDERED. `privyEnabled` is a module constant, so the branch is
 * fixed for the lifetime of the page and hook order never changes. Screens
 * consume `useWallet()` and never import Privy at all.
 *
 * The fallback is not a stub. It keeps a pasted address in `localStorage`,
 * which is exactly how the app worked before sign-in existed — so running
 * without Privy is a supported, slightly worse experience rather than a broken
 * one.
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { privyEnabled } from "./PrivyProvider";
import { usePrivyWallets } from "./usePrivyWallets";

export interface WalletState {
  /** The SDK has finished booting (or there is no SDK to wait for). */
  ready: boolean;
  /** There is a usable delivery address. */
  authenticated: boolean;
  /** Email or phone, when we have one. Null for a pasted address. */
  identity: string | null;
  /** Where stock is delivered. */
  address: string | null;
  /** The buyer's own Base wallet, when they have one. */
  baseAddress: string | null;
  /** True when sign-in is available at all. */
  canSignIn: boolean;
  login: () => void;
  logout: () => void;
  /** Only meaningful in the fallback: adopt a pasted address. */
  setAddress: (address: string | null) => void;
}

const FALLBACK_KEY = "stocksme.wallet";

const WalletContext = createContext<WalletState | null>(null);

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error("useWallet must be used inside <WalletProvider>.");
  }
  return ctx;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  // A module constant, so this branch never flips at runtime and the hooks
  // inside each provider keep a stable order.
  return privyEnabled ? (
    <PrivyBacked>{children}</PrivyBacked>
  ) : (
    <LocalBacked>{children}</LocalBacked>
  );
}

function PrivyBacked({ children }: { children: React.ReactNode }) {
  const p = usePrivyWallets();

  const value: WalletState = {
    ready: p.available,
    authenticated: p.authenticated,
    identity: p.identity,
    address: p.solanaAddress,
    baseAddress: p.baseAddress,
    canSignIn: true,
    login: p.login,
    logout: p.logout,
    setAddress: () => undefined,
  };

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

/**
 * No Privy configured: a remembered address, as the app worked before sign-in.
 */
function LocalBacked({ children }: { children: React.ReactNode }) {
  const [address, setStored] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      setStored(localStorage.getItem(FALLBACK_KEY));
    } catch {
      /* private window; no remembered address is fine */
    }
    setReady(true);
  }, []);

  const setAddress = useCallback((next: string | null) => {
    setStored(next);
    try {
      if (next) localStorage.setItem(FALLBACK_KEY, next);
      else localStorage.removeItem(FALLBACK_KEY);
    } catch {
      /* the address still works for this session */
    }
  }, []);

  const value: WalletState = {
    ready,
    authenticated: !!address,
    identity: null,
    address,
    baseAddress: null,
    canSignIn: false,
    login: () => undefined,
    logout: () => setAddress(null),
    setAddress,
  };

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
