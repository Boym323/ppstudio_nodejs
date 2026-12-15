BEGIN;

-- Bounded, replace-in-place worker liveness record (no per-iteration history).
CREATE TABLE "EmailWorkerHeartbeat" (
  "id" TEXT NOT NULL,
  "heartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EmailWorkerHeartbeat_pkey" PRIMARY KEY ("id")
);

-- Narrow periodic recovery scan for already verified unmatched provider events.
CREATE INDEX "EmailProviderWebhookEvent_provider_outcome_processedAt_idx"
  ON "EmailProviderWebhookEvent"("provider", "outcome", "processedAt");

COMMIT;
