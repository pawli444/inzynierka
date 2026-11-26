CREATE TABLE "PaymentMandate" (
  "paymentId" TEXT PRIMARY KEY REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "termsVersion" TEXT NOT NULL,
  "maxTotalPln" INTEGER NOT NULL CHECK ("maxTotalPln" > 0),
  "consentedAt" TIMESTAMP(3) NOT NULL,
  "verifiedAt" TIMESTAMP(3),
  "stripeCustomerId" TEXT,
  "stripePaymentMethodId" TEXT,
  CONSTRAINT "PaymentMandate_verification_check" CHECK (
    ("verifiedAt" IS NULL AND "stripeCustomerId" IS NULL AND "stripePaymentMethodId" IS NULL) OR
    ("verifiedAt" >= "consentedAt" AND "stripeCustomerId" IS NOT NULL AND "stripePaymentMethodId" IS NOT NULL
      AND "verifiedAt" IS NOT NULL)
  )
);
