"use client";

/**
 * The signed-in chrome: a phone-width column with a header.
 *
 * Constrained to 460px at any screen size rather than filling a desktop window.
 * Every screen inside is a single vertical task — a balance, a list, a purchase
 * — and stretching those across 1400px would mean inventing a second, worse
 * layout for a viewport almost nobody buys from.
 *
 * The signed-out landing page deliberately does NOT use this. It is doing a
 * different job and gets the full width to do it in.
 */
import { AccountMenu } from "./AccountMenu";

export function PhoneShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-[460px] flex-col px-5">
      <header className="flex items-center justify-between py-5">
        <a href="/" className="text-bright text-lg font-semibold tracking-tight">
          stocks<span className="text-accent">.me</span>
        </a>
        <AccountMenu />
      </header>

      {/* Bottom padding clears the fixed nav bar. */}
      <main className="flex-1 pb-28">{children}</main>
    </div>
  );
}
