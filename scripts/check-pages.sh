#!/usr/bin/env bash
# Does each page actually RENDER, or merely return 200?
#
# A 200 proves the route exists. It does not prove the page has prices on it,
# or a buy button, or the disclosures we are legally supposed to carry. This
# greps the delivered HTML for the things each page exists to show, so a
# silently-empty render fails here instead of on a projector.
set -uo pipefail
BASE="${BASE:-http://localhost:3000}"
fail=0

want() { # want <label> <url> <pattern...>
  local label="$1" url="$2"; shift 2
  local html raw
  raw=$(curl -s "$url")
  # React's server renderer puts `<!-- -->` between adjacent text nodes, so
  # `Buy {name}` arrives as `Buy <!-- -->Apple` and a grep for "Buy Apple"
  # fails on a page that is perfectly fine. Strip the markers before matching —
  # a checker that cries wolf gets ignored, which is worse than no checker.
  html=${raw//<!-- -->/}
  local bytes=${#raw}
  printf '\n%s  (%s bytes)\n' "$label" "$bytes"
  for pat in "$@"; do
    if grep -qi -- "$pat" <<<"$html"; then
      printf '    ✓ %s\n' "$pat"
    else
      printf '    ✗ MISSING: %s\n' "$pat"
      fail=$((fail + 1))
    fi
  done
}

want "home" "$BASE/" \
  "US stocks, paid for in rupees" "Apple" "Tesla" "NVIDIA" "S&amp;P 500" \
  "not share ownership" "permanent delegate"

# A catalogue with no prices on it still returns 200 and still lists four
# stocks. Checking for an actual dollar figure is what distinguishes "the
# price feed is up" from "the page rendered".
printf '\nlive prices\n'
# `grep -c` counts matching LINES, and minified HTML is one line — so it
# reports 1 however many prices are present. Count matches, not lines.
prices=$(curl -s "$BASE/" | grep -oE 'tabular font-medium">\$[0-9]' | wc -l)
if [ "$prices" -ge 4 ]; then
  printf '    ✓ %s of 4 stocks priced\n' "$prices"
else
  printf '    ✗ only %s of 4 stocks priced — the reference feed may be down\n' "$prices"
  fail=$((fail + 1))
fi

want "buy page" "$BASE/buy/aaplx" \
  "Buy Apple" "How much" "Where should the stock go" "wallet address"

want "admin" "$BASE/admin" \
  "Operator console" "ADMIN_TOKEN"

echo
if [ "$fail" -eq 0 ]; then echo "✅ every page rendered its content"; else echo "❌ $fail missing"; exit 1; fi
