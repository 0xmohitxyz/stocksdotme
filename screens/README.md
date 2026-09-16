# Screens

Every page as it looks today, for design work. Phone width (430px) except the
landing page, which is the one view that is not phone-shaped.

| File | Page | Notes |
| --- | --- | --- |
| `00-landing-desktop.png` | `/` signed out | 1180px. Live prices |
| `01-dashboard.png` | `/` signed in | Real holding |
| `02-buy-picker.png` | `/buy` | Five assets including USDC |
| `03-buy-amount.png` | `/buy/aaplx` | Amount, currency, quote |
| `04-sell.png` | `/sell` | Before an amount is chosen |
| `05-portfolio.png` | `/portfolio` | |
| `06-orders.png` | `/orders` | Mostly failures, from testing |
| `07-order-progress.png` | `/order/<id>` | A delivered order |
| `08-support.png` | `/support` | |
| `09-admin.png` | `/admin` | Token prompt, not signed in |
| `10-portfolio-light.png` | `/portfolio` | Light mode |

## How these were taken

The signed-in screens are behind a Privy email OTP that cannot be automated, so
they were captured using the **no-Privy fallback the app already ships** —
`WalletContext` falls back to a wallet address in `localStorage` when
`NEXT_PUBLIC_PRIVY_APP_ID` is unset. Same screens, same components, no OTP.

To retake them:

```bash
NEXT_PUBLIC_PRIVY_APP_ID= npm run build && npm run start
# in the browser: localStorage.setItem('stocksme.wallet', '<an address with holdings>')
```

Then rebuild normally, or sign-in disappears.

## Known issues visible in these

- **`06-orders.png`** — the order list is dominated by failed orders from
  development. A fresh account sees an empty state, not this.
- **`04-sell.png`** — the disabled primary button sits high on an otherwise
  empty screen. The amount controls only appear after a holding is picked, so
  the first view is mostly blank.
- **`09-admin.png`** — the token prompt has no styling to speak of.
- **`03-buy-amount.png`** — the `$` and the amount are not optically aligned;
  the currency sign sits on the baseline of a much larger number.
