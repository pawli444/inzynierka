ALTER TABLE "User" ADD COLUMN "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lockedUntil" TIMESTAMP(3), ADD COLUMN "eventSequence" INTEGER NOT NULL DEFAULT 1;
UPDATE "User" SET "eventSequence" = GREATEST(1, COALESCE((SELECT MAX(sequence) FROM "OutboxEvent" WHERE "aggregateId" = "User".id),1));
CREATE TYPE "Sex" AS ENUM ('MALE','FEMALE');
CREATE TYPE "Goal" AS ENUM ('WEIGHT_LOSS','MAINTENANCE','MUSCLE_GAIN');
CREATE TYPE "ActivityLevel" AS ENUM ('SEDENTARY','LIGHT','MODERATE','ACTIVE','VERY_ACTIVE');
CREATE TYPE "RestrictionType" AS ENUM ('ALLERGEN','DIET_TYPE','DISLIKED_INGREDIENT');
CREATE TABLE "NutritionProfile" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL UNIQUE REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "version" INTEGER NOT NULL DEFAULT 1, "sex" "Sex" NOT NULL, "birthDate" DATE NOT NULL,
 "heightCm" INTEGER NOT NULL, "weightKg" DECIMAL(5,2) NOT NULL, "activityLevel" "ActivityLevel" NOT NULL, "goal" "Goal" NOT NULL,
 "bmr" INTEGER NOT NULL, "tdee" INTEGER NOT NULL, "targetCalories" INTEGER NOT NULL,
 "targetProteinG" INTEGER NOT NULL, "targetCarbsG" INTEGER NOT NULL, "targetFatG" INTEGER NOT NULL,
 "mealsPerDay" INTEGER NOT NULL DEFAULT 5, "weeklyBudgetPln" INTEGER NOT NULL DEFAULT 70000,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "UserRestriction" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "type" "RestrictionType" NOT NULL, "value" TEXT NOT NULL
);
CREATE UNIQUE INDEX "UserRestriction_userId_type_value_key" ON "UserRestriction"("userId","type","value");
CREATE TABLE "Address" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "label" TEXT NOT NULL DEFAULT 'Domyślny', "street" TEXT NOT NULL, "city" TEXT NOT NULL, "postalCode" TEXT NOT NULL,
 "latitude" DECIMAL(9,6), "longitude" DECIMAL(9,6), "verificationStatus" TEXT NOT NULL DEFAULT 'PENDING', "isDefault" BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX "Address_userId_idx" ON "Address"("userId");
CREATE UNIQUE INDEX "Address_one_default_per_user" ON "Address"("userId") WHERE "isDefault" = true;
CREATE TABLE "PasswordResetToken" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "tokenHash" TEXT NOT NULL UNIQUE, "expiresAt" TIMESTAMP(3) NOT NULL, "usedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken"("expiresAt");
