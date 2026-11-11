CREATE TABLE "ProcessedEvent" (
  "eventId" TEXT PRIMARY KEY, "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ProcessedEvent_processedAt_idx" ON "ProcessedEvent"("processedAt");
CREATE TABLE "ConsumerFailure" (
  "key" TEXT PRIMARY KEY, "eventId" TEXT, "stream" TEXT NOT NULL,
  "consumerGroup" TEXT NOT NULL, "streamId" TEXT NOT NULL, "fields" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0, "status" TEXT NOT NULL DEFAULT 'PENDING',
  "nextAttemptAt" TIMESTAMP(3), "lastError" TEXT NOT NULL,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
