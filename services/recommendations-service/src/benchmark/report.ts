import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parse } from 'csv-parse';
import { benchmarkRecordFromCsv } from './import.ts';
import { BENCHMARK_ALGORITHMS } from './runner.ts';
import { BENCHMARK_SCENARIOS } from './scenarios.ts';
import type { BenchmarkRecord } from './types.ts';
import type { OptimizerName, OptimizerStatus } from '../optimizers/types.ts';

export const REPORT_VERSION = 'benchmark-report-v1';
export const REPORT_STATUSES: readonly OptimizerStatus[] = [
  'OPTIMAL',
  'FEASIBLE',
  'INFEASIBLE',
  'TIMEOUT',
  'NO_FEASIBLE_PLAN',
  'INSUFFICIENT_MEALS',
  'ERROR',
];
export const QUALITY_METRICS = [
  ['objectiveValue', 'Z', '1'],
  ['calorieMape', 'MAPE kcal', '%'],
  ['macroMape', 'MAPE makro', '%'],
  ['totalCost', 'Koszt tygodnia', 'PLN'],
  ['diversityScore', 'Różnorodność', '1'],
  ['diversityEntropy', 'Entropia Shannona', 'nat'],
  ['normalizedDiversityEntropy', 'Entropia znormalizowana', '1'],
] as const;
type QualityMetric = (typeof QUALITY_METRICS)[number][0];

export interface DescriptiveStatistics {
  n: number;
  mean: number | null;
  median: number | null;
  stdDev: number | null;
  min: number | null;
  max: number | null;
  p95: number | null;
}

/** Linear interpolation at (n-1)*p (type 7). No rounding before export. */
export function quantile(sorted: readonly number[], p: number): number | null {
  if (p < 0 || p > 1 || !Number.isFinite(p)) throw new RangeError('Invalid quantile');
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}

export function describe(values: readonly number[]): DescriptiveStatistics {
  if (values.some((value) => !Number.isFinite(value))) throw new Error('Nonfinite statistic');
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = n ? sorted.reduce((sum, value) => sum + value, 0) / n : null;
  return {
    n,
    mean,
    median: quantile(sorted, 0.5),
    stdDev:
      n > 1
        ? Math.sqrt(sorted.reduce((sum, value) => sum + (value - mean!) ** 2, 0) / (n - 1))
        : null,
    min: sorted[0] ?? null,
    max: sorted.at(-1) ?? null,
    p95: quantile(sorted, 0.95),
  };
}

export interface ReportGroup {
  scenario: string;
  algorithm: OptimizerName;
  menuSize: number;
  instances: number;
  attempts: number;
  externalTimings: number;
  statuses: Record<OptimizerStatus, number>;
  feasibleRate: number;
  time: DescriptiveStatistics;
  quality: Record<QualityMetric, DescriptiveStatistics>;
  times: number[];
  objectives: number[];
  diversities: number[];
}

interface ConvergencePoint {
  generation: number;
  bestFitness: number | null;
  averageFitness: number;
  runs: number;
  instances: number;
}

export interface BenchmarkReport {
  version: string;
  cohort: ReturnType<typeof cohortOf>;
  sessions: string[];
  rows: number;
  warnings: string[];
  groups: ReportGroup[];
  convergence: Array<{ scenario: string; points: ConvergencePoint[] }>;
}

function cohortOf(row: BenchmarkRecord) {
  return {
    split: row.split,
    purpose: row.purpose,
    timeLimitMs: row.timeLimitMs,
    hardTimeoutMs: row.hardTimeoutMs,
    poolMode: row.poolMode,
    generatorVersion: row.generatorVersion,
    masterSeed: row.config.masterSeed,
    warmups: row.config.warmups,
    genetic: row.config.genetic,
    rules: row.config.rules ?? null,
    configurationId: row.config.configurationId ?? null,
    environment: row.environment,
  };
}

// Stable object ordering, including decoded CSV JSON objects.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function convergenceFor(rows: BenchmarkRecord[], warnings: Set<string>) {
  const series: BenchmarkReport['convergence'] = [];
  for (const { id: scenario } of BENCHMARK_SCENARIOS) {
    const generations = new Map<
      number,
      Map<string, Array<{ best: number | null; average: number }>>
    >();
    for (const row of rows.filter(
      (row) => row.scenarioId === scenario && row.algorithm === 'GENETIC',
    )) {
      const history = row.diagnostics?.convergenceHistory;
      if (!history?.length) {
        warnings.add(
          `${scenario}: część prób GA nie ma historii zbieżności (np. precheck lub watchdog).`,
        );
        continue;
      }
      let previous = -1;
      for (const point of history) {
        if (
          !Number.isSafeInteger(point.generation) ||
          point.generation <= previous ||
          !Number.isFinite(point.averageFitness) ||
          point.averageFitness < 0 ||
          point.averageFitness > 1 ||
          (point.bestFitness !== undefined &&
            (!Number.isFinite(point.bestFitness) ||
              point.bestFitness < point.averageFitness - 1e-12 ||
              point.bestFitness > 1))
        )
          throw new Error(`Invalid GA convergence history in row ${row.id}`);
        previous = point.generation;
        if (point.bestFitness === undefined)
          warnings.add(
            'Starsze CSV nie zapisują bestFitness: brakujące wartości pozostają puste; nie przeliczamy Z na fitness z karami.',
          );
        const instances = generations.get(point.generation) ?? new Map();
        const runs = instances.get(row.instanceId) ?? [];
        runs.push({ best: point.bestFitness ?? null, average: point.averageFitness });
        instances.set(row.instanceId, runs);
        generations.set(point.generation, instances);
      }
    }
    const points = [...generations]
      .sort(([a], [b]) => a - b)
      .map(([generation, instances]) => {
        const means = [...instances.values()].map((runs) => ({
          average: describe(runs.map((run) => run.average)).mean!,
          best: runs.every((run) => run.best !== null)
            ? describe(runs.map((run) => run.best!)).mean
            : null,
        }));
        return {
          generation,
          bestFitness: means.every((mean) => mean.best !== null)
            ? describe(means.map((mean) => mean.best!)).mean
            : null,
          averageFitness: describe(means.map((mean) => mean.average)).mean!,
          runs: [...instances.values()].reduce((sum, runs) => sum + runs.length, 0),
          instances: instances.size,
        };
      });
    if (rows.some((row) => row.scenarioId === scenario && row.algorithm === 'GENETIC'))
      series.push({ scenario, points });
  }
  return series;
}

export function buildBenchmarkReport(rows: BenchmarkRecord[]): BenchmarkReport {
  if (!rows.length) throw new Error('Benchmark CSV is empty');
  const cohort = cohortOf(rows[0]);
  const signature = stable(cohort);
  const ids = new Set<string>();
  const measurements = new Set<string>();
  const inputs = new Map<string, string>();
  const warnings = new Set<string>();
  for (const row of rows) {
    if (row.purpose === 'watchdog-check')
      throw new Error('Watchdog checks cannot be used for comparing algorithms');
    if (stable(cohortOf(row)) !== signature)
      throw new Error(
        'Mixed experiments: split, purpose, limits, pool, GA configuration, code or hardware differ; generate separate reports',
      );
    if (
      row.warmupCompleted !== row.warmupAttempts ||
      row.warmupAttempts < 3 ||
      row.warmupAttempts !== row.config.warmups
    )
      throw new Error(`Incomplete warmup in row ${row.id}`);
    const measurement = stable([row.sessionId, row.instanceId, row.algorithm, row.runIndex]);
    if (ids.has(row.id) || measurements.has(measurement))
      throw new Error('Duplicate benchmark measurement');
    ids.add(row.id);
    measurements.add(measurement);
    const previous = inputs.get(row.instanceId);
    if (previous && previous !== row.inputHash)
      throw new Error('Algorithms received different inputs for the same instance');
    inputs.set(row.instanceId, row.inputHash);
    const scenario = BENCHMARK_SCENARIOS.find(({ id }) => id === row.scenarioId);
    if (!scenario || scenario.menuSize !== row.menuSize)
      throw new Error('Unexpected scenario menu size');
    if (row.feasible && row.constraintViolations !== 0)
      throw new Error('Feasible row has constraint violations');
  }
  const groups: ReportGroup[] = [];
  for (const { id: scenario } of BENCHMARK_SCENARIOS) {
    if (!rows.some((row) => row.scenarioId === scenario)) continue;
    for (const algorithm of BENCHMARK_ALGORITHMS) {
      const selected = rows.filter(
        (row) => row.scenarioId === scenario && row.algorithm === algorithm,
      );
      const feasible = selected.filter((row) => row.feasible);
      const instances = new Set(selected.map((row) => row.instanceId)).size;
      const statuses = Object.fromEntries(
        REPORT_STATUSES.map((status) => [
          status,
          selected.filter((row) => row.status === status).length,
        ]),
      ) as Record<OptimizerStatus, number>;
      if (instances < 5)
        warnings.add(
          `${scenario}/${algorithm}: mniej niż 5 niezależnych instancji (${instances}).`,
        );
      for (const instanceId of new Set(selected.map((row) => row.instanceId))) {
        if (selected.filter((row) => row.instanceId === instanceId).length < 30)
          warnings.add(`${scenario}/${algorithm}: część instancji ma mniej niż 30 powtórzeń.`);
      }
      const externalTimings = selected.filter(
        (row) => row.timingKind === 'watchdog-elapsed',
      ).length;
      if (externalTimings)
        warnings.add(
          `${scenario}/${algorithm}: ${externalTimings} pomiarów poza workerem (watchdog/awaria) - w statusach, ale poza statystykami czasu solvera.`,
        );
      const times = selected
        .filter((row) => row.timingKind === 'worker-wall')
        .map((row) => row.solveTimeMs);
      groups.push({
        scenario,
        algorithm,
        menuSize: BENCHMARK_SCENARIOS.find(({ id }) => id === scenario)!.menuSize,
        instances,
        attempts: selected.length,
        externalTimings,
        statuses,
        feasibleRate: selected.length ? feasible.length / selected.length : 0,
        time: describe(times),
        quality: Object.fromEntries(
          QUALITY_METRICS.map(([key]) => [
            key,
            describe(feasible.map((row) => row[key]! / (key === 'totalCost' ? 100 : 1))),
          ]),
        ) as ReportGroup['quality'],
        times,
        objectives: feasible.map((row) => row.objectiveValue!),
        diversities: feasible.map((row) => row.diversityScore!),
      });
    }
  }
  if (cohort.purpose !== 'final')
    warnings.add('Raport pilota: bez testów istotności i bez wyboru zwycięskiej metody.');
  for (const session of new Set(rows.map((row) => row.sessionId))) {
    const measured = rows.filter((row) => row.sessionId === session);
    const config = measured[0].config;
    if (measured.some((row) => stable(row.config) !== stable(config)))
      throw new Error('Inconsistent configuration within one benchmark session');
    const expected =
      config.scenarios.length *
      config.instancesPerScenario *
      BENCHMARK_ALGORITHMS.length *
      config.runs;
    if (measured.length !== expected)
      warnings.add(
        `Niepełna sesja ${session}: ${measured.length}/${expected} pomiarów według konfiguracji.`,
      );
  }
  warnings.add(
    'Statystyki opisują powtórzenia. Niezależne problemy to instancje; nie używać liczby uruchomień jako liczebności próby w testach parowanych.',
  );
  warnings.add(
    'Krzywe GA uśredniają najpierw próby instancji, potem instancje. Po zatrzymaniu próby nie uzupełniamy historii; liczebność przy generacji jest w report-data.json.',
  );
  warnings.add(
    'Skalowalność pokazuje osobne scenariusze. Ograniczenia/profil także się różnią; wykres nie izoluje wpływu samego rozmiaru menu. S8 (precheck) jest pominięty.',
  );
  const convergence = convergenceFor(rows, warnings);
  return {
    version: REPORT_VERSION,
    cohort,
    sessions: [...new Set(rows.map((row) => row.sessionId))].sort(),
    rows: rows.length,
    warnings: [...warnings],
    groups,
    convergence,
  };
}

export async function readReportInputs(filenames: string[]) {
  const rows: BenchmarkRecord[] = [];
  const sources: Array<{ path: string; sha256: string; rows: number }> = [];
  for (const filename of filenames) {
    const hash = createHash('sha256');
    const input = createReadStream(filename);
    input.on('data', (chunk) => hash.update(chunk));
    const parser = input.pipe(
      parse({ columns: true, skip_empty_lines: true, max_record_size: 16 * 1024 * 1024 }),
    );
    input.on('error', (error) => parser.destroy(error));
    const start = rows.length;
    try {
      for await (const row of parser) rows.push(benchmarkRecordFromCsv(row));
    } finally {
      input.destroy();
      parser.destroy();
    }
    sources.push({
      path: path.resolve(filename),
      sha256: hash.digest('hex'),
      rows: rows.length - start,
    });
  }
  return { report: buildBenchmarkReport(rows), sources, records: rows };
}

const number = (value: number | null) => (value === null ? '-' : value.toFixed(4));
function statisticsCells(stats: DescriptiveStatistics) {
  return [
    String(stats.n),
    stats.median,
    stats.mean,
    stats.stdDev,
    stats.min,
    stats.max,
    stats.p95,
  ].map((value) => (typeof value === 'string' ? value : number(value)));
}
function texEscape(value: string) {
  const replacements: Record<string, string> = {
    '\\': '\\textbackslash{}',
    '&': '\\&',
    '%': '\\%',
    $: '\\$',
    '#': '\\#',
    _: '\\_',
    '{': '\\{',
    '}': '\\}',
    '~': '\\textasciitilde{}',
    '^': '\\textasciicircum{}',
  };
  return value.replace(/[\\&%$#_{}~^]/g, (character) => replacements[character]);
}

export function reportTables(report: BenchmarkReport) {
  const statsHeaders = ['n', 'Mediana', 'Średnia', 's (n−1)', 'Min', 'Max', 'p95'];
  const definitions = [
    {
      name: 'runtime',
      caption: 'Czas solvera [ms], wszystkie statusy',
      headers: ['Scenariusz', 'Metoda', ...statsHeaders],
      rows: report.groups.map((group) => [
        group.scenario,
        group.algorithm,
        ...statisticsCells(group.time),
      ]),
    },
    {
      name: 'quality',
      caption: 'Jakość wyłącznie poprawnych planów',
      headers: ['Scenariusz', 'Metoda', 'Metryka', 'Jednostka', ...statsHeaders],
      rows: report.groups.flatMap((group) =>
        QUALITY_METRICS.map(([key, label, unit]) => [
          group.scenario,
          group.algorithm,
          label,
          unit,
          ...statisticsCells(group.quality[key]),
        ]),
      ),
    },
    {
      name: 'statuses',
      caption:
        'Statusy i skuteczność metod (OPT=optymalny, FEAS=poprawny, INF=niewykonalny, T/O=timeout, NP=brak planu, IP=brak puli, ERR=błąd, WD=czas zewnętrzny: watchdog/awaria)',
      headers: [
        'Scenariusz',
        'Metoda',
        'Próby',
        'Instancje',
        'Poprawne [%]',
        'OPT',
        'FEAS',
        'INF',
        'T/O',
        'NP',
        'IP',
        'ERR',
        'WD',
      ],
      rows: report.groups.map((group) => [
        group.scenario,
        group.algorithm,
        String(group.attempts),
        String(group.instances),
        group.attempts ? number(group.feasibleRate * 100) : '-',
        ...REPORT_STATUSES.map((status) => String(group.statuses[status])),
        String(group.externalTimings),
      ]),
    },
  ];
  return definitions.map(({ name, caption, headers, rows }) => ({
    name,
    markdown: `# ${caption}\n\n| ${headers.join(' | ')} |\n| ${headers.map(() => '---').join(' | ')} |\n${rows.map((row) => `| ${row.join(' | ')} |`).join('\n')}\n`,
    latex: `% Requires: \\usepackage{booktabs,longtable,pdflscape}; UTF-8 / LuaLaTeX.\n\\begin{landscape}\n\\begingroup\\small\\setlength{\\tabcolsep}{3pt}\n\\begin{longtable}{${'l'.repeat(headers.length)}}\n\\caption{${texEscape(caption)}}\\label{tab:benchmark-${name}}\\\\\n\\toprule\n${headers.map(texEscape).join(' & ')} \\\\\n\\midrule\n\\endfirsthead\n\\toprule\n${headers.map(texEscape).join(' & ')} \\\\\n\\midrule\n\\endhead\n${rows.map((row) => row.map(texEscape).join(' & ') + ' \\\\').join('\n')}\n\\bottomrule\n\\end{longtable}\n\\endgroup\n\\end{landscape}\n`,
  }));
}
