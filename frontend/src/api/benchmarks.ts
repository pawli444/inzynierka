import { z } from 'zod';
import { api } from './http';

export const scenarios = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10'] as const;
export const algorithms = ['MILP', 'GENETIC', 'GREEDY'] as const;
export type BenchmarkFilters = { scenarioId?: string; algorithm?: string; sessionId?: string };
const base = '/admin/benchmarks';
const job = z.object({
  id: z.uuid(),
  scenarioId: z.enum(scenarios),
  state: z.enum(['RUNNING', 'COMPLETE', 'COMPLETE_WITH_ERRORS', 'FAILED', 'INTERRUPTED']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  measured: z.int().nonnegative(),
});
export async function listBenchmarkRuns(
  filters: BenchmarkFilters,
  page: number,
  signal?: AbortSignal,
) {
  const schema = z.object({
    data: z.array(
      z.object({
        id: z.uuid(),
        sessionId: z.uuid(),
        scenarioId: z.enum(scenarios),
        algorithm: z.enum(algorithms),
        split: z.enum(['tuning', 'evaluation']),
        status: z.string(),
        feasible: z.boolean(),
        timeLimitMs: z.int().positive(),
        solveTimeMs: z.number().nonnegative(),
        objectiveValue: z.number().nonnegative().nullable(),
        createdAt: z.iso.datetime(),
      }),
    ),
    meta: z.object({ page: z.int(), totalPages: z.int() }),
  });
  return schema.parse(
    (await api.get(base, { params: { ...filters, page, limit: 10 }, signal })).data,
  );
}

export async function getBenchmarkSummary(filters: BenchmarkFilters, signal?: AbortSignal) {
  const schema = z.object({
    data: z.array(
      z.object({
        algorithm: z.enum(algorithms),
        runs: z.int().positive(),
        feasibleRuns: z.int().nonnegative(),
        medianSolveTimeMs: z.number().nonnegative(),
        medianObjectiveValue: z.number().nonnegative().nullable(),
        feasibleRate: z.number().min(0).max(1),
      }),
    ),
    meta: z.object({ sessionId: z.uuid().nullable() }),
  });
  return schema.parse((await api.get(`${base}/summary`, { params: filters, signal })).data);
}

export async function runBenchmarkDemo(scenarioId: string) {
  return job.parse((await api.post(`${base}/run`, { scenarioId })).data.data);
}

export async function getBenchmarkJob(id: string, signal?: AbortSignal) {
  const result = job.parse((await api.get(`${base}/jobs/${id}`, { signal })).data.data);
  if (result.id !== id) throw new Error('Benchmark job mismatch');
  return result;
}
