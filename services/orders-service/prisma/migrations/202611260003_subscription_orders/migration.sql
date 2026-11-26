ALTER TABLE "Subscription"
  ADD COLUMN "nextRenewalId" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  ADD COLUMN "nextRenewalAttemptAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Subscription_nextRenewalId_key" ON "Subscription"("nextRenewalId");

ALTER TABLE "Order" ADD COLUMN "renewalSubscriptionId" TEXT
  REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Order_renewalSubscriptionId_startDate_key" ON "Order"("renewalSubscriptionId", "startDate");
