"use client";

/**
 * The two addresses Privy gives one identity.
 *
 * ⚠ ONLY CALL THIS FROM A COMPONENT THAT IS ITSELF CONDITIONALLY RENDERED on
 * `privyEnabled` — `components/PrivyConnect.tsx` is the one place that does.
 *
 * Privy's hooks throw when no provider is mounted, and the provider is only
 * mounted when `NEXT_PUBLIC_PRIVY_APP_ID` is set. An early `if (!enabled)
 * return` inside this function would NOT help: the hooks above it have already
 * run by then. Hooks cannot be called conditionally, so the condition lives one
 * level up, in whether the calling component is rendered at all.
 *
 * WHY `linkedAccounts` AND NOT A WALLETS HOOK. Privy v3 exposes EVM wallets via
 * `useWallets()` and Solana ones through a separate subpath whose surface has
 * moved between versions — the first attempt here imported a `useSolanaWallets`
 * that does not exist at the root. `user.linkedAccounts` carries both, is the
 * same shape the dashboard shows, and does not shift with the SDK's hook
 * layout. It is read defensively: an unexpected entry is skipped, not crashed
 * on.
 */
import { usePrivy } from "@privy-io/react-auth";

export interface PrivyWallets {
  /** Privy is configured AND the SDK has finished booting. */
  available: boolean;
  authenticated: boolean;
  /** Email or phone, for showing who is signed in. */
  identity: string | null;
  /** Embedded Solana wallet — where the stock is delivered. */
  solanaAddress: string | null;
  /** Embedded Base wallet — can place the order as its own `msg.sender`. */
  baseAddress: string | null;
  login: () => void;
  logout: () => void;
}

/** The subset of a linked account we rely on. Everything else is ignored. */
interface LinkedWallet {
  type?: string;
  address?: string;
  chainType?: string;
  walletClientType?: string;
}

export function usePrivyWallets(): PrivyWallets {
  const { ready, authenticated, user, login, logout } = usePrivy();

  const accounts = (user?.linkedAccounts ?? []) as LinkedWallet[];
  const wallets = accounts.filter((a) => a.type === "wallet" && typeof a.address === "string");

  // Prefer the EMBEDDED wallet over a connected external one. An external
  // wallet is the user's own and may be on the wrong chain or unfunded; the
  // embedded one is the thing we created for exactly this purpose.
  const pick = (chainType: string): string | null => {
    const forChain = wallets.filter((w) => w.chainType === chainType);
    const embedded = forChain.find((w) => w.walletClientType === "privy");
    return (embedded ?? forChain[0])?.address ?? null;
  };

  return {
    available: ready,
    authenticated,
    identity: user?.email?.address ?? user?.phone?.number ?? null,
    solanaAddress: pick("solana"),
    baseAddress: pick("ethereum"),
    login,
    logout,
  };
}
