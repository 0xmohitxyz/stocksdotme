/**
 * A price line, drawn only from prices we actually saw.
 *
 * Returns nothing when there is no series. That is the important behaviour:
 * every feed we use gives a spot price and no history, so we record our own
 * (see lib/priceHistory.ts) and a fresh install has nothing to draw. An empty
 * slot is the honest rendering of "we have not been watching long enough" —
 * a flat line would claim a day of no movement, and a generated curve would be
 * a fabricated chart sitting next to a real price.
 *
 * No axes, no gridlines, no labels. It is a shape, and anything that invites
 * reading a value off it would be overstating what it knows.
 */
export function Sparkline({
  points,
  positive,
  width = 120,
  height = 36,
  className = "",
}: {
  points: number[];
  /** Colours the line. Taken from the 24h change, which is feed data. */
  positive?: boolean | null;
  width?: number;
  height?: number;
  className?: string;
}) {
  if (points.length < 2) return null;

  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min;

  // A flat series would divide by zero; draw it down the middle instead.
  const y = (v: number) =>
    span === 0 ? height / 2 : height - ((v - min) / span) * (height - 4) - 2;
  const x = (i: number) => (i / (points.length - 1)) * width;

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(2)} ${y(p).toFixed(2)}`).join(" ");
  const area = `${line} L${width} ${height} L0 ${height} Z`;

  // Direction from the series itself when the caller does not say.
  const up = positive ?? points[points.length - 1]! >= points[0]!;
  const stroke = up ? "var(--color-good)" : "var(--color-bad)";
  const id = `spark-${up ? "up" : "down"}-${points.length}-${Math.round(min)}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={className}
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path
        d={line}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/**
 * A signed percentage, coloured and arrowed.
 *
 * Renders an em dash rather than "0.00%" when the figure is unknown. Zero is a
 * claim that the price did not move; unknown is not.
 */
export function ChangePill({
  pct,
  suffix,
  className = "",
}: {
  pct: number | null;
  suffix?: string;
  className?: string;
}) {
  if (pct === null || !Number.isFinite(pct)) {
    return <span className={`text-muted tabular text-xs ${className}`}>&mdash;</span>;
  }

  const up = pct >= 0;
  return (
    <span
      className={`tabular inline-flex items-center gap-1 text-xs ${
        up ? "text-good" : "text-bad"
      } ${className}`}
    >
      <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden>
        <path
          d={up ? "M4 1.5 7 6.5H1L4 1.5Z" : "M4 6.5 1 1.5h6L4 6.5Z"}
          fill="currentColor"
        />
      </svg>
      {up ? "+" : ""}
      {pct.toFixed(2)}%{suffix ? ` ${suffix}` : ""}
    </span>
  );
}
