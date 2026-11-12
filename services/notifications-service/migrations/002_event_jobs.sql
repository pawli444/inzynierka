ALTER TABLE "Notification" DROP CONSTRAINT "Notification_status_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_status_check"
  CHECK ("status" IN ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED'));
ALTER TABLE "Notification" ADD COLUMN "sourceEventId" TEXT UNIQUE;
ALTER TABLE "Notification" ADD COLUMN "encryptedMessage" TEXT;
ALTER TABLE "Notification" ADD COLUMN "expiresAt" TIMESTAMPTZ;
