ALTER TABLE "Order" ADD COLUMN "nextRenewalPaymentAt" TIMESTAMP(3);
UPDATE "Order" SET "nextRenewalPaymentAt" = CURRENT_TIMESTAMP
WHERE "renewalSubscriptionId" IS NOT NULL AND status = 'PENDING_PAYMENT';
CREATE INDEX "Order_nextRenewalPaymentAt_idx" ON "Order"("nextRenewalPaymentAt");
