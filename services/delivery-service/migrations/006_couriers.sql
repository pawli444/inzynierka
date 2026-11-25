CREATE TABLE "Courier" (
  "userId" UUID PRIMARY KEY,
  "capacityBoxes" INTEGER NOT NULL CHECK ("capacityBoxes" > 0),
  "workFrom" TEXT NOT NULL,
  "workTo" TEXT NOT NULL,
  "area" DOUBLE PRECISION[],
  "revision" INTEGER NOT NULL DEFAULT 0,
  CHECK (
    "workFrom" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND "workTo" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND "workFrom" < "workTo"
  ),
  CHECK (
    "area" IS NULL OR (
      array_ndims("area") = 1 AND array_length("area", 1) = 4
      AND "area"[1] >= -180 AND "area"[3] <= 180 AND "area"[1] < "area"[3]
      AND "area"[2] >= -90 AND "area"[4] <= 90 AND "area"[2] < "area"[4]
    ) IS TRUE
  )
);
