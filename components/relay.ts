"use client";

/**
 * The relay identity — the key that lets the buyer read the merchant's payment
 * details, and the one piece of this system we must never hold.
 *
 * HOW IT WORKS. When an order is placed, a `pubKey` travels with it to the
 * Diamond. The assigned merchant encrypts their UPI or PIX details to that key.
 * Only whoever holds the matching private key can decrypt them — which has to
 * be the buyer's browser, because the whole point is that the payment details
 * are not visible to the platform.
 *
 * WHY THIS FILE EXISTS AT ALL. We place the Base transaction server-side (the
 * buyer has no EVM wallet and no gas — that is the barrier this product
 * removes), so the public key has to travel from the browser to our API and
 * into `userBuyStock`. The PRIVATE half never leaves the browser.
 *
 * The store is `createLocalStorageRelayStore()` with its default key, which is
 * exactly what `<Checkout>` constructs internally. Sharing the store is what
 * lets the widget, mounted later in tracking-only mode on the order page,
 * decrypt details encrypted against a key generated here on the buy page.
 * Using our own store instead would produce a widget that loads, tracks the
 * order correctly, and shows no QR — with no error to explain it.
 *
 * If a buyer clears site data mid-order they lose the ability to read the
 * merchant's details and must cancel. That is inherent to end-to-end
 * encryption with a browser-held key, not something we can paper over.
 */
import { createLocalStorageRelayStore, createRelayIdentity } from "@p2pdotme/sdk/orders";

export interface RelayIdentity {
  readonly address: `0x${string}`;
  readonly publicKey: string;
  readonly privateKey: `0x${string}`;
}

/**
 * The buyer's relay identity, created once and reused.
 *
 * Reused rather than per-order on purpose: the widget reads whatever is in the
 * store when it mounts, so a fresh identity per order would orphan any order
 * still in flight.
 */
export async function ensureRelayIdentity(): Promise<RelayIdentity> {
  const store = createLocalStorageRelayStore();

  const existing = await store.get();
  if (existing) return existing;

  const identity = createRelayIdentity();
  await store.set(identity);
  return identity;
}

/**
 * The public half, or null if this browser cannot store one.
 *
 * Never throws. `localStorage` is unavailable in private windows on some
 * browsers and blocked outright by some privacy extensions, and neither should
 * take down the buy page — an order placed without a relay key still settles,
 * the buyer just cannot decrypt the merchant's details and has to cancel. That
 * is a better outcome than a page that refuses to load.
 */
export async function relayPublicKey(): Promise<string | null> {
  try {
    return (await ensureRelayIdentity()).publicKey;
  } catch {
    return null;
  }
}
