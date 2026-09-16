"use client";

/**
 * Sign in first. Everything else is behind this.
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
 * ONE ROUTE STAYS PUBLIC. `/order/<id>` works without an account, because the
 * id is thirty-two bytes of randomness and that link is how someone checks a
 * purchase from another device. Demanding a login to read a page you already
 * hold the secret for protects nothing.
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useWallet } from "./WalletContext";
import { WalletInput } from "./WalletInput";

/** Paths that work without an account. */
const PUBLIC = [/^\/order\//, /^\/admin/, /^\/support/];

export function AuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const { ready, authenticated } = useWallet();

  if (PUBLIC.some((p) => p.test(pathname))) return <>{children}</>;

  if (!ready) return <Booting />;
  if (!authenticated) return <SignIn />;
  return <>{children}</>;
}

/**
 * Waiting for the sign-in SDK — with a way out.
 *
 * `ready` never flipping is a real failure mode and a silent one. It happens
 * when a script chunk does not arrive: the SDK never initialises, nothing
 * throws, no error boundary fires, and the app sits on a spinner indefinitely.
 * We hit exactly that with a `ChunkLoadError` during development, and the only
 * symptom was the word "Loading".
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

  if (!stalled) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <span className="pulse text-muted text-sm">Loading</span>
      </div>
    );
  }

  return (
    <div className="flex min-h-[60vh] flex-col justify-center gap-4">
      <h1 className="text-bright text-xl font-semibold tracking-tight">
        Sign-in is taking too long
      </h1>
      <p className="text-body text-sm leading-relaxed">
        Part of the app has not arrived, usually a dropped connection. Loading again normally
        fixes it.
      </p>
      <button
        onClick={() => window.location.reload()}
        className="bg-accent hover:bg-accent-deep rounded-2xl px-4 py-3 text-sm font-medium text-white transition"
      >
        Reload
      </button>
    </div>
  );
}

/**
 * The sign-in screen.
 *
 * The hero is the claim, set as type. This is a page about money and an
 * illustration would be the least trustworthy thing on it; the four tickers do
 * the job an illustration would, saying what the app is for with real names
 * before anyone reads a sentence.
 */
function SignIn() {
  const { canSignIn, login, setAddress } = useWallet();

  return (
    <div className="flex min-h-[70vh] flex-col justify-between py-2">
      <div className="flex flex-1 flex-col justify-center">
        <h1 className="text-bright text-[2rem] leading-[1.1] font-semibold tracking-tight">
          Own Apple.
          <br />
          Pay in rupees.
        </h1>
        <p className="text-body mt-4 max-w-[34ch] leading-relaxed">
          Buy tokenized US stocks with UPI or PIX. The stock lands in a wallet that belongs to
          you, and you sign nothing.
        </p>

        <div className="mt-8 grid grid-cols-2 gap-2">
          {[
            { symbol: "AAPLx", name: "Apple" },
            { symbol: "TSLAx", name: "Tesla" },
            { symbol: "NVDAx", name: "NVIDIA" },
            { symbol: "SPYx", name: "S&P 500" },
          ].map((s) => (
            <div key={s.symbol} className="border-line bg-surface rounded-2xl border px-4 py-3">
              <div className="text-bright text-sm font-medium">{s.name}</div>
              <div className="text-muted text-xs">{s.symbol}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-4 pt-8">
        {canSignIn ? (
          <>
            <button
              onClick={login}
              className="bg-accent hover:bg-accent-deep w-full rounded-2xl px-4 py-4 font-medium text-white transition"
            >
              Continue with email or phone
            </button>
            <p className="text-muted text-center text-xs leading-relaxed">
              We create a Solana wallet for you. No seed phrase to write down, and no crypto
              needed to start.
            </p>
          </>
        ) : (
          /*
           * No sign-in configured. Rather than a dead button, fall back to the
           * way this worked before accounts existed — a wallet you already own.
           */
          <div className="space-y-3">
            <WalletInput value="" onChange={(a) => a.length > 30 && setAddress(a)} />
            <p className="text-muted text-center text-xs leading-relaxed">
              Sign-in is not configured on this deployment, so bring your own Solana wallet.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
