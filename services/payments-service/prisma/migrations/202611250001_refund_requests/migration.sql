CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELED');

ALTER TABLE "Payment"
  ADD COLUMN "observedRefundedPln" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Payment_observed_refund_amount_check"
    CHECK ("observedRefundedPln" BETWEEN 0 AND "amountPln");

ALTER TABLE "Refund"
  ALTER COLUMN "stripeRefundId" DROP NOT NULL,
  ADD COLUMN "requestKey" TEXT,
  ADD COLUMN "requestedAmountPln" INTEGER,
  ADD COLUMN "requestedBy" TEXT,
  ADD COLUMN "retryUntil" TIMESTAMP(3),
  ADD COLUMN "status" "RefundStatus" NOT NULL DEFAULT 'SUCCEEDED',
  ADD COLUMN "providerObservedAt" TIMESTAMP(3),
  ADD COLUMN "lastAttemptAt" TIMESTAMP(3),
  ADD CONSTRAINT "Refund_positive_amount_check" CHECK ("amountPln" > 0),
  ADD CONSTRAINT "Refund_requested_identity_check" CHECK (
    ("requestKey" IS NOT NULL AND "requestedBy" IS NOT NULL AND "retryUntil" IS NOT NULL)
    OR ("requestKey" IS NULL AND "requestedBy" IS NULL AND "retryUntil" IS NULL
      AND "stripeRefundId" IS NOT NULL)
  );

CREATE UNIQUE INDEX "Refund_paymentId_requestKey_key" ON "Refund"("paymentId", "requestKey");
CREATE INDEX "Refund_status_lastAttemptAt_id_idx" ON "Refund"("status", "lastAttemptAt", "id");
