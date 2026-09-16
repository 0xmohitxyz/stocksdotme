# Running stocks.me

From a fresh clone to a stock in a wallet. About fifteen minutes, most of it
waiting for faucets.

Everything below is **testnet**: Base Sepolia and Solana devnet. No real money
is involved, and the deploy script refuses to run several of these steps against
mainnet.

---

## 0. What you need first

| | |
| --- | --- |
| Node | 20 or newer (`node -v`) |
| A Base Sepolia wallet | with ~0.05 test ETH and ~20 test USDC |
| A Privy app | free, from [dashboard.privy.io](https://dashboard.privy.io) — optional, see step 5 |

No database server. This uses SQLite, so there is nothing to install or start.

Faucets:

- **Base Sepolia ETH** — [alchemy.com/faucets/base-sepolia](https://www.alchemy.com/faucets/base-sepolia)
- **Base Sepolia USDC** — [faucet.circle.com](https://faucet.circle.com), pick Base Sepolia.
  This must be *Circle's* USDC. CCTP will not burn anything else.
- **Devnet SOL** — `solana airdrop 2 <address> --url devnet`

---

## 1. Install and configure

```bash
git clone git@github.com:0xmohitxyz/stocksdotme.git
cd stocksdotme
npm install
cp .env.example .env
```

Open `.env` and set the one value that has no default:

```bash
DEPLOYER_PRIVATE_KEY=0x...   # your Base Sepolia key
```

Everything else in `.env.example` is filled in for testnet already — the
Diamond address, the CCTP contracts, the live integrator. Each entry says what
it is for and what its mainnet counterpart would be.

> `.env` and `keys/` are gitignored, and every script prints secrets as
> `set (N chars, hidden)` rather than echoing them.

## 2. Create the database

```bash
npx prisma migrate dev
```

Writes `prisma/dev.db`. To start over at any point: `npm run db:reset`.

## 3. Create the Solana treasury

```bash
npm run treasury:create
```

This is the hot wallet that receives bridged USDC, pays Solana fees, and signs
deliveries. It writes `keys/treasury-devnet.json` (gitignored) and prints the
address to fund:

```bash
solana airdrop 2 <the address it printed> --url devnet
```

Then confirm it: `npm run treasury:show`

## 4. Solana setup

```bash
npm run mock:xstock       # four Token-2022 lookalikes for AAPLx, TSLAx, NVDAx, SPYx
npm run lut:create        # address lookup table — receive_message will not fit without it
npm run nonce:create      # durable nonce pool: the exactly-once machinery
```

Each prints addresses to paste into `.env` (`MOCK_MINT_*`, `CCTP_LOOKUP_TABLE`).

**Why mocks.** Real xStocks are mainnet-only and Jupiter does not serve devnet.
These carry the same extension set — scaled amounts, pausable, freeze authority,
permanent delegate — and are priced off the *real* mainnet feed. They are better
than a stand-in: we hold their pause and freeze authorities, so `npm run chaos`
can actually halt an asset or freeze an account and watch the refund fire.
Neither is possible against mainnet AAPLx.

**Why a nonce pool.** The pool size is the delivery concurrency limit. Six is
plenty for a demo. See `lib/nonce.ts` for why durable nonces are what make
paying twice impossible.

## 5. Sign-in (optional but recommended)

Create an app at [dashboard.privy.io](https://dashboard.privy.io), enable
**email**, **SMS** and embedded wallets for **both Ethereum and Solana**, then:

```bash
NEXT_PUBLIC_PRIVY_APP_ID=your-app-id
```

Without it the app still runs — you bring your own Solana address instead of
getting one created for you. With it, a buyer signs in with an email and a
wallet appears behind the scenes, which is the point of the product.

> `NEXT_PUBLIC_*` values are compiled in, so changing this needs a rebuild.

## 6. Fund the burn reserve

```bash
npm run fund:reserve -- --usdc 10
```

**Do not skip this.** On Base Sepolia the P2P Diamond settles in a mock token
that Circle refuses to burn, so the contract burns an equal amount of real
Circle USDC from a reserve it holds. With an empty reserve a settled order
delivers **zero** — the buyer has paid and nothing arrives, and no refund is
possible because a refund pays out USDC that never reached Solana.

Orders are now refused up front when the reserve cannot cover them, but the
reserve still has to exist. Check it any time with:

```bash
npm run fund:reserve -- --check
```

## 7. Run it

Two processes, two terminals:

```bash
npm run worker      # drives every leg: watch, attest, mint, swap, deliver, refund
npm run dev         # the web app on http://localhost:3000
```

The worker prints its configuration on start, with secrets redacted. If the
nonce pool is empty it says so loudly, because deliveries will fail without one.

---

## Checking it works

```bash
npm run readiness
```

Probes live chain state and the database rather than reading a checklist, and
reports anything it cannot verify as unverified rather than as done. This is the
honest answer to "is it working" at any moment.

### Drive a real order without paying anyone

The fiat leg needs the P2P network and a human on the other end. To exercise
everything else:

```bash
npm run dev:order -- --to <your-solana-wallet>
```

That performs a **real** CCTP burn on Base Sepolia and lets the worker carry it
the rest of the way. Watch it at the URL it prints. Add `--skip-burn` to spend
treasury USDC directly and skip the ~13-second bridge when you are iterating on
the swap.

```bash
npm run inspect                  # everything about the last order
npm run inspect -- <id-prefix>   # a specific one; ten characters is enough
npm run verify:delivery          # ask the chain, not our database
```

### Prove the failure paths

```bash
npm run chaos -- --scenario paused    --to <wallet>   # asset halted  → auto refund
npm run chaos -- --scenario frozen    --to <wallet>   # account frozen → auto refund
npm run chaos -- --scenario shortfall --to <wallet>   # bad fill refused before signing
```

Each restores the mint afterwards, including on failure.

### Before committing

```bash
npm run check
```

Typecheck plus a static pass over every `transition()` call site, which catches
a state change the model does not allow *before* it throws inside a worker
holding somebody's money.

---

## Operating it

`/admin` needs `ADMIN_TOKEN` from `.env`. It shows orders by state, nonce pool
health and treasury movements, and offers the operations that matter: **fence** a
stale delivery, retry a stuck bridge, re-check a settlement, refund.

Fence is the important one. An order in `SWAP_IN_FLIGHT_STALE` has a signed
transaction whose fate is unknown, and fencing is the only safe way to make
retrying it possible — it advances the nonce, which either proves the original
can never execute or reveals that it already did.

The admin API cannot move an order into `DELIVERED`. A payout is earned by a
ledger delta on the chain, never by a button.

---

## When something goes wrong

| Symptom | Cause | Fix |
| --- | --- | --- |
| `We have hit the daily order limit` | The contract counts orders per sending wallet and ours are used up. It is a platform limit, not yours. | Wait for 00:00 UTC, or see `lib/base.ts` on the placer pool |
| `We could not create the order (0x…)` | A revert we do not have a message for | `npm run decode -- 0x…` names it |
| `bridge reserve is empty` | Step 6 | `npm run fund:reserve -- --usdc 10` |
| Order stuck in `BRIDGE_UNBRIDGED` | Burn failed closed; funds are reserved on Base | The worker retries automatically; `retryBridge` is permissionless |
| Order in `MANUAL_REVIEW` | Something we refused to guess at | `npm run inspect` prints the reason |
| `database is locked` | The worker and a migration want it at once | Stop the worker, migrate, restart |
| Deliveries fail, pool empty | No durable nonces | `npm run nonce:create` |
| A page crashes after changing `NEXT_PUBLIC_*` | Those are compiled in | Rebuild |

Balance and state read back as `0` right after a transaction is a lagging public
RPC, not a failure. Every script re-reads; give it ten seconds.

---

## What is not wired up

- **Mainnet.** Never run. Whitelisting is per-deployment, so mainnet needs its
  own request after a Sepolia deployment has completed real orders.
- **Placing from the buyer's own Base wallet.** Privy creates one, and using it
  would make the contract's daily limit per-buyer instead of platform-wide.
  The plumbing records which wallet placed each order; the switch is not thrown.
- **Real auth.** `ADMIN_TOKEN` is a shared secret compared in constant time.
  Correct for a fixed secret, not a substitute for accounts.

The treasury is a hot key in a file. Production wants KMS or a Squads multisig;
what ships instead is a $50 per-order cap in immutable bytecode, an hourly spend
breaker, and an output-mint allowlist.

See [README.md](README.md) for how the system works and why it cannot pay twice.
