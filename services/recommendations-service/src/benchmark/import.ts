import { createReadStream } from 'node:fs';
import { parse } from 'csv-parse';
import { CSV_COLUMNS } from './storage.ts';
import { validateBenchmarkConfig } from './runner.ts';
import type { BenchmarkRecord, BenchmarkSink } from './types.ts';

const numericColumns = new Set([
  'instanceIndex',
  'runIndex',
  'menuSize',
  'poolSize',
  'timeLimitMs',
  'hardTimeoutMs',
  'solveTimeMs',
  'nativeSolveTimeMs',
  'transportTimeMs',
  'warmupAttempts',
  'warmupCompleted',
  'calorieMape',
  'macroMape',
  'totalCost',
  'diversityScore',
  'diversityEntropy',
  'normalizedDiversityEntropy',
  'constraintViolations',
  'objectiveValue',
]);
const nullableColumns = new Set([
  'nativeSolveTimeMs',
  'calorieMape',
  'macroMape',
  'totalCost',
  'diversityScore',
  'diversityEntropy',
  'normalizedDiversityEntropy',
  'constraintViolations',
  'objectiveValue',
  'message',
  'diagnostics',
]);

export function benchmarkRecordFromCsv(row: Record<string, string>): BenchmarkRecord {
  if (Object.keys(row).length !== CSV_COLUMNS.length || CSV_COLUMNS.some((key) => !(key in row)))
    throw new Error('Unexpected benchmark CSV columns');
  const parsed: Record<string, unknown> = {};
  for (const key of CSV_COLUMNS) {
    const text = row[key];
    if (text === '' && nullableColumns.has(key)) parsed[key] = null;
    else if (numericColumns.has(key)) {
      if (!text.trim() || !Number.isFinite(Number(text)))
        throw new Error(`Invalid benchmark numeric field: ${key}`);
      parsed[key] = Number(text);
    } else if (key === 'config' || key === 'environment' || key === 'diagnostics')
      parsed[key] = JSON.parse(text);
    else if (key === 'feasible') {
      if (text !== 'true' && text !== 'false') throw new Error('Invalid benchmark boolean');
      parsed[key] = text === 'true';
    } else parsed[key] = text;
  }
  const record = parsed as unknown as BenchmarkRecord;
  if (
    !record.id ||
    !record.sessionId ||
    !record.instanceId ||
    !['MILP', 'GENETIC', 'GREEDY'].includes(record.algorithm)
  )
    throw new Error('Invalid benchmark identifiers or algorithm');
  validateBenchmarkConfig(record.config);
  if (
    !record.config.scenarios.includes(record.scenarioId) ||
    record.config.split !== record.split ||
    record.config.purpose !== record.purpose ||
    record.config.timeLimitMs !== record.timeLimitMs ||
    record.config.hardTimeoutMs !== record.hardTimeoutMs ||
    record.config.poolMode !== record.poolMode
  )
    throw new Error('Benchmark row differs from its configuration');
  if (
    ![
      'FEASIBLE',
      'OPTIMAL',
      'INFEASIBLE',
      'INSUFFICIENT_MEALS',
      'NO_FEASIBLE_PLAN',
      'TIMEOUT',
      'ERROR',
    ].includes(record.status) ||
    !['worker-wall', 'watchdog-elapsed'].includes(record.timingKind) ||
    record.feasible !== ['FEASIBLE', 'OPTIMAL'].includes(record.status)
  )
    throw new Error('Invalid benchmark status or timing kind');
  if (!Number.isFinite(Date.parse(record.createdAt)))
    throw new Error('Invalid benchmark timestamp');
  for (const key of numericColumns) {
    const value = parsed[key];
    if (typeof value === 'number' && value < 0) throw new Error(`Negative benchmark field: ${key}`);
  }
  for (const key of [
    'instanceIndex',
    'runIndex',
    'menuSize',
    'poolSize',
    'timeLimitMs',
    'hardTimeoutMs',
    'warmupAttempts',
    'warmupCompleted',
  ]) {
    if (!Number.isSafeInteger(parsed[key])) throw new Error(`Noninteger benchmark field: ${key}`);
  }
  if (
    record.instanceIndex >= record.config.instancesPerScenario ||
    record.runIndex >= record.config.runs ||
    record.poolSize > record.menuSize ||
    record.warmupCompleted > record.warmupAttempts
  )
    throw new Error('Benchmark indices or counts are out of range');
  if (
    record.feasible !== (record.objectiveValue !== null) ||
    [
      'calorieMape',
      'macroMape',
      'totalCost',
      'diversityScore',
      'diversityEntropy',
      'normalizedDiversityEntropy',
      'constraintViolations',
    ].some((key) => (record.feasible ? parsed[key] === null : parsed[key] !== null))
  )
    throw new Error('Invalid benchmark quality metrics');
  return record;
}

export async function importBenchmarkCsv(filename: string, sink: BenchmarkSink): Promise<number> {
  const stream = createReadStream(filename);
  const parser = stream.pipe(
    parse({ columns: true, skip_empty_lines: true, max_record_size: 16 * 1024 * 1024 }),
  );
  stream.on('error', (error) => parser.destroy(error));
  let count = 0;
  try {
    for await (const row of parser) {
      await sink.write(benchmarkRecordFromCsv(row));
      count += 1;
    }
  } finally {
    stream.destroy();
    parser.destroy();
  }
  return count;
}
