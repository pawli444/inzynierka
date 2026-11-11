import type { GeneticConfig } from '../optimizers/genetic-core.ts';
import type { OptimizerDiagnostics, OptimizerName, OptimizerStatus } from '../optimizers/types.ts';
import type { BenchmarkScenarioId, BenchmarkSplit } from './scenarios.ts';
import type { OptimizerRules } from '../domain/types.ts';

export interface BenchmarkConfig {
  scenarios: BenchmarkScenarioId[];
  split: BenchmarkSplit;
  instancesPerScenario: number;
  runs: number;
  warmups: number;
  timeLimitMs: number;
  hardTimeoutMs: number;
  masterSeed: string;
  purpose: 'pilot' | 'final' | 'watchdog-check';
  poolMode: 'full' | 'top-n';
  genetic: GeneticConfig;
  /** Missing in pre-I-038 CSV files; current runs record explicit shared rules. */
  rules?: OptimizerRules;
  configurationId?: string;
}

export interface BenchmarkEnvironment {
  codeCommit: string;
  codeDirty: boolean | null;
  sourceHash: string;
  nodeVersion: string;
  platform: string;
  architecture: string;
  osRelease: string;
  cpuModel: string;
  logicalCpus: number;
  totalMemoryBytes: number;
}

export interface BenchmarkRecord {
  id: string;
  sessionId: string;
  createdAt: string;
  purpose: BenchmarkConfig['purpose'];
  scenarioId: BenchmarkScenarioId;
  split: BenchmarkSplit;
  instanceId: string;
  instanceIndex: number;
  algorithm: OptimizerName;
  runIndex: number;
  dataSeed: string;
  solverSeed: string;
  generatorVersion: string;
  dataHash: string;
  inputHash: string;
  menuSize: number;
  poolSize: number;
  poolMode: BenchmarkConfig['poolMode'];
  timeLimitMs: number;
  hardTimeoutMs: number;
  status: OptimizerStatus;
  feasible: boolean;
  /** Uniform wall time inside a persistent worker, including model/context creation. No I/O. */
  solveTimeMs: number;
  timingKind: 'worker-wall' | 'watchdog-elapsed';
  /** Original optimizer timing, retained separately because methods define it differently. */
  nativeSolveTimeMs: number | null;
  transportTimeMs: number;
  warmupAttempts: number;
  warmupCompleted: number;
  calorieMape: number | null;
  macroMape: number | null;
  totalCost: number | null;
  diversityScore: number | null;
  diversityEntropy: number | null;
  normalizedDiversityEntropy: number | null;
  constraintViolations: number | null;
  objectiveValue: number | null;
  message: string | null;
  config: BenchmarkConfig;
  environment: BenchmarkEnvironment;
  diagnostics: OptimizerDiagnostics | null;
}

export interface BenchmarkSink {
  write(record: BenchmarkRecord): Promise<void>;
}
