import { createServer, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zapImage } from './zap-baseline.ts';
import { inventoryHttpRoutes } from './audit-access-routes.ts';
import { checkOpenApiCoverage } from './audit-openapi.ts';
interface Operation {
  method: string;
  path: string;
}
const excluded = 'POST /api/v1/auth/logout';
/** Match observed concrete paths back to declared templates; never count unobserved operations. */
export function importCoverage(expected: string[], observed: Operation[]) {
  const received = new Set<string>();
  for (const key of expected) {
    const space = key.indexOf(' '),
      method = key.slice(0, space),
      path = key.slice(space + 1);
    const regex = new RegExp(
      '^' +
        path
          .split(/(\{[^}]+\})/)
          .map((part) =>
            part.startsWith('{') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          )
          .join('') +
        '$',
    );
    if (observed.some((item) => item.method === method && regex.test(item.path))) received.add(key);
  }
  return {
    imported: [...received].sort(),
    missing: expected.filter((key) => !received.has(key)).sort(),
    excludedReceived: observed.some((item) => `${item.method} ${item.path}` === excluded),
  };
}
/** The synthetic test must not resolve external schemas or override its sink target. */
export function assertLocalImportReferences(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key === '$ref' && (typeof child !== 'string' || !child.startsWith('#/')))
      throw new Error('External OpenAPI references are not allowed in the import fixture');
    assertLocalImportReferences(child);
  }
}
async function listen(server: Server) {
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing import fixture port');
  return address.port;
}
async function docker(args: string[]) {
  return new Promise<number>((resolveExit, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.resume();
    child.stderr.resume();
    child.once('error', reject);
    child.once('exit', (code) => resolveExit(code ?? 3));
  });
}
export async function runOpenApiImportSmoke(output: string) {
  const raw = await readFile(new URL('../docs/openapi/openapi.json', import.meta.url), 'utf8');
  const spec = JSON.parse(raw);
  assertLocalImportReferences(spec);
  for (const item of Object.values(spec.paths) as Record<string, unknown>[]) {
    if (
      'servers' in item ||
      Object.values(item).some(
        (operation) => operation && typeof operation === 'object' && 'servers' in operation,
      )
    )
      throw new Error('Path/operation servers must not override the synthetic sink');
  }
  const routes = await inventoryHttpRoutes();
  const coverage = checkOpenApiCoverage(spec, routes);
  if (!coverage.total || coverage.missing.length || coverage.extra.length)
    throw new Error('OpenAPI specification is incomplete');
  const expected = Object.entries(spec.paths)
    .flatMap(([path, item]) =>
      Object.keys(item as object)
        .filter((method) => ['get', 'post', 'patch', 'put', 'delete'].includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    )
    .filter((key) => key !== excluded);
  const observed: Operation[] = [];
  // This server never executes application code, accesses a DB or contacts any provider.
  const sink = createServer((req, res) => {
    observed.push({
      method: req.method ?? '',
      path: new URL(req.url ?? '/', 'http://localhost').pathname,
    });
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ fixture: 'synthetic-openapi-sink', data: null }));
  });
  const work = await mkdtemp(join(tmpdir(), 'nutriplan-zap-import-'));
  const name = `nutriplan-zap-import-${randomUUID()}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    void docker(['stop', '--time', '5', name]).catch(() => {});
  };
  try {
    const origin = `http://127.0.0.1:${await listen(sink)}`;
    const reservation = createServer();
    const port = await listen(reservation);
    await new Promise<void>((resolveClose) => reservation.close(() => resolveClose()));
    spec.servers = [{ url: origin }];
    await writeFile(join(work, 'openapi.json'), JSON.stringify(spec));
    await copyFile(
      new URL('../security/zap/import-hooks.py', import.meta.url),
      join(work, 'hooks.py'),
    );
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    timer = setTimeout(stop, 5 * 60 * 1000);
    const code = await docker([
      'run',
      '--rm',
      '--pull=never',
      '--name',
      name,
      '--network',
      'host',
      '--user',
      `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      '--memory',
      '2g',
      '--cpus',
      '2',
      '-v',
      `${work}:/zap/wrk:rw`,
      '-e',
      `NUTRIPLAN_ZAP_IMPORT_ORIGIN=${origin}`,
      zapImage,
      'zap-baseline.py',
      '-t',
      origin + '/health',
      '-P',
      String(port),
      '-m',
      '1',
      '-T',
      '3',
      '--autooff',
      '-s',
      '--hook',
      '/zap/wrk/hooks.py',
    ]);
    if (![0, 1, 2].includes(code)) throw new Error('ZAP importer did not finish');
    const history = JSON.parse(await readFile(join(work, 'import-history.json'), 'utf8'));
    const zap = importCoverage(expected, history.operations);
    const target = importCoverage(expected, observed);
    if (
      zap.missing.length ||
      target.missing.length ||
      zap.excludedReceived ||
      target.excludedReceived
    )
      throw new Error(
        `OpenAPI import coverage incomplete: ZAP=${zap.imported.length}, sink=${target.imported.length}, expected=${expected.length}`,
      );
    const result = {
      date: new Date().toISOString(),
      image: zapImage,
      specificationSha256: createHash('sha256').update(raw).digest('hex'),
      scope:
        'Synthetic importer compatibility test only; no application endpoints or business effects were tested.',
      specificationOperations: coverage.total,
      expectedOperations: expected.length,
      importedOperations: zap.imported,
      confirmedBySink: target.imported.length,
      excluded: [excluded],
      warnings: history.warnings,
    };
    await mkdir(dirname(resolve(output)), { recursive: true });
    await writeFile(resolve(output), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    return {
      specificationOperations: coverage.total,
      imported: zap.imported.length,
      confirmedBySink: target.imported.length,
    };
  } finally {
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await new Promise<void>((resolveClose) => sink.close(() => resolveClose()));
    await rm(work, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(
      JSON.stringify(
        await runOpenApiImportSmoke(
          process.env.NUTRIPLAN_ZAP_IMPORT_OUTPUT ??
            `security/zap/reports/import-${new Date().toISOString().replaceAll(':', '-')}.json`,
        ),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'OpenAPI import smoke failed');
    process.exitCode = 1;
  }
}
