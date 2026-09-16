/**
 * Why has this order not moved?
 *
 * Compares three sources that must agree and usually do not when something is
 * stuck: our database, the Diamond's view of the P2P order, and our
 * integrator's own session. Reading only one of them produces a confident wrong
 * answer — the widget can say "payment complete" while the Diamond still has
 * the order open, and our row can sit in AWAITING_FIAT while the chain has
 * already settled.
 *
 *   npm run diagnose                 # the most recent order
 *   npm run diagnose -- <id-prefix>
 */
import { createPublicClient, http, getAddress, parseAbi, type Hex } from "viem";
import { base, baseSepolia } from "viem/chains";
import { db, applyPragmas } from "../lib/db.js";
import { optionalEnv, requireEnv, isMainnet } from "../lib/env.js";
import { INTEGRATOR_ABI, integratorAddress, findDeliveryRequest } from "../lib/base.js";
import { formatUsdc } from "../lib/money.js";
import { baseExplorerUrl } from "../lib/solana.js";

/**
 * The Diamond's order record.
 *
 * Status is the field that matters: the P2P flow is PLACED → ACCEPTED → PAID →
 * COMPLETED, and only the last one triggers our `onOrderComplete`.
 */
const DIAMOND_ABI = parseAbi([
  "function getOrder(uint256 _orderId) view returns (uint8 status, address user, address integrator, uint256 amount, uint256 fiatAmount, bytes32 currency, uint256 circleId, address recipientAddr)",
]);

const STATUS = [
  "NONE",
  "PLACED — waiting for a merchant to accept",
  "ACCEPTED — merchant assigned, waiting for your payment",
  "PAID — you marked it paid, waiting for the merchant to confirm",
  "COMPLETED — settled, our contract should have fired",
  "CANCELLED",
  "DISPUTED",
  "EXPIRED",
];

async function main(): Promise<void> {
  await applyPragmas();

  const wanted = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const order = wanted
    ? await db.order.findFirst({ where: { id: { startsWith: wanted } } })
    : await db.order.findFirst({ orderBy: { createdAt: "desc" } });

  if (!order) return console.log("No orders.");

  const chain = isMainnet() ? base : baseSepolia;
  const client = createPublicClient({
    chain,
    transport: http(optionalEnv("BASE_RPC_URL") ?? chain.rpcUrls.default.http[0]),
  });

  console.log(`order    ${order.id.slice(0, 16)}`);
  console.log(`  our state   ${order.state}`);
  console.log(`  amount      $${formatUsdc(order.usdcAmountRaw)}`);
  console.log(`  p2p order   ${order.p2pOrderId ?? "none"}`);
  console.log(`  ref         ${order.ref}`);

  // ── What the Diamond thinks ─────────────────────────────────────────
  if (order.p2pOrderId) {
    const diamond = getAddress(requireEnv("DIAMOND_ADDRESS"));
    try {
      const o = await client.readContract({
        address: diamond,
        abi: DIAMOND_ABI,
        functionName: "getOrder",
        args: [BigInt(order.p2pOrderId)],
      });
      const [status, user, integrator, amount, , , , recipientAddr] = o;
      console.log(`\nDiamond`);
      console.log(`  status      ${STATUS[Number(status)] ?? `unknown (${status})`}`);
      console.log(`  amount      $${formatUsdc(amount)}`);
      console.log(`  placed by   ${user}`);
      console.log(`  integrator  ${integrator}`);
      console.log(`  recipient   ${recipientAddr}`);
      if (recipientAddr.toLowerCase() !== integratorAddress().toLowerCase()) {
        console.log(
          `  ⚠ recipient is NOT our integrator — onOrderComplete would revert with ` +
            `UnexpectedRecipient`
        );
      }
    } catch (e) {
      console.log(`\nDiamond read failed: ${(e as Error).message.split("\n")[0]}`);
    }
  }

  // ── What our own contract thinks ────────────────────────────────────
  if (order.p2pOrderId) {
    try {
      const s = await client.readContract({
        address: integratorAddress(),
        abi: INTEGRATOR_ABI,
        functionName: "getSession",
        args: [BigInt(order.p2pOrderId)],
      });
      console.log(`\nStocksIntegrator session`);
      console.log(`  fulfilled   ${s.fulfilled}`);
      console.log(`  bridged     ${s.bridged}`);
      console.log(`  cancelled   ${s.cancelled}`);
      console.log(`  amount      $${formatUsdc(s.amount)}`);
      if (!s.fulfilled) {
        console.log(
          `  → onOrderComplete has NOT run. The Diamond has not completed this order yet.`
        );
      }
    } catch (e) {
      console.log(`\nSession read failed: ${(e as Error).message.split("\n")[0]}`);
    }
  }

  // ── Has the event we watch for appeared? ────────────────────────────
  let fromBlock = 0n;
  if (order.p2pPlaceTxHash) {
    try {
      const r = await client.getTransactionReceipt({ hash: order.p2pPlaceTxHash as Hex });
      fromBlock = r.blockNumber;
    } catch {
      /* fall back to a look-back below */
    }
  }
  if (fromBlock === 0n) {
    const latest = await client.getBlockNumber();
    fromBlock = latest > 5_000n ? latest - 5_000n : 0n;
  }

  const found = await findDeliveryRequest(order.ref as Hex, fromBlock);
  console.log(`\nStockDeliveryRequested (what the worker waits for)`);
  if (found) {
    console.log(`  FOUND       $${formatUsdc(found.usdcAmountRaw)} in ${found.txHash}`);
    console.log(`  ${baseExplorerUrl(found.txHash)}`);
    console.log(`  → the worker should pick this up on its next pass`);
  } else {
    console.log(`  not emitted yet (searched from block ${fromBlock})`);
    console.log(
      `  → nothing is wrong with our side. The order is waiting on the P2P\n` +
        `    network: a merchant has to confirm they received your payment\n` +
        `    before the Diamond completes it and our contract fires.`
    );
  }

  if (order.p2pPlaceTxHash) {
    console.log(`\nplacement  ${baseExplorerUrl(order.p2pPlaceTxHash)}`);
  }
}

main()
  .catch((e: Error) => {
    console.error(`\n❌ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
