#!/usr/bin/env bash
# Prove the relay refuses everything it should.
#
# This endpoint sends transactions from our hot wallet. Its whole safety
# argument is four checks, and an untested allow-list is a wish. Each case
# below is a thing someone could actually try with nothing but an order link.
#
#   bash scripts/smoke-relay.sh <our-order-id> <p2p-order-id>
set -uo pipefail
BASE="${BASE:-http://localhost:3000}"
ORDER="${1:-}"
P2P="${2:-}"
DIAMOND="${DIAMOND:-0xeb0BB8E3c014D915D9B2df03aBB130a1Fb44beb9}"

if [ -z "$ORDER" ] || [ -z "$P2P" ]; then
  echo "usage: bash scripts/smoke-relay.sh <order-id> <p2p-order-id>"; exit 2
fi

fail=0
# hex-encode a uint256 argument, 64 chars
arg() { printf '%064x' "$1"; }

PAID="0x1e31508e"     # paidBuyOrder(uint256)
TRANSFER="0xa9059cbb" # transfer(address,uint256) — must never be relayed

try() { # try <label> <json> <expect-status>
  local label="$1" json="$2" want="$3"
  local out code body
  out=$(curl -s -w '\n%{http_code}' -X POST "$BASE/api/orders/$ORDER/relay" \
        -H 'Content-Type: application/json' -d "$json")
  code=$(tail -n1 <<<"$out")
  body=$(sed '$d' <<<"$out")
  if [ "$code" = "$want" ]; then
    printf '  ✓ %-42s %s\n' "$label" "$code"
  else
    printf '  ✗ %-42s %s (wanted %s)\n     %s\n' "$label" "$code" "$want" "$body"
    fail=$((fail + 1))
  fi
}

echo "relay guards — order $ORDER (p2p $P2P)"
echo

# 1. Not the Diamond.
try "refuses a non-Diamond target" \
  "{\"to\":\"0x000000000000000000000000000000000000dEaD\",\"data\":\"$PAID$(arg "$P2P")\"}" 403

# 2. Not an allowed selector — an ERC20 transfer is the obvious attack.
try "refuses an unlisted selector (transfer)" \
  "{\"to\":\"$DIAMOND\",\"data\":\"$TRANSFER$(arg 1)$(arg 1)\"}" 403

# 3. THE important one: a valid call aimed at someone else's order.
try "refuses another order's id" \
  "{\"to\":\"$DIAMOND\",\"data\":\"$PAID$(arg 999999)\"}" 403

# 4. Malformed.
try "refuses a body with no data" "{\"to\":\"$DIAMOND\"}" 400
try "refuses truncated calldata"  "{\"to\":\"$DIAMOND\",\"data\":\"0x1e31\"}" 400

echo
if [ "$fail" -eq 0 ]; then
  echo "✅ every guard held"
  echo
  echo "Note: a well-formed paidBuyOrder for THIS order is deliberately not"
  echo "tested here — it would send a real transaction. The widget covers it."
else
  echo "❌ $fail guard(s) did not hold — do not ship this"
  exit 1
fi
