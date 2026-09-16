/**
 * A mark for each stock.
 *
 * Letter marks in each company's colour rather than their actual logos. Two
 * reasons, and the second is the real one: the logos are registered
 * trademarks, and this product is not affiliated with any of these companies —
 * it delivers a token that tracks their share price. Borrowing their marks
 * would imply a relationship that does not exist, on a page about money.
 *
 * The colours are enough. A green N and a red T read as NVIDIA and Tesla to
 * anyone who would recognise the logos anyway.
 */
const MARKS: Record<string, { label: string; bg: string; fg: string }> = {
  AAPLx: { label: "A", bg: "#e8e8ed", fg: "#111116" },
  TSLAx: { label: "T", bg: "#e82127", fg: "#ffffff" },
  NVDAx: { label: "N", bg: "#76b900", fg: "#0b1400" },
  SPYx: { label: "S&P", bg: "#c8102e", fg: "#ffffff" },
};

export function TickerMark({ symbol, size = 40 }: { symbol: string; size?: number }) {
  const mark = MARKS[symbol] ?? { label: symbol.slice(0, 1), bg: "#2a2f3d", fg: "#f3f6fb" };
  const isWide = mark.label.length > 1;

  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{
        width: size,
        height: size,
        background: mark.bg,
        color: mark.fg,
        fontSize: isWide ? size * 0.3 : size * 0.45,
        letterSpacing: isWide ? "-0.02em" : 0,
      }}
    >
      {mark.label}
    </span>
  );
}
