CREATE TYPE "DiscountType" AS ENUM ('PERCENT', 'FIXED');

CREATE TABLE "DiscountCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" "DiscountType" NOT NULL,
    "value" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "maxUses" INTEGER NOT NULL,
    "maxUsesPerUser" INTEGER NOT NULL,
    "minimumOrderPln" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DiscountCode_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DiscountCode_valid_rules" CHECK (
      "code" ~ '^[A-Z0-9_-]{3,32}$'
      AND "value" > 0 AND ("type" <> 'PERCENT' OR "value" <= 100)
      AND "startsAt" < "expiresAt"
      AND "maxUsesPerUser" > 0 AND "maxUses" >= "maxUsesPerUser"
      AND "minimumOrderPln" >= 0
    )
);

CREATE UNIQUE INDEX "DiscountCode_code_key" ON "DiscountCode"("code");
ALTER TABLE "Order" ADD COLUMN "discountCodeId" TEXT;
ALTER TABLE "Order" ADD CONSTRAINT "Order_discountCodeId_fkey"
  FOREIGN KEY ("discountCodeId") REFERENCES "DiscountCode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Order_discountCodeId_userId_idx" ON "Order"("discountCodeId", "userId");
