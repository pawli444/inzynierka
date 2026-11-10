CREATE TABLE "BenchmarkRun" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "split" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "runIndex" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "feasible" BOOLEAN NOT NULL,
    "timeLimitMs" INTEGER NOT NULL,
    "solveTimeMs" DOUBLE PRECISION NOT NULL,
    "objectiveValue" DOUBLE PRECISION,
    "record" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BenchmarkRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BenchmarkRun_sessionId_instanceId_algorithm_runIndex_key"
    ON "BenchmarkRun"("sessionId", "instanceId", "algorithm", "runIndex");
CREATE INDEX "BenchmarkRun_scenarioId_algorithm_timeLimitMs_idx"
    ON "BenchmarkRun"("scenarioId", "algorithm", "timeLimitMs");
CREATE INDEX "BenchmarkRun_sessionId_idx" ON "BenchmarkRun"("sessionId");
