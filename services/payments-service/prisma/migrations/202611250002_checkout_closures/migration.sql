CREATE TABLE "CheckoutClosure" (
  "orderId" TEXT PRIMARY KEY,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "compensationKey" TEXT UNIQUE,
  "compensationActorId" TEXT,
  "compensationNextAt" TIMESTAMP(3),
  "compensatedAt" TIMESTAMP(3),
  CONSTRAINT "CheckoutClosure_compensation_fields_check" CHECK (
    ("compensationKey" IS NULL AND "compensationActorId" IS NULL)
    OR ("compensationKey" IS NOT NULL AND "compensationActorId" IS NOT NULL)
  )
);
CREATE INDEX "CheckoutClosure_compensatedAt_compensationNextAt_idx"
  ON "CheckoutClosure" ("compensatedAt", "compensationNextAt");

CREATE TABLE "ConsumerFailure" (
  "key" TEXT PRIMARY KEY, "eventId" TEXT, "stream" TEXT NOT NULL,
  "consumerGroup" TEXT NOT NULL, "streamId" TEXT NOT NULL, "fields" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0, "status" TEXT NOT NULL DEFAULT 'PENDING',
  "nextAttemptAt" TIMESTAMP(3), "lastError" TEXT NOT NULL,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "ProcessedEvent" (
  "eventId" TEXT PRIMARY KEY, "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ProcessedEvent_processedAt_idx" ON "ProcessedEvent" ("processedAt");
