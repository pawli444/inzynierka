ALTER TABLE "Route" ADD COLUMN "departureAt" TIMESTAMPTZ;
ALTER TABLE "Route" ADD COLUMN "estimatedReturnAt" TIMESTAMPTZ;
ALTER TABLE "Route" ADD COLUMN "matrixSource" TEXT CHECK ("matrixSource" IN ('ORS','MOCK','HAVERSINE'));
ALTER TABLE "Route" ADD COLUMN "matrixKey" TEXT;
ALTER TABLE "Route" ADD COLUMN "drivingDurationS" INTEGER CHECK ("drivingDurationS">=0);
ALTER TABLE "Route" ADD COLUMN "serviceDurationS" INTEGER CHECK ("serviceDurationS">=0);
ALTER TABLE "Route" ADD COLUMN "returnDistanceM" INTEGER CHECK ("returnDistanceM">=0);
ALTER TABLE "Route" ADD COLUMN "returnDurationS" INTEGER CHECK ("returnDurationS">=0);
