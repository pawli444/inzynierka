CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'PAUSED', 'CANCELLED');
CREATE TYPE "SubscriptionFrequency" AS ENUM ('WEEKLY');

CREATE TABLE "Subscription" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "initialOrderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "paymentMandateId" TEXT NOT NULL,
  "consentVersion" TEXT NOT NULL,
  "maxTotalPln" INTEGER NOT NULL CHECK ("maxTotalPln" > 0),
  "frequency" "SubscriptionFrequency" NOT NULL DEFAULT 'WEEKLY',
  "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
  "nextWeekStart" DATE NOT NULL,
  "nextRenewalAt" TIMESTAMP(3) NOT NULL,
  "pausedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Subscription_nextWeekStart_check" CHECK (EXTRACT(ISODOW FROM "nextWeekStart") = 1),
  CONSTRAINT "Subscription_status_timestamps_check" CHECK (
    ("status" = 'ACTIVE' AND "pausedAt" IS NULL AND "cancelledAt" IS NULL) OR
    ("status" = 'PAUSED' AND "pausedAt" IS NOT NULL AND "cancelledAt" IS NULL) OR
    ("status" = 'CANCELLED' AND "cancelledAt" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "Subscription_initialOrderId_key" ON "Subscription"("initialOrderId");
CREATE UNIQUE INDEX "Subscription_paymentMandateId_key" ON "Subscription"("paymentMandateId");
CREATE INDEX "Subscription_userId_createdAt_idx" ON "Subscription"("userId", "createdAt");
CREATE INDEX "Subscription_status_nextRenewalAt_idx" ON "Subscription"("status", "nextRenewalAt");
