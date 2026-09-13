/**
 * Pick a swap provider from the environment, once.
 *
 * The choice is made from `ENVIRONMENT`, not from a separate switch, so there
 * is exactly one way to end up on the mock and it is the same flag that decides
 * which mints, which RPC and which Diamond we use. A `SWAP_PROVIDER` override
 * exists for deliberate cross-testing and refuses the dangerous direction: you
 * may point mainnet at nothing, but you may never quietly run mainnet money
 * through a fixed-price mock.
 */
import { environment } from "../env.js";
import { JupiterProvider } from "./jupiter.js";
import { MockProvider } from "./mock.js";
import type { SwapProvider } from "./types.js";

export * from "./types.js";
export { JupiterProvider } from "./jupiter.js";
export { MockProvider } from "./mock.js";

let cached: SwapProvider | null = null;

export function swapProvider(): SwapProvider {
  if (cached) return cached;

  const override = process.env.SWAP_PROVIDER;
  const env = environment();

  if (override === "mock" && env === "mainnet") {
    throw new Error(
      `SWAP_PROVIDER=mock with ENVIRONMENT=mainnet. The mock transfers from a ` +
        `treasury reserve at a fixed price — running real money through it would ` +
        `hand out tokens at an unenforced rate. Refusing.`
    );
  }

  if (override === "jupiter") cached = new JupiterProvider();
  else if (override === "mock") cached = new MockProvider();
  else cached = env === "mainnet" ? new JupiterProvider() : new MockProvider();

  return cached;
}

/** Tests and scripts that construct their own provider. */
export function setSwapProvider(p: SwapProvider | null): void {
  cached = p;
}
