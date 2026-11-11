ALTER TABLE "OrderStatusHistory" ADD COLUMN "sequence" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "actorId" TEXT, ADD COLUMN "sourceEventId" TEXT;
-- Preserve deterministic ordering even if a previous deployment already has history.
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "orderId" ORDER BY "createdAt", id) AS position
  FROM "OrderStatusHistory"
)
UPDATE "OrderStatusHistory" AS history SET "sequence" = numbered.position
FROM numbered WHERE history.id = numbered.id;
CREATE UNIQUE INDEX "OrderStatusHistory_orderId_sequence_key" ON "OrderStatusHistory"("orderId", "sequence");

CREATE TABLE "CompletedDelivery" (
  "deliveryId" TEXT NOT NULL PRIMARY KEY,
  "orderId" TEXT NOT NULL,
  "deliveryDate" DATE NOT NULL,
  "deliveredAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CompletedDelivery_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CompletedDelivery_orderId_deliveryDate_key" ON "CompletedDelivery"("orderId", "deliveryDate");
