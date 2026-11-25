import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type Redis from 'ioredis';
import { ConflictError, logger, NotFoundError, ServiceUnavailableError } from '@nutriplan/common';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { benchmarkEnvironment } from './environment.ts';
import { defaultBenchmarkConfig, runBenchmark } from './runner.ts';
import type { BenchmarkScenarioId } from './scenarios.ts';

const active = 'nutriplan:benchmark:active';
const expirySeconds = 86_400;
const jobKey = (id: string) => `nutriplan:benchmark:job:${id}`;
const begin = `
  if redis.call('exists', KEYS[1]) == 1 then return 0 end
  redis.call('set', KEYS[1], ARGV[1], 'EX', 90)
  redis.call('set', KEYS[2], ARGV[2], 'EX', ARGV[3])
  return 1
`;
const complete = `
  if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
  redis.call('set', KEYS[2], ARGV[2], 'EX', ARGV[3])
  redis.call('del', KEYS[1])
  return 1
`;

export type BenchmarkJob = {
  id: string;
  scenarioId: BenchmarkScenarioId;
  state: 'RUNNING' | 'COMPLETE' | 'COMPLETE_WITH_ERRORS' | 'FAILED' | 'INTERRUPTED';
  startedAt: string;
  finishedAt: string | null;
  measured: number;
};

export function benchmarkJobs(db: PrismaClient, redis: Redis, runner = runBenchmark) {
  const controller = new AbortController();
  let pending: Promise<void> | undefined;

  async function execute(job: BenchmarkJob) {
    let state: BenchmarkJob['state'] = 'FAILED';
    let measured = 0;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      const environment = await benchmarkEnvironment(
        fileURLToPath(new URL('../../../../', import.meta.url)),
        'runtime',
      );
      const summary = await runner(
        {
          ...defaultBenchmarkConfig(),
          scenarios: [job.scenarioId],
          instancesPerScenario: 1,
          runs: 1,
          timeLimitMs: 1_000,
          hardTimeoutMs: 2_000,
        },
        {
          signal,
          environment,
          sessionId: job.id,
          sink: {
            async write(record) {
              if (signal.aborted) throw new Error('Benchmark job interrupted');
              const {
                id,
                sessionId,
                scenarioId,
                split,
                instanceId,
                algorithm,
                runIndex,
                status,
                feasible,
                timeLimitMs,
                solveTimeMs,
                objectiveValue,
                createdAt,
              } = record;
              await db.benchmarkRun.create({
                data: {
                  id,
                  sessionId,
                  scenarioId,
                  split,
                  instanceId,
                  algorithm,
                  runIndex,
                  status,
                  feasible,
                  timeLimitMs,
                  solveTimeMs,
                  objectiveValue,
                  createdAt,
                  record: JSON.parse(JSON.stringify(record)),
                },
              });
              measured++;
            },
          },
        },
      );
      state = summary.errors ? 'COMPLETE_WITH_ERRORS' : 'COMPLETE';
    } catch (error) {
      state = controller.signal.aborted ? 'INTERRUPTED' : 'FAILED';
      logger.error({ err: error, benchmarkJobId: job.id }, 'Benchmark job stopped');
    }
    const result = { ...job, measured, state, finishedAt: new Date().toISOString() };
    await redis.eval(
      complete,
      2,
      active,
      jobKey(job.id),
      job.id,
      JSON.stringify(result),
      expirySeconds,
    );
  }

  return {
    async start(scenarioId: BenchmarkScenarioId) {
      if (controller.signal.aborted) throw new ServiceUnavailableError('Serwis jest zatrzymywany.');
      if (pending) throw new ConflictError('Przebieg już trwa.');
      const job: BenchmarkJob = {
        id: randomUUID(),
        scenarioId,
        state: 'RUNNING',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        measured: 0,
      };
      let created;
      try {
        created = await redis.eval(
          begin,
          2,
          active,
          jobKey(job.id),
          job.id,
          JSON.stringify(job),
          expirySeconds,
        );
      } catch {
        throw new ServiceUnavailableError('Uruchamianie przebiegów jest chwilowo niedostępne.');
      }
      if (created !== 1) throw new ConflictError('Przebieg już trwa.');
      pending = new Promise<void>((resolve) => setImmediate(resolve))
        .then(() => execute(job))
        .catch((error) => {
          logger.error({ err: error, benchmarkJobId: job.id }, 'Benchmark state unavailable');
        })
        .finally(() => {
          pending = undefined;
        });
      return job;
    },
    async status(id: string) {
      let value, owner;
      try {
        [value, owner] = await redis.mget(jobKey(id), active);
      } catch {
        throw new ServiceUnavailableError('Status przebiegu jest chwilowo niedostępny.');
      }
      if (!value) throw new NotFoundError('Nie znaleziono przebiegu.');
      const job: BenchmarkJob = JSON.parse(value);
      if (job.state !== 'RUNNING' || owner === id) return job;
      const measured = await db.benchmarkRun.count({ where: { sessionId: id } });
      return { ...job, state: 'INTERRUPTED' as const, measured };
    },
    async stop() {
      controller.abort();
      await pending;
    },
  };
}
