import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  readReportInputs,
  reportTables,
} from '../services/recommendations-service/src/benchmark/report.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      csv: { type: 'string', multiple: true },
      out: { type: 'string', default: 'benchmarks/report' },
      python: { type: 'string' },
      help: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(`npm run benchmark:report -- --csv benchmarks/results.csv --out benchmarks/report
Repeat --csv to combine compatible sessions. Existing output directories are preserved.
Requires Python 3 and Matplotlib: npm run benchmark:report:setup
Optional --python <interpreter>; defaults to .venv-benchmark/bin/python, then python3.
Generates five PNG figures (320 dpi), three Markdown/LaTeX tables and a provenance manifest.
Limits, code, hardware, pool and GA configuration must match. Watchdog checks are rejected.`);
    return;
  }
  const out = path.resolve(values.out!);
  const { report, sources } = await readReportInputs(values.csv ?? ['benchmarks/results.csv']);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const localPython = path.join(root, '.venv-benchmark/bin/python');
  let python = values.python;
  if (!python) {
    try {
      await access(localPython);
      python = localPython;
    } catch {
      python = 'python3';
    }
  }
  const preflight = spawnSync(python, ['-c', 'import matplotlib; import PIL'], {
    encoding: 'utf8',
  });
  if (preflight.error || preflight.status !== 0)
    throw new Error(
      'Python/Matplotlib unavailable. Run npm run benchmark:report:setup, or pass --python with Matplotlib installed.',
    );
  await mkdir(path.dirname(out), { recursive: true });
  await mkdir(out); // Reserve a fresh directory: never overwrite a report, including partial output.
  const manifestPath = path.join(out, 'manifest.json');
  const manifest = {
    version: report.version,
    createdAt: new Date().toISOString(),
    sources,
    cohort: report.cohort,
    sessions: report.sessions,
    rows: report.rows,
    reporterSources: await Promise.all(
      [
        'scripts/benchmark-report.ts',
        'scripts/render-benchmark-report.py',
        'services/recommendations-service/src/benchmark/report.ts',
        'benchmarks/requirements-report.txt',
      ].map(async (filename) => ({
        path: filename,
        sha256: createHash('sha256')
          .update(await readFile(path.join(root, filename)))
          .digest('hex'),
      })),
    ),
    warnings: report.warnings,
    statistics: {
      quantiles: 'type 7: linear interpolation at (n-1)*p',
      stdDev: 'sample, denominator n-1; null for n<2',
      quality: 'feasible results only; cost in PLN',
      timing: 'worker-wall, all statuses, completed warmups only',
    },
  };
  const saveManifest = (state: string, extra = {}) =>
    writeFile(manifestPath, JSON.stringify({ ...manifest, state, ...extra }, null, 2) + '\n');
  await saveManifest('running');
  try {
    await writeFile(path.join(out, 'report-data.json'), JSON.stringify(report, null, 2) + '\n');
    for (const table of reportTables(report)) {
      await writeFile(path.join(out, `${table.name}.md`), table.markdown);
      await writeFile(path.join(out, `${table.name}.tex`), table.latex);
    }
    const render = spawnSync(
      python,
      [
        path.join(root, 'scripts/render-benchmark-report.py'),
        path.join(out, 'report-data.json'),
        out,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, MPLCONFIGDIR: path.join(out, '.matplotlib') },
        timeout: 120_000,
      },
    );
    if (render.error || render.status !== 0)
      throw new Error(`Plot rendering failed: ${render.error?.message ?? render.stderr}`);
    const renderer = JSON.parse(await readFile(path.join(out, 'renderer.json'), 'utf8'));
    const markdown =
      `# Raport benchmarku — ${report.cohort.purpose === 'final' ? 'evaluation (wariant final)' : 'PILOT'}\n\n` +
      `Split: ${report.cohort.split}; limit: ${report.cohort.timeLimitMs} ms; pula: ${report.cohort.poolMode}; pomiary: ${report.rows}.\n\n` +
      `Źródła CSV, ich SHA-256, wersja kodu benchmarku i sprzęt: [manifest.json](manifest.json). Definicje statystyk także w manifeście.\n\n` +
      `## Zakres i ograniczenia\n\n${report.warnings.map((warning) => `- ${warning}`).join('\n')}\n\n` +
      `Brak wartości oznaczamy „—”, nigdy zerem. Odchylenie standardowe jest próbkowe (n−1); dla n<2 nie jest określone. Percentyle: interpolacja liniowa typu 7.\n\n` +
      `## Tabele\n\n- [Czas](runtime.md) / [LaTeX](runtime.tex)\n- [Jakość](quality.md) / [LaTeX](quality.tex)\n- [Statusy i odsetek poprawnych planów](statuses.md) / [LaTeX](statuses.tex)\n\n` +
      `LaTeX: pakiety longtable/booktabs/pdflscape, UTF-8 (LuaLaTeX); pliki zawierają otoczenie landscape. Dane tabel zaokrąglono do 4 miejsc; pełna precyzja w report-data.json.\n\n` +
      renderer.artifacts
        .map((item: { file: string }) => `![${item.file}](${item.file})`)
        .join('\n\n') +
      '\n';
    await writeFile(path.join(out, 'report.md'), markdown);
    await saveManifest('complete', { renderer });
    console.log(
      `Saved ${report.rows} measurements: 5 PNG figures and 3 tables (Markdown + LaTeX) to ${out}`,
    );
    console.log(`Report: ${path.join(out, 'report.md')}`);
  } catch (error) {
    await saveManifest('failed', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
