import { open, readFile, mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { benchmarkEnvironment } from '../services/recommendations-service/src/benchmark/environment.ts';
import {
  calibrationVariants,
  runTuningVariant,
  selectCalibration,
  selectGrid,
  summarizeVariant,
  tuningDigest,
  tuningProtocol,
  validateTuningRecords,
  type TuningRecord,
} from '../services/recommendations-service/src/benchmark/tuning.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: 'benchmarks/tuning/runs/i038-v1' },
      resume: { type: 'boolean' },
      smoke: { type: 'boolean' },
      help: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(`npm run benchmark:tune -- --out benchmarks/tuning/runs/i038-v1 [--resume]
Full protocol: tuning only, 4 calibration variants × 4 scenarios × 5 instances × 2 runs × 3 methods,
then 48 GA configurations × 3 scenarios × 5 instances × 2 runs = 1440 GA measurements.
Native limit 4 s, 3 warmups per persistent configuration/method worker; no fallback or Top-N.
--smoke runs a reduced protocol at 1 s; it can never be frozen as a final configuration.
Durable JSONL and manifest support resuming identical code/hardware after interruption.`);
    return;
  }
  const protocol = tuningProtocol(values.smoke ?? false);
  const directory = path.resolve(values.out!);
  if (!values.resume) {
    await mkdir(path.dirname(directory), { recursive: true });
    await mkdir(directory);
  }
  const manifestPath = path.join(directory, 'manifest.json');
  const evidencePath = path.join(directory, 'measurements.jsonl');
  const environment = await benchmarkEnvironment(fileURLToPath(new URL('../', import.meta.url)));
  let rows: TuningRecord[] = [];
  let startedAt = new Date().toISOString();
  if (values.resume) {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (
      tuningDigest(manifest.protocol) !== tuningDigest(protocol) ||
      tuningDigest(manifest.environment) !== tuningDigest(environment)
    )
      throw new Error('Resume requires identical protocol, source code and hardware/environment');
    const text = await readFile(evidencePath, 'utf8');
    if (text && !text.endsWith('\n'))
      throw new Error(
        'Incomplete final JSONL line: preserve the file and repair its final record before resuming',
      );
    rows = text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    startedAt = manifest.startedAt;
  }
  const lockPath = path.join(directory, 'run.lock');
  try {
    const owner = Number(await readFile(lockPath, 'utf8'));
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('Invalid tuning lock');
    let alive = true;
    try {
      process.kill(owner, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false;
      else throw error;
    }
    if (alive) throw new Error(`Tuning is already running (PID ${owner})`);
    await unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lock = await open(lockPath, 'wx');
  await lock.writeFile(String(process.pid));
  await lock.close();
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let evidence: Awaited<ReturnType<typeof open>> | undefined;
  const total =
    calibrationVariants().length *
      protocol.calibrationScenarios.length *
      protocol.instances *
      protocol.repeats *
      3 +
    protocol.grid.length * protocol.gridScenarios.length * protocol.instances * protocol.repeats;
  const began = performance.now();
  const initialCount = rows.length;
  let lastProgress = began;
  const manifest = { protocol, environment, startedAt };
  const saveManifest = async (state: string, extra = {}) => {
    const temporary = `${manifestPath}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify(
        {
          ...manifest,
          state,
          measured: rows.length,
          total,
          updatedAt: new Date().toISOString(),
          ...extra,
        },
        null,
        2,
      ) + '\n',
    );
    const { rename } = await import('node:fs/promises');
    await rename(temporary, manifestPath);
  };
  try {
    // Validate the entire prefix before any append. Grid rows require a fully calibrated rule set.
    const calibrationRows = rows.filter((row) => row.stage === 'calibration');
    validateTuningRecords(protocol, calibrationRows);
    let previousChoice: string | undefined;
    if (rows.some((row) => row.stage === 'grid')) {
      validateTuningRecords(protocol, calibrationRows, undefined, true);
      previousChoice = selectCalibration(
        calibrationVariants().map(({ id }) =>
          summarizeVariant(
            calibrationRows.filter((row) => row.variant === id),
            id,
          ),
        ),
      ).id;
    }
    validateTuningRecords(protocol, rows, previousChoice);
    evidence = await open(evidencePath, values.resume ? 'a' : 'ax');
    await saveManifest('running');
    console.log(
      `${protocol.smoke ? 'SMOKE' : 'I-038'}: ${rows.length}/${total} measured cases; split=tuning, sequential workers, ${protocol.timeLimitMs} ms native limit.`,
    );
    const write = async (row: TuningRecord) => {
      await evidence!.appendFile(JSON.stringify(row) + '\n');
      await evidence!.sync();
      rows.push(row);
      await saveManifest('running', {
        lastCase: {
          stage: row.stage,
          variant: row.variant,
          scenario: row.scenario,
          algorithm: row.algorithm,
        },
      });
      const now = performance.now();
      if (now - lastProgress >= 20000 || rows.length === total) {
        const completed = rows.length - initialCount;
        const remaining = completed
          ? Math.ceil((((now - began) / completed) * (total - rows.length)) / 1000)
          : null;
        console.log(
          `${rows.length}/${total} ${row.stage} ${row.variant} ${row.scenario} ${row.algorithm}; ETA ${remaining}s`,
        );
        lastProgress = now;
      }
    };
    // Deterministic shuffled configuration order reduces population/time-order confounding.
    const ordered = <T extends { id: string }>(entries: T[]) =>
      [...entries].sort((a, b) =>
        tuningDigest([protocol.masterSeed, a.id]).localeCompare(
          tuningDigest([protocol.masterSeed, b.id]),
        ),
      );
    for (const variant of ordered(calibrationVariants())) {
      console.log(`Calibration ${variant.id}`);
      await runTuningVariant(
        protocol,
        'calibration',
        { id: variant.id, genetic: protocol.calibrationGenetic },
        variant.rules,
        { previous: rows, write, signal: controller.signal },
      );
    }
    const calibrated = rows.filter((row) => row.stage === 'calibration');
    validateTuningRecords(protocol, calibrated, undefined, true);
    const calibration = calibrationVariants().map((variant) => ({
      ...summarizeVariant(
        calibrated.filter((row) => row.variant === variant.id),
        variant.id,
      ),
      rules: variant.rules,
    }));
    const chosenCalibration = selectCalibration(calibration);
    const rules = calibrationVariants().find(
      (variant) => variant.id === chosenCalibration.id,
    )!.rules;
    await writeFile(
      path.join(directory, 'calibration-summary.json'),
      JSON.stringify(
        { protocol, environment, calibration, selected: chosenCalibration.id },
        null,
        2,
      ) + '\n',
    );
    console.log(
      `Calibration selected ${chosenCalibration.id}; feasible ${(chosenCalibration.feasibleRate * 100).toFixed(2)}%, nutrition MAPE ${chosenCalibration.balancedNutritionMape}. Grid starts with fixed rules.`,
    );
    for (const configuration of ordered(protocol.grid)) {
      console.log(`Grid ${configuration.id}`);
      await runTuningVariant(protocol, 'grid', configuration, rules, {
        previous: rows,
        write,
        signal: controller.signal,
      });
    }
    validateTuningRecords(protocol, rows, chosenCalibration.id, true);
    const grid = protocol.grid.map((configuration) => ({
      ...summarizeVariant(
        rows.filter((row) => row.stage === 'grid' && row.variant === configuration.id),
        configuration.id,
      ),
      genetic: configuration.genetic,
    }));
    const selected = selectGrid(grid);
    const summary = {
      protocol,
      environment,
      startedAt,
      completedAt: new Date().toISOString(),
      calibration,
      calibrationChoice: chosenCalibration.id,
      rules,
      grid,
      gridChoice: selected.id,
      genetic: protocol.grid.find((configuration) => configuration.id === selected.id)!.genetic,
      evidenceSha256: createHash('sha256')
        .update(await readFile(evidencePath))
        .digest('hex'),
      calibrationByScenario: calibrationVariants().flatMap(({ id }) =>
        protocol.calibrationScenarios.flatMap((scenario) =>
          ['MILP', 'GENETIC', 'GREEDY'].map((algorithm) => ({
            scenario,
            algorithm,
            ...summarizeVariant(
              rows.filter(
                (row) =>
                  row.stage === 'calibration' &&
                  row.variant === id &&
                  row.scenario === scenario &&
                  row.algorithm === algorithm,
              ),
              id,
            ),
          })),
        ),
      ),
    };
    await writeFile(path.join(directory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    await saveManifest('complete', {
      calibrationChoice: chosenCalibration.id,
      gridChoice: selected.id,
    });
    console.log(
      `Completed ${rows.length} cases; selected ${selected.id}. Summary: ${path.join(directory, 'summary.json')}`,
    );
  } catch (error) {
    await saveManifest(controller.signal.aborted ? 'interrupted' : 'failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await evidence?.close();
    await unlink(lockPath);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
