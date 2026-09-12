<!-- Open at: https://github.com/p2pdotme/payment-integrators/issues/new
     Template: "New integrator proposal"
     CONTRIBUTING asks for this BEFORE the PR, so maintainers can sanity-check fit. -->

Title: New integrator proposal: stocks.me (fiat -> tokenized US equities on Solana)

## What product this integrator serves

stocks.me lets someone in India, Brazil or Indonesia buy tokenized US equities
(xStocks: AAPLx, TSLAx, NVDAx, SPYx) with local fiat over UPI or PIX, and
receive the equity token in their own Solana wallet. They sign one gasless Base
transaction and nothing on Solana.

Built for the Solana Foundation "Stocklana" hackathon (Sept 11-18 2026).

## Why the existing integrators do not fit

ShowdownCheckoutIntegrator is the closest and this contract is derived from it —
same CCTP V2 onramp leg, same UserProxy pattern, same fail-closed bridge
handling. The difference is what the buyer ends up holding.

Showdown ramps fiat into **USDC that the user controls**, so the CCTP mint *is*
the delivery and it names the user's own token account. We ramp fiat into a
**third-party asset delivered by an off-chain swap**, which changes two things:

1. The CCTP mintRecipient is a fixed treasury token account, not the buyer's.
   CCTP reverts on the Solana side if the recipient account does not exist, so a
   per-user recipient is a permanent-loss hazard — Showdown carries a 7-day
   `userRescueStuckBridge` path for exactly that. A treasury account created
   once at setup makes the failure structurally unreachable.

2. The buyer's Solana **wallet**, the chosen stock id, and a `ref` binding the
   order to one off-chain delivery record ride in a `StockDeliveryRequested`
   event instead. The contract never needs to know anything about the equity, so
   a new listing needs `setStockEnabled`, not a redeploy.

UsdcDirectCheckoutIntegrator is fiat -> USDC on Base with no bridge.
MarketplaceCheckoutIntegrator delivers an on-chain product via ICheckoutClient
on Base. Neither covers an off-chain Solana delivery leg.

## Anything non-standard

- **Receipt mode.** CCTP burns only Circle-issued USDC, and the Base Sepolia
  Diamond settles in a mock token whose `burnLimitsPerMessage == 0`. A naive
  testnet deployment therefore never exercises CCTP at all. So the contract
  separates the settlement token from the burn token: on Sepolia it burns an
  equal amount from a pre-funded reserve of real Circle testnet USDC. It is
  derived (`bridgeReserveToken != usdc`), not configurable, and the deploy
  script refuses it on mainnet where the two are the same address.

- **One-way only.** No offramp, so no `reconcile`, no sell path, no relayer.

- **No KYC tiers.** Showdown needs them because it hands over fungible USDC. We
  deliver a specific equity to a specific pinned wallet, so the control is an
  immutable $50 per-transaction ceiling rather than an attested limit.

- **Fast Transfer by default** (finality 1000, maxFeeBps 2). Measured 1.3 bps on
  a live Base Sepolia burn, so the frontend quotes the net amount.

## Status

Already written, deployed to Base Sepolia, and the CCTP leg proven end to end
with a real burn. Happy to restructure anything before opening the PR.

- 41 tests, 100% lines / 86.76% branches
- Cross-integrator conformance suite passes with no new divergences
- Slither: no high-severity findings
- Base Sepolia -> Solana devnet demonstrated: burn, attestation in 12.7s,
  `receive_message`, 1.99974 USDC received
