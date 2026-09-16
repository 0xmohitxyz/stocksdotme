"use client";

/**
 * The seller's signature, from their embedded wallet.
 *
 * Isolated here for the same reason as everything else touching Privy: its
 * hooks throw without a provider, and the provider only mounts when an app id
 * is configured. This module is imported only by components that are
 * themselves rendered behind that condition.
 *
 * `signTransaction`, not `signAndSendTransaction`. We build the transaction and
 * pay its fee, so we also broadcast it — which lets the server verify the
 * signed bytes against what it quoted, and confirm the outcome by ledger delta
 * rather than by trusting a client's report of success.
 */
import { useCallback } from "react";
import { useSignTransaction } from "@privy-io/react-auth/solana";
import { VersionedTransaction } from "@solana/web3.js";
import { usePrivyWallets } from "./usePrivyWallets";

export interface SolanaSigner {
  /** True when there is an embedded wallet able to sign. */
  canSign: boolean;
  /** Takes base64, returns base64 with the seller's signature added. */
  signTransaction: (txBase64: string) => Promise<string>;
}

export function usePrivySolanaSigner(): SolanaSigner {
  const { solanaAddress } = usePrivyWallets();
  const { signTransaction: privySign } = useSignTransaction();

  const signTransaction = useCallback(
    async (txBase64: string): Promise<string> => {
      if (!solanaAddress) throw new Error("No Solana wallet to sign with.");

      const tx = VersionedTransaction.deserialize(Buffer.from(txBase64, "base64"));

      const signed = await privySign({
        transaction: tx,
        address: solanaAddress,
        // Privy needs a chain hint to pick the right wallet; the transaction
        // itself already carries everything else.
        chain: process.env.NEXT_PUBLIC_CLUSTER === "mainnet-beta" ? "solana" : "solana:devnet",
      } as never);

      // Privy hands back the serialised bytes, not a transaction object.
      const bytes = (signed as { signedTransaction?: Uint8Array }).signedTransaction;
      if (!bytes) throw new Error("The wallet returned no signed transaction.");
      return Buffer.from(bytes).toString("base64");
    },
    [solanaAddress, privySign]
  );

  return { canSign: !!solanaAddress, signTransaction };
}
