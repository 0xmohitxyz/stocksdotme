-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ref" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "environment" TEXT NOT NULL,
    "stockId" INTEGER NOT NULL,
    "symbol" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "fiatAmount" TEXT NOT NULL,
    "usdcAmountRaw" BIGINT NOT NULL,
    "solanaAddress" TEXT NOT NULL,
    "destAta" TEXT NOT NULL,
    "quoteSnapshot" TEXT NOT NULL,
    "p2pOrderId" TEXT,
    "p2pPlaceTxHash" TEXT,
    "burnTxHash" TEXT,
    "cctpNonce" TEXT,
    "cctpMessage" TEXT,
    "cctpAttestation" TEXT,
    "mintedRaw" BIGINT,
    "mintSignature" TEXT,
    "deliveredRaw" BIGINT NOT NULL DEFAULT 0,
    "refundedRaw" BIGINT NOT NULL DEFAULT 0,
    "failureCode" TEXT,
    "failureDetail" TEXT,
    "terminalAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "Delivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "minOutRaw" BIGINT NOT NULL,
    "destAta" TEXT NOT NULL,
    "destMint" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Delivery_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeliveryAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deliveryId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "nonceAccount" TEXT NOT NULL,
    "nonceValue" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "txBase64" TEXT NOT NULL,
    "minOutRaw" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "observedOutRaw" BIGINT,
    "onChainError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" DATETIME,
    CONSTRAINT "DeliveryAttempt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "NonceAccount" (
    "pubkey" TEXT NOT NULL PRIMARY KEY,
    "authority" TEXT NOT NULL,
    "leasedOrderId" TEXT,
    "leasedAt" DATETIME,
    "lastKnownValue" TEXT,
    "healthy" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "OrderEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "publicMessage" TEXT,
    "data" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrderEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProcessedChainEvent" (
    "txHash" TEXT NOT NULL,
    "logIndex" INTEGER NOT NULL,
    "orderId" TEXT,
    "kind" TEXT NOT NULL,
    "seenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("txHash", "logIndex")
);

-- CreateTable
CREATE TABLE "TreasuryMovement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "chain" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "amountRaw" BIGINT NOT NULL,
    "kind" TEXT NOT NULL,
    "orderId" TEXT,
    "externalRef" TEXT NOT NULL,
    "logIndex" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "route" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AdminAudit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "orderId" TEXT,
    "payload" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "OperationalFlag" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_ref_key" ON "Order"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "Order_p2pOrderId_key" ON "Order"("p2pOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_p2pPlaceTxHash_key" ON "Order"("p2pPlaceTxHash");

-- CreateIndex
CREATE UNIQUE INDEX "Order_burnTxHash_key" ON "Order"("burnTxHash");

-- CreateIndex
CREATE UNIQUE INDEX "Order_cctpNonce_key" ON "Order"("cctpNonce");

-- CreateIndex
CREATE UNIQUE INDEX "Order_mintSignature_key" ON "Order"("mintSignature");

-- CreateIndex
CREATE INDEX "Order_state_nextAttemptAt_idx" ON "Order"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Order_environment_createdAt_idx" ON "Order"("environment", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_orderId_key" ON "Delivery"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryAttempt_signature_key" ON "DeliveryAttempt"("signature");

-- CreateIndex
CREATE INDEX "DeliveryAttempt_status_idx" ON "DeliveryAttempt"("status");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryAttempt_deliveryId_attempt_key" ON "DeliveryAttempt"("deliveryId", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryAttempt_nonceAccount_nonceValue_key" ON "DeliveryAttempt"("nonceAccount", "nonceValue");

-- CreateIndex
CREATE UNIQUE INDEX "NonceAccount_leasedOrderId_key" ON "NonceAccount"("leasedOrderId");

-- CreateIndex
CREATE INDEX "NonceAccount_leasedOrderId_healthy_idx" ON "NonceAccount"("leasedOrderId", "healthy");

-- CreateIndex
CREATE INDEX "OrderEvent_orderId_seq_idx" ON "OrderEvent"("orderId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "OrderEvent_orderId_seq_key" ON "OrderEvent"("orderId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "OrderEvent_orderId_dedupeKey_key" ON "OrderEvent"("orderId", "dedupeKey");

-- CreateIndex
CREATE INDEX "TreasuryMovement_orderId_idx" ON "TreasuryMovement"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "TreasuryMovement_chain_externalRef_logIndex_asset_direction_key" ON "TreasuryMovement"("chain", "externalRef", "logIndex", "asset", "direction");

-- CreateIndex
CREATE INDEX "AdminAudit_orderId_idx" ON "AdminAudit"("orderId");
