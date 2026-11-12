CREATE TABLE "DeliveryPreference" (
  "userId" UUID PRIMARY KEY,
  "timeWindowFrom" TEXT NOT NULL DEFAULT '06:00',
  "timeWindowTo" TEXT NOT NULL DEFAULT '10:00',
  CHECK ("timeWindowFrom" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "timeWindowTo" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "timeWindowFrom" < "timeWindowTo")
);
CREATE TABLE "DeliveryOrder" (
  "orderId" UUID PRIMARY KEY,
  "userId" UUID NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('CONFIRMED','CANCELLED'))
);
CREATE TABLE "Delivery" (
  "id" UUID PRIMARY KEY,
  "orderId" UUID NOT NULL REFERENCES "DeliveryOrder"("orderId"),
  "userId" UUID NOT NULL,
  "deliveryDate" DATE NOT NULL,
  "address" JSONB NOT NULL,
  "latitude" NUMERIC(9,6),
  "longitude" NUMERIC(9,6),
  "geocodingStatus" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("geocodingStatus" IN ('PENDING','VERIFIED','FAILED')),
  "status" TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK ("status" IN ('SCHEDULED','ASSIGNED','IN_TRANSIT','DELIVERED','FAILED','CANCELLED')),
  "timeWindowFrom" TEXT NOT NULL,
  "timeWindowTo" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("orderId","deliveryDate"),
  CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180),
  CHECK ("geocodingStatus" <> 'VERIFIED' OR ("latitude" IS NOT NULL AND "longitude" IS NOT NULL)),
  CHECK ("timeWindowFrom" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "timeWindowTo" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "timeWindowFrom" < "timeWindowTo")
);
CREATE INDEX "Delivery_date_status_idx" ON "Delivery"("deliveryDate","status");
CREATE INDEX "Delivery_userId_idx" ON "Delivery"("userId");
CREATE TABLE "Route" (
  "id" UUID PRIMARY KEY, "courierId" UUID NOT NULL, "date" DATE NOT NULL,
  "algorithm" TEXT NOT NULL, "totalDistanceM" INTEGER NOT NULL CHECK ("totalDistanceM">=0),
  "totalDurationS" INTEGER NOT NULL CHECK ("totalDurationS">=0), "stopCount" INTEGER NOT NULL CHECK ("stopCount">=0),
  "computeTimeMs" INTEGER NOT NULL CHECK ("computeTimeMs">=0),
  "depotLat" NUMERIC(9,6) NOT NULL CHECK ("depotLat" BETWEEN -90 AND 90),
  "depotLng" NUMERIC(9,6) NOT NULL CHECK ("depotLng" BETWEEN -180 AND 180),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE ("courierId","date")
);
CREATE TABLE "RouteStop" (
  "id" UUID PRIMARY KEY, "routeId" UUID NOT NULL REFERENCES "Route"("id") ON DELETE CASCADE,
  "deliveryId" UUID NOT NULL UNIQUE REFERENCES "Delivery"("id"),
  "sequence" INTEGER NOT NULL CHECK ("sequence">0),
  "legDistanceM" INTEGER NOT NULL CHECK ("legDistanceM">=0),
  "legDurationS" INTEGER NOT NULL CHECK ("legDurationS">=0),
  "estimatedAt" TIMESTAMPTZ, "completedAt" TIMESTAMPTZ, UNIQUE ("routeId","sequence")
);
CREATE TABLE "DistanceMatrixCache" (
  "id" UUID PRIMARY KEY, "cacheKey" TEXT NOT NULL UNIQUE, "points" JSONB NOT NULL,
  "matrix" JSONB NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX "DistanceMatrixCache_expires_idx" ON "DistanceMatrixCache"("expiresAt");
CREATE TABLE "ProcessedEvent" ("eventId" TEXT PRIMARY KEY, "processedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "ProcessedEvent_processedAt_idx" ON "ProcessedEvent"("processedAt");
