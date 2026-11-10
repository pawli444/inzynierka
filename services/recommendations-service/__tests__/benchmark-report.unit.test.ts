import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildBenchmarkReport,
  describe as describeStatistics,
  readReportInputs,
  reportTables,
} from '../src/benchmark/report.ts';
import { defaultBenchmarkConfig } from '../src/benchmark/runner.ts';
import { benchmarkCsvRow, CSV_COLUMNS } from '../src/benchmark/storage.ts';
import type { BenchmarkRecord } from '../src/benchmark/types.ts';

function record(overrides: Partial<BenchmarkRecord> = {}): BenchmarkRecord {
  return {
    id: 'row-0',
    sessionId: 'session',
    createdAt: '2026-11-10T00:00:00.000Z',
    purpose: 'pilot',
    scenarioId: 'S2',
    split: 'tuning',
    instanceId: 'instance-0',
    instanceIndex: 0,
    algorithm: 'MILP',
    runIndex: 0,
    dataSeed: 'data',
    solverSeed: 'solver',
    generatorVersion: 'v1',
    dataHash: 'data-hash',
    inputHash: 'input-hash',
    menuSize: 300,
    poolSize: 300,
    poolMode: 'full',
    timeLimitMs: 10000,
    hardTimeoutMs: 11000,
    status: 'FEASIBLE',
    feasible: true,
    solveTimeMs: 10,
    timingKind: 'worker-wall',
    nativeSolveTimeMs: 9,
    transportTimeMs: 11,
    warmupAttempts: 3,
    warmupCompleted: 3,
    calorieMape: 2,
    macroMape: 4,
    totalCost: 12345,
    diversityScore: 0.8,
    diversityEntropy: 3,
    normalizedDiversityEntropy: 0.9,
    constraintViolations: 0,
    objectiveValue: 0.25,
    message: null,
    config: { ...defaultBenchmarkConfig(), scenarios: ['S2'], instancesPerScenario: 5, runs: 30 },
    environment: {
      codeCommit: 'commit',
      codeDirty: false,
      sourceHash: 'hash',
      nodeVersion: 'v24',
      platform: 'linux',
      architecture: 'x64',
      osRelease: 'test',
      cpuModel: 'cpu',
      logicalCpus: 1,
      totalMemoryBytes: 1,
    },
    diagnostics: null,
    ...overrides,
  };
}
const failed = (overrides: Partial<BenchmarkRecord> = {}) =>
  record({
    id: 'failed',
    runIndex: 1,
    status: 'TIMEOUT',
    feasible: false,
    solveTimeMs: 1000,
    objectiveValue: null,
    calorieMape: null,
    macroMape: null,
    totalCost: null,
    diversityScore: null,
    diversityEntropy: null,
    normalizedDiversityEntropy: null,
    constraintViolations: null,
    ...overrides,
  });

describe('report descriptive statistics', () => {
  it('matches hand-calculated sample deviation and interpolated quantiles without mutating input', () => {
    const values = [4, 1, 3, 2];
    const stats = describeStatistics(values);
    expect(stats).toMatchObject({ n: 4, mean: 2.5, median: 2.5, min: 1, max: 4 });
    expect(stats.stdDev).toBeCloseTo(Math.sqrt(5 / 3), 12);
    expect(stats.p95).toBeCloseTo(3.85, 12);
    expect(values).toEqual([4, 1, 3, 2]);
  });

  it('distinguishes missing observations from zero and leaves singleton deviation undefined', () => {
    expect(describeStatistics([])).toEqual({
      n: 0,
      mean: null,
      median: null,
      stdDev: null,
      min: null,
      max: null,
      p95: null,
    });
    expect(describeStatistics([0])).toMatchObject({
      n: 1,
      mean: 0,
      median: 0,
      stdDev: null,
      p95: 0,
    });
    expect(() => describeStatistics([NaN])).toThrow('Nonfinite');
  });
});

describe('benchmark report methodology', () => {
  it('keeps native timeouts in runtime stats but quality only for feasible results, converting grosze to PLN', () => {
    const report = buildBenchmarkReport([record(), failed()]);
    const milp = report.groups[0];
    expect(milp.time).toMatchObject({ n: 2, mean: 505 });
    expect(milp.quality.objectiveValue).toMatchObject({ n: 1, mean: 0.25 });
    expect(milp.quality.totalCost.mean).toBe(123.45);
    expect(milp.statuses.TIMEOUT).toBe(1);
    expect(milp.feasibleRate).toBe(0.5);
    expect(report.groups[1].quality.objectiveValue.mean).toBeNull();
  });

  it('counts emergency timeouts but does not mix watchdog elapsed time with solver time', () => {
    const report = buildBenchmarkReport([record(), failed({ timingKind: 'watchdog-elapsed' })]);
    expect(report.groups[0]).toMatchObject({
      attempts: 2,
      externalTimings: 1,
      feasibleRate: 0.5,
      time: { n: 1, mean: 10 },
    });
    expect(report.warnings.some((warning) => warning.includes('poza statystykami czasu'))).toBe(
      true,
    );
  });

  it.each(['time', 'pool', 'config', 'source', 'hardware'] as const)(
    'rejects incompatible %s experiments',
    (kind) => {
      const other = record({ id: 'other', runIndex: 1 });
      if (kind === 'time') other.timeLimitMs = 4000;
      if (kind === 'pool') other.poolMode = 'top-n';
      if (kind === 'config') other.config.genetic = { ...other.config.genetic, mutationRate: 0.5 };
      if (kind === 'source') other.environment = { ...other.environment, sourceHash: 'other' };
      if (kind === 'hardware') other.environment = { ...other.environment, cpuModel: 'other' };
      expect(() => buildBenchmarkReport([record(), other])).toThrow('Mixed experiments');
    },
  );

  it('rejects duplicates, different algorithm inputs, incomplete warmup and watchdog experiments', () => {
    expect(() => buildBenchmarkReport([record(), record()])).toThrow('Duplicate');
    expect(() => buildBenchmarkReport([record(), record({ id: 'duplicate-id' })])).toThrow(
      'Duplicate',
    );
    expect(() =>
      buildBenchmarkReport([
        record(),
        record({ id: 'ga', algorithm: 'GENETIC', inputHash: 'other' }),
      ]),
    ).toThrow('different inputs');
    expect(() => buildBenchmarkReport([record({ warmupCompleted: 2 })])).toThrow('warmup');
    expect(() => buildBenchmarkReport([record({ purpose: 'watchdog-check' })])).toThrow(
      'Watchdog checks',
    );
    expect(() => buildBenchmarkReport([])).toThrow('empty');
  });

  it('preserves null quality for entirely infeasible scenarios instead of plotting zeros', () => {
    const report = buildBenchmarkReport([
      failed({ scenarioId: 'S8', menuSize: 50, status: 'INFEASIBLE' }),
    ]);
    expect(report.groups[0].objectives).toEqual([]);
    expect(report.groups[0].quality.objectiveValue).toMatchObject({ n: 0, mean: null });
    expect(reportTables(report).find((table) => table.name === 'quality')!.markdown).toContain('—');
  });

  it('averages convergence within each instance first and never extends a stopped run', () => {
    const point = (generation: number, bestFitness: number, averageFitness: number) => ({
      generation,
      bestFitness,
      averageFitness,
      bestObjective: 0.1,
      bestFeasibleObjective: 0.1,
      feasibleCount: 1,
    });
    const ga = (
      id: string,
      runIndex: number,
      instanceId: string,
      history: ReturnType<typeof point>[],
    ) =>
      record({
        id,
        runIndex,
        instanceId,
        algorithm: 'GENETIC',
        diagnostics: { convergenceHistory: history },
      });
    const report = buildBenchmarkReport([
      ga('a', 0, 'one', [point(0, 0.8, 0.4), point(1, 0.9, 0.6)]),
      ga('b', 1, 'one', [point(0, 0.6, 0.2)]),
      ga('c', 0, 'two', [point(0, 0.9, 0.7)]),
    ]);
    const points = report.convergence[0].points;
    expect(points[0].bestFitness).toBeCloseTo(0.8); // ((0.8+0.6)/2 + 0.9)/2
    expect(points[0].averageFitness).toBeCloseTo(0.5);
    expect(points[1]).toMatchObject({ generation: 1, runs: 1, instances: 1, bestFitness: 0.9 });
  });

  it('does not invent penalized best fitness for legacy histories and includes the warning', () => {
    const history = [
      {
        generation: 0,
        averageFitness: 0.2,
        bestObjective: 0.1,
        bestFeasibleObjective: null,
        feasibleCount: 0,
      },
    ];
    const report = buildBenchmarkReport([
      record({ algorithm: 'GENETIC', diagnostics: { convergenceHistory: history } }),
    ]);
    expect(report.convergence[0].points[0].bestFitness).toBeNull();
    expect(report.warnings.some((warning) => warning.includes('Starsze CSV'))).toBe(true);
    expect(() =>
      buildBenchmarkReport([
        record({
          algorithm: 'GENETIC',
          diagnostics: { convergenceHistory: [{ ...history[0], bestFitness: 0.1 }] },
        }),
      ]),
    ).toThrow('Invalid GA');
  });

  it('exports exactly three equivalent tables, escapes TeX percentages and provides multipage layout', () => {
    const tables = reportTables(buildBenchmarkReport([record(), failed()]));
    expect(tables.map((table) => table.name)).toEqual(['runtime', 'quality', 'statuses']);
    for (const table of tables) {
      expect(table.latex).toContain('\\begin{longtable}');
      expect(table.latex).toContain('\\begin{landscape}');
      expect(table.latex).toContain('\\endhead');
      expect(table.markdown).toContain('MILP');
    }
    expect(tables[2].latex).toContain('Poprawne [\\%]');
    expect(tables[2].markdown).toContain('50.0000');
  });

  it('reads real CSV escaping and validates every row, returning a hash of the input bytes', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'nutriplan-report-'));
    try {
      const csv = path.join(directory, 'input.csv');
      await writeFile(
        csv,
        CSV_COLUMNS.join(',') + '\n' + benchmarkCsvRow(record({ message: 'a,"b"\nc' })),
      );
      const result = await readReportInputs([csv]);
      expect(result.sources[0]).toMatchObject({ path: csv, rows: 1 });
      expect(result.sources[0].sha256).toHaveLength(64);
      expect(result.report.rows).toBe(1);
      const text = await readFile(csv, 'utf8');
      await writeFile(csv, text.replace('"true"', '"not-a-boolean"'));
      await expect(readReportInputs([csv])).rejects.toThrow('boolean');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
