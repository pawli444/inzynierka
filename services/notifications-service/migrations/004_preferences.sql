CREATE TABLE "NotificationPreference" (
  "userId" UUID NOT NULL,
  "type" TEXT NOT NULL CHECK ("type" = 'MARKETING_UPDATE'),
  "enabled" BOOLEAN NOT NULL,
  "revision" UUID NOT NULL,
  PRIMARY KEY ("userId", "type")
);

ALTER TABLE "Notification" ADD COLUMN "marketingUserId" UUID;
ALTER TABLE "Notification" ADD COLUMN "consentRevision" UUID;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_marketing_consent_check"
  CHECK (("marketingUserId" IS NULL) = ("consentRevision" IS NULL));
