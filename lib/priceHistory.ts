/**
 * A price series, built from prices we actually observed.
 *
 * WHY WE RECORD OUR OWN. The design calls for a sparkline on every asset, and
 * none of the feeds we use returns a series — Jupiter's price endpoint gives a
 * spot price and a 24-hour change, nothing more. That left three options:
 * fabricate a shape, draw nothing, or write down what we see. Only the third is
 * both honest and eventually useful, and it costs no extra API calls because
 * the endpoints that render prices are already fetching them.
 *
 * The consequence is worth stating plainly: **the chart is empty until the app
 * has been running for a while.** A fresh clone shows no sparkline, and that is
 * correct — we genuinely do not know what the price did before we were watching.
 * The 24-hour change shown beside it comes from the feed and is available
 * immediately, so the number is never missing even when the picture is.
 *
 * Nothing here is authoritative. No order, quote or payout reads this table;
 * it exists to draw a line. That is why the writes are best-effort and the
 * rows are thinned by age without ceremony.
 */
import { db } from "./db.js";

/** How long a point is worth keeping. Beyond this the line is decoration. */
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Do not write more often than this per asset, however often prices are read. */
const MIN_INTERVAL_MS = 45_000;

const lastWrite = new Map<number, number>();

/**
 * Record what we just saw, if it has been long enough.
 *
 * Best-effort by design: a failure here must never affect the request that
 * happened to be fetching a price. Rate-limited in memory rather than by
 * querying, because the check would otherwise cost more than the write.
 */
export async function recordPrices(points: { stockId: number; priceUsd: number }[]): Promise<void> {
  const now = Date.now();
  const due = points.filter((p) => {
    if (!Number.isFinite(p.priceUsd) || p.priceUsd <= 0) return false;
    const last = lastWrite.get(p.stockId) ?? 0;
    return now - last >= MIN_INTERVAL_MS;
  });
  if (due.length === 0) return;

  try {
    await db.priceSnapshot.createMany({
      data: due.map((p) => ({ stockId: p.stockId, priceUsd: p.priceUsd })),
    });
    for (const p of due) lastWrite.set(p.stockId, now);
  } catch {
    // A chart is not worth failing a page for.
  }
}

export interface Series {
  stockId: number;
  /** Oldest first. Empty when we have not been watching long enough. */
  points: number[];
  /** Percentage move across the window, or null when there is nothing to compare. */
  changePct: number | null;
}

/**
 * The observed series for each asset over a window.
 *
 * Downsampled to at most `maxPoints` by taking every nth row rather than
 * averaging: a sparkline is a shape, and averaging would smooth away the
 * movement that makes it worth drawing.
 */
export async function readSeries(
  stockIds: number[],
  windowMs = 24 * 60 * 60 * 1000,
  maxPoints = 48
): Promise<Map<number, Series>> {
  const since = new Date(Date.now() - windowMs);
  const out = new Map<number, Series>();

  const rows = await db.priceSnapshot
    .findMany({
      where: { stockId: { in: stockIds }, at: { gte: since } },
      orderBy: { at: "asc" },
      select: { stockId: true, priceUsd: true },
    })
    .catch(() => []);

  for (const id of stockIds) {
    const all = rows.filter((r) => r.stockId === id).map((r) => r.priceUsd);

    // One point is not a line, and drawing it as a flat one would imply a day
    // of no movement rather than a day of no data.
    if (all.length < 2) {
      out.set(id, { stockId: id, points: [], changePct: null });
      continue;
    }

    const step = Math.max(1, Math.ceil(all.length / maxPoints));
    const points = all.filter((_, i) => i % step === 0);
    // Always keep the latest, which the stride may have dropped.
    if (points[points.length - 1] !== all[all.length - 1]) points.push(all[all.length - 1]!);

    const first = all[0]!;
    const last = all[all.length - 1]!;
    out.set(id, {
      stockId: id,
      points,
      changePct: first > 0 ? ((last - first) / first) * 100 : null,
    });
  }

  return out;
}

/** Drop points past the retention window. Called from the worker's sweep. */
export async function pruneHistory(): Promise<number> {
  const result = await db.priceSnapshot
    .deleteMany({ where: { at: { lt: new Date(Date.now() - RETENTION_MS) } } })
    .catch(() => ({ count: 0 }));
  return result.count;
}
