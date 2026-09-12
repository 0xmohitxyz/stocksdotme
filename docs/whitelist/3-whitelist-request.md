<!-- Open ONLY AFTER the PR is merged upstream.
     https://github.com/p2pdotme/payment-integrators/issues/new
     Template: "Whitelist request"
     Title: [Whitelist] stocks.me on baseSepolia

     Regenerate the on-chain values any time with:  npm run whitelist:data
     Do not hand-edit them; reviewers recompile and compare the bytecode hash. -->

## Integrator

- **Name**: StocksIntegrator (stocks.me)
- **Source path**: `contracts/integrators/stocksme/StocksIntegrator.sol`
- **Merged commit SHA**: `<FILL: short SHA of the merge commit on upstream main>`

## Deployment

- **Network**: `baseSepolia`
- **Deployed address**: `0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27`
- **Deployer address**: `0xBCefBF450ba98F187DdEF16a20F5540bE7816dC4`
- **Constructor args used**:
  1. diamond              `0xeb0BB8E3c014D915D9B2df03aBB130a1Fb44beb9`
  2. usdc (settlement)    `0x4095fE4f1E636f11A95820BA2bB87F335Bd1040d`
  3. tokenMessenger       `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA`
  4. bridgeReserveToken   `0x036CbD53842c5426634e7929541eC2318f3dCF7e`
  5. treasuryUsdcAta      `0x2f461201b71edb60e12fa0314b8142ce277546fec5db817996a7c555bd3e959c`
  6. solanaDomain         `5`
  7. txLimit              `50000000` (50 USDC)
  8. dailyTxCountLimit    `5`
- **Block / tx hash of deployment**: `<FILL: the contract-creation tx from`
  `https://sepolia.basescan.org/address/0xBCefBF450ba98F187DdEF16a20F5540bE7816dC4 >`

## Verification

- **Etherscan / Basescan link**: https://sepolia.basescan.org/address/0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27#code
- **Sourcify link** (optional):
- **Runtime bytecode hash**: `0xb33b7ad23801500adaa98b6e2158c1a3dec206a56b2466dab4c52a5a7df03b1d`
- **Pinned proxyImpl**: `0x85452590794e3Be0Ed6D2C5Ddf52e990D6F5b489`

## Operational params

- **Expected `circleId`(s)**: `<FILL: ask P2P which circle to use on baseSepolia>`
- **Owner address** (integrator owner): `0xBCefBF450ba98F187DdEF16a20F5540bE7816dC4`
- **Maintainer contact** (for incident response): `<FILL>`

## Pre-flight

- [x] Bytecode hash matches the merged commit
- [x] Etherscan source verified
- [ ] (mainnet only) Sepolia version has been live with successful E2E orders — n/a, this IS the Sepolia request
- [x] Any upstream allowlists have been set up — n/a, no external protocol dependency

## Notes

**Please register with `usdcThroughIntegrator = false`.** The onramp pins
`recipientAddr = address(this)` inside `placeB2BOrder`, so completion already
routes the purchased USDC to the integrator without the flag — the same
arrangement as `ShowdownCheckoutIntegrator`. `onOrderComplete` asserts
`recipientAddr == address(this)` and reverts otherwise: a mismatch means the
USDC is not here, so recording it would reserve funds that never arrived.

**What it does.** Buyers pay local fiat and receive a tokenized US equity in
their own Solana wallet. The integrator burns the settled USDC via CCTP V2
(domain 5, Fast Transfer) to a treasury token account pinned immutably at
deploy; an off-chain worker swaps that USDC into the chosen xStock and delivers
it to the buyer. The buyer's Solana wallet, the stock id, and a `ref` binding
the order to one off-chain delivery record are all pinned at placement and
emitted in `StockDeliveryRequested`.

**`receiptMode` is `true` on this deployment.** The Base Sepolia Diamond settles
in a mock token that Circle's TokenMinter will not burn
(`burnLimitsPerMessage == 0`), so the contract burns an equal amount from a
pre-funded reserve of real Circle testnet USDC held by the integrator. It is
derived (`bridgeReserveToken != usdc`), not configurable, and the deploy script
refuses it on mainnet.

**CCTP already demonstrated end to end on this configuration**: 2 USDC burned
on Base Sepolia, Circle attestation complete in 12.7 s, `receive_message`
executed on Solana devnet, 1.99974 USDC received in the treasury account (fee
260, = 1.3 bps).

Limits launch tighter than the immutable ceilings: $50/tx against a
`MAX_TX_LIMIT` of $50, and 5/day against a `MAX_DAILY_TX_COUNT` of 10.
