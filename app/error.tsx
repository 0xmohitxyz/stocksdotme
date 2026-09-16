"use client";

/**
 * Something threw during render.
 *
 * The specific failure worth naming is `ChunkLoadError`: the browser asked for
 * a piece of the app and did not get it, usually because the server was
 * restarting or the network dropped mid-load. It is not a bug in the page and
 * it is entirely fixed by loading again — but without this, the app sits on a
 * spinner forever and the person watching has no idea that refreshing would
 * work.
 *
 * Everything else gets the same treatment because the honest answer is the
 * same: we do not know, here is the way out, and your money is not involved in
 * whatever this was. A rendering error cannot move funds — every payout goes
 * through the worker, against chain state — so the reassurance is true rather
 * than soothing.
 */
import { useEffect } from "react";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isChunk = /ChunkLoadError|Loading chunk|dynamically imported module/i.test(
    `${error.name} ${error.message}`
  );

  useEffect(() => {
    console.error("[stocks.me]", error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col justify-center gap-4">
      <h1 className="text-bright text-xl font-semibold tracking-tight">
        {isChunk ? "That did not finish loading" : "Something went wrong"}
      </h1>

      <p className="text-body text-sm leading-relaxed">
        {isChunk
          ? "Part of the app did not arrive, usually a dropped connection. Loading again fixes it."
          : "We hit an error drawing this page. Nothing to do with your money — purchases are handled separately and keep running."}
      </p>

      <div className="flex gap-2 pt-2">
        <button
          onClick={() => window.location.reload()}
          className="bg-accent hover:bg-accent-deep flex-1 rounded-2xl px-4 py-3 text-sm font-medium text-white transition"
        >
          Reload
        </button>
        {!isChunk && (
          <button
            onClick={reset}
            className="border-line bg-surface text-body hover:border-accent flex-1 rounded-2xl border px-4 py-3 text-sm transition"
          >
            Try again
          </button>
        )}
      </div>

      {/* The digest is the only handle on a server-side error in production. */}
      {error.digest && (
        <p className="text-muted font-mono text-xs">reference {error.digest}</p>
      )}

      <a href="/" className="text-muted hover:text-body pt-2 text-sm">
        Back to home
      </a>
    </div>
  );
}
