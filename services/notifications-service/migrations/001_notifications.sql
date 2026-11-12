CREATE TABLE IF NOT EXISTS "ProcessedEvent" (
  "eventId" TEXT PRIMARY KEY,
  "processedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "ProcessedEvent_processedAt_idx" ON "ProcessedEvent"("processedAt");

CREATE TABLE "Notification" (
  "id" UUID PRIMARY KEY,
  "recipient" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "transport" TEXT NOT NULL CHECK ("transport" IN ('mailhog', 'sendgrid', 'noop')),
  "status" TEXT NOT NULL CHECK ("status" IN ('SENDING', 'SENT', 'FAILED', 'SKIPPED')),
  "providerId" TEXT,
  "failureCode" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "Notification_status_createdAt_idx" ON "Notification"("status", "createdAt");
