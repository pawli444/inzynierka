import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { access, mkdir, readFile, writeFile, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';
import {
  summarizeTuningStudy,
  selectGrid,
  tuningDigest,
  tuningProtocol,
  type TuningRecord,
  type TuningProtocol,
} from '../services/recommendations-service/src/benchmark/tuning.ts';
import { OPTIMIZER_DEFAULTS } from '../services/recommendations-service/src/config/optimizer-defaults.ts';

const formatted = (value: number | null, places = 4) =>
  value === null ? '—' : value.toFixed(places);

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: 'string' },
      out: { type: 'string', default: 'benchmarks/tuning' },
      freeze: { type: 'boolean' },
      python: { type: 'string' },
      help: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help || !values.run) {
    console.log(
      'npm run benchmark:tune:report -- --run benchmarks/tuning/runs/i038-v1 --out benchmarks/tuning [--freeze] [--python <interpreter>]',
    );
    if (!values.help) process.exitCode = 1;
    return;
  }
  const root = fileURLToPath(new URL('../', import.meta.url));
  const directory = path.resolve(values.run);
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.state !== 'complete')
    throw new Error('Only complete tuning evidence can be reported/frozen');
  const protocol = manifest.protocol as TuningProtocol;
  if (tuningDigest(protocol) !== tuningDigest(tuningProtocol(protocol.smoke)))
    throw new Error('Unknown or altered tuning protocol');
  if (values.freeze && protocol.smoke) throw new Error('Smoke results cannot be frozen');
  const evidence = await readFile(path.join(directory, 'measurements.jsonl'));
  if (!evidence.toString('utf8').endsWith('\n')) throw new Error('Incomplete evidence line');
  const rows: TuningRecord[] = evidence
    .toString('utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const data = summarizeTuningStudy(protocol, rows); // Reconstruct every plan and recompute all metrics.
  const sourceSummary = JSON.parse(await readFile(path.join(directory, 'summary.json'), 'utf8'));
  const evidenceSha256 = createHash('sha256').update(evidence).digest('hex');
  if (
    sourceSummary.evidenceSha256 !== evidenceSha256 ||
    data.gridChoice !== sourceSummary.gridChoice ||
    data.calibrationChoice !== sourceSummary.calibrationChoice
  )
    throw new Error('Evidence digest or selected configuration differs from completed summary');
  const frozen = {
    configurationId: `i038-${evidenceSha256.slice(0, 12)}`,
    frozen: !protocol.smoke,
    split: 'tuning',
    selectedAt: sourceSummary.completedAt,
    evidenceSha256,
    protocolHash: tuningDigest(protocol),
    weights: data.rules.weights,
    rules: {
      calorieTolerance: data.rules.calorieTolerance,
      minimumProteinFactor: data.rules.minimumProteinFactor,
      maximumFatFactor: data.rules.maximumFatFactor,
      maximumMealRepeats: data.rules.maximumMealRepeats,
    },
    genetic: data.genetic,
  };
  const out = path.resolve(values.out!);
  const names = [
    'report.md',
    'summary.json',
    'frozen.json',
    'evidence.jsonl.gz',
    'heatmap.png',
    'population-tradeoff.png',
    'calibration.png',
    'renderer.json',
  ];
  await mkdir(out, { recursive: true });
  for (const name of names) {
    try {
      await access(path.join(out, name));
    } catch {
      continue;
    }
    throw new Error(`Report already exists: ${path.join(out, name)}`);
  }
  if (values.freeze && OPTIMIZER_DEFAULTS.frozen)
    throw new Error(
      'Optimizer defaults are already frozen; do not silently retune after evaluation',
    );
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'nutriplan-tuning-report-'));
  try {
    const summary = {
      ...data,
      protocol,
      environment: manifest.environment,
      startedAt: manifest.startedAt,
      completedAt: sourceSummary.completedAt,
      evidenceSha256,
      measurements: rows.length,
    };
    await writeFile(path.join(temporary, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    await writeFile(path.join(temporary, 'frozen.json'), JSON.stringify(frozen, null, 2) + '\n');
    await writeFile(path.join(temporary, 'evidence.jsonl.gz'), gzipSync(evidence));
    let python = values.python ?? path.join(root, '.venv-benchmark/bin/python');
    if (!values.python) {
      try {
        await access(python);
      } catch {
        python = 'python3';
      }
    }
    const rendering = spawnSync(
      python,
      [
        path.join(root, 'scripts/render-tuning-report.py'),
        path.join(temporary, 'summary.json'),
        temporary,
      ],
      {
        encoding: 'utf8',
        timeout: 120000,
        env: { ...process.env, MPLCONFIGDIR: path.join(temporary, '.matplotlib') },
      },
    );
    if (rendering.error || rendering.status !== 0)
      throw new Error(
        `Cannot render tuning figures; run npm run benchmark:report:setup. ${rendering.error?.message ?? rendering.stderr}`,
      );
    const headers = [
      'Wariant',
      'Próby',
      'Instancje',
      'Poprawne [%]',
      'MAPE kcal [%]',
      'MAPE makro [%]',
      'Koszt [PLN]',
      'Czas mediana [ms]',
    ];
    const calibrationTable =
      `| ${headers.join(' | ')} |\n| ${headers.map(() => '---').join(' | ')} |\n` +
      data.calibration
        .map(
          (row) =>
            `| ${[row.id, String(row.attempts), String(row.instances), formatted(row.feasibleRate * 100), formatted(row.calorieMape), formatted(row.macroMape), formatted(row.costPln), formatted(row.medianTimeMs)].join(' | ')} |`,
        )
        .join('\n');
    const gridHeaders = [
      'Konfiguracja',
      'Populacja',
      'pc',
      'pm',
      'Próby',
      'Instancje',
      'Poprawne [%]',
      'Mediana Z',
      'Średnia median Z',
      'Czas mediana [ms]',
      'Generacje mediana',
      'Ostatnia poprawa*',
      'Stagnacja [próby]',
    ];
    const gridTable =
      `| ${gridHeaders.join(' | ')} |\n| ${gridHeaders.map(() => '---').join(' | ')} |\n` +
      data.grid
        .map(
          (row) =>
            `| ${[row.id, String(row.genetic.populationSize), String(row.genetic.crossoverRate), String(row.genetic.mutationRate), String(row.attempts), String(row.instances), formatted(row.feasibleRate * 100), formatted(row.medianObjective, 6), formatted(row.balancedObjective, 6), formatted(row.medianTimeMs), formatted(row.medianGenerations, 1), formatted(row.medianConvergenceGeneration, 1), String(row.converged)].join(' | ')} |`,
        )
        .join('\n');
    const selected = data.grid.find((row) => row.id === data.gridChoice)!;
    const calibration = data.calibration.find((row) => row.id === data.calibrationChoice)!;
    const populationRows = [50, 100, 150, 300]
      .map((size) => {
        const candidates = data.grid.filter((row) => row.genetic.populationSize === size);
        if (!candidates.length) return undefined;
        const choice = selectGrid(candidates).id;
        return candidates.find((row) => row.id === choice);
      })
      .filter((row): row is typeof selected => Boolean(row));
    const populationTable =
      `| Populacja | Najlepszy wariant | Poprawne [%] | Z | Mediana czasu [ms] |\n| --- | --- | --- | --- | --- |\n` +
      populationRows
        .map(
          (row) =>
            `| ${row.genetic.populationSize} | ${row.id} | ${formatted(row.feasibleRate * 100)} | ${formatted(row.balancedObjective, 6)} | ${formatted(row.medianTimeMs)} |`,
        )
        .join('\n');
    const report =
      `# I-038 — ${protocol.smoke ? 'SMOKE (nie do zamrożenia)' : 'strojenie i zamrożenie konfiguracji'}\n\n` +
      `Badanie wykonano wyłącznie na split=tuning, bez użycia wyników evaluation. Limit natywny: ${protocol.timeLimitMs} ms. Pula pełna po filtrach twardych, bez fallbacku. Pomiarów: ${rows.length}.\n\n` +
      `## Protokół ustalony przed pomiarami\n\nKalibracja: cztery warianty wag/granic, scenariusze ${protocol.calibrationScenarios.join(', ')}, ${protocol.instances} niezależnych instancji i ${protocol.repeats} próby na instancję, MILP/GA/greedy. Siatka: ${protocol.grid.length} kombinacji × ${protocol.gridScenarios.length} scenariusze × ${protocol.instances} instancji × ${protocol.repeats} próby GA. Wagi i ograniczenia są ustalone przed siatką.\n\n` +
      `Praca sekwencyjna. Jeden stały worker na konfigurację/metodę, trzy odrzucone rozgrzewki przed pierwszym pomiarem; worker pozostaje rozgrzany między instancjami. Nowy worker po awarii wymaga nowych rozgrzewek. To protokół tuningu, osobny od końcowego benchmarku z rozgrzewką per instancja/metoda.\n\n` +
      `Konfiguracje wykonano w deterministycznie przemieszanej kolejności. Wszystkie warianty mają te same instancje oraz sparowane seedy prób (oddzielne od rozgrzewek). Każdy plan oceniono niezależnie; zapisane ID posiłków odtworzono i oceniono ponownie przed publikacją raportu.\n\n` +
      `Wybór kalibracji: ${protocol.calibrationSelection}\n\nWybór GA: ${protocol.gridSelection}\n\n` +
      `## Wagi i granice C3–C5\n\nstart: 0.50/0.20/0.30; nutrition: 0.45/0.10/0.45 (kcal/koszt/makro). standard: ±8% kcal, minimum białka 85%, maksimum tłuszczu 115%. strict: ±6%, 90%, 110%.\n\n${calibrationTable}\n\n` +
      `Wybrano **${data.calibrationChoice}**: ${formatted(calibration.feasibleRate * 100)}% poprawnych wyników, zbilansowana średnia MAPE kalorii i makro ${formatted(calibration.balancedNutritionMape)}%. Porównano rzeczywiste błędy i koszt, bez porównywania Z liczonych przy innych wagach. Koszt nie jest tie-breakerem; pozostaje składnikiem ważonego Z i ograniczeniem budżetu.\n\n` +
      `Dla porównania wariant start-standard: MAPE kcal ${formatted(data.calibration[0].calorieMape)}%, MAPE makro ${formatted(data.calibration[0].macroMape)}%, koszt ${formatted(data.calibration[0].costPln, 2)} PLN, poprawne ${formatted(data.calibration[0].feasibleRate * 100)}%. Wybrany wariant: odpowiednio ${formatted(calibration.calorieMape)}%, ${formatted(calibration.macroMape)}%, ${formatted(calibration.costPln, 2)} PLN i ${formatted(calibration.feasibleRate * 100)}%. Tabela ujawnia także pogorszenie pojedynczego błędu lub wzrost kosztu, jeżeli towarzyszy poprawie przyjętego kryterium.\n\n` +
      `![Pilot wag i granic](calibration.png)\n\n## Pełna tabela siatki\n\n${gridTable}\n\n` +
      `*Ostatnią poprawę obliczono dla stopReason=STAGNATION, odejmując limit stagnacji od numeru ostatniego pokolenia.\n\nMediana Z obejmuje wszystkie poprawne próby danej konfiguracji. W rankingu i na wykresach używamy średniej median Z obliczonych dla poszczególnych instancji, z równą wagą scenariuszy. Mediana czasu obejmuje pomiary worker-wall. Przerwania przez watchdog uwzględniono w statusach.\n\n` +
      `![Heatmapa](heatmap.png)\n\n## Kompromis jakość/czas\n\n${populationTable}\n\nWybrano **${data.gridChoice}**: populacja ${data.genetic.populationSize}, pc=${data.genetic.crossoverRate}, pm=${data.genetic.mutationRate}. Poprawne wyniki: ${formatted(selected.feasibleRate * 100)}%; zbilansowane Z=${formatted(selected.balancedObjective, 6)}; mediana czasu ${formatted(selected.medianTimeMs)} ms. Pierwszeństwo ma wykonalność, potem jakość w stałym budżecie 4 s; czas rozstrzyga wyłącznie remisy Z. Punkty pozostałych konfiguracji pokazują koszt wyższej populacji bez ukrywania mniej skutecznych wariantów.\n\n` +
      `![Populacja, jakość i czas](population-tradeoff.png)\n\n## Zamrożenie i pochodzenie\n\nKonfiguracja: ${frozen.configurationId}. Źródłowy protokół, sprzęt, wersja kodu i agregaty: [summary.json](summary.json). Parametry: [frozen.json](frozen.json). Pełne pomiary z ID posiłków: [evidence.jsonl.gz](evidence.jsonl.gz); SHA-256 rozpakowanego JSONL: ${evidenceSha256}.\n\n` +
      `Wspólne parametry obowiązują wszystkie metody i ewaluator; S10 zachowuje zaplanowany wyjątek ±3% kcal. Strojenie nie zmienia domyślnej strategii milp — wybór metody należy do I-040 po I-039.\n\n` +
      `To dobór konfiguracji, nie końcowy dowód przewagi metody. Próby tej samej instancji nie są niezależnymi problemami. Nie kontrolowano wszystkich zewnętrznych procesów na komputerze; zegarowy stop i obciążenie mogą zmieniać liczbę pokoleń. Ocena końcowa musi użyć nieprzeglądanych instancji i ziaren evaluation oraz osobnych przebiegów 4 s / 10 s.\n`;
    await writeFile(path.join(temporary, 'report.md'), report);
    for (const name of names)
      await copyFile(path.join(temporary, name), path.join(out, name), constants.COPYFILE_EXCL);
    if (values.freeze) {
      const defaultsPath = path.join(
        root,
        'services/recommendations-service/src/config/optimizer-defaults.ts',
      );
      const envPath = path.join(root, '.env.example');
      let env = await readFile(envPath, 'utf8');
      const settings: Record<string, number> = {
        OBJECTIVE_WEIGHT_CALORIES: frozen.weights.calories,
        OBJECTIVE_WEIGHT_COST: frozen.weights.cost,
        OBJECTIVE_WEIGHT_MACROS: frozen.weights.macros,
        CALORIE_TOLERANCE_PCT: frozen.rules.calorieTolerance * 100,
        MINIMUM_PROTEIN_FACTOR: frozen.rules.minimumProteinFactor,
        MAXIMUM_FAT_FACTOR: frozen.rules.maximumFatFactor,
        MAX_MEAL_REPEATS: frozen.rules.maximumMealRepeats,
        GA_POPULATION: frozen.genetic.populationSize,
        GA_GENERATIONS: frozen.genetic.maxGenerations,
        GA_CROSSOVER_RATE: frozen.genetic.crossoverRate,
        GA_MUTATION_RATE: frozen.genetic.mutationRate,
      };
      for (const [key, value] of Object.entries(settings)) {
        const pattern = new RegExp(`^${key}=.*$`, 'm');
        if (!pattern.test(env)) throw new Error(`Missing .env.example key ${key}`);
        env = env.replace(pattern, `${key}=${value}`);
      }
      await writeFile(
        defaultsPath,
        `/** I-038: selected exclusively on tuning; evidence and rationale in benchmarks/tuning/report.md. */\nexport const OPTIMIZER_DEFAULTS = ${JSON.stringify(frozen, null, 2)} as const;\n`,
      );
      await writeFile(envPath, env);
    }
    console.log(
      `Published ${rows.length} validated tuning measurements, three figures and ${data.grid.length} grid rows to ${out}${values.freeze ? '; defaults frozen' : ''}.`,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
