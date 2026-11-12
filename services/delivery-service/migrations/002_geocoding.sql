ALTER TABLE "Delivery" ADD COLUMN "geocodingNextAttemptAt" TIMESTAMPTZ;
ALTER TABLE "Delivery" ADD COLUMN "geocodingFailureCode" TEXT;
CREATE INDEX "Delivery_geocoding_idx" ON "Delivery"("geocodingStatus","geocodingNextAttemptAt");
