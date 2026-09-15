/**
 * Everything about one order, including the parts the buyer never sees.
 *
 * The public page is an allow-list by design, so when something goes wrong
 * there has to be somewhere that shows signatures, nonce values, attempt
 * statuses and the raw failure detail. This is it.
 *
 *   npm run inspect                 # the most recent order
 *   npm run inspect -- <order-id>
 *   npm run inspect -- --all        # one line each, newest first
 */
import { db, applyPragmas } from "../lib/db.js";
import { formatUsdc, uiSharesFromRaw } from "../lib/money.js";
import { project } from "../lib/projection.js";
import { explorerUrl, baseExplorerUrl } from "../lib/solana.js";
import type { OrderState } from "../lib/states.js";

async function main(): Promise<void> {
  await applyPragmas();

  if (process.argv.includes("--all")) return listAll();

  const wanted = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const include = {
    delivery: { include: { attempts: true } },
    events: { orderBy: { seq: "asc" } },
  } as const;

  // Ids are 64 hex characters and every other view of them — this script's own
  // --all listing, the admin console, the logs — shows a 10-character prefix.
  // Demanding the full id to look one up made the listing useless as a way in.
  const order = wanted
    ? await db.order.findFirst({ where: { id: { startsWith: wanted } }, include })
    : await db.order.findFirst({ orderBy: { createdAt: "desc" }, include });

  if (wanted && !order) {
    const near = await db.order.count({ where: { id: { startsWith: wanted.slice(0, 4) } } });
    console.log(
      `No order starting ${wanted}.` +
        (near > 0 ? ` ${near} order(s) share its first four characters.` : "")
    );
    return;
  }

  if (!order) {
    console.log("No orders. Create one with `npm run dev:order -- --to <wallet>`.");
    return;
  }

  const p = project(order.state as OrderState);

  console.log(`order ${order.id}`);
  console.log(`  state       ${order.state}  (step ${p.step}/5, ${p.progressPct}%)`);
  console.log(`  buyer sees  "${p.message}"`);
  console.log(`  charged     ${p.charged ? "YES — money has left the buyer" : "no"}`);
  console.log(`  asset       ${order.symbol}  ${order.mint}`);
  console.log(`  ordered     $${formatUsdc(order.usdcAmountRaw)}`);
  if (order.mintedRaw !== null) {
    // Below the order amount: Circle's attestation fee comes out of the burn.
    console.log(
      `  bridged     $${formatUsdc(order.mintedRaw)} ` +
        `(fee ${order.usdcAmountRaw - order.mintedRaw} micro-USDC)`
    );
  }
  console.log(`  to wallet   ${order.solanaAddress}`);
  console.log(`  dest ATA    ${order.destAta}`);
  console.log(`  attempts    ${order.attempts}, next at ${order.nextAttemptAt.toISOString()}`);

  if (order.deliveredRaw > 0n) {
    console.log(
      `  DELIVERED   ${order.deliveredRaw} raw ` +
        `(~${uiSharesFromRaw(order.deliveredRaw, order.decimals, 1).toFixed(8)} unscaled)`
    );
  }
  if (order.refundedRaw > 0n) console.log(`  REFUNDED    $${formatUsdc(order.refundedRaw)} USDC`);
  if (order.failureCode) {
    console.log(`  failure     ${order.failureCode}`);
    console.log(`              ${order.failureDetail ?? ""}`);
  }

  if (order.burnTxHash) console.log(`  burn        ${baseExplorerUrl(order.burnTxHash)}`);
  if (order.mintSignature) console.log(`  cctp mint   ${explorerUrl(order.mintSignature)}`);
  if (order.cctpNonce) console.log(`  cctp nonce  ${order.cctpNonce}`);

  if (order.delivery) {
    console.log(`\n  delivery ${order.delivery.kind}`);
    console.log(`    floor     ${order.delivery.minOutRaw} raw`);
    console.log(`    dest      ${order.delivery.destAta}`);
    for (const a of order.delivery.attempts.sort((x, y) => x.attempt - y.attempt)) {
      console.log(`    attempt ${a.attempt}  ${a.status}`);
      console.log(`      sig     ${a.signature}`);
      // The pair that makes double-paying impossible. See lib/nonce.ts.
      console.log(`      nonce   ${a.nonceAccount} @ ${a.nonceValue}`);
      if (a.observedOutRaw !== null) console.log(`      moved   ${a.observedOutRaw} raw`);
      if (a.onChainError) console.log(`      error   ${a.onChainError}`);
    }
  }

  console.log(`\n  timeline`);
  for (const e of order.events) {
    const when = e.createdAt.toISOString().slice(11, 19);
    console.log(
      `    ${String(e.seq).padStart(2)} ${when} ${e.kind.padEnd(24)} ` +
        `${e.fromState ?? "—"} → ${e.toState}`
    );
    if (e.data) {
      const compact = e.data.length > 150 ? `${e.data.slice(0, 150)}…` : e.data;
      console.log(`       ${compact}`);
    }
  }
}

async function listAll(): Promise<void> {
  const orders = await db.order.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  if (orders.length === 0) return console.log("No orders yet.");
  for (const o of orders) {
    console.log(
      `${o.id.slice(0, 10)}  ${o.state.padEnd(22)} ${o.symbol.padEnd(6)} ` +
        `$${formatUsdc(o.usdcAmountRaw).padStart(6)}  ${o.createdAt.toISOString().slice(0, 19)}` +
        (o.failureCode ? `  ${o.failureCode}` : "")
    );
  }
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
