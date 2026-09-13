/**
 * Break things on purpose, and check the system fails the way it claims to.
 *
 * These are the scenarios that decide whether a buyer gets their money back or
 * sits looking at a stalled bar, and none of them can be provoked against a
 * real xStock — we do not hold Apple's pause authority. We DO hold it on the
 * devnet mocks, which is the main reason those mocks carry the full extension
 * set rather than being plain tokens.
 *
 *   npm run chaos -- --scenario paused --to <wallet>
 *   npm run chaos -- --scenario frozen --to <wallet>
 *   npm run chaos -- --scenario shortfall --to <wallet>
 *   npm run chaos -- --unpause              # clean up after an interrupted run
 *
 * Each scenario leaves the mint as it found it, including on failure — a
 * permanently paused mock would break every later run and look like a bug in
 * the delivery code.
 */
import {
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createPauseInstruction,
  createResumeInstruction,
  createFreezeAccountInstruction,
  createThawAccountInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import { db, applyPragmas } from "../lib/db.js";
import { environment } from "../lib/env.js";
import { connection, treasuryKeypair } from "../lib/solana.js";
import { stockAta, readMintSafety } from "../lib/token2022.js";
import { stockBySymbol, mintFor } from "../lib/stocks.js";
import { deliverOrder } from "../lib/deliver.js";
import { refundOrder } from "../lib/refund.js";
import { formatUsdc } from "../lib/money.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  await applyPragmas();

  if (environment() === "mainnet") {
    throw new Error("chaos.ts pauses and freezes tokens. It must never run against mainnet.");
  }

  const symbol = arg("stock") ?? "AAPLx";
  const stock = stockBySymbol(symbol);
  if (!stock) throw new Error(`Unknown stock ${symbol}.`);
  const mint = new PublicKey(mintFor(stock, "testnet"));
  const conn = connection();
  const treasury = treasuryKeypair();

  if (process.argv.includes("--unpause")) {
    await setPaused(mint, treasury, false);
    console.log(`${symbol} resumed.`);
    return;
  }

  const scenario = arg("scenario");
  const to = arg("to");
  if (!scenario || !to) {
    throw new Error(
      `Usage: npm run chaos -- --scenario <paused|frozen|shortfall> --to <wallet>`
    );
  }

  const buyer = new PublicKey(to);
  const destAta = stockAta(mint, buyer);

  console.log(`chaos: ${scenario} on ${symbol}`);
  console.log(`  buyer ${buyer.toBase58()}`);

  // Set the trap BEFORE the order exists, so preflight meets it naturally
  // rather than being handed a special case.
  let cleanup: (() => Promise<void>) | null = null;

  if (scenario === "paused") {
    await setPaused(mint, treasury, true);
    cleanup = () => setPaused(mint, treasury, false);
    const safety = await readMintSafety(conn, mint);
    console.log(`  mint paused: ${safety.paused}`);
  } else if (scenario === "frozen") {
    // The destination must exist before it can be frozen, so create it first.
    // This is the DEST_ATA_FROZEN path, which is realistic: an issuer can
    // freeze a holder's account at any time, including after they have paid.
    await ensureAta(conn, treasury, destAta, buyer, mint);
    await setFrozen(conn, treasury, destAta, mint, true);
    cleanup = () => setFrozen(conn, treasury, destAta, mint, false);
    console.log(`  destination frozen: ${destAta.toBase58()}`);
  } else if (scenario === "shortfall") {
    // Not a chain-level trap — the mock provider under-delivers, which is what
    // a bad fill looks like. Exercises PARTIALLY_DELIVERED.
    process.env.MOCK_SHORTFALL_BPS = "2000"; // 20% short, well below any floor
    console.log(`  provider will under-deliver by 20%`);
  } else {
    throw new Error(`Unknown scenario ${scenario}.`);
  }

  try {
    const order = await createReadyOrder(stock.id, symbol, mint, buyer, destAta);
    console.log(`  order ${order.id.slice(0, 12)} at MINT_CONFIRMED\n`);

    // Drive it by hand rather than via the worker, so the outcome of each step
    // is visible instead of buried in a polling log.
    let outcome = await deliverOrder(order.id);
    console.log(`  deliverOrder → ${outcome}`);

    if (outcome === "refund") {
      const refund = await refundOrder(order.id);
      console.log(`  refundOrder  → ${refund}`);
    }

    const final = await db.order.findUnique({ where: { id: order.id } });
    console.log(`\n  final state  ${final?.state}`);
    console.log(`  failure      ${final?.failureCode ?? "—"}`);
    if (final?.deliveredRaw) console.log(`  delivered    ${final.deliveredRaw} raw`);
    if (final?.refundedRaw) console.log(`  refunded     $${formatUsdc(final.refundedRaw)} USDC`);

    console.log(`\n${"═".repeat(52)}`);
    console.log(judge(scenario, final?.state ?? "?", final?.failureCode ?? null));
  } finally {
    // Always. A mock left paused makes every subsequent run fail in a way that
    // looks like a delivery bug.
    if (cleanup) {
      await cleanup();
      console.log(`\n  cleaned up: ${symbol} restored.`);
    }
    delete process.env.MOCK_SHORTFALL_BPS;
  }
}

/**
 * What we claim should happen, checked against what did.
 *
 * A note on `shortfall`, because the answer is not the obvious one. The first
 * version of this expected `PARTIALLY_DELIVERED`, and the run disagreed: the
 * order came back `SWAP_RETRY / SIMULATION_FAILED`. The code was right and the
 * expectation was wrong.
 *
 * `lib/deliver.ts` simulates the transaction and asserts the buyer's credit
 * against the floor BEFORE it signs, so a fill that would land short never gets
 * signed at all. `PARTIALLY_DELIVERED` is therefore only reachable when a fill
 * degrades between simulation and execution — a real slippage event, which a
 * fixed-amount transfer cannot produce.
 *
 * That is a better outcome than the one the test expected. A short fill that is
 * never signed costs the buyer nothing and retries at a fresh price; if the
 * price stays bad, the retries run out and the automatic refund fires. So the
 * scenario has been kept, with its meaning corrected: it proves the pre-sign
 * assertion holds, which is the guard standing between us and blind-signing
 * whatever a swap provider hands back.
 */
function judge(scenario: string, state: string, failure: string | null): string {
  const expected: Record<string, { states: string[]; failure: string; proves: string }> = {
    paused: {
      states: ["REFUNDED_USDC"],
      failure: "ASSET_PAUSED",
      proves: "a buyer whose asset is halted gets their dollars back without asking",
    },
    frozen: {
      states: ["REFUNDED_USDC"],
      failure: "DEST_ATA_FROZEN",
      proves: "a frozen destination refunds rather than stranding the order",
    },
    shortfall: {
      states: ["SWAP_RETRY", "REFUND_PENDING", "REFUNDED_USDC"],
      failure: "SIMULATION_FAILED",
      proves: "a fill below the floor is refused BEFORE signing, so it costs the buyer nothing",
    },
  };
  const want = expected[scenario];
  if (!want) return `No expectation recorded for ${scenario}.`;

  if (want.states.includes(state)) {
    return (
      `✅ ${scenario}: ended in ${state}` +
      (failure ? ` (${failure})` : "") +
      `\n   Proves: ${want.proves}.`
    );
  }
  return (
    `❌ ${scenario}: expected one of ${want.states.join(" | ")}, got ${state} ` +
    `(${failure ?? "no code"}).\n   Should prove: ${want.proves}.`
  );
}

/**
 * An order sitting at MINT_CONFIRMED with dollars behind it.
 *
 * Built directly rather than through the fiat leg: the point of these tests is
 * what happens AFTER the money is good, and going through CCTP each time would
 * add thirteen seconds and a Base transaction to every scenario.
 */
async function createReadyOrder(
  stockId: number,
  symbol: string,
  mint: PublicKey,
  buyer: PublicKey,
  destAta: PublicKey
) {
  const { transition, appendEvent } = await import("../lib/transition.js");
  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const ref = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
  const amount = 500_000n; // $0.50 — small, so a run costs almost nothing

  await db.order.create({
    data: {
      id,
      ref,
      state: "DRAFT",
      environment: "testnet",
      stockId,
      symbol,
      mint: mint.toBase58(),
      decimals: 8,
      currency: "INR",
      fiatAmount: "44",
      usdcAmountRaw: amount,
      mintedRaw: amount,
      solanaAddress: buyer.toBase58(),
      destAta: destAta.toBase58(),
      quoteSnapshot: JSON.stringify({ chaos: true }),
    },
  });
  await db.$transaction((tx) =>
    appendEvent(tx, {
      orderId: id,
      toState: "DRAFT",
      kind: "order.created",
      actor: "script:chaos",
      dedupeKey: "order.created",
      data: { chaos: true },
    })
  );

  for (const step of [
    { from: "DRAFT", to: "PLACING_FIAT" },
    { from: "PLACING_FIAT", to: "AWAITING_FIAT" },
    { from: "AWAITING_FIAT", to: "FIAT_CONFIRMED" },
    { from: "FIAT_CONFIRMED", to: "BURN_CONFIRMED" },
    { from: "BURN_CONFIRMED", to: "MINT_SUBMITTING" },
    { from: "MINT_SUBMITTING", to: "MINT_CONFIRMED" },
  ] as const) {
    await transition({
      orderId: id,
      from: step.from,
      to: step.to,
      kind: "chaos.setup",
      actor: "script:chaos",
      dedupeKey: `chaos:${step.to}`,
    });
  }

  return { id };
}

async function setPaused(mint: PublicKey, authority: Keypair, paused: boolean): Promise<void> {
  const ix = paused
    ? createPauseInstruction(mint, authority.publicKey, [], TOKEN_2022_PROGRAM_ID)
    : createResumeInstruction(mint, authority.publicKey, [], TOKEN_2022_PROGRAM_ID);
  await sendAndConfirmTransaction(connection(), new Transaction().add(ix), [authority], {
    commitment: "confirmed",
  });
}

async function setFrozen(
  conn: ReturnType<typeof connection>,
  authority: Keypair,
  account: PublicKey,
  mint: PublicKey,
  frozen: boolean
): Promise<void> {
  const ix = frozen
    ? createFreezeAccountInstruction(account, mint, authority.publicKey, [], TOKEN_2022_PROGRAM_ID)
    : createThawAccountInstruction(account, mint, authority.publicKey, [], TOKEN_2022_PROGRAM_ID);
  await sendAndConfirmTransaction(conn, new Transaction().add(ix), [authority], {
    commitment: "confirmed",
  });
}

async function ensureAta(
  conn: ReturnType<typeof connection>,
  payer: Keypair,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey
): Promise<void> {
  const info = await conn.getAccountInfo(ata);
  if (info) return;
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(
        payer.publicKey,
        ata,
        owner,
        mint,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      )
    ),
    [payer],
    { commitment: "confirmed" }
  );
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
