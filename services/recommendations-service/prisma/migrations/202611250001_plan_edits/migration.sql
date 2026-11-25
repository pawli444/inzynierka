ALTER TABLE "MealPlan" ADD COLUMN "editRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "MealPlanItem" ADD COLUMN "isLocked" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "MealPlanUndo" (
    "planId" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    CONSTRAINT "MealPlanUndo_pkey" PRIMARY KEY ("planId"),
    CONSTRAINT "MealPlanUndo_planId_fkey" FOREIGN KEY ("planId") REFERENCES "MealPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
