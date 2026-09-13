<!-- Paste into Discord. Kept under ~1800 chars so it lands as one message. -->

Hey — building **stocks.me** for the Solana Foundation Stocklana hackathon (ends Sept 18), using P2P for the fiat leg. Wanted to flag it before opening anything, and ask about whitelisting on Sepolia.

**What it is:** pay local fiat (UPI/PIX) → receive a tokenized US equity (AAPLx, TSLAx, NVDAx, SPYx) in your own Solana wallet. One gasless Base tx, nothing signed on Solana.

**It's derived from ShowdownCheckoutIntegrator** — same CCTP V2 onramp leg, same UserProxy pattern, same fail-closed bridge handling. One deliberate difference: Showdown ramps into USDC the user controls, so the mint *is* the delivery and names their own token account. We ramp into a third-party asset delivered by an off-chain swap, so the CCTP `mintRecipient` is a fixed treasury account and the buyer's wallet + stock id + a `ref` ride in an event instead. Reason: CCTP reverts on the Solana side if the recipient doesn't exist, so a per-user recipient is the permanent-loss case Showdown carries `userRescueStuckBridge` for. A treasury account created once makes it unreachable.

**Status — deployed to Base Sepolia and CCTP proven end to end:**
`0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27`
2 USDC burned → attestation in 12.7s → `receive_message` on devnet → 1.99974 USDC received (fee 1.3 bps).
41 tests, 100% lines / 86.8% branches, conformance suite clean, slither no highs.

**Three questions:**
1. Happy for me to open the "New integrator proposal" issue + PR? Branch is ready on my fork.
2. Which `circleId` should I use on Base Sepolia?
3. Realistic turnaround for a **Sepolia** whitelist? Docs say same-day is normal — just sizing the remaining 5 days.

Two notes you might care about regardless of us:
• Sepolia burns need receipt mode — the Diamond settles in GoofyGoober which Circle won't burn, so I burn an equal amount from a pre-funded reserve of real testnet USDC. Derived from `bridgeReserveToken != usdc`, refused on mainnet. Happy to upstream the pattern if useful.
• `receive_message` **doesn't fit in a legacy Solana tx** — a V2 message + 18 accounts is ~1264 bytes vs the 1232 cap. Needs an Address Lookup Table (866 bytes with one). Showdown's offramp direction won't hit this, but anything delivering on Solana will.

Full writeup in the PR when I open it. Thanks!
