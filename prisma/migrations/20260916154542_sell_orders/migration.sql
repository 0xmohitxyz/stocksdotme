-- CreateTable
CREATE TABLE "SellOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "state" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "seller" TEXT NOT NULL,
    "stockId" INTEGER NOT NULL,
    "symbol" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "amountRaw" BIGINT NOT NULL,
    "minUsdcRaw" BIGINT NOT NULL,
    "receivedUsdcRaw" BIGINT NOT NULL DEFAULT 0,
    "signature" TEXT,
    "txBase64" TEXT,
    "failureCode" TEXT,
    "failureDetail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "settledAt" DATETIME
);

-- CreateIndex
CREATE UNIQUE INDEX "SellOrder_signature_key" ON "SellOrder"("signature");

-- CreateIndex
CREATE INDEX "SellOrder_seller_createdAt_idx" ON "SellOrder"("seller", "createdAt");

-- CreateIndex
CREATE INDEX "SellOrder_state_idx" ON "SellOrder"("state");
