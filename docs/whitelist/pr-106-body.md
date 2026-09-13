## What this PR does

`StocksIntegrator` is an onramp from local fiat to a **tokenized US equity on
Solana**. The user pays INR or BRL on the P2P network; the Diamond settles USDC
on the integrator; the integrator burns it via Circle CCTP V2 to a fixed
treasury token account on Solana. An off-chain worker then swaps that USDC into
an [xStock](https://xstocks.fi) (AAPLx, TSLAx, NVDAx, SPYx) and delivers it to
the buyer's own Solana wallet. The user signs **one gasless Base transaction**
and nothing on Solana, ever.

The onramp leg is the same shape as `ShowdownCheckoutIntegrator`, which
pioneered fiat → USDC-on-Solana here, and this contract is derived from it. The
difference is what the buyer ends up holding, and that changes one substantive
thing: **the CCTP `mintRecipient` is a fixed treasury account, not the buyer's.**

That is deliberate. CCTP reverts on the Solana side if the `mintRecipient` token
account does not exist, and a burn naming a non-existent account is permanently
unmintable — the USDC is gone from Base and can never appear on Solana. Showdown
carries `userRescueStuckBridge` with a 7-day delay for exactly that hazard. Our
recipient is an immutable treasury account created once at setup, so the failure
mode is structurally unreachable. The buyer's **wallet** rides in the
`StockDeliveryRequested` event as a delivery instruction instead, and the worker
derives their Token-2022 account when it delivers.

A consequence worth noting: the contract never needs to know anything about the
equity. It moves USDC. Which stock, at what price, with what slippage guard is
entirely off-chain, so a new listing needs no redeploy — only `setStockEnabled`.

`docs/integrators/stocksme.md` has the full rationale, including an honest note
that between the CCTP mint and the swap the USDC sits in an operator-controlled
treasury, which is why the `ref` field exists: it binds each on-chain order to
exactly one off-chain delivery record so the two ledgers can be reconciled by
anyone reading the event log.

## Type of change

- [x] New integrator
- [ ] Fix to an existing integrator
- [ ] Docs only
- [ ] Tooling / CI / config
- [ ] Other (explain):

## Linked issues

Discussed directly with the team on Discord ahead of this PR rather than via a
proposal issue. Happy to open one retroactively if you would rather have the
paper trail.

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

## Tests

- [x] Hardhat tests added/updated
- [x] ≥ 90% line coverage, ≥ 80% branch coverage on touched contracts
- [x] Tests cover: happy path, limit enforcement, access control, cancellation reversal
- [x] `npx hardhat test` passes locally

41 tests. Coverage on `StocksIntegrator.sol`: **100% lines, 86.76% branches,
100% functions.**

The tests drive the contract through `asDiamond()` (impersonate + fund) rather
than through `MockDiamond`, because MockDiamond guards its own state machine and
several of the paths worth testing — double cancel, cancel-then-complete across
a UTC midnight, a clamped delivery — are only reachable by calling the callbacks
directly, which is what a real Diamond can do.

## Docs

- [x] `docs/integrators/<name>.md` added/updated
- [x] Deploy script in `scripts/deploy-<name>.ts`
- [ ] README / INTEGRATORS table updated if relevant

The deploy script is at `scripts/local/deploy-stocks.ts`, alongside the other
per-integrator scripts in that directory. `docs/INTEGRATORS.md` is left for you
to update on whitelisting, per the "How this table is maintained" note.

## Whitelisting

- [x] I will open a Whitelist request after merge (or)
- [ ] This PR is not deploying anything

Already deployed on Base Sepolia and running:

| | |
| --- | --- |
| Integrator | `0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27` |
| `proxyImpl` | `0x85452590794e3Be0Ed6D2C5Ddf52e990D6F5b489` |
| `usdcThroughIntegrator` | **`false`** |
| Runtime bytecode hash | `0xb33b7ad23801500adaa98b6e2158c1a3dec206a56b2466dab4c52a5a7df03b1d` |

## Notes for reviewers

Three things that need eyes, in order.

**1. Receipt mode, and why it exists.** CCTP burns only Circle-issued USDC. The
Base Sepolia Diamond settles in `GoofyGoober` (`0x4095fE…`), and Circle's
TokenMinter reports `burnLimitsPerMessage(GG) == 0` — it will not burn it. Your
own Showdown docs hit this and conclude "deploy against a Diamond that settles
in real USDC to bridge for real", which is not available on Sepolia. A naive
testnet deployment therefore gives a live order flow whose bridge leg *always*
fails closed, meaning testnet never exercises CCTP at all — the one leg most in
need of exercising.

So the contract separates the **settlement** token from the **burn** token. When
they differ, `receiptMode` is true: settlement arrives as the mock and is
recorded as a receipt, while an equal amount is burned from a pre-funded reserve
of real Circle testnet USDC held by the integrator.

`receiptMode` is **derived, not configurable** — `bridgeReserveToken != usdc` —
and the deploy script refuses a mainnet deployment where the two differ. On
mainnet the Diamond settles in canonical USDC, the two are the same address, and
receipt mode is off and unreachable. This is the part I would most like a second
opinion on.

**2. Registration should be `usdcThroughIntegrator = false`.** The onramp pins
`recipientAddr = address(this)` inside `placeB2BOrder`, so completion already
routes the purchased USDC here without the flag — same arrangement as Showdown.
`onOrderComplete` asserts `recipientAddr == address(this)` and reverts
otherwise: a mismatch means the USDC is *not* here, so recording it would
reserve funds that never arrived.

**3. The pooled-reserve invariant.** `bridgeReserveToken.balanceOf(this) >=
unbridgedTotal` is what makes `withdrawUsdc`, `retryBridge` and
`userRescueStuckBridge` safe against each other. `withdrawUsdc` can only move
the surplus above `unbridgedTotal`, and `onOrderComplete` clamps the reserved
amount to what is actually unreserved rather than trusting the reported figure —
over-reserving would let one buyer's burn spend another's funds out of the
pooled balance. `_bridge` follows CEI, marking `bridged` and decrementing
`unbridgedTotal` before the external call.

Smaller notes:

- **The ceilings are immutable.** `MAX_TX_LIMIT` (50e6), `MAX_DAILY_TX_COUNT`
  (10) and `MAX_BRIDGE_FEE_BPS` (10) are constants; the owner setters revert
  with `AboveCeiling` past them, and so does the constructor. The owner can
  tighten but never loosen. That matters because a whitelisted integrator
  bypasses the protocol's own volume limits. Shipped tighter than the ceilings:
  $50/tx, 5/day.

- **No KYC tier system, deliberately.** Showdown needs one because it hands the
  user fungible USDC. This delivers a specific equity token to a wallet pinned
  at placement. The $50 ceiling is the control, and it is immutable rather than
  attested.

- **Fast Transfer ships configured.** `bridgeMinFinalityThreshold = 1000` *and*
  `bridgeMaxFeeBps = 2`. Fast needs both — raising only the fee leaves every
  burn on Standard, and raising only the threshold makes the burn unsatisfiable.
  Shipping them together removes a footgun with no error message.

- **The TokenMessenger address differs between Base mainnet
  (`0x28b5a0e9…`) and Base Sepolia (`0x8FE6B999…`).** Circle's docs page lists
  only the testnet set. The deploy script carries both as per-chain presets.

- **`StockDeliveryRequested` is emitted before the burn is attempted**, so the
  worker is driven even when the bridge fails closed. Delivery is gated on the
  CCTP mint landing, never on that event alone.

**Measured end to end on this deployment**, Base Sepolia → Solana devnet:
`depositForBurn` (Fast) → Circle attestation in ~13s → `receive_message` on
Solana → treasury credited. A 1 USDC burn delivered 0.99987, a fee of 130
micro-USDC = **1.3 bps**, matching Circle's published Fast rate. Worth flagging
for anyone reading Showdown's Standard default: **the frontend must quote the
net amount, not the order amount.**

One practical note: `receive_message` does **not** fit in a legacy transaction.
A CCTP V2 message is ~377 bytes and the instruction touches 18 unique accounts,
giving ~1264 against the 1232-byte limit. Dropping the compute-budget
instruction saves about 9 bytes, so there is no squeezing under — the account
keys must go into an Address Lookup Table, which brings the same transaction to
866. The 15 tabled accounts are fixed per (cluster, mint, source domain), so one
table serves every delivery. That is off-chain, but it is the kind of thing that
costs someone an afternoon.

CI has not run on this PR yet — I think it needs a maintainer to approve the
workflow run for a first-time contributor. Happy to fix anything it turns up.
