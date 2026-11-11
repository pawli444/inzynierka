ALTER TABLE "Payment" ADD COLUMN "cardLast4" TEXT, ADD COLUMN "cardBrand" TEXT;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_card_summary_check" CHECK (
  ("cardLast4" IS NULL AND "cardBrand" IS NULL) OR
  ("cardLast4" IS NOT NULL AND "cardBrand" IS NOT NULL AND
   "cardLast4" ~ '^[0-9]{4}$' AND "cardBrand" ~ '^[a-z_]{1,32}$')
);
