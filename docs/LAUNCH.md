# Launch — the dApp on a public URL, and the demo video

Two halves. **§1–§8** put the whole thing somewhere a judge can click.
**§9–§11** turn that into a recording.

This assumes the contract is already deployed and whitelisted, and that you are
not going to touch it. If you need to change the contract, stop and read
[DEPLOYMENT.md](DEPLOYMENT.md) §2 first — it costs a redeploy *and* a second
whitelist request, and there is no version of that which fits inside a demo
week. For a local install from a fresh clone, [SETUP.md](../SETUP.md).

> **The one thing that ruins this.** Whitelisting is granted to one exact
> bytecode. The Diamond knows the contract at the address in your `.env` and no
> other. Redeploy "to be safe" and every order reverts `0xa5fa8d2b` until P2P
> registers the new one. Nothing in this guide changes the contract.

---

## 1. What the host has to be

The shape of the app decides this, and it decides it narrowly.

| Requirement | Why |
| --- | --- |
| **Two always-on Node processes** | `npm run start` serves the app; `npm run worker` drives every leg of every order. Neither is optional |
| **A writable disk that survives restarts** | The database is a SQLite file. Losing it loses order history, the nonce pool, and the portfolio |
| **Outbound HTTPS** | Base RPC, Solana RPC, Circle Iris, Jupiter, the P2P subgraph |
| **A domain with TLS** | §7 |
| ~1 vCPU, 1 GB RAM | The worker polls on a 1.5s tick and does nothing between orders |

**As it stands this does not deploy to Vercel or Netlify.** Not because the
Next app would not build — it would — but because there is nowhere for the
worker to live and nowhere for the file to persist. Functions are killed between
requests; the worker is a loop that must never stop.

Deploying the web half to Vercel and leaving the worker running on your laptop
*looks* like it works. It works until the laptop sleeps, and then an order
places, the buyer pays, the chain settles, and the page sits on "Scan the QR"
forever with no error anywhere. That exact failure has happened twice in
development and both times it read as a product bug. Do not build it in on
purpose.

**What to use instead:** one small Ubuntu VPS — Hetzner, DigitalOcean, Vultr,
Lightsail, any of them. A container host with a persistent volume (Railway,
Render, Fly) also works if you run the worker as a second service pointed at the
*same* volume; two services with two separate disks is two databases and will
fail in confusing ways.

The rest of this guide is written for the VPS, because it is the version with
the fewest moving parts.

### You do not have to pay for any of this

A rented server is the tidiest option, not a required one. Three free routes,
in the order I would try them.

**1. Just record on your own machine.** For the video, you do not need hosting
at all. Run it the way you already do and record `localhost:3000`. Everything
works there, including sign-in and the copy-address button — browsers treat
`localhost` as a trusted address, so nothing is switched off the way it would
be on a plain `http://` server.

The only thing you lose is a link a judge can click. If the video is the
submission, that costs you nothing.

**2. Run it at home and open a door to it.** Cloudflare Tunnel is free and
gives you a real `https://` address that points at the app on your own machine:

```bash
cloudflared tunnel --url http://localhost:3000
```

That prints a URL anyone can open. No server, no ports opened on your router,
no certificate to set up. Add the printed address to Privy's allowed list
(§8) and sign-in works too.

The catch is honest and simple: it is up while your machine is up. Close the
laptop and the link dies. Fine for a submission week, wrong for anything you
want to leave running.

**3. A genuinely free server.** Oracle Cloud's "always free" tier includes a
small virtual machine at no cost and no time limit, and the rest of this guide
works on it unchanged. Worth knowing: sign-up asks for a card, and the free
machines are often out of stock in popular regions, so it can take a few tries.
Google and Amazon have free tiers too, but theirs expire.

**And if you do rent one**, it is about four to six dollars a month — Hetzner
is the cheapest of the usual ones. That buys you a thing that stays up when
your laptop does not, which is the only real difference.

### If you want Vercel anyway

It is a port, not a deploy — but a smaller one than it looks, because most of
the work is already done. What is already fine:

| | |
| --- | --- |
| The treasury key | `treasuryKeypair()` reads `SOLANA_TREASURY_SECRET` from the environment before it looks for a file |
| Config | `env()` tolerates a missing `.env` and lets real environment variables win |
| SQLite pragmas | `applyPragmas()` already no-ops when `DATABASE_URL` is not `file:` |
| The schema | Written portable on purpose — no enums, no `Decimal`, `BigInt` for every raw amount |
| Concurrency | Claiming is a guarded conditional update, so overlapping worker invocations are a non-event by design |
| A single pass | `ONCE=1` already runs one tick and exits, and every decision lives in `lib/`, callable without a worker |

What actually has to change:

1. **A real database.** Postgres (Neon, Supabase, Vercel Postgres) or Turso.
   Swap the `datasource` provider and regenerate the migrations. The schema
   comment says this is a provider swap with no application changes, and
   reading the code that looks right — but "looks right" is not "ran", so
   budget a couple of hours and re-run `npm run check` and a full `dev:order`.
2. **A cron route.** `app/api/cron/[job]/route.ts` behind a `CRON_SECRET`
   bearer check, calling the same `tick()` and `sweep()` the worker calls. It
   does not exist yet; it was in the original plan as a dead-worker backstop
   and was never needed once there was a process to run.
3. **Cron granularity, which is the real problem.** Vercel's minimum interval
   is one minute, and Hobby is coarser than that. The whole purchase is ~30
   seconds across five legs; if each leg waits for the next tick, a
   thirty-second product becomes a five-minute one, and the speed is the thing
   the demo is selling.

   The fix is to make the cron handler **loop for most of its allowed duration**
   — ~1.5s ticks until it is nearly out of time — rather than doing one pass.
   A one-minute schedule then keeps several overlapping invocations alive
   continuously, which is safe for exactly the reason above. That is a worker,
   running on Vercel, wearing a hat.
4. **Function duration.** The SSE route declares `maxDuration = 300`, and the
   looping cron wants the same. Both need a plan whose ceiling allows it;
   check the current limits, they move.

So: possible, roughly a day, and it costs a paid plan. Worth it if you want the
demo to outlive the box and stay up for free-ish afterwards. Not worth doing in
the week you are recording — it replaces a known-good deployment with a port of
the money path, and the failure mode of a half-migrated database is an order
that takes someone's money and loses track of it.

---

## 2. Provision the box

```bash
ssh root@<host>

apt update && apt install -y curl git ufw
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt install -y nodejs
node -v                       # must be 20 or newer

adduser --disabled-password --gecos "" stocks
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
```

Run the app as `stocks`, not as root. It holds hot keys for two chains.

```bash
su - stocks
git clone https://github.com/0xmohitxyz/stocksdotme.git app
cd app
npm ci
```

`npm ci` rather than `npm install` — it installs the lockfile exactly, so the
box runs the dependency tree you tested against.

---

## 3. Move the secrets across

Two files, neither of which is in git, and neither of which should ever be
pasted into a chat window or a CI log.

```bash
# from your machine, not the box
scp .env                       stocks@<host>:~/app/.env
scp keys/treasury-devnet.json  stocks@<host>:~/app/keys/treasury-devnet.json

ssh stocks@<host> 'chmod 600 ~/app/.env ~/app/keys/*.json'
```

The treasury keypair is the Solana hot wallet that submits `receiveMessage`,
swaps and delivers. Whoever holds that file can spend everything in it. On
devnet that is play money; the habit is what matters.

### Two values that must change on the host

```bash
DATABASE_URL=file:/home/stocks/app/prisma/prod.db
```

**Make this absolute.** A relative SQLite path resolves against the *schema*
directory, not the working directory, so `file:./dev.db` on a host started from
somewhere unexpected silently creates a second, empty database in a second
place. That has bitten this project once already.

```bash
NEXT_PUBLIC_PRIVY_APP_ID=<your app id>
```

Must be present **before** the build — see §5.

### Everything else that has no default

`.env.example` documents all of it. The ones a fresh box will not have unless
you copied them across:

| Key | What breaks without it |
| --- | --- |
| `DEPLOYER_PRIVATE_KEY` | No orders can be placed at all |
| `STOCKS_INTEGRATOR_ADDRESS` | Same |
| `ADMIN_TOKEN` | `/admin` returns 401 to everyone, including you |
| `TREASURY_USDC_ATA`, `SOLANA_TREASURY_PUBKEY` | Bridged USDC has nowhere to land |
| `MOCK_MINT_*` (four) | Nothing is purchasable |
| `CCTP_LOOKUP_TABLE` | `receive_message` does not fit in a transaction |
| `PLACER_PRIVATE_KEYS` | Capacity drops back to 10 orders a day, total (§9) |

Secrets are never printed. Every script shows them as `set (N chars, hidden)`,
`.env` and `keys/` are gitignored, and `lib/env.ts` redacts anything matching
`PRIVATE_KEY|SECRET|API_KEY|ADMIN_TOKEN|KEYPAIR` from its own log summaries.

---

## 4. The database, and a decision about it

The nonce pool lives in the database, not only on chain. A fresh database on
the host therefore has **no nonce rows**, and deliveries fail with an empty pool
even though the accounts exist on Solana.

Two honest options:

**A. Copy your working database across.** Brings order history and the
portfolio with it, so the demo has something in it.

```bash
# stop the local worker first — SQLite will not hand over a locked file
scp prisma/dev.db stocks@<host>:~/app/prisma/prod.db
```

**B. Start clean and rebuild the pool.**

```bash
npx prisma migrate deploy
npm run nonce:create           # idempotent; tops up to NONCE_POOL_SIZE
```

This mints *new* nonce accounts on devnet (~0.00144 SOL each, recoverable) and
leaves you with an empty portfolio and no order history. Fine if you plan to
record a first purchase from nothing, which is arguably the better story.

Either way, run the migration:

```bash
npx prisma migrate deploy      # not `migrate dev` — never on a host
```

`migrate deploy` applies existing migrations and nothing else. `migrate dev` can
decide to reset the database.

---

## 5. Build

```bash
npm run build                  # prisma generate && next build
```

**`NEXT_PUBLIC_*` values are compiled into the bundle.** They are read at build
time, not at boot, so a `.env` fixed *after* building produces an app that reads
correctly on the server and wrongly in the browser — which for
`NEXT_PUBLIC_PRIVY_APP_ID` means no sign-in and a fallback to pasting your own
wallet address. If you change one, rebuild. There is no restart that fixes it.

Two more that default safely and only matter on mainnet: `NEXT_PUBLIC_ENVIRONMENT`
(labels the badge) and `NEXT_PUBLIC_CLUSTER` (tells Privy which Solana chain to
sign for). Both fall back to testnet/devnet, so testnet needs neither.

---

## 6. Run both processes, under something that restarts them

Two systemd units. `lib/env.ts` parses `.env` from the project root itself, so
neither unit needs `EnvironmentFile` — it just needs the right
`WorkingDirectory`.

`/etc/systemd/system/stocks-web.service`:

```ini
[Unit]
Description=stocks.me web
After=network-online.target

[Service]
Type=simple
User=stocks
WorkingDirectory=/home/stocks/app
ExecStart=/usr/bin/npm run start
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PORT=3000

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/stocks-worker.service`:

```ini
[Unit]
Description=stocks.me worker
After=network-online.target

[Service]
Type=simple
User=stocks
WorkingDirectory=/home/stocks/app
ExecStart=/usr/bin/npm run worker
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now stocks-web stocks-worker
systemctl status stocks-worker --no-pager
journalctl -u stocks-worker -f          # it prints its config on start, redacted
```

`Restart=always` on the worker is the whole point of using systemd here. The
worker is the process whose death is invisible from the outside.

> **Before any migration, stop the worker.** SQLite will refuse a locked
> database and the migration will fail halfway.
> `systemctl stop stocks-worker && npx prisma migrate deploy && systemctl start stocks-worker`

---

## 7. Domain and TLS

Point an A record at the box, then let Caddy do the certificate.

```bash
apt install -y caddy
```

`/etc/caddy/Caddyfile`:

```
stocks.example.com {
    reverse_proxy localhost:3000
}
```

```bash
systemctl reload caddy
```

That is the whole TLS setup — Caddy provisions and renews from Let's Encrypt on
its own.

**HTTPS is not cosmetic here.** Privy will not accept an origin you have not
registered (§8), and the "copy wallet address" button uses the clipboard API,
which browsers only expose on a secure origin. Over plain HTTP on a bare IP the
copy silently does nothing — the code catches it, so there is not even an error
to notice on camera.

One SSE note: the order page streams progress over `text/event-stream`. Caddy's
`reverse_proxy` does not buffer, so it works untouched, and the route already
sends `Cache-Control: no-transform` and `X-Accel-Buffering: no` for the proxies
that do. Whatever you put in front, do not strip those headers — a buffering
proxy delivers the whole stream in one lump at the end, and the progress bar
sits still for thirty seconds and then jumps to "delivered".

---

## 8. Register the production origin with Privy

The single most common "it worked on localhost" failure.

In [dashboard.privy.io](https://dashboard.privy.io), open your app's settings
and add `https://stocks.example.com` to the allowed domains / origins — Privy
moves this around between dashboard versions, so look for the list that already
contains `localhost`. Confirm that **email** and **SMS**
login are enabled and that embedded wallets are on for **both Ethereum and
Solana** — the product needs a Solana wallet to receive and a Base wallet to
sign the sell flow, and enabling only one produces an account with half a
wallet and a confusing error at the worst moment.

Then load the site in a private window and sign in as a stranger would. If the
Privy modal opens and hangs, the origin is not registered.

---

## 9. Verify before you point a camera at it

In order. Each one catches something the next cannot.

```bash
export BASE=https://stocks.example.com

bash scripts/smoke-web.sh                 # every route's status code, and that
                                          # the public order projection is the
                                          # allow-list and not the raw row
bash scripts/check-pages.sh               # that pages RENDER — 200 with an empty
                                          # body passes the first check and fails here
npm run readiness                         # probes live chain state; expect 21/21
```

Then drive a real order end to end without needing a person on the fiat side:

```bash
npm run dev:order -- --to <your-solana-wallet>
```

That performs a **real** CCTP burn on Base Sepolia and lets the deployed worker
carry it the rest of the way. Watch it at the URL it prints. If that lands, the
bridge, the mint, the swap, the delivery and the live progress stream are all
working on the host.

Finally, **one real fiat purchase through the UI**, from the phone you will be
filming. Nothing else proves the widget, the merchant assignment and the QR
work from a public origin.

### The four pre-flight checks that decide whether a demo works

```bash
npm run limit:raise -- --show     # capacity left today
npm run fund:reserve -- --check   # burn reserve
npm run treasury:show             # SOL for fees and ATA rent
systemctl is-active stocks-worker # the one that has actually bitten us
```

**Capacity.** The contract counts orders per *sending* wallet, and we place from
our own. With a single placer that is 10 orders a day for everyone combined, and
a rehearsal burns them. `npm run placer:add` creates another wallet, funds it
with Base ETH and adds 10 more — no re-whitelisting, which was checked by
simulating `userBuyStock` from freshly created addresses. It writes the key
into `.env` without printing it, so **run it on the host**, or run it locally
and copy `.env` across again. Then restart the worker. Do this the day before,
not during.

**Reserve.** On Base Sepolia the Diamond settles in a mock token Circle refuses
to burn, so the contract burns real Circle USDC from a reserve it holds. An
empty reserve means a settled order delivers zero and the buyer's money is gone
with no refund path — orders are now refused up front when the reserve cannot
cover them, which turns a disaster into a rejection, but the reserve still has
to exist. `npm run fund:reserve -- --usdc 20`.

---

## 10. The demo video

### What must never be on screen

Check this before you hit record, not after.

- `.env`, in an editor or a `cat`
- `ADMIN_TOKEN` — including in a `curl` you scroll past in the terminal
- `keys/`, or any `solana-keygen` output
- The Privy dashboard
- A terminal with shell history that contains any of the above

If you record a terminal at all, open a fresh one. A private key on a frame of
a submission video is a real incident, not an embarrassment.

### Pre-flight, in this order

1. `npm run limit:raise -- --show` — **at least 3 orders left**, so a retake is possible
2. `npm run fund:reserve -- --check` — covers the demo amount
3. `npm run readiness` — 21/21
4. `systemctl is-active stocks-web stocks-worker` — both `active`
5. Rehearse at the **actual hour** you will record. Prices come from a live feed
   and the US market being closed changes the warnings the app shows
6. Phone charged, UPI app logged in, on the same network you will use

### The shot list

Roughly 90 seconds. The script is in
[HACKATHON.md](HACKATHON.md) §5 — this is what to point the camera at while
saying it.

| | Shot | Seconds |
| --- | --- | --- |
| 1 | The landing page. The problem stated in one line | 0–8 |
| 2 | Sign in with an email. **Show that no wallet is installed and no seed phrase appears** | 8–20 |
| 3 | Dashboard → pick Apple. Real price, real 24h change | 20–28 |
| 4 | Enter $10. The rupee amount appears. Change currency to BRL and back — one dropdown | 28–38 |
| 5 | Cut to the phone. Scan the QR, pay by UPI. **Film the phone** — this is the beat that makes it real | 38–55 |
| 6 | Back to the order page. Five steps advancing live. Narrate the bridge while it runs | 55–75 |
| 7 | Portfolio. The delivered share count, read from the chain | 75–85 |
| 8 | The explorer link on the order page, opened. Someone else's ledger, not ours | 85–95 |

Shot 6 is the one worth protecting. It is ~30 seconds of real waiting, it is the
part that can stall, and it is also the most convincing thing in the video.
**Record it more than once** and keep the cleanest take.

### Record the failure path separately

```bash
npm run chaos -- --scenario paused --to <wallet>
```

This pauses the mock asset mid-order and the buyer gets USDC back automatically,
on chain, with a link. Thirty seconds of footage, held in reserve for the
question every judge asks: *what if it breaks after I have paid?* Answering that
with a recording rather than a sentence is worth more than another happy path.

`frozen` and `shortfall` are the other two scenarios. Each restores the mint
afterwards, including on failure.

### If it stalls on camera

Keep talking and let it run — a nonce transaction does not expire, and the
worker retries. Do not reload in a panic; the page reconnects on its own and
says so. If it is genuinely stuck, cut, and run `npm run diagnose -- <id-prefix>`
afterwards: it compares our view against the Diamond against the session, and in
every stuck case so far the answer was in its output.

**There is no `DEMO_MODE`.** It was planned and not built, so there is no
canned replay to fall back on. **The recording is the fallback** — which is the
real reason to record before submission day rather than presenting live.

### Setup that makes it look deliberate

- 1920×1080, browser at 100%, bookmarks bar hidden, a clean profile with no
  extensions
- One tab. Tab clutter is the thing that reads as "hackathon project"
- Dark mode, or light — but pick one and stay in it. The app does both,
  including the checkout widget, which is worth a two-second toggle somewhere
- No system notifications. Do Not Disturb on

---

## 11. After the recording

- [ ] Watch it once at full screen, looking only for secrets on screen
- [ ] Upload it and make the link public — not "anyone with the link" on a
      drive that asks judges to request access
- [ ] Repo public, or the GitHub link is a 404 to a judge
- [ ] README front page reads well. It is the first thing opened
- [ ] `npm run check` passes on whatever commit you submit
- [ ] Submission form: GitHub link + video link + the live URL

The live URL is worth including even though the video exists. Most entries
submit a repository and a recording. A thing that is running, that a judge can
sign into and click, is a different category of claim — and this one has the
$50 cap in immutable bytecode standing behind it, which is the honest reason it
is safe to hand strangers.
