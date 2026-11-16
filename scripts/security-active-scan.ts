import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSecurityFixture } from './security/fixture.ts';
import { verifySecurityFixture } from './security/verify-fixture.ts';
import { activeSpecification } from './security/active-spec.ts';
import { alertCounts, zapImage } from './zap-baseline.ts';
import { completedActiveScan, scanRuleStates } from './security/scan-completion.ts';
import { importCoverage } from './zap-openapi-smoke.ts';

const args = process.argv.slice(2);
const roles = args.length
  ? args.map((arg) => arg.replace(/^--role=/, ''))
  : ['client', 'admin', 'courier'];
if (roles.some((role) => !['client', 'admin', 'courier'].includes(role)))
  throw new Error('Use --role=client|admin|courier');
const root = resolve(
  process.env.NUTRIPLAN_ACTIVE_OUTPUT ??
    `security/zap/reports/active-${new Date().toISOString().replaceAll(':', '-')}`,
);
await mkdir(root, { recursive: false });
for (const role of roles as ('client' | 'admin' | 'courier')[]) {
  const output = join(root, role);
  await mkdir(output);
  const fixture = await createSecurityFixture({ scanRequestBudget: 1000000 });
  const work = await mkdtemp(join(tmpdir(), 'nutriplan-active-'));
  const name = `nutriplan-active-${randomUUID()}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    const child = spawn('docker', ['stop', '--time', '5', name], { stdio: 'ignore' });
    child.on('error', () => {});
  };
  const secrets = [fixture.tokens.client, fixture.tokens.admin, fixture.tokens.courier];
  const sanitize = (raw: string) =>
    secrets
      .reduce(
        (text, token) =>
          text.replaceAll(token, '[REDACTED]').replaceAll(encodeURIComponent(token), '[REDACTED]'),
        raw,
      )
      .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]');
  try {
    const probes = await verifySecurityFixture(fixture);
    const spec = await activeSpecification(fixture);
    const expected = Object.entries(spec.paths).flatMap(([path, item]) =>
      Object.keys(item as object)
        .filter((method) => ['get', 'post', 'patch', 'put', 'delete'].includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    );
    const source = await readFile(new URL('../docs/openapi/openapi.json', import.meta.url), 'utf8');
    await writeFile(join(work, 'openapi.json'), JSON.stringify(spec));
    await writeFile(join(work, 'expected.json'), JSON.stringify(expected));
    await copyFile(
      new URL('../security/zap/active-hooks.py', import.meta.url),
      join(work, 'hooks.py'),
    );
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, '127.0.0.1', resolve));
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('No scanner port');
    const port = address.port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    timer = setTimeout(stop, 10 * 60 * 1000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    let log = '';
    const started = Date.now();
    const exit = await new Promise<number>((resolveExit, reject) => {
      const child = spawn(
        'docker',
        [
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
          'NUTRIPLAN_ACTIVE_ORIGIN',
          '-e',
          'NUTRIPLAN_ACTIVE_TOKEN',
          zapImage,
          'zap-api-scan.py',
          '-t',
          '/zap/wrk/openapi.json',
          '-f',
          'openapi',
          '-P',
          String(port),
          '-T',
          '3',
          '-n',
          'active.context',
          '--hook',
          '/zap/wrk/hooks.py',
          '-z',
          '-silent -Xmx1024m -host 127.0.0.1',
          '-s',
          '-r',
          'report.html',
          '-J',
          'report.json',
        ],
        {
          env: {
            ...process.env,
            NUTRIPLAN_ACTIVE_ORIGIN: fixture.gateway,
            NUTRIPLAN_ACTIVE_TOKEN: fixture.tokens[role],
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      const capture = (data: Buffer) => {
        log = (log + data.toString()).slice(-1000000);
      };
      child.stdout.on('data', capture);
      child.stderr.on('data', capture);
      child.once('error', reject);
      child.once('exit', (code) => resolveExit(code ?? 3));
    });
    await writeFile(join(output, 'diagnostics.txt'), sanitize(log), { mode: 0o600 });
    if (![0, 1, 2].includes(exit))
      throw new Error(`ZAP active scan failed (${exit}); sanitized diagnostics saved`);
    const imported = JSON.parse(await readFile(join(work, 'import-evidence.json'), 'utf8'));
    const active = JSON.parse(await readFile(join(work, 'active-evidence.json'), 'utf8'));
    const coverage = importCoverage(expected, imported.operations);
    if (
      coverage.missing.length ||
      coverage.excludedReceived ||
      imported.authenticatedProbe !== 200 ||
      active.postScanAuthenticatedProbe !== 200 ||
      !active.activeRequests ||
      active.statusCounts['429']
    )
      throw new Error(
        `Active scan evidence failed: imported=${coverage.imported.length}, active=${active.activeRequests}, rateLimited=${active.statusCounts['429'] ?? 0}`,
      );
    const protectedPaths = new Set(
      Object.entries(spec.paths).flatMap(([path, item]) =>
        Object.entries(item as Record<string, { security?: unknown[] }>)
          .filter(([, operation]) => Array.isArray(operation.security) && operation.security.length)
          .map(([method]) => `${method.toUpperCase()} ${path}`),
      ),
    );
    if (!Object.keys(active.activeOperationCounts).some((key) => protectedPaths.has(key)))
      throw new Error('No evidence of active requests against authenticated operations');
    const positivePath =
      role === 'client'
        ? `/api/v1/meal-plans/${fixture.resources.planId}`
        : role === 'admin'
          ? '/api/v1/admin/users'
          : '/api/v1/routes/today';
    if (
      !imported.operations.some(
        (request: { method: string; path: string; status: number }) =>
          request.method === 'GET' && request.path === positivePath && request.status === 200,
      )
    )
      throw new Error('Imported protected resource did not return a positive response');
    const counts = alertCounts(JSON.parse(await readFile(join(work, 'report.json'), 'utf8')));
    const complete = completedActiveScan(active);
    for (const file of [
      'report.html',
      'report.json',
      'import-evidence.json',
      'active-evidence.json',
    ])
      await writeFile(join(output, file), sanitize(await readFile(join(work, file), 'utf8')), {
        mode: 0o600,
      });
    await writeFile(join(output, 'probes.json'), JSON.stringify(probes, null, 2) + '\n');
    const summary = {
      role,
      image: zapImage,
      date: new Date().toISOString(),
      specificationSha256: createHash('sha256').update(source).digest('hex'),
      policy: 'API-Minimal',
      attackStrength: 'LOW',
      rateLimit: 1000000,
      importedOperations: coverage.imported,
      activeRequests: active.activeRequests,
      activeOperationCounts: active.activeOperationCounts,
      counts,
      complete,
      rules: scanRuleStates(active.progress),
      elapsedSeconds: (Date.now() - started) / 1000,
      activeExclusions: [
        '/api/v1/auth/login',
        '/api/v1/auth/logout',
        '/api/v1/meal-plans/generate',
      ],
      scope:
        'Disposable seven-service fixture with controlled providers. Excluded operations remain covered by separate authentication/rate/optimizer tests.',
    };
    await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log(
      JSON.stringify({
        role,
        imported: coverage.imported.length,
        activeRequests: active.activeRequests,
        counts,
        complete,
      }),
    );
    if (!complete || counts.high) process.exitCode = 1;
  } catch (error) {
    console.error(sanitize(error instanceof Error ? error.message : 'Active scan failed'));
    await writeFile(
      join(output, 'incomplete.json'),
      JSON.stringify({
        role,
        complete: false,
        error: sanitize(error instanceof Error ? error.message : 'Scan failed'),
      }),
    );
    process.exitCode = 1;
    break;
  } finally {
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await fixture.close();
    await rm(work, { recursive: true, force: true });
  }
}
