"use client";

/**
 * Light or dark, remembered.
 *
 * Three states, not two: **system** follows the device, and is the default,
 * because an app that ignores a phone set to light mode at noon is being
 * opinionated about something that is not its business. Choosing light or dark
 * explicitly pins it.
 *
 * WHY A `data-theme` ATTRIBUTE AND NOT A CLASS. The value has to be readable by
 * plain CSS (globals.css switches the tokens on it) and by the P2P checkout
 * widget, which takes a theme as a prop rather than inheriting one. An
 * attribute on `<html>` is the one place both can see.
 *
 * THE FLASH. Applying the theme in React means one frame of the wrong colour
 * on load, which on a dark-preferring device is a white flash. The script in
 * `layout.tsx` sets the attribute before paint; this provider then takes over
 * without changing anything, so the two never disagree.
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";

export type ThemeChoice = "system" | "light" | "dark";
export type Resolved = "light" | "dark";

interface ThemeState {
  choice: ThemeChoice;
  /** What is actually on screen, after resolving "system". */
  resolved: Resolved;
  setChoice: (c: ThemeChoice) => void;
  /** Flip between light and dark, leaving "system" behind. */
  toggle: () => void;
}

export const THEME_KEY = "stocksme.theme";

const ThemeContext = createContext<ThemeState | null>(null);

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>.");
  return ctx;
}

function systemPrefers(): Resolved {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function apply(resolved: Resolved) {
  document.documentElement.setAttribute("data-theme", resolved);
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>("system");
  const [resolved, setResolved] = useState<Resolved>("dark");

  // Adopt whatever the pre-paint script already decided, rather than deciding
  // again and risking a visible correction.
  useEffect(() => {
    let stored: ThemeChoice = "system";
    try {
      const raw = localStorage.getItem(THEME_KEY);
      if (raw === "light" || raw === "dark" || raw === "system") stored = raw;
    } catch {
      /* private window; system is a fine default */
    }
    setChoiceState(stored);
    const next = stored === "system" ? systemPrefers() : stored;
    setResolved(next);
    apply(next);
  }, []);

  // Follow the device while the choice is "system", including if it changes
  // under us — phones switch at sunset.
  useEffect(() => {
    if (choice !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => {
      const next = systemPrefers();
      setResolved(next);
      apply(next);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [choice]);

  const setChoice = useCallback((c: ThemeChoice) => {
    setChoiceState(c);
    const next = c === "system" ? systemPrefers() : c;
    setResolved(next);
    apply(next);
    try {
      localStorage.setItem(THEME_KEY, c);
    } catch {
      /* the choice still holds for this session */
    }
  }, []);

  const toggle = useCallback(() => {
    setChoice(resolved === "dark" ? "light" : "dark");
  }, [resolved, setChoice]);

  return (
    <ThemeContext.Provider value={{ choice, resolved, setChoice, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

/**
 * Runs before paint, from `layout.tsx`.
 *
 * Inline and synchronous on purpose: anything deferred means the browser paints
 * the default theme first, and a white flash on a phone in a dark room is the
 * most noticeable bug a theme system can have.
 */
export const THEME_BOOTSTRAP = `
(function(){
  try {
    var c = localStorage.getItem(${JSON.stringify(THEME_KEY)}) || 'system';
    var r = c === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : c;
    document.documentElement.setAttribute('data-theme', r);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
`;
