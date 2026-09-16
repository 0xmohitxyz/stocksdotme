"use client";

/**
 * Find an asset by name or ticker.
 *
 * Five assets do not need search, and a box that filters five rows is theatre.
 * What it is actually for is the keyboard: typing "tsla" and pressing enter is
 * faster than two clicks, and it is the interaction anyone who has used a
 * brokerage expects to work. So it is a jump-to, not a filter — it navigates
 * rather than narrowing a list in place.
 *
 * It searches what we can actually deliver. A box that matched MSFT and then
 * offered nothing would be worse than one that says so.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { STOCKS } from "@/lib/stocks";

const ASSETS = STOCKS.map((s) => ({
  symbol: s.symbol,
  name: s.name,
  slug: s.symbol.toLowerCase(),
}));

export function SearchBox() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const q = query.trim().toLowerCase();
  const matches = q
    ? ASSETS.filter((a) => a.symbol.toLowerCase().includes(q) || a.name.toLowerCase().includes(q))
    : [];

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  // "/" focuses search, the convention everywhere text is searched. Guarded so
  // it does not steal the key from someone typing an amount.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function go(slug: string) {
    setQuery("");
    setOpen(false);
    router.push(`/buy/${slug}`);
  }

  return (
    <div ref={boxRef} className="relative w-full max-w-md">
      <div className="border-line bg-raised flex items-center gap-2 rounded-xl border px-3 py-2">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" className="text-muted shrink-0" aria-hidden>
          <circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.4 10.4 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHighlight((h) => Math.min(h + 1, matches.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setHighlight((h) => Math.max(h - 1, 0));
            } else if (e.key === "Enter" && matches[highlight]) {
              go(matches[highlight]!.slug);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder="Search stocks"
          aria-label="Search stocks"
          className="text-bright placeholder:text-muted w-full bg-transparent text-sm outline-none"
        />
      </div>

      {open && q.length > 0 && (
        <div className="border-line bg-surface absolute top-full right-0 left-0 z-50 mt-2 overflow-hidden rounded-xl border shadow-xl shadow-black/30">
          {matches.length === 0 ? (
            <p className="text-muted px-3 py-3 text-sm">
              We do not offer that one. Four stocks and USDC, for now.
            </p>
          ) : (
            matches.map((m, i) => (
              <button
                key={m.symbol}
                onClick={() => go(m.slug)}
                onMouseEnter={() => setHighlight(i)}
                className={`flex w-full items-baseline gap-2 px-3 py-2.5 text-left text-sm transition ${
                  i === highlight ? "bg-raised text-bright" : "text-body"
                }`}
              >
                <span className="font-medium">{m.name}</span>
                <span className="text-muted text-xs">{m.symbol}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
