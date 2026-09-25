# Deployment

Two very different procedures. **Configuration changes** need no deployment at
all; **contract changes** need a redeploy *and* a fresh whitelist request,
because whitelisting is granted to one exact bytecode.

Getting that distinction right saves days. Most things you will want to change
are in the first list.

---

## 1. What needs no deployment

Done with an owner call or a config edit, live in seconds.

| Change | How |
| --- | --- |
| Add or remove a tradeable asset | `npm run configure` — calls `setStockEnabled` |
| Tighten the per-order limit | `setTxLimit`, down only |
| Tighten the daily limit | `npm run limit:raise` (also shows current state) |
| Change the CCTP fee ceiling | `setBridgeMaxFeeBps`, up to 10 bps |
| Switch Fast/Standard transfer | `setBridgeMinFinalityThreshold` |
| Top up the burn reserve | `npm run fund:reserve -- --usdc 10` |
| Recover surplus reserve | `withdrawUsdc` — surplus above `unbridgedTotal` only |
| Halt one asset, or everything | `/admin`, or `setStockHalted` |
| Prices, slippage, impact ceilings | `lib/stocks.ts`, redeploy the app only |

Adding USDC as a purchasable asset needed none of this list's second half — the
contract never knew what a stock was, only an id to emit.

## 2. What forces a redeploy and a new whitelist

Anything that changes the bytecode:

- A sell path (`userSellStock`)
- Keying the daily limit on the buyer instead of the placer
- Changing the CCTP destination or domain — both immutable
- Raising a ceiling — `MAX_TX_LIMIT`, `MAX_DAILY_TX_COUNT`, `MAX_BRIDGE_FEE_BPS`
- Anything in `StocksIntegrator.sol`

**Whitelisting is per-bytecode.** The current grant covers the contract at
`0xd2507c…` and nothing else. A redeployed contract is a stranger to the Diamond
and every order will revert with `0xa5fa8d2b` until it is registered again.

---

## 3. Contract deployment procedure

Only when §2 applies.

### Before you deploy

- [ ] The change is merged into `p2pdotme/payment-integrators` **main**.
      Reviewers recompile the merged commit and compare bytecode; a deployment
      from an unmerged branch will be rejected.
- [ ] `npx hardhat test` passes; coverage still ≥90% lines, ≥80% branches
- [ ] `npx hardhat run` with `DRY_RUN=1` — the deploy script preflights
- [ ] Deployer has Base ETH
- [ ] `EXPECTED_CHAIN_ID` matches the target, so a stale `--network` cannot
      quietly deploy to the wrong chain

### Deploy

```bash
cd p2p/payment-integrators
git pull                     # deploy from merged main, not your branch
DRY_RUN=1 npx hardhat run scripts/local/deploy-stocks.ts --network baseSepolia
npx hardhat run scripts/local/deploy-stocks.ts --network baseSepolia
```

Record the integrator address and `proxyImpl()`. The deployer becomes the
immutable owner — deploying from the wrong key means doing all of this again.

### Verify on Basescan

```bash
npx hardhat verify --network baseSepolia <address> <constructor args>
```

`npm run whitelist:data` prints the exact command with the args filled in, read
off the live contract. Do not transcribe them by hand; reviewers recompile and
compare, and a typo costs a review round trip.

### Configure

```bash
npm run configure                        # enable assets, set Fast transfer
npm run fund:reserve -- --usdc 20        # receipt mode only
npm run treasury:show                    # confirm the pinned ATA exists
```

### Request whitelisting

```bash
npm run whitelist:data
```

Fill the three it cannot know — merged commit SHA, deployment tx hash, maintainer
contact — and ask P2P which `circleId` to use. Then open the **Whitelist
request** issue. Full field list in
[p2p/payment-integrators/docs/WHITELISTING.md](../p2p/payment-integrators/docs/WHITELISTING.md).

Register with **`usdcThroughIntegrator = false`**. The onramp pins
`recipientAddr = address(this)` inside `placeB2BOrder`, so completion already
routes USDC to the integrator. Our `onOrderComplete` asserts this and reverts
otherwise.

### After registration

```bash
npm run readiness        # leg 2 should stop being blocked
npm run dev:order -- --to <wallet>
```

---

## 4. App deployment

No contract involved. The app is a Next.js server plus a worker.

For a public deployment end to end — host, TLS, systemd, Privy origins, and the
verification gates before recording — see [LAUNCH.md](LAUNCH.md). What follows
is the short version.

### Both processes are required

```bash
npm run build
npm run start     # web
npm run worker    # drives every leg
```

**The worker is not optional and its absence is silent.** Without it an order
places, the buyer pays, and the page sits at "Scan the QR" forever while the
chain has already settled. This has happened twice in development and looked
each time like a product bug. Whatever runs this in production must restart it.

### Before deploying the app

- [ ] `npm run check` — typecheck plus the transition-map check
- [ ] `npm run build`
- [ ] `bash scripts/smoke-web.sh` against the running server
- [ ] `NEXT_PUBLIC_*` values are compiled in, so changing one needs a rebuild
- [ ] Database migrated: `npx prisma migrate deploy`
- [ ] Nonce pool exists: `npm run nonce:create`
- [ ] `ADMIN_TOKEN` set, or `/admin` is locked out
- [ ] Stop the worker before migrating — SQLite will refuse a locked database

### Environment

`.env` is documented per key. The ones with no safe default:

| Key | Why |
| --- | --- |
| `DEPLOYER_PRIVATE_KEY` | Places orders and owns the contract |
| `ADMIN_TOKEN` | Without it `/admin` returns 401 to everyone |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Without it there is no sign-in; the app falls back to pasted addresses |

Secrets never appear in logs — scripts print `set (N chars, hidden)`. `keys/`
and `.env` are gitignored and every commit runs a staged-secret check.

---

## 5. Mainnet

**Never run.** Do not attempt it during a hackathon.

When it happens, the order is: merge → deploy to Base mainnet → verify →
whitelist request for the **mainnet** deployment (a separate grant; P2P expects
a Sepolia deployment with successful end-to-end orders first) → flip config →
one $5 purchase before anything else.

Things that change:

| | Testnet | Mainnet |
| --- | --- | --- |
| `receiptMode` | true | **false** — the Diamond settles in real USDC, so no reserve |
| Stock mints | devnet mocks | real xStocks |
| Swap provider | `MockProvider` | `JupiterProvider` |
| Iris | sandbox | production |
| TokenMessenger | `0x8FE6B999…` | `0x28b5a0e9…` — **different address** |

`assertConsistent()` in `lib/env.ts` refuses several of the ways this goes
wrong, and the deploy script refuses a mainnet deployment where the settlement
and burn tokens differ.

---

## 6. Rollback

**The contract cannot be rolled back.** Integrators are immutable by design.
To replace one: deploy the new version, whitelist it, point `STOCKS_INTEGRATOR_ADDRESS`
at it, and ask P2P to deregister the old one once traffic has moved. In-flight
orders on the old contract still complete.

**The app can.** Redeploy the previous commit. Migrations are additive, so an
older app against a newer database works — but check, because it is not
automatic.

**If something is actively wrong**, halt first and think second:

```bash
curl -X POST localhost:3000/api/admin -H "x-admin-token: $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"action":"halt-all","reason":"investigating"}'
```

That stops deliveries without stopping in-flight orders from being tracked, and
is reversible with `resume-all`.

---

## 7. Operational checklist

**Daily, while live**

- [ ] `npm run readiness`
- [ ] Nonce pool has free accounts (`/admin`)
- [ ] Burn reserve covers expected volume
- [ ] Daily order capacity remains (`npm run limit:raise -- --show`)
- [ ] Nothing in `MANUAL_REVIEW` or `DELIVERY_UNVERIFIED`
- [ ] Treasury has SOL for fees and account rent

**When an order is stuck**

```bash
npm run inspect -- <id-prefix>     # our view
npm run diagnose -- <id-prefix>    # our view vs the Diamond vs our session
```

`diagnose` compares the three sources that must agree and usually do not. In
every stuck case so far the answer was in its output — twice it was simply that
the worker was not running.

**The one dangerous state.** `SWAP_IN_FLIGHT_STALE` means a signed transaction
exists whose fate is unknown. **Never retry it.** Fence it first — `/admin` has
the button — which advances the nonce and either proves the original can never
execute or reveals that it already did. Retrying without fencing is the one
sequence that can pay twice.
