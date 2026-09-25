# stocks.me — submission, limits, and what comes next

Written for: **you**, two days out. Everything here is either a decision to make
or a thing to do, in the order it matters.

Submissions close **18 September 2026, 4:00pm ET**. Required deliverable is
**one link** — GitHub, live demo, or video.

---

## 1. Which tracks we can actually win

| Track | Prize | Us |
| --- | --- | --- |
| **Main** (Solana Foundation) | $100,000 | **Submit.** Consumer applications is an explicit category, and the judging question — *"could this be a real app that people will actually use?"* — is the one thing we can answer with a working demo rather than a deck. |
| **Best Use of Pyth Market Data** | 3 months Pyth Pro | **Only if we fix the oracle**, see below. |
| Meteora DBC | $5,000 | No. We do not use bonding curves. |
| Clawpump | $5,000 | No. Token launch, not our product. |
| PreStocks | $5,000 | No. Pre-IPO tokens; a day of work to add, and a distraction. |
| Tessera | $6,000 | No. Same reason. |

**Do not chase the sponsor tracks.** Four of them want a protocol we do not use,
and bolting one on in two days would produce a worse main-track submission and a
weak sponsor one. The main track is $100k and it is the one we are actually
built for.

### The Pyth track is the one judgement call

We already carry Pyth feed ids for all four stocks in `lib/stocks.ts` — both the
24/7 token feed and the market-hours equity feed. We do **not** use them: Hermes
returned 401 on every price endpoint without credentials, and the equity feeds
are not pushed on-chain as sponsored accounts, so there was nothing to read.
`lib/oracle.ts` documents this and falls back to Jupiter's reference price.

The track wants *"live financial data doing real work."* Ours does real work —
it is the independent floor that stops us signing a bad fill — it just is not
Pyth's. **If you can get a Hermes key today**, swapping the source back is
maybe two hours in one file, and it makes the Pyth submission honest. If not,
skip the track. Claiming Pyth integration we do not have is the fastest way to
lose credibility with judges who will check.

---

## 2. What the app does today

Everything below runs on testnet (Base Sepolia + Solana devnet) and has been
done end to end with real value moving.

| | Status |
| --- | --- |
| **Buy stock with fiat** — UPI/PIX → AAPLx, TSLAx, NVDAx, SPYx in your own wallet | ✅ Proven. Real UPI payment → 0.0179 AAPLx delivered |
| **Buy USDC with fiat** — UPI/PIX → USDC on Solana | ✅ Built. One-to-one, no swap |
| **Sell stock → USDC** (stock-to-stablecoin) | ✅ Built. One signed transaction, seller pays no SOL |
| **Automatic refund** — USDC back if delivery fails | ✅ Proven for paused asset and frozen account |
| **Portfolio** — live value, read from chain | ✅ |
| **Order history + live progress** | ✅ Five steps, SSE with polling fallback |
| **Accounts** — email/phone, wallet created for you | ✅ Privy, both Solana and Base |
| **Light and dark** | ✅ Including the checkout widget |

Measured: CCTP bridge **~13 seconds**, Circle fee **1.3 bps**, whole purchase
under a minute from payment confirmation.

### What it cannot do

- **Sell stock → fiat.** Needs a sell path in the contract, a redeploy, and a
  *second* whitelist request. Not reachable by Thursday. See §6.
- **Anything on Base for the user.** `treasuryUsdcAta` and the Solana domain are
  immutable in the deployed bytecode; every burn goes to Solana.
- **Mainnet.** Never run.

---

## 3. Current limits, and why each exists

| Limit | Value | Where it lives | Can we change it? |
| --- | --- | --- | --- |
| Per order | **$50** | `MAX_TX_LIMIT`, immutable bytecode | **No.** Not by us, not by a compromised owner key. This is the headline safety property |
| Per order, shipped | $50 | `txLimit`, owner setter | Down only, never up past $50 |
| Orders per day | **10** | `MAX_DAILY_TX_COUNT`, immutable | No |
| Orders per day, shipped | 10 | `dailyTxCountLimit` | Down only |
| CCTP fee ceiling | 10 bps | `MAX_BRIDGE_FEE_BPS`, immutable | No. Actual is 1.3 bps |
| Treasury spend | $500/hour | `HOURLY_SPEND_CAP_RAW` | Yes, code |
| Price impact | 150 bps per stock | `lib/stocks.ts` | Yes |
| Order size vs pool | 0.5% of liquidity | `maxOrderRawFor()` | Yes |
| Slippage asked | 75 bps | never Jupiter's 500 default | Yes |
| Burn reserve | whatever is funded | on-chain balance | Fund it |
| Order expiry | 2 hours | `ORDER_EXPIRY_MS` | Yes |

### ⚠ The daily limit is the one that will bite during a demo

`userBuyStock` counts orders per `msg.sender`, and we place every order from one
hot wallet — so the contract's "10 per user per day" is **10 for everyone
combined**. We hit it twice while testing, the second time as a bare
`0x194bd314` revert.

**Before the demo:** check `npm run limit:raise -- --show`. If `remaining today`
is low, either wait for 00:00 UTC or add a placer wallet — the code already
supports a pool via `PLACER_PRIVATE_KEYS`, and each wallet adds 10 orders a day.

The real fix is keying the counter on the buyer's Solana wallet, which needs a
redeploy. Privy already gives every buyer a Base wallet, so placing from *theirs*
would fix it properly — see §6.

---

## 4. Do we need liveness and passport verification?

**Short answer: no, and adding it would make the submission worse.**

The P2P SDK ships both — `liveness` on `<Checkout>` for a simple-KYC check, and
`@p2pdotme/sdk/zkkyc` for Reclaim and ZKPassport proofs. Neither is wired up.
Here is the reasoning, because a judge may well ask.

**Why we do not need liveness.** It gates orders for integrators who enable it
on-chain, and it exists to raise limits. Our limit is $50, fixed in bytecode and
unraisable. A liveness check that cannot unlock anything is friction with no
payoff — and the friction lands on exactly the person this product is for, who
has no crypto and no patience for a selfie flow.

**Why ZKPassport is genuinely interesting, and still not now.** xStocks are
geo-restricted and not available to US persons. Today we handle that with a
disclosure, which is the weakest possible answer. Proving "not a US person"
without storing a passport is a *much* better one, and it is the single most
compelling thing we could add after the hackathon. But it is a day of work
against an SDK we have not touched, it sits in front of the buy flow where a
failure kills the demo, and shipping it half-working is worse than a disclosure
that is honest.

**What to say if asked:** "Compliance is handled by a $50 cap we cannot raise,
plus disclosure. The right answer is ZKPassport — prove not-a-US-person without
storing PII — and the SDK is already in the dependency tree. We chose not to
ship it half-done for a demo."

That answer is stronger than a half-built KYC flow, because it shows you know
what the real answer is.

---

## 5. Demo preparation

Shot list, recording setup, and what must never appear on screen:
[LAUNCH.md](LAUNCH.md) §10. The script below is what you say over it.

### The 60-second script

> Someone in Delhi wants to own Apple. Today that means a US brokerage account,
> or an exchange, or dollars they do not have.
>
> *(sign in with email)* No wallet, no seed phrase. We make one.
>
> *(pick Apple, $10)* Ten dollars. It quotes about nine hundred and sixty rupees
> — the network's peers set the real rate.
>
> *(pay with UPI)* That is a normal UPI payment to a normal merchant. The rupees
> never touch us.
>
> *(progress bar runs)* Behind this: the payment settles as USDC on Base, bridges
> to Solana through Circle in about thirteen seconds, and we buy the stock and
> deliver it in a single transaction — so there is no moment where we are holding
> it.
>
> *(portfolio)* Point-oh-three AAPLx, in a wallet only they can spend from.
>
> And if the purchase had failed after they paid, the dollars come back as USDC
> automatically. An order ends in stock or in USDC, never in nothing.

### Rehearse this, in this order

1. **Check capacity.** `npm run limit:raise -- --show`. Need at least 3 orders.
2. **Check the reserve.** `npm run fund:reserve -- --check`. Must cover the
   demo order — an empty reserve settles as zero and the buyer loses the money.
3. **Check readiness.** `npm run readiness`. Expect 21/21.
4. **Both processes running.** `npm run worker` and `npm run start`. The worker
   dying is the single most likely demo failure — an order will sit at
   "Scan the QR" forever and look broken. It has happened twice.
5. **One full run at the demo hour**, on the demo network. Prices come from a
   live feed and the US market being shut changes the warnings shown.
6. **Record it.** A recording is the deliverable if the wifi fails.

### Have these ready to show

- **The refund.** `npm run chaos -- --scenario paused --to <wallet>` pauses the
  asset mid-order and the buyer gets USDC back automatically. This is the answer
  to *"what if it breaks after I have paid"*, and every judge asks it.
- **`npm run readiness`.** It probes live chain state and reports what it cannot
  verify as unverified. Judges have seen a lot of claims; a tool that tells on
  itself is unusual.
- **The double-payment argument.** README has it in full. It is the strongest
  technical thing here and nobody will find it unless you point at it.

### Do not demo

- Mainnet. It has never run.
- Selling on a wallet with no holdings.
- A fresh order if the daily limit is spent.

---

## 6. What comes after

In the order I would build them.

**1. Place from the buyer's own Base wallet.** Privy already creates one. This
makes the contract's daily limit per-buyer as intended, removes the platform-wide
cap entirely, and removes our hot wallet from the critical path. Biggest win for
the least work.

**2. Sell stock → fiat.** The obvious missing half. Needs `userSellStock` in the
contract, a redeploy, and a second whitelist request. Showdown already proves
the Diamond supports offramps, so this is a known quantity rather than research.

**3. ZKPassport geo-proof.** Replaces a disclosure with a proof. See §4.

**4. More stablecoins.** Stock-to-stablecoin works for USDC; USDT and PYUSD are
registry entries plus a route, now that the token program is carried per asset.

**5. Pyth on-chain.** With a key, the oracle floor becomes genuinely independent
of Jupiter instead of a different pipeline from the same vendor. `lib/oracle.ts`
is honest about that gap today.

**6. Recurring buys.** "₹2,000 of Apple every month" fits the audience better
than one-off trades, and the pipeline already runs unattended.

**7. Postgres and a real queue.** SQLite and a polling worker are right for one
machine and wrong for ten. The schema is already portable.

---

## 7. Submission checklist

- [ ] `npm run check` passes
- [ ] `npm run readiness` reports 21/21
- [ ] One full purchase recorded, at the demo hour
- [ ] Refund scenario recorded
- [ ] README front page reads well — it is the first thing a judge sees
- [ ] Repo public, or judges cannot open it
- [ ] Demo video uploaded and linked
- [ ] Submission form: GitHub link + video link
- [ ] Decide on Pyth (§1) and do not claim it either way unless true

One thing worth saying in the submission text, because it is the truest thing
about this project: **the fiat leg is live on a whitelisted integrator, and the
whole delivery path has been proven with real value moving.** Most hackathon
entries are a demo of an idea. This is a demo of a thing that works, with the
parts that do not work named.
