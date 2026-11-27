ALTER TABLE "Delivery"
  ADD COLUMN "rescheduledDate" date,
  ADD COLUMN "scheduledDate" date GENERATED ALWAYS AS (
    COALESCE("rescheduledDate", "deliveryDate")
  ) STORED,
  ADD CONSTRAINT "Delivery_rescheduled_date_range" CHECK (
    "rescheduledDate" BETWEEN "deliveryDate" AND "deliveryDate" + 30
  ),
  ADD CONSTRAINT "Delivery_order_scheduled_date_key" UNIQUE ("orderId", "scheduledDate");

CREATE INDEX "Delivery_scheduled_date_idx" ON "Delivery" ("scheduledDate");
