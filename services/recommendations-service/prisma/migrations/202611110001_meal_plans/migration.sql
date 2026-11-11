-- CreateEnum
CREATE TYPE "PlanStatus" AS ENUM ('DRAFT', 'ACCEPTED', 'ORDERED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PlanAlgorithm" AS ENUM ('MILP', 'GENETIC', 'GREEDY');

-- CreateEnum
CREATE TYPE "MealSlot" AS ENUM ('BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER');

-- CreateTable
CREATE TABLE "MealPlan" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weekStart" DATE NOT NULL,
    "status" "PlanStatus" NOT NULL DEFAULT 'DRAFT',
    "algorithm" "PlanAlgorithm" NOT NULL,
    "targetCalories" INTEGER NOT NULL,
    "actualCalories" INTEGER NOT NULL,
    "totalCostPln" INTEGER NOT NULL,
    "inputSnapshot" JSONB NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "calorieDeviationPct" DECIMAL(8,4) NOT NULL,
    "macroDeviationPct" DECIMAL(8,4) NOT NULL,
    "diversityScore" DECIMAL(8,6) NOT NULL,
    "objectiveValue" DOUBLE PRECISION NOT NULL,
    "solveTimeMs" INTEGER NOT NULL,
    "feasible" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MealPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MealPlanDay" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "calories" INTEGER NOT NULL,
    "proteinG" DECIMAL(8,2) NOT NULL,
    "carbsG" DECIMAL(8,2) NOT NULL,
    "fatG" DECIMAL(8,2) NOT NULL,

    CONSTRAINT "MealPlanDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MealPlanItem" (
    "id" TEXT NOT NULL,
    "dayId" TEXT NOT NULL,
    "slot" "MealSlot" NOT NULL,
    "mealId" TEXT NOT NULL,
    "mealName" TEXT NOT NULL,
    "calories" INTEGER NOT NULL,
    "proteinG" DECIMAL(8,2) NOT NULL,
    "carbsG" DECIMAL(8,2) NOT NULL,
    "fatG" DECIMAL(8,2) NOT NULL,
    "pricePln" INTEGER NOT NULL,
    "allergenCodes" TEXT[],
    "dietTags" TEXT[],
    "ingredientCodes" TEXT[],
    "mealVersion" INTEGER NOT NULL,

    CONSTRAINT "MealPlanItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MealPlan_userId_weekStart_idx" ON "MealPlan"("userId", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "MealPlanDay_planId_dayOfWeek_key" ON "MealPlanDay"("planId", "dayOfWeek");

-- CreateIndex
CREATE UNIQUE INDEX "MealPlanDay_planId_date_key" ON "MealPlanDay"("planId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "MealPlanItem_dayId_slot_key" ON "MealPlanItem"("dayId", "slot");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_aggregateId_sequence_key" ON "OutboxEvent"("aggregateId", "sequence");

-- AddForeignKey
ALTER TABLE "MealPlanDay" ADD CONSTRAINT "MealPlanDay_planId_fkey" FOREIGN KEY ("planId") REFERENCES "MealPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MealPlanItem" ADD CONSTRAINT "MealPlanItem_dayId_fkey" FOREIGN KEY ("dayId") REFERENCES "MealPlanDay"("id") ON DELETE CASCADE ON UPDATE CASCADE;


