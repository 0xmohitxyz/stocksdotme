"use client";

/**
 * Sign in first, and decide which shell the page gets.
 *
 * WHY GATE AT ALL, when a stock only needs an address to arrive. Because the
 * address is the account. Before this, a buyer pasted a wallet into a form and
 * nothing tied one purchase to the next — no way to see what you own, no way to
 * find an order you closed the tab on, and a typo in the address was
 * unrecoverable. An account makes the wallet durable, so "your portfolio" and
 * "your orders" can mean something.
 *
 * It also removes the worst step in the old flow. The people this is built for
 * do not have a Solana wallet, and "go and install one" is the barrier the
 * product exists to remove. Email or phone creates one behind the scenes.
 *
 * TWO SHELLS, ONE DECISION. Signed out is a landing page at full width, because
 * it has to convince a stranger. Signed in is a phone-width column, because
 * every screen there is one vertical task. Putting that choice here means no
 * page has to know which it is in.
 *
 * ONE ROUTE STAYS PUBLIC. `/order/<id>` works without an account: the id is
 * thirty-two bytes of randomness, and that link is how someone checks a
 * purchase from another device. Demanding a login to read a page you already
 * hold the secret for protects nothing.
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useWallet } from "./WalletContext";
import { PhoneShell } from "./PhoneShell";
import { Landing } from "./Landing";

/** Paths that work without an account. */
const PUBLIC = [/^\/order\//, /^\/admin/, /^\/support/];

export function AuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const { ready, authenticated, canSignIn, login } = useWallet();

  if (PUBLIC.some((p) => p.test(pathname))) return <PhoneShell>{children}</PhoneShell>;

  if (!ready) return <Booting />;
  if (!authenticated) return <Landing onLogin={login} canSignIn={canSignIn} />;
  return <PhoneShell>{children}</PhoneShell>;
}

/**
 * Waiting for the sign-in SDK — with a way out.
 *
 * `ready` never flipping is a real failure mode and a silent one. It happens
 * when a script chunk does not arrive: the SDK never initialises, nothing
 * throws, no error boundary fires, and the app sits on a spinner indefinitely.
 * We hit exactly that with a `ChunkLoadError`, and the only symptom was the
 * word "Loading".
 *
 * So the spinner gives up. After ten seconds it stops pretending to be busy and
 * says what is probably wrong, because "reload the page" is advice a person can
 * act on and an endless spinner is not.
 */
function Booting() {
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setStalled(true), 10_000);
    return () => clearTimeout(t);
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh max-w-[460px] flex-col justify-center px-5">
      {!stalled ? (
        <span className="pulse text-muted text-center text-sm">Loading</span>
      ) : (
        <div className="space-y-4">
          <h1 className="text-bright text-xl font-semibold tracking-tight">
            Sign-in is taking too long
          </h1>
          <p className="text-body text-sm leading-relaxed">
            Part of the app has not arrived, usually a dropped connection. Loading again normally
            fixes it.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="bg-accent hover:bg-accent-deep w-full rounded-2xl px-4 py-3 text-sm font-medium text-white transition"
          >
            Reload
          </button>
        </div>
      )}
    </div>
  );
}
