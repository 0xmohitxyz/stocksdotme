"use client";

/**
 * The operator console.
 *
 * The token is typed in and kept in `sessionStorage` rather than a cookie:
 * there is no login here, it is a shared secret, and holding it in a tab that
 * closes is the honest shape for that. Everything it can do is audited
 * server-side, and the one thing it CANNOT do — declare an order delivered —
 * is enforced in the route, not here.
 *
 * The most important button on this page is Fence. An order stuck in
 * SWAP_IN_FLIGHT_STALE has a signed transaction whose fate is unknown, and
 * fencing is the only way to make retrying it safe. Everything else is
 * convenience.
 */
import { useCallback, useEffect, useState } from "react";

interface Overview {
  halted: string | null;
  byState: Record<string, number>;
  noncePool: { total: number; healthy: number; free: number; leased: number; stale: number };
  staleLeases: { pubkey: string; leasedOrderId: string | null; leasedAt: string | null }[];
  orders: {
    id: string;
    state: string;
    symbol: string;
    usdcAmountRaw: string;
    mintedRaw: string | null;
    deliveredRaw: string;
    refundedRaw: string;
    failureCode: string | null;
    failureDetail: string | null;
    solanaAddress: string;
    attempts: number;
    updatedAt: string;
  }[];
  movements: {
    chain: string;
    asset: string;
    direction: string;
    amountRaw: string;
    kind: string;
    createdAt: string;
  }[];
}

export default function Admin() {
  const [token, setToken] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    setToken(sessionStorage.getItem("stocksme.admin") ?? "");
  }, []);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/admin", { headers: { "x-admin-token": token } });
      if (res.status === 401) {
        setError("That token is not right.");
        setData(null);
        return;
      }
      setError(null);
      setData((await res.json()) as Overview);
      sessionStorage.setItem("stocksme.admin", token);
    } catch {
      setError("Could not reach the API.");
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void load();
    const t = setInterval(() => void load(), 4_000);
    return () => clearInterval(t);
  }, [token, load]);

  async function act(action: string, body: Record<string, unknown> = {}) {
    setBusy(action + (body.orderId ?? ""));
    try {
      const res = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-token": token },
        body: JSON.stringify({ action, ...body }),
      });
      const result = (await res.json()) as { error?: string };
      if (result.error) setError(result.error);
      await load();
    } finally {
      setBusy(null);
    }
  }

  if (!data) {
    return (
      <div className="space-y-4">
        <h1 className="text-bright text-xl font-semibold">Operator console</h1>
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="ADMIN_TOKEN"
          className="border-line bg-surface text-bright w-full rounded-xl border px-4 py-3 font-mono text-sm outline-none"
        />
        {error && <p className="text-bad text-sm">{error}</p>}
      </div>
    );
  }

  const pool = data.noncePool;

  return (
    <div className="space-y-8 text-sm">
      <div className="flex items-baseline justify-between">
        <h1 className="text-bright text-xl font-semibold">Operator console</h1>
        <button
          onClick={() => act(data.halted ? "resume-all" : "halt-all")}
          className={`rounded-lg border px-3 py-1.5 text-xs ${
            data.halted ? "border-good text-good" : "border-bad text-bad"
          }`}
        >
          {data.halted ? "Resume everything" : "Halt everything"}
        </button>
      </div>

      {data.halted && (
        <p className="border-bad/40 bg-bad/10 text-bad rounded-xl border px-4 py-3">
          Deliveries are halted: {data.halted}
        </p>
      )}
      {error && <p className="text-bad">{error}</p>}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Nonces free" value={`${pool.free}/${pool.total}`} bad={pool.free === 0} />
        <Stat label="Leased" value={String(pool.leased)} />
        <Stat label="Stale leases" value={String(pool.stale)} bad={pool.stale > 0} />
        <Stat
          label="Need a human"
          value={String(
            (data.byState.MANUAL_REVIEW ?? 0) + (data.byState.DELIVERY_UNVERIFIED ?? 0)
          )}
          bad={(data.byState.MANUAL_REVIEW ?? 0) + (data.byState.DELIVERY_UNVERIFIED ?? 0) > 0}
        />
      </section>

      <section>
        <h2 className="text-muted mb-2 text-xs tracking-wider uppercase">By state</h2>
        <div className="flex flex-wrap gap-2">
          {Object.entries(data.byState)
            .sort((a, b) => b[1] - a[1])
            .map(([state, count]) => (
              <span
                key={state}
                className="border-line bg-surface text-body rounded-lg border px-2.5 py-1 text-xs"
              >
                {state} <span className="text-bright tabular">{count}</span>
              </span>
            ))}
        </div>
      </section>

      <section>
        <h2 className="text-muted mb-2 text-xs tracking-wider uppercase">Recent orders</h2>
        <ul className="space-y-2">
          {data.orders.map((o) => (
            <li key={o.id} className="border-line bg-surface rounded-xl border p-3">
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <a href={`/order/${o.id}`} className="text-accent font-mono text-xs">
                    {o.id.slice(0, 10)}
                  </a>
                  <span className="text-bright ml-2">{o.symbol}</span>
                  <span className="text-muted tabular ml-2 text-xs">
                    ${(Number(o.usdcAmountRaw) / 1e6).toFixed(2)}
                  </span>
                </div>
                <span className="text-body shrink-0 text-xs">{o.state}</span>
              </div>

              {o.failureDetail && (
                <p className="text-warn mt-1.5 text-xs leading-relaxed">
                  {o.failureCode}: {o.failureDetail.slice(0, 220)}
                </p>
              )}

              <div className="mt-2 flex flex-wrap gap-1.5">
                {/*
                  Fence is offered only where it is meaningful. A fence button
                  on a healthy order invites someone to burn a good transaction.
                */}
                {o.state === "SWAP_IN_FLIGHT_STALE" && (
                  <Act label="Fence" busy={busy} onClick={() => act("fence", { orderId: o.id })} />
                )}
                {o.state === "BRIDGE_UNBRIDGED" && (
                  <Act
                    label="Retry bridge"
                    busy={busy}
                    onClick={() => act("retry-bridge", { orderId: o.id })}
                  />
                )}
                {["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"].includes(o.state) && (
                  <Act
                    label="Re-check Base"
                    busy={busy}
                    onClick={() => act("recheck-settlement", { orderId: o.id })}
                  />
                )}
                <Act label="Retry now" busy={busy} onClick={() => act("retry-now", { orderId: o.id })} />
                {o.deliveredRaw === "0" && o.refundedRaw === "0" && (
                  <Act
                    label="Refund USDC"
                    danger
                    busy={busy}
                    onClick={() => {
                      if (confirm(`Refund ${o.id.slice(0, 10)} as USDC? This is irreversible.`)) {
                        void act("refund", { orderId: o.id, reason: "operator" });
                      }
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="text-muted mb-2 text-xs tracking-wider uppercase">Treasury movements</h2>
        <ul className="text-muted space-y-1 text-xs">
          {data.movements.map((m, i) => (
            <li key={i} className="tabular flex justify-between">
              <span>
                {m.direction === "IN" ? "+" : "−"}
                {m.asset === "SOL"
                  ? (Number(m.amountRaw) / 1e9).toFixed(6)
                  : (Number(m.amountRaw) / 1e6).toFixed(4)}{" "}
                {m.asset} · {m.kind}
              </span>
              <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Stat({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="border-line bg-surface rounded-xl border p-3">
      <div className="text-muted text-xs">{label}</div>
      <div className={`tabular mt-0.5 text-lg ${bad ? "text-bad" : "text-bright"}`}>{value}</div>
    </div>
  );
}

function Act({
  label,
  onClick,
  busy,
  danger,
}: {
  label: string;
  onClick: () => void;
  busy: string | null;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={busy !== null}
      className={`rounded-lg border px-2.5 py-1 text-xs transition disabled:opacity-40 ${
        danger ? "border-bad/50 text-bad" : "border-line text-body hover:border-accent"
      }`}
    >
      {label}
    </button>
  );
}
