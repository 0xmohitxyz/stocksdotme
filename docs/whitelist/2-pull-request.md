<!-- Open at:
     https://github.com/p2pdotme/payment-integrators/compare/main...0xmohitxyz:feat/stocks-integrator
     Title (mirrors the lead commit, under 72 chars):
       feat(integrator): add StocksIntegrator for stocks.me -->

## What this PR does

Adds `StocksIntegrator`, which lets someone pay local fiat (UPI, PIX) and
receive a **tokenized US equity in their own Solana wallet**. The Diamond
settles USDC on the integrator; the integrator burns it via CCTP V2 to a fixed
treasury account on Solana; an off-chain worker swaps that USDC into the chosen
xStock and delivers it to the buyer. The buyer signs one gasless Base
transaction and nothing on Solana.

Derived from `ShowdownCheckoutIntegrator` — same CCTP onramp leg, same
`UserProxy` pattern, same fail-closed bridge handling. It differs in that
Showdown ramps into USDC the user controls, so the mint *is* the delivery and
names the user's own token account, whereas this ramps into a third-party asset
delivered off-chain. So the CCTP `mintRecipient` is an immutable treasury token
account and the buyer's wallet rides in an event instead. That is deliberate:
CCTP reverts on the Solana side if the recipient does not exist, making a
per-user recipient a permanent-loss hazard that Showdown needs a 7-day rescue
path for. See `docs/integrators/stocksme.md` for the full rationale.

## Type of change

- [x] New integrator
- [ ] Fix to an existing integrator
- [ ] Docs only
- [ ] Tooling / CI / config
- [ ] Other (explain):

## Linked issues

Closes #<PROPOSAL_ISSUE_NUMBER>

## Security checklist (required for any contract change)

- [x] Reentrancy considered on every external function
- [x] `onOrderComplete` and `onOrderCancel` gated on `msg.sender == diamond`
- [x] No `delegatecall` to attacker-controlled addresses
- [x] No `selfdestruct`
- [x] No upgradeability primitives
- [x] Per-tx + daily limits enforced
- [x] All USDC movements use `SafeERC20`
- [x] Constructor parameters validated (`address(0)` checks)
- [x] Events emitted for every state-changing function
- [x] Uses canonical `UserProxy` (no fork)
- [x] Slither produces no high-severity findings

Slither reports two **medium** `incorrect-equality` findings and no high ones.
One is in the canonical `UserProxy` itself (`bal == 0`); ours is
`delivered == 0`, an intentional early return on a computed local rather than a
balance comparison, matching the same house pattern.

## Tests

- [x] Hardhat tests added/updated
- [x] >= 90% line coverage, >= 80% branch coverage on touched contracts
- [x] Tests cover: happy path, limit enforcement, access control, cancellation reversal
- [x] `npx hardhat test` passes locally

`StocksIntegrator.sol`: **100% lines, 86.76% branches, 100% functions**
(41 tests). Full suite 757 passing. Cross-integrator conformance passes with no
new divergences.

Two tests worth calling out:

- `validateOrder` **declines rather than reverts** when a limit is hit, because
  the Diamond reads a `false` return and a revert would surface as an opaque
  gateway failure.
- A settled order with an **unfunded burn reserve** records a zero delivery and
  does not attempt a burn. That is the real operational trap in receipt mode,
  and it was found on the live testnet deployment rather than in review.

## Docs

- [x] `docs/integrators/stocksme.md` added
- [ ] `docs/INTEGRATORS.md` row — will add on whitelisting, per that file's note

## Notes for reviewers

**Receipt mode.** CCTP burns only Circle-issued USDC, and the Base Sepolia
Diamond settles in a mock token whose `burnLimitsPerMessage == 0`, so a naive
testnet deployment never exercises CCTP at all. The contract therefore separates
the settlement token (`usdc`) from the burn token (`bridgeReserveToken`); when
they differ, an equal amount is burned from a pre-funded reserve of real Circle
testnet USDC. `receiptMode` is derived, not configurable, and
`scripts/local/deploy-stocks.ts` refuses a mainnet deployment where they differ.

**Register with `usdcThroughIntegrator = false`.** The onramp pins
`recipientAddr = address(this)`, so completion already routes the USDC here
without the flag — the same arrangement as Showdown. `onOrderComplete` asserts
that and reverts otherwise, because a mismatch means the USDC is not here and
recording it would reserve funds that never arrived.

**Live Base Sepolia deployment** at
`0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27`, with the CCTP leg demonstrated
end to end: 2 USDC burned, Circle attestation in 12.7 s, `receive_message` on
Solana devnet, **1.99974 USDC received** (fee 260 = 1.3 bps). It is not yet
whitelisted, so `userBuyStock` currently reverts at the Diamond — a whitelist
request follows once this merges.

One measured detail that may be worth propagating: `receive_message` does **not
fit in a legacy Solana transaction**. A CCTP V2 message is ~377 bytes and the
instruction touches 18 unique accounts, giving ~1264 bytes against the 1232-byte
limit; dropping the compute-budget instruction saves about 9 bytes, so the
account keys must move into an Address Lookup Table (which brings it to 866).
Showdown's offramp direction does not hit this, but anything delivering
`receive_message` on Solana will.
