/**
 * Our palette, translated for the P2P checkout widget.
 *
 * The widget does not inherit CSS variables — it takes colours as props — so
 * without this it renders its own light theme, which is how a white card ended
 * up sitting inside a dark app at the one moment a buyer is being asked to part
 * with money. An interface that changes appearance at the payment step does not
 * look like a feature; it looks like a phishing page.
 *
 * The values are the literals from `globals.css` rather than reads of the
 * custom properties. Two reasons: the widget wants concrete colours, and a
 * `getComputedStyle` round-trip would run before the theme attribute is applied
 * on first paint and silently capture the wrong set.
 *
 * `surfaceAlt` is the one the widget's own documentation warns about — its
 * default is near-white and unreadable on dark, so it needs a faint tint over
 * the background instead.
 */
export interface CheckoutTheme {
  colors: {
    bg: string;
    surfaceAlt: string;
    fg: string;
    muted: string;
    border: string;
    accent: string;
    accentFg: string;
    success: string;
    danger: string;
  };
  radii: { modal: number; button: number };
  font: string;
}

const FONT =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const DARK: CheckoutTheme = {
  colors: {
    bg: "#101319",
    // A tint over bg, not a lighter grey — see the note above.
    surfaceAlt: "rgba(255,255,255,0.045)",
    fg: "#f3f6fb",
    muted: "#78849a",
    border: "#232834",
    accent: "#7c5cff",
    accentFg: "#ffffff",
    success: "#35d08a",
    danger: "#f2617a",
  },
  radii: { modal: 20, button: 12 },
  font: FONT,
};

const LIGHT: CheckoutTheme = {
  colors: {
    bg: "#ffffff",
    surfaceAlt: "#f0f2f7",
    fg: "#0d1220",
    muted: "#6b7587",
    border: "#dfe3ec",
    // The darker accent, so it holds contrast against white.
    accent: "#5b3fd6",
    accentFg: "#ffffff",
    success: "#12875a",
    danger: "#c42a48",
  },
  radii: { modal: 20, button: 12 },
  font: FONT,
};

export function checkoutTheme(resolved: "light" | "dark"): CheckoutTheme {
  return resolved === "light" ? LIGHT : DARK;
}
