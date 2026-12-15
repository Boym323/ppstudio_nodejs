-- Frozen provider request is populated lazily for queued jobs before their first send.
-- Nullable columns preserve all existing outbox rows and require no backfill.
ALTER TABLE "EmailLog"
  ADD COLUMN "deliverySnapshot" JSONB,
  ADD COLUMN "deliveryTransport" TEXT,
  ADD COLUMN "deliveryFirstAttemptAt" TIMESTAMP(3);
