# stocks.me

Buy tokenized US equities on Solana with local fiat. Someone in India pays
₹1,900 over UPI and AAPLx appears in their own Solana wallet. They never touch a
dollar, never open an exchange account, and never sign a transaction.

Built for [Stocklana](https://stocklana.xyz) (Solana Foundation, Sept 2026).

---

## What works today

Everything except the fiat leg, which is blocked on P2P.me whitelisting this
integrator — a human process, not code.

```
npm run readiness
```

is the honest answer at any moment. It probes live chain state and the database
rather than reading a checklist, and reports anything it cannot verify as
unverified rather than as done. Today it says 18/21.

**Proven end to end, on testnet, with real value moving:**

| Leg | Evidence |
| --- | --- |
| Base contract | Deployed, 4 stocks enabled, Fast Transfer configured |
| CCTP bridge | 1 USDC burned on Base Sepolia → attested by Circle → `receive_message` on Solana devnet. Fee 130 micro-USDC = **1.3bps**, matching Circle's published Fast rate |
| Swap + delivery | 273,749 raw TSLAx delivered into a buyer's own Token-2022 account, verified by ledger delta |
| Automatic refund | Paused asset and frozen destination both refund the buyer as USDC, without a human |
| Orchestration | The worker drives attest → mint → swap → deliver unattended |

**Blocked:** `userBuyStock` reverts with `0xa5fa8d2b` — the Diamond rejecting an
unregistered integrator. See [docs/whitelist/](docs/whitelist/).

---

## Run it

```bash
npm install
npx prisma migrate dev          # SQLite, no service to start
npm run nonce:create            # durable nonce pool on devnet

npm run worker                  # terminal 1 — drives every leg
npm run dev                     # terminal 2 — the web app
```

Then drive a real order without the fiat leg:

```bash
npm run dev:order -- --to <your-solana-wallet>
```

That performs a **real** CCTP burn on Base Sepolia and lets the worker take it
the rest of the way. Watch it at `http://localhost:3000/order/<id>`. Add
`--skip-burn` to spend treasury USDC directly and skip the ~13s bridge when you
are iterating on the swap.

```bash
npm run inspect                 # everything about the last order
npm run verify:delivery         # ask the chain, not our database
npm run chaos -- --scenario paused --to <wallet>
```

Full install, faucets and troubleshooting: [SETUP.md](SETUP.md). Putting it on
a public URL and recording a demo: [docs/LAUNCH.md](docs/LAUNCH.md). Changing
the contract, and why that is expensive: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

### Why SQLite

The plan called for Postgres. This machine has neither Postgres nor Docker, and
none of the correctness argument below depends on Postgres: every claim is a
version-guarded conditional `UPDATE`, not `FOR UPDATE SKIP LOCKED`, and the
anti-double-pay fence is unique constraints. The schema avoids enums and
`Decimal` so moving to Postgres is a provider swap and a migration.

---

## How it works

```
 browser ──POST /api/orders──▶ our Base hot wallet
                                    │ userBuyStock(stockId, $, solanaWallet, ref)
                                    ▼
                          StocksIntegrator (Base)
                                    │ ◀── P2P.me Diamond settles the fiat
                                    │
              emit StockDeliveryRequested   +   CCTP depositForBurn
                        │                          (domain 5, Fast, treasury ATA)
                        ▼                                   │
 ┌──────────────────── worker ───────────────────────────────▼──────────┐
 │ watch Base logs (≥2 confs) ── the ONLY source of truth for "paid"    │
 │ poll Circle Iris for the attestation                      ~13s       │
 │ submit receive_message on Solana → USDC in the treasury              │
 │ ONE atomic tx: [nonceAdvance, createAta, swap → BUYER'S ATA]  ~5s    │
 │ verify by ledger balance delta → DELIVERED                           │
 │ unrecoverable → automatic USDC refund to the buyer's wallet          │
 └──────────────────────────────────────────────────────────────────────┘
```

Three decisions worth stating.

**The buyer signs nothing.** Our hot wallet places the Base order; if the buyer
had to send it they would need an EVM wallet and Base gas, which is the exact
barrier this product removes. On Solana we pay the fees and create their token
account. All we ever need from them is a 32-byte address, which is why
[`components/WalletInput.tsx`](components/WalletInput.tsx) reads one rather than
pulling in a signing adapter.

**CCTP mints to our treasury, not the buyer.** A burn naming a non-existent
token account is permanently unmintable — the USDC is gone from Base and can
never appear on Solana. Our recipient is an immutable treasury account created
once at setup, so that failure mode is structurally unreachable. The buyer's
wallet rides in the event as a delivery instruction instead.

**Swap and delivery are one transaction.** Jupiter's `destinationTokenAccount`
means the stock lands in the buyer's account as part of the swap, so there is no
state in which we are holding it. This is why the code uses
`/swap/v1/swap-instructions` rather than Ultra or `/order`, which return a
prebuilt transaction and would cost us that atomicity, the durable nonce, and
the ability to simulate before signing.

---

## The part worth reading: never pay out twice

This is the strongest technical claim in the project, so here is the argument in
full. Four mechanisms, in order of importance.

**1. Every state change is a guarded conditional update.**
[`lib/transition.ts`](lib/transition.ts) is the only code permitted to write
`Order.state`:

```sql
UPDATE "Order" SET state = $to, version = version + 1
 WHERE id = $id AND version = $expected AND state IN ($allowedFrom)
```

Zero rows affected is **not an error**. It means someone else already did this —
a concurrent worker, a retried job — and the caller stops. Reporting it as
failure is what drives people to add "just retry it" loops.

**2. Durable nonce + `UNIQUE(nonceAccount, nonceValue)`.** A nonce's value
changes only when a transaction consuming it commits — *including when that
transaction fails*, because the runtime commits the advance either way to
prevent replay. With the unique constraint, **at most one transaction can ever
exist for a given nonce value.** A retry either rebroadcasts byte-identical
bytes (deduplicated on-chain by signature) or is refused by the database. There
is no third case.

**3. The signature is written ahead of the broadcast.** With a nonce the
signature is computable before sending, so the order is: build → simulate →
assert → sign → **persist signature and exact bytes** → broadcast. A crash
anywhere after that is recovered by looking the signature up on-chain, never by
signing again.

**4. Base is the only source of truth for "paid".** The checkout widget's
callback is a UI hint from a browser we do not control. The backend
independently reads `StockDeliveryRequested` at ≥2 confirmations and checks the
amount and `ref` before it will act.
[`POST /api/orders/:id/hints`](app/api/orders/[id]/hints/route.ts) lets the
browser say "I think it completed" — it only reschedules the watcher and cannot
mutate state, so a lying client wastes one RPC call.

Supporting constraints: `Delivery.orderId` is **unique**, so an order can have a
delivery or a refund and never both. `DeliveryAttempt.signature` is unique.
`ProcessedChainEvent` is keyed on `(txHash, logIndex)`, so a replayed log is a
no-op.

### Four kinds of uncertainty, kept apart

Collapsing any two of these is how a system like this pays twice.

| Outcome | State | What we do |
| --- | --- | --- |
| RPC cannot find the transaction | `SWAP_IN_FLIGHT_STALE` | **Nothing** until it is fenced. It can still land. |
| Executed and reverted | `SWAP_LANDED_ERR` | Retry — the nonce is spent, so replay is impossible |
| Moved less than the floor | `PARTIALLY_DELIVERED` | Record it, page a human |
| Succeeded and moved nothing | `DELIVERY_UNVERIFIED` | **Never retry.** This is a bug, and retrying risks a double pay |

**Fencing** is the operation that makes retrying safe. To abandon a transaction
you cannot see, you first send a nonce-advance-only transaction: if the original
had landed, the fence fails and tells you so; if it had not, it now never can.
Either way the ambiguity is gone. See [`lib/nonce.ts`](lib/nonce.ts).

### Static checking of the state machine

`transition()` throws on an edge the model does not declare. That is correct but
it is a *runtime* discovery, in a worker holding somebody's money — so
[`scripts/check-transitions.ts`](scripts/check-transitions.ts) reads every call
site and checks it against the map before anything runs:

```
npm run check          # typecheck + transition check
```

It found four undeclared edges during the build, including two latent throws in
the cancel route. Call sites whose states are dynamic are reported as
unanalysable rather than passed over.

---

## Token-2022, collected

xStocks are SPL **Token-2022**, not classic SPL. `getAssociatedTokenAddressSync`
defaults to the classic program, so calling it without the Token-2022 id returns
a **different, valid-looking address that nobody owns** — and a swap delivering
into it succeeds, with a happy log line and no tokens.

This is the single most likely catastrophic bug in the project, so every
derivation goes through `stockAta()` in
[`lib/token2022.ts`](lib/token2022.ts), and `npm run verify:delivery`
re-derives independently and checks the owning program against the chain.

Related handling, all of it exercised:

| Extension | Consequence |
| --- | --- |
| `scaledUiAmountConfig` | Displayed shares = raw × multiplier, and it drifts. **We never promise a share count** — quotes are USD notional, shares are an estimate with a range |
| `pausableConfig` | Preflight before every attempt; paused → automatic refund |
| `freezeAuthority` | A frozen destination → automatic refund |
| `transferHook` | A hook appearing → halt, do not guess its accounts |
| `permanentDelegate` | Cannot be mitigated. Disclosed in the UI |

Delivery is confirmed by `uiTokenAmount.amount`, the **raw** string — never
`uiAmount`, whose RPC handling for scaled mints has been inconsistent.

---

## Testnet, honestly

Two things make a testnet build possible at all, and both are in
[docs/integrators/stocksme.md](p2p/payment-integrators/docs/integrators/stocksme.md).

**Receipt mode.** The Base Sepolia Diamond settles in a mock token whose
`burnLimitsPerMessage == 0`, so Circle refuses to burn it and a naive testnet
deployment never exercises CCTP at all. The contract therefore separates the
**settlement** token from the **burn** token: settlement arrives as the mock and
an equal amount of real Circle testnet USDC is burned from a pre-funded reserve.
`receiptMode` is derived (`bridgeReserveToken != usdc`), not configurable, and
the deploy script refuses it on mainnet.

**Mock xStocks.** Real xStocks are mainnet-only and Jupiter does not serve
devnet. `npm run mock:xstock` mints Token-2022 lookalikes carrying the same
extension set, priced off the **real** mainnet reference feed. They are worth
more than a stand-in: we hold their pause and freeze authorities, so
`npm run chaos` can actually pause an asset or freeze a buyer's account —
neither of which can be provoked against mainnet AAPLx, and both of which decide
whether someone who paid gets their money back.

---

## What is not finished

- **The fiat leg.** Blocked on whitelisting. `PaymentStep.tsx` has the widget's
  mount point and says plainly why it is empty.
- **The burn reserve.** The integrator holds 0 USDC, so a receipt-mode burn
  would fail closed the moment whitelisting lands. A funding step, not a code
  one.
- **Privy.** The wallet input takes an address from Phantom, Solflare or a paste
  box. An embedded wallet for people with no wallet at all slots in behind the
  same interface; it needs an app id we do not have.
- **Mainnet.** Never run. See the flip checklist in the plan.
- **Auth.** The admin console is a shared secret compared with
  `timingSafeEqual`. Correct for a fixed secret, not a substitute for real auth.

The treasury is a hot key held in a file. Production wants KMS or a Squads
multisig; what ships instead is a $50 per-order cap in immutable bytecode, an
hourly spend breaker, and an output-mint allowlist.

---

## Disclosures

xStocks are issuer-backed tokens tracking a share price, **not share
ownership** — no voting rights, no direct dividend entitlement. The mints carry
a permanent delegate and a freeze authority, so the issuer can freeze an account
or claw tokens back. They are geo-restricted and not available to US persons,
and issuer redemption is gated to KYC'd qualified investors. On-chain trading is
24/7 but issuance and redemption are 24/5, so off-hours prices are derived and
spreads are wider.

This is a hackathon demo capped at $50 an order. Delivering tokenized US
equities to Indian retail is not a compliant production product, and saying so
is more credible than pretending otherwise.
