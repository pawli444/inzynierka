ALTER TABLE "DeliveryPreference" ADD COLUMN "timeWindowZone" TEXT NOT NULL DEFAULT 'UTC'
  CHECK ("timeWindowZone" IN ('UTC', 'Europe/Warsaw'));
ALTER TABLE "Delivery" ADD COLUMN "timeWindowZone" TEXT NOT NULL DEFAULT 'UTC'
  CHECK ("timeWindowZone" IN ('UTC', 'Europe/Warsaw'));
