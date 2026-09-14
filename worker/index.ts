/**
 * The worker. A scheduler, and deliberately nothing more.
 *
 * Every decision that touches money lives in `lib/` — `deliver.ts`, `mint.ts`,
 * `refund.ts`, `watch.ts`. This file only decides who gets looked at and when.
 * That split matters for one practical reason: all of that logic is then
 * callable from a script, a test, or an admin route without starting a worker,
 * and the "run it by hand" path a demo needs is the same code as production.
 *
 * There is no queue and no lock service. Claiming is a guarded conditional
 * update inside each job, so two workers racing on the same order is a
 * non-event — one of them does the work and the other gets `moved: false`. A
 * leader election would add a failure mode without removing one.
 *
 *   npm run worker
 *   ONCE=1 npm run worker      # single pass, for scripts and CI
 */
import { applyPragmas, db } from "../lib/db.js";
import { assertConsistent, environment, optionalEnv, summarise } from "../lib/env.js";
import { dueOrders } from "../lib/transition.js";
import { checkSettlement, expireStaleOrders, retryBridge } from "../lib/watch.js";
import { pollAttestation, submitMint } from "../lib/mint.js";
import { deliverOrder, fenceStaleAttempt } from "../lib/deliver.js";
import { refundOrder } from "../lib/refund.js";
import { poolHealth } from "../lib/nonce.js";
import type { OrderState } from "../lib/states.js";

/** How long between passes. The whole flow is ~30s, so this is not a cron. */
const TICK_MS = Number(optionalEnv("WORKER_TICK_MS", "1500"));

interface Job {
  name: string;
  /** Orders in these states are candidates. */
  states: OrderState[];
  run: (orderId: string) => Promise<unknown>;
  /** Most orders to touch in one pass. Keeps a backlog from starving others. */
  batch: number;
}

/**
 * Ordered by urgency, not by pipeline position.
 *
 * `fence` is first on purpose. An order in `SWAP_IN_FLIGHT_STALE` is the only
 * state where doing nothing is actively dangerous — it is the state that, if
 * mishandled, pays twice — so it gets looked at before anything else.
 */
const JOBS: Job[] = [
  {
    name: "fence",
    states: ["SWAP_IN_FLIGHT_STALE"],
    run: fenceStaleAttempt,
    batch: 5,
  },
  {
    name: "watch",
    states: ["AWAITING_FIAT", "FIAT_ACCEPTED", "FIAT_PAID_UNCONFIRMED"],
    run: checkSettlement,
    batch: 20,
  },
  {
    // Expiry is our timer, not the network's. A buyer who pays late still pays
    // — the rupees leave and the settlement lands on Base whatever our database
    // thinks — so expired orders stay on a slow rota rather than being written
    // off. Dropping them would mean taking someone's money and delivering
    // nothing because of a timeout we picked.
    name: "watch-late",
    states: ["FIAT_EXPIRED"],
    run: async (orderId: string) => {
      const result = await checkSettlement(orderId);
      if (result === "waiting") {
        // Back off hard: these are long shots, and they must not crowd out
        // live orders on a shared RPC budget.
        await db.order.update({
          where: { id: orderId },
          data: { nextAttemptAt: new Date(Date.now() + 10 * 60_000) },
        });
      }
      return result;
    },
    batch: 3,
  },
  {
    name: "bridge",
    states: ["BRIDGE_UNBRIDGED"],
    run: retryBridge,
    batch: 5,
  },
  {
    name: "attest",
    states: ["BURN_CONFIRMED", "ATTESTATION_PENDING"],
    run: pollAttestation,
    batch: 10,
  },
  {
    name: "mint",
    states: ["MINT_SUBMITTING", "MINT_RETRY"],
    run: submitMint,
    batch: 5,
  },
  {
    name: "deliver",
    states: [
      "MINT_CONFIRMED",
      "SWAP_QUOTED",
      "SWAP_RETRY",
      "SWAP_LANDED_ERR",
      // SIGNED and SUBMITTED are here so a worker that died mid-delivery gets
      // resumed rather than stranding an order that may already have paid out.
      // `deliverOrder` recognises them: its RECOVER step finds the existing
      // attempt and goes to verify it, and never signs a second transaction.
      "SWAP_SIGNED",
      "SWAP_SUBMITTED",
      // A verification interrupted between confirming the chain and writing
      // the ledger leaves the order here with the money already moved.
      "VERIFYING",
    ],
    run: deliverOrder,
    batch: 5,
  },
  {
    name: "refund",
    states: ["REFUND_PENDING"],
    run: refundOrder,
    batch: 5,
  },
];

let stopping = false;

async function tick(): Promise<number> {
  let touched = 0;

  for (const job of JOBS) {
    const orders = await dueOrders(job.states, job.batch);
    for (const order of orders) {
      if (stopping) return touched;
      try {
        const result = await job.run(order.id);
        touched++;
        if (result && result !== "noop" && result !== "waiting") {
          console.log(`[${job.name}] ${short(order.id)} ${order.state} → ${String(result)}`);
        }
      } catch (e) {
        // A thrown job is a bug, not a state. Log it loudly, push the order
        // out so it cannot spin, and keep the other jobs running — one broken
        // order must never stop every other buyer's delivery.
        console.error(`[${job.name}] ${short(order.id)} threw: ${(e as Error).message}`);
        await db.order
          .update({
            where: { id: order.id },
            data: { nextAttemptAt: new Date(Date.now() + 15_000), attempts: { increment: 1 } },
          })
          .catch(() => undefined);
      }
    }
  }

  return touched;
}

/** Housekeeping that is not per-order. Runs on a slower beat. */
let lastSweep = 0;
const SWEEP_MS = 60_000;

async function sweep(): Promise<void> {
  if (Date.now() - lastSweep < SWEEP_MS) return;
  lastSweep = Date.now();

  const expired = await expireStaleOrders();
  if (expired > 0) console.log(`[sweep] expired ${expired} unpaid order(s)`);

  const pool = await poolHealth();
  if (pool.free === 0 && pool.total > 0) {
    console.warn(`[sweep] nonce pool exhausted: ${pool.leased}/${pool.total} leased`);
  }
  if (pool.stale > 0) {
    // Never auto-released: a stale lease usually means a worker died holding a
    // signed transaction, and the safe response is a fence, not a handover.
    console.warn(`[sweep] ${pool.stale} stale nonce lease(s) — check for stuck deliveries`);
  }
}

async function main(): Promise<void> {
  assertConsistent();
  await applyPragmas();

  console.log(`stocks.me worker — ${environment()}`);
  for (const line of summarise()) console.log(`  ${line}`);

  const pool = await poolHealth();
  console.log(`  nonce pool: ${pool.free} free of ${pool.total}`);
  if (pool.total === 0) {
    console.warn(
      `\n  ⚠ The nonce pool is empty. Deliveries will fail until you run ` +
        `\`npm run nonce:create\`.\n`
    );
  }

  if (optionalEnv("ONCE") === "1") {
    const n = await tick();
    await sweep();
    console.log(`one pass: ${n} order(s) touched`);
    await db.$disconnect();
    return;
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1); // second one means business
      console.log(`\n${signal} — finishing the current order, then stopping.`);
      stopping = true;
    });
  }

  console.log(`\npolling every ${TICK_MS}ms. Ctrl-C to stop.\n`);
  while (!stopping) {
    try {
      await tick();
      await sweep();
    } catch (e) {
      // The loop itself must not die. An RPC outage should look like a pause,
      // not like a crash that needs a human to restart.
      console.error(`[worker] tick failed: ${(e as Error).message}`);
    }
    await sleep(TICK_MS);
  }

  await db.$disconnect();
  console.log("stopped cleanly.");
}

const short = (id: string) => id.slice(0, 8);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exit(1);
});
