# Getting whitelisted on the P2P Diamond

Three documents, in order. **The order is not optional** — the whitelist request
requires a merged commit SHA, so it cannot be filed first.

| # | File | When | Where |
| - | ---- | ---- | ----- |
| 1 | `1-proposal-issue.md` | before the PR | new issue, "New integrator proposal" |
| 2 | `2-pull-request.md` | after the proposal | PR from `0xmohitxyz:feat/stocks-integrator` -> `p2pdotme:main` |
| 3 | `3-whitelist-request.md` | **after the PR merges** | new issue, "Whitelist request" |

## Why two steps

Their words: *"a code review never directly grants on-chain power."* Merging says
the contract conforms; whitelisting says this exact deployed bytecode may call
`placeB2BOrder`. Keeping them apart means a compromise of the repo does not
auto-grant Diamond access.

## Between 2 and 3

**Verify on Basescan.** Needs a free API key from basescan.org as
`BASESCAN_API_KEY`, then from `p2p/payment-integrators`:

```
npx hardhat verify --network baseSepolia 0xd2507c02B01dbd00eA778CA91Bb4aAeC7200fd27 \
  0xeb0BB8E3c014D915D9B2df03aBB130a1Fb44beb9 \
  0x4095fE4f1E636f11A95820BA2bB87F335Bd1040d \
  0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA \
  0x036CbD53842c5426634e7929541eC2318f3dCF7e \
  0x2f461201b71edb60e12fa0314b8142ce277546fec5db817996a7c555bd3e959c \
  5 50000000 5
```

## Three things that will cost you a redeploy if ignored

1. **Do not verify or file the whitelist request before the PR merges.** If
   review changes the source, the bytecode changes, the address changes, and
   everything in document 3 is stale.

2. **`proxyImpl` is set-once.** Re-registering the same integrator with a
   different one reverts with `B2BProxyImplLocked`. Redeploying *after*
   registration means a fresh whitelist request for a new address.

3. **Mainnet requires a whitelisted Sepolia deployment first**, plus at least
   one successful end-to-end order including the `onOrderComplete` callback.
   Sepolia is the critical path, not a warm-up.

## Regenerating the on-chain values

`npm run whitelist:data` reads every field in document 3 off-chain and
on-chain. Do not hand-edit them: reviewers recompile the merged commit and
compare the runtime bytecode hash, so a transcription error costs a round trip.
