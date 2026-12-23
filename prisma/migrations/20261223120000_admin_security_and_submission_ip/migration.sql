ALTER TABLE "BookingSubmissionLog" ADD COLUMN "ipAddress" TEXT;
ALTER TABLE "BookingSubmissionLog" ADD COLUMN "emailAddress" TEXT;
CREATE INDEX "BookingSubmissionLog_emailAddress_createdAt_idx"
  ON "BookingSubmissionLog"("emailAddress", "createdAt");

CREATE TYPE "AdminSecurityEventType" AS ENUM (
  'ADMIN_LOGIN',
  'ADMIN_INVITE_ACTIVATION',
  'ADMIN_RECOVERY'
);

CREATE TYPE "AdminSecurityEventResult" AS ENUM (
  'SUCCESS',
  'FAILURE',
  'BLOCKED'
);

CREATE TABLE "AdminSecurityEvent" (
  "id" TEXT NOT NULL,
  "eventType" "AdminSecurityEventType" NOT NULL,
  "result" "AdminSecurityEventResult" NOT NULL,
  "reasonCode" TEXT NOT NULL,
  "actorAdminUserId" TEXT,
  "requestId" TEXT,
  "requestPath" TEXT,
  "requestMethod" TEXT,
  "ipAddress" TEXT,
  "emailAddress" TEXT,
  "userAgent" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AdminSecurityEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AdminSecurityEvent_createdAt_id_idx" ON "AdminSecurityEvent"("createdAt", "id");
CREATE INDEX "AdminSecurityEvent_eventType_createdAt_idx" ON "AdminSecurityEvent"("eventType", "createdAt");
CREATE INDEX "AdminSecurityEvent_emailAddress_createdAt_idx" ON "AdminSecurityEvent"("emailAddress", "createdAt");
CREATE INDEX "AdminSecurityEvent_actorAdminUserId_createdAt_idx" ON "AdminSecurityEvent"("actorAdminUserId", "createdAt");
CREATE INDEX "AdminSecurityEvent_requestId_idx" ON "AdminSecurityEvent"("requestId");
