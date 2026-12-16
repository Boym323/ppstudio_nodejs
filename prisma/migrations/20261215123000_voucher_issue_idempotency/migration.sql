BEGIN;

-- Nullable unique keys preserve every existing voucher and batch unchanged.
ALTER TABLE "Voucher"
  ADD COLUMN "createRequestKey" TEXT,
  ADD COLUMN "createRequestFingerprint" TEXT;

CREATE UNIQUE INDEX "Voucher_createRequestKey_key" ON "Voucher"("createRequestKey");

ALTER TABLE "VoucherPrintBatch"
  ADD COLUMN "createRequestKey" TEXT,
  ADD COLUMN "createRequestFingerprint" TEXT;

CREATE UNIQUE INDEX "VoucherPrintBatch_createRequestKey_key" ON "VoucherPrintBatch"("createRequestKey");

COMMIT;
