"use client";

/**
 * Who is signed in, and the way out.
 *
 * A single control rather than a hamburger. There are four destinations and
 * they are already in the bottom bar; a drawer holding one sign-out link would
 * be a menu built to look like a real app rather than to do anything.
 *
 * The wallet address lives here because it is the account, and someone will
 * eventually need to copy it — to send stock in from elsewhere, or to check a
 * delivery on an explorer.
 */
import { useEffect, useRef, useState } from "react";
import { useWallet } from "./WalletContext";

export function AccountMenu() {
  return <Menu />;
}

function EnvBadge() {
  return (
    <span className="text-muted text-xs">
      {process.env.NEXT_PUBLIC_ENVIRONMENT === "mainnet" ? "mainnet" : "testnet"}
    </span>
  );
}

function Menu() {
  const { ready, authenticated, identity, address: solanaAddress, logout } = useWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!ready || !authenticated) return <EnvBadge />;

  const initial = (identity ?? "?").trim().charAt(0).toUpperCase();

  async function copy() {
    if (!solanaAddress) return;
    try {
      await navigator.clipboard.writeText(solanaAddress);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard is blocked in some embedded browsers. The address is on
      // screen either way, so this is a convenience, not the only route.
    }
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="bg-raised border-line text-bright flex h-9 w-9 items-center justify-center rounded-full border text-sm font-medium"
      >
        {initial}
      </button>

      {open && (
        <div
          role="menu"
          className="border-line bg-surface absolute right-0 z-50 mt-2 w-72 space-y-3 rounded-2xl border p-4 shadow-xl shadow-black/40"
        >
          <div>
            <div className="text-bright truncate text-sm">{identity ?? "Signed in"}</div>
            <div className="text-muted mt-0.5 text-xs">
              {process.env.NEXT_PUBLIC_ENVIRONMENT === "mainnet" ? "mainnet" : "testnet"}
            </div>
          </div>

          {solanaAddress && (
            <button
              onClick={copy}
              className="border-line bg-raised hover:border-accent w-full rounded-xl border px-3 py-2.5 text-left transition"
            >
              <div className="text-muted text-xs">Your wallet</div>
              <div className="text-body mt-0.5 font-mono text-xs break-all">
                {copied ? "Copied" : solanaAddress}
              </div>
            </button>
          )}

          <button
            onClick={logout}
            className="text-muted hover:text-bad w-full rounded-xl py-2 text-left text-sm transition"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
