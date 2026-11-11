CREATE TYPE "PaymentStatus" AS ENUM ('CREATED', 'PROCESSING', 'SUCCEEDED', 'EXPIRED', 'FAILED', 'REFUNDED');

CREATE TABLE "Payment" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "stripeSessionId" TEXT,
  "stripePaymentIntentId" TEXT,
  "sessionExpiresAt" TIMESTAMP(3) NOT NULL,
  "stripeCreateKey" TEXT NOT NULL,
  "stripeApiVersion" TEXT NOT NULL,
  "sessionCreateRequest" JSONB NOT NULL,
  "sessionCreateHash" TEXT NOT NULL,
  "creationStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "creationRetryUntil" TIMESTAMP(3) NOT NULL,
  "requiresReview" BOOLEAN NOT NULL DEFAULT false,
  "amountPln" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'PLN',
  "status" "PaymentStatus" NOT NULL DEFAULT 'CREATED',
  "failureReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Payment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Payment_amount_check" CHECK ("amountPln" > 0 AND currency = 'PLN'),
  CONSTRAINT "Payment_retry_window_check" CHECK ("creationRetryUntil" > "creationStartedAt" AND "creationRetryUntil" < "sessionExpiresAt")
);
CREATE UNIQUE INDEX "Payment_orderId_key" ON "Payment"("orderId");
CREATE UNIQUE INDEX "Payment_stripeSessionId_key" ON "Payment"("stripeSessionId");
CREATE UNIQUE INDEX "Payment_stripePaymentIntentId_key" ON "Payment"("stripePaymentIntentId");
CREATE UNIQUE INDEX "Payment_stripeCreateKey_key" ON "Payment"("stripeCreateKey");
CREATE INDEX "Payment_userId_createdAt_idx" ON "Payment"("userId", "createdAt");
CREATE INDEX "Payment_status_sessionExpiresAt_idx" ON "Payment"("status", "sessionExpiresAt");

CREATE TABLE "Refund" (
  "id" TEXT NOT NULL,
  "paymentId" TEXT NOT NULL,
  "stripeRefundId" TEXT NOT NULL,
  "amountPln" INTEGER NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Refund_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Refund_amount_check" CHECK ("amountPln" > 0)
);
CREATE UNIQUE INDEX "Refund_stripeRefundId_key" ON "Refund"("stripeRefundId");
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ProcessedWebhook" (
  "stripeEventId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProcessedWebhook_pkey" PRIMARY KEY ("stripeEventId")
);

CREATE TABLE "OutboxEvent" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "publishedAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3),
  "lastError" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OutboxEvent_status_check" CHECK (status IN ('PENDING', 'PUBLISHED', 'DEAD')),
  CONSTRAINT "OutboxEvent_sequence_check" CHECK (sequence > 0 AND attempts >= 0)
);
CREATE UNIQUE INDEX "OutboxEvent_aggregateId_sequence_key" ON "OutboxEvent"("aggregateId", "sequence");
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent"("status", "nextAttemptAt");
CREATE INDEX "OutboxEvent_publishedAt_idx" ON "OutboxEvent"("publishedAt");
