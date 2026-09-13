/**
 * Check an order's claim against the chain, not against our own records.
 *
 * The database says an order was delivered because `lib/deliver.ts` read a
 * ledger delta and wrote it down. That is the right way to decide, but it is
 * still our own software marking its own homework. This script asks Solana
 * directly: does the buyer's token account exist, is it the one we derived, and
 * does it hold what we say we sent?
 *
 * Worth having for the same reason the delta check exists at all — the failure
 * this catches is a successful-looking transaction that delivered into an
 * account nobody owns, and no amount of internal bookkeeping would reveal it.
 *
 *   npm run verify:delivery                 # the most recent delivered order
 *   npm run verify:delivery -- <order-id>
 */
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, getAccount } from "@solana/spl-token";
import { db, applyPragmas } from "../lib/db.js";
import { connection, explorerUrl } from "../lib/solana.js";
import { stockAta, readMintSafety } from "../lib/token2022.js";
import { effectiveMultiplier, uiSharesFromRaw } from "../lib/money.js";

async function main(): Promise<void> {
  await applyPragmas();

  const wanted = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const order = wanted
    ? await db.order.findUnique({ where: { id: wanted } })
    : await db.order.findFirst({
        where: { deliveredRaw: { gt: 0n } },
        orderBy: { updatedAt: "desc" },
      });

  if (!order) {
    console.log("No delivered orders to check.");
    return;
  }

  const conn = connection();
  const mint = new PublicKey(order.mint);
  const buyer = new PublicKey(order.solanaAddress);

  console.log(`order ${order.id.slice(0, 16)}  state ${order.state}`);
  console.log(`  buyer  ${buyer.toBase58()}`);
  console.log(`  mint   ${mint.toBase58()}  (${order.symbol})`);

  const problems: string[] = [];

  // 1. Re-derive independently. A disagreement means the derivation changed
  //    under us, and everything downstream would have gone to the wrong place.
  const derived = stockAta(mint, buyer);
  const matches = derived.toBase58() === order.destAta;
  console.log(`\n  derived ATA   ${derived.toBase58()}`);
  console.log(`  stored ATA    ${order.destAta}  ${matches ? "✓ match" : "✗ MISMATCH"}`);
  if (!matches) problems.push("the stored destination does not match a fresh derivation");

  // 2. The account must be owned by TOKEN-2022, not the classic program. An
  //    ATA derived with the wrong program id is a valid-looking address that
  //    nobody owns — the exact failure lib/token2022.ts exists to prevent.
  const info = await conn.getAccountInfo(derived);
  if (!info) {
    problems.push("the destination account does not exist on chain");
    console.log(`  on chain      MISSING`);
  } else {
    const ownedBy2022 = info.owner.equals(TOKEN_2022_PROGRAM_ID);
    console.log(
      `  owner program ${info.owner.toBase58()} ${ownedBy2022 ? "✓ Token-2022" : "✗ NOT Token-2022"}`
    );
    if (!ownedBy2022) problems.push("the destination is not a Token-2022 account");
  }

  // 3. The balance. Our record is a claim; this is the fact.
  if (info) {
    const account = await getAccount(conn, derived, "confirmed", TOKEN_2022_PROGRAM_ID);
    const safety = await readMintSafety(conn, mint);
    const multiplier = safety.scaledUiAmount ? effectiveMultiplier(safety.scaledUiAmount) : 1;

    console.log(`\n  we recorded   ${order.deliveredRaw} raw`);
    console.log(`  chain holds   ${account.amount} raw`);
    console.log(
      `  displayed as  ${uiSharesFromRaw(account.amount, order.decimals, multiplier).toFixed(8)} ` +
        `${order.symbol}  (multiplier ${multiplier})`
    );

    if (account.amount < order.deliveredRaw) {
      // Not automatically a fault: the buyer may have moved or sold since. But
      // it is the one case worth a human's eyes, so say so rather than passing.
      problems.push(
        `the account holds less than we recorded delivering — either the buyer moved ` +
          `it, or we recorded a delivery that did not happen`
      );
    }
    if (account.isFrozen) problems.push("the destination account is frozen");
    console.log(`  frozen        ${account.isFrozen ? "YES" : "no"}`);
    console.log(`\n  ${explorerUrl(derived.toBase58(), "address")}`);
  }

  console.log(`\n${"═".repeat(56)}`);
  if (problems.length === 0) {
    console.log(`✅ The chain agrees: ${order.symbol} is in the buyer's own account.`);
  } else {
    console.log(`⚠ ${problems.length} problem(s):`);
    for (const p of problems) console.log(`   - ${p}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
