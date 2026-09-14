/**
 * Turn a bare 4-byte revert selector into a name.
 *
 * A selector with no ABI behind it is the least useful error a chain can give
 * you, and both the Diamond and our own integrator throw custom errors that
 * viem cannot decode unless the exact error is in the ABI it was handed. This
 * hashes every error name we know about — ours, plus the full list the P2P SDK
 * ships in `contractErrors` — and reports the match.
 *
 *   npm run decode -- 0x194bd314
 */
import { toFunctionSelector } from "viem";

/** Our own integrator's errors, from StocksIntegrator.sol. */
const OURS = [
  "OnlyDiamond()",
  "OnlyOwner()",
  "OnlySelf()",
  "InvalidAddress()",
  "InvalidAmount()",
  "InvalidSolanaRecipient()",
  "InvalidRef()",
  "StockNotEnabled()",
  "OrderAlreadyFulfilled()",
  "UnexpectedRecipient()",
  "AlreadyBridged()",
  "NotFulfilled()",
  "RescueTooEarly()",
  "TxLimitExceeded()",
  "DailyLimitExceeded()",
  "AboveCeiling()",
  "InvalidFinalityThreshold()",
  "InsufficientUnreserved()",
];

async function diamondErrorNames(): Promise<string[]> {
  // Read the names straight out of the SDK rather than transcribing them — the
  // list is long and a typo produces a silent non-match, which is the same
  // symptom as not knowing the error at all.
  try {
    const mod = (await import("@p2pdotme/sdk/orders")) as unknown as {
      contractErrors?: Record<string, string>;
    };
    return Object.keys(mod.contractErrors ?? {}).map((n) => `${n}()`);
  } catch {
    return [];
  }
}

/** Errors that carry arguments, so the bare `Name()` hash would miss them. */
const WITH_ARGS = [
  "AmountBelowMinimum(uint256,uint256)",
  "AmountAboveMaximum(uint256,uint256)",
  "DailyLimitReached(uint256,uint256)",
  "InsufficientBalance(uint256,uint256)",
  "CurrencyMismatch(bytes32,bytes32)",
  "OrderStatusInvalid(uint8,uint8)",
];

async function main(): Promise<void> {
  const wanted = (process.argv[2] ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{8}$/.test(wanted)) {
    throw new Error(`Pass a 4-byte selector, e.g. npm run decode -- 0x194bd314`);
  }

  const candidates: { source: string; sig: string }[] = [
    ...OURS.map((sig) => ({ source: "StocksIntegrator", sig })),
    ...(await diamondErrorNames()).map((sig) => ({ source: "P2P Diamond", sig })),
    ...WITH_ARGS.map((sig) => ({ source: "guess (with args)", sig })),
  ];

  const hits = candidates.filter((c) => {
    try {
      return toFunctionSelector(c.sig).toLowerCase() === wanted;
    } catch {
      return false;
    }
  });

  if (hits.length === 0) {
    console.log(`No match for ${wanted} among ${candidates.length} known errors.`);
    console.log(
      `\nThat means it is an error neither our contract nor the SDK's list\n` +
        `declares — most likely one that carries arguments, since only the bare\n` +
        `\`Name()\` form is hashed here. Try https://openchain.xyz/signatures?query=${wanted}`
    );
    process.exitCode = 1;
    return;
  }

  for (const h of hits) console.log(`${wanted}  ${h.sig}   [${h.source}]`);
}

main().catch((e: Error) => {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = 1;
});
