ALTER TABLE "Notification" DROP CONSTRAINT "Notification_status_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_status_check"
  CHECK ("status" IN ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED', 'DEAD_LETTER'));
ALTER TABLE "Notification" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" >= 0);
ALTER TABLE "Notification" ADD COLUMN "nextAttemptAt" TIMESTAMPTZ;
UPDATE "Notification" SET "attempts"=1 WHERE "status" IN ('SENDING','SENT','FAILED');
UPDATE "Notification" SET "nextAttemptAt"=CURRENT_TIMESTAMP WHERE "status"='FAILED' AND "encryptedMessage" IS NOT NULL;
CREATE INDEX "Notification_queue_idx" ON "Notification"("status","nextAttemptAt","createdAt");
