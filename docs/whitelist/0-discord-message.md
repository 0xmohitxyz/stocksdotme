<!-- Paste into Discord. Fits one message (under 2000 chars). -->

Hey — building **stocks.me** for the Solana Foundation Stocklana hackathon (ends Sept 18), using P2P for the fiat leg. Flagging it before I open anything, plus a few questions.

**What it is:** pay local fiat (UPI/PIX) → receive a tokenized US equity (AAPLx, TSLAx, NVDAx, SPYx) in your own Solana wallet. One gasless Base tx, nothing signed on Solana.

**Derived from ShowdownCheckoutIntegrator** — same CCTP V2 leg, same UserProxy, same fail-closed bridge handling. One deliberate difference: Showdown ramps into USDC the user controls, so the mint *is* the delivery and names their token account. We ramp into a third-party asset delivered by an off-chain swap, so the CCTP `mintRecipient` is a fixed treasury account and the buyer's wallet + stock id + a `ref` ride in an event instead. CCTP reverts on the Solana side if the recipient doesn't exist — the permanent-loss case Showdown carries `userRescueStuckBridge` for — and a treasury account created once makes it unreachable.

**Deployed to Base Sepolia, CCTP proven end to end:**
`0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27`
2 USDC burned → attestation 12.7s → `receive_message` on devnet → 1.99974 received (1.3 bps fee).
41 tests, 100% lines / 86.8% branches, conformance clean, slither no highs.

**Questions:**
1. OK to open the "New integrator proposal" issue + PR? Branch is ready on my fork.
2. Which `circleId` on Base Sepolia?
3. Realistic turnaround for a **Sepolia** whitelist? Docs say same-day — just sizing the remaining 5 days.

Two findings you may want regardless of us:
• Sepolia burns need receipt mode — the Diamond settles in GoofyGoober, which Circle won't burn. I burn an equal amount from a pre-funded reserve of real testnet USDC; derived from `bridgeReserveToken != usdc`, refused on mainnet. Happy to upstream it.
• `receive_message` **doesn't fit a legacy Solana tx** — V2 message + 18 accounts ≈ 1264 bytes vs the 1232 cap. Needs an Address Lookup Table (866 with one).
