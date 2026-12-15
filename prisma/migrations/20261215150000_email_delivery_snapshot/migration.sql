BEGIN;

-- Frozen provider request is populated lazily for queued jobs before their first send.
-- Nullable columns preserve all existing outbox rows and require no backfill.
ALTER TABLE "EmailLog"
  ADD COLUMN "deliverySnapshot" JSONB,
  ADD COLUMN "deliveryTransport" TEXT,
  ADD COLUMN "deliveryFirstAttemptAt" TIMESTAMP(3);

-- A pre-contract pending row with prior attempts has no frozen request or
-- trustworthy first-attempt timestamp. Do not retry it against today's
-- recipient/template/transport: its previous provider ACK may be ambiguous.
UPDATE "EmailLog"
SET "status" = 'FAILED',
    "processingStartedAt" = NULL,
    "processingToken" = NULL,
    "errorMessage" = 'Automatické opakování zastaveno při migraci doručovacího kontraktu; historický pokus nemá zmrazený požadavek ani bezpečný čas deduplikace. Ověřte doručení před ručním opakováním.',
    "payload" = CASE WHEN jsonb_typeof("payload") = 'object' THEN
      ("payload" - 'manageReservationUrl' - 'cancellationUrl' - 'approveUrl' - 'rejectUrl')
      || (SELECT COALESCE(jsonb_object_agg(key, '"[REDACTED]"'::jsonb), '{}'::jsonb)
          FROM jsonb_each("payload") WHERE key IN ('manageReservationUrl', 'cancellationUrl', 'approveUrl', 'rejectUrl'))
      ELSE "payload" END
WHERE "status" = 'PENDING'
  AND "attemptCount" > 0;

COMMIT;
