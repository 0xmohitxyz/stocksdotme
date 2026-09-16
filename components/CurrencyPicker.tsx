"use client";

/**
 * Which currency you are paying in.
 *
 * One row showing the current choice, with a dropdown to change it — not two
 * cards side by side. The old layout gave India and Brazil equal visual weight
 * on every screen, which is a choice being asked of someone who has exactly one
 * answer: they are in one country and they pay one way. Presenting it as an
 * open question made a settled fact look like a decision.
 *
 * It also does not scale. Two options fit; the fifth would wrap, and the tenth
 * would need this component anyway.
 *
 * The flag is a flag, not a logo. The payment marks are drawn in
 * components/Landing.tsx for trademark reasons, and the same applies here.
 */
import { useEffect, useRef, useState } from "react";

export interface CurrencyOption {
  code: string;
  country: string;
  rail: string;
  hint: string;
  /** The rail's colour. Used for the badge, not for a flag. */
  tint: string;
}

export const CURRENCY_OPTIONS: CurrencyOption[] = [
  { code: "INR", country: "India", rail: "UPI", hint: "Pay with any UPI app", tint: "#0b8a5f" },
  { code: "BRL", country: "Brazil", rail: "PIX", hint: "Pay with PIX", tint: "#32bcad" },
];

/**
 * A currency badge, drawn rather than an emoji flag.
 *
 * Flag emoji render as two letters on most of Windows and inconsistently
 * elsewhere, so the thing meant to be recognisable at a glance became the least
 * predictable element on the screen. A tinted code is the same information and
 * looks the same everywhere.
 */
function Badge({ code, tint }: { code: string; tint: string }) {
  return (
    <span
      aria-hidden
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[0.65rem] font-semibold tracking-wide"
      style={{ background: tint + "22", color: tint }}
    >
      {code}
    </span>
  );
}

export function CurrencyPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (code: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = CURRENCY_OPTIONS.find((c) => c.code === value) ?? CURRENCY_OPTIONS[0]!;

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

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="border-line bg-surface hover:border-accent flex w-full items-center gap-3 rounded-2xl border p-4 text-left transition"
      >
        <Badge code={current.code} tint={current.tint} />
        <span className="min-w-0 flex-1">
          <span className="text-bright block text-sm font-medium">
            {current.country} <span className="text-muted font-normal">{current.rail}</span>
          </span>
          <span className="text-muted block text-xs">{current.hint}</span>
        </span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          className={`text-muted shrink-0 transition ${open ? "rotate-180" : ""}`}
          aria-hidden
        >
          <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <ul
          role="listbox"
          className="border-line bg-surface absolute top-full right-0 left-0 z-50 mt-2 overflow-hidden rounded-2xl border shadow-xl shadow-black/30"
        >
          {CURRENCY_OPTIONS.map((c) => (
            <li key={c.code}>
              <button
                type="button"
                role="option"
                aria-selected={c.code === value}
                onClick={() => {
                  onChange(c.code);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-3 px-4 py-3 text-left transition ${
                  c.code === value ? "bg-accent-dim/40" : "hover:bg-raised"
                }`}
              >
                <Badge code={c.code} tint={c.tint} />
                <span className="min-w-0 flex-1">
                  <span className="text-bright block text-sm font-medium">
                    {c.country} <span className="text-muted font-normal">{c.rail}</span>
                  </span>
                  <span className="text-muted block text-xs">{c.hint}</span>
                </span>
                {c.code === value && (
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="text-accent" aria-hidden>
                    <path d="m3 8.4 3.2 3.2L13 4.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
