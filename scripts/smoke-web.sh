#!/usr/bin/env bash
# Smoke-test every HTTP surface against a running server.
#
# Checks status codes and the shape of what comes back — in particular that the
# public order endpoint returns the ALLOW-LISTED projection and not the raw row.
# A leak there would be invisible in a browser and obvious here.
#
#   npm run start &
#   bash scripts/smoke-web.sh <order-id>
set -uo pipefail

BASE="${BASE:-http://localhost:3000}"
ORDER="${1:-}"

fail=0
check() {
  local label="$1" url="$2" want="$3"
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' "$url")
  if [ "$code" = "$want" ]; then
    printf '  ✓ %-34s %s\n' "$label" "$code"
  else
    printf '  ✗ %-34s %s (wanted %s)\n' "$label" "$code" "$want"
    fail=$((fail + 1))
  fi
}

echo "smoke test against $BASE"
echo
echo "pages"
check "home"                 "$BASE/"                 200
check "buy (known stock)"    "$BASE/buy/aaplx"        200
check "buy (unknown stock)"  "$BASE/buy/nope"         404
check "admin"                "$BASE/admin"            200

echo
echo "api"
check "quote"                "$BASE/api/quote?stock=1&usd=20&currency=INR" 200
check "quote (bad stock)"    "$BASE/api/quote?stock=99&usd=20&currency=INR" 400
check "quote (bad currency)" "$BASE/api/quote?stock=1&usd=20&currency=XXX" 400
check "order (missing)"      "$BASE/api/orders/deadbeef" 404
check "admin without token"  "$BASE/api/admin"        401

if [ -n "$ORDER" ]; then
  echo
  echo "order $ORDER"
  check "order page"  "$BASE/order/$ORDER"                        200
  check "order api"   "$BASE/api/orders/$ORDER"                   200
  check "sse (once)"  "$BASE/api/orders/$ORDER/events?from=0&once=1" 200

  body=$(curl -s "$BASE/api/orders/$ORDER")
  echo
  echo "  public projection:"
  echo "$body" | head -c 400
  echo

  # The allow-list is the only thing standing between a shareable order link
  # and our treasury addresses. Checking it here means a field added to the
  # model without a thought cannot quietly start leaking.
  echo
  echo "  leak check:"
  leaked=0
  for field in signature txBase64 nonceAccount nonceValue cctpAttestation cctpMessage destAta mint quoteSnapshot failureDetail; do
    if echo "$body" | grep -q "\"$field\""; then
      echo "    ✗ LEAKED $field"
      leaked=$((leaked + 1))
    fi
  done
  if [ "$leaked" -eq 0 ]; then
    echo "    ✓ no internal fields in the public projection"
  else
    fail=$((fail + leaked))
  fi
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "✅ all checks passed"
else
  echo "❌ $fail check(s) failed"
  exit 1
fi
