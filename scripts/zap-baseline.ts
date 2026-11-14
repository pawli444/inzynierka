import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const zapImage =
  'ghcr.io/zaproxy/zaproxy@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af';
export function localTarget(raw: string): string {
  const url = new URL(raw);
  if (
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('ZAP target must be a local HTTP origin, e.g. http://127.0.0.1:8080');
  return url.origin;
}
export function readOnlyPaths(paths: string[]) {
  if (
    paths.length > 50 ||
    paths.some(
      (path) =>
        !/^\/(?:health|api\/v1\/[a-zA-Z0-9_/-]+)$/.test(path) ||
        path.includes('//') ||
        /(?:^|\/)(?:auth|internal)(?:\/|$)/.test(path),
    )
  )
    throw new Error(
      'Discovery accepts at most 50 read-only API paths; auth/internal paths are excluded',
    );
  return [...new Set(['/health', ...paths])];
}
export function alertCounts(report: unknown) {
  if (
    !report ||
    typeof report !== 'object' ||
    !('site' in report) ||
    !Array.isArray(report.site) ||
    report.site.length === 0
  )
    throw new Error('Missing ZAP report sites');
  const counts = [0, 0, 0, 0];
  for (const site of report.site) {
    if (!site || typeof site !== 'object' || !Array.isArray(site.alerts))
      throw new Error('Invalid ZAP report alerts');
    for (const alert of site.alerts) {
      const risk = Number(alert.riskcode);
      if (!Number.isInteger(risk) || risk < 0 || risk > 3)
        throw new Error('Invalid ZAP alert severity');
      counts[risk]++;
    }
  }
  return { informational: counts[0], low: counts[1], medium: counts[2], high: counts[3] };
}
async function authenticate(origin: string, env: NodeJS.ProcessEnv) {
  let token = env.NUTRIPLAN_ZAP_TOKEN;
  if (!token) {
    if (!env.NUTRIPLAN_ZAP_EMAIL || !env.NUTRIPLAN_ZAP_PASSWORD)
      throw new Error(
        'Authenticated scan needs NUTRIPLAN_ZAP_TOKEN or NUTRIPLAN_ZAP_EMAIL/PASSWORD',
      );
    const login = await fetch(origin + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        email: env.NUTRIPLAN_ZAP_EMAIL,
        password: env.NUTRIPLAN_ZAP_PASSWORD,
      }),
    });
    if (!login.ok) throw new Error('ZAP test-account login failed');
    token = (await login.json()).data?.accessToken;
  }
  if (typeof token !== 'string' || token.length > 8192 || !/^[A-Za-z0-9_.-]+$/.test(token))
    throw new Error('Invalid ZAP access token');
  const probe = await fetch(origin + '/api/v1/users/me', {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!probe.ok || !(await probe.json()).data?.user?.id)
    throw new Error('ZAP authenticated preflight failed');
  return token;
}
function docker(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<number>((resolveExit, reject) => {
    const child = spawn('docker', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    // Scanner output can include request values. Only publish sanitized reports and a summary.
    child.stdout.resume();
    child.stderr.resume();
    child.once('error', reject);
    child.once('exit', (code) => resolveExit(code ?? 3));
  });
}
export async function runZapBaseline({
  target,
  output,
  authenticated = false,
  paths = [],
  env = process.env,
}: {
  target: string;
  output: string;
  authenticated?: boolean;
  paths?: string[];
  env?: NodeJS.ProcessEnv;
}) {
  const origin = localTarget(target);
  const seeds = readOnlyPaths(authenticated ? [...paths, '/api/v1/users/me'] : paths);
  const token = authenticated ? await authenticate(origin, env) : undefined;
  const work = await mkdtemp(join(tmpdir(), 'nutriplan-zap-'));
  const name = `nutriplan-zap-${crypto.randomUUID()}`;
  const onSignal = () => {
    void docker(['stop', '--time', '5', name], process.env).catch(() => {});
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const timer = setTimeout(onSignal, 5 * 60 * 1000);
  try {
    await copyFile(new URL('../security/zap/hooks.py', import.meta.url), join(work, 'hooks.py'));
    const args = [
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
      'NUTRIPLAN_ZAP_ORIGIN',
      '-e',
      'NUTRIPLAN_ZAP_PATHS',
      '-e',
      'NUTRIPLAN_ZAP_TOKEN',
      zapImage,
      'zap-baseline.py',
      '-t',
      origin + '/health',
      '-m',
      '1',
      '-T',
      '3',
      '--autooff',
      '-s',
      '--hook',
      '/zap/wrk/hooks.py',
      '-r',
      'report.html',
      '-J',
      'report.json',
    ];
    const exit = await docker(args, {
      ...process.env,
      NUTRIPLAN_ZAP_ORIGIN: origin,
      NUTRIPLAN_ZAP_PATHS: JSON.stringify(seeds),
      NUTRIPLAN_ZAP_TOKEN: token ?? '',
    });
    if (![0, 1, 2].includes(exit))
      throw new Error('ZAP did not finish; no completed scan report was published');
    const json = await readFile(join(work, 'report.json'), 'utf8');
    const counts = alertCounts(JSON.parse(json));
    const discovery = JSON.parse(await readFile(join(work, 'discovery.json'), 'utf8'));
    if (
      !Array.isArray(discovery) ||
      discovery.length !== seeds.length ||
      (authenticated &&
        !discovery.some((item) => item.path === '/api/v1/users/me' && item.status === 200))
    )
      throw new Error('ZAP discovery evidence is incomplete');
    await mkdir(dirname(resolve(output)), { recursive: true });
    await mkdir(resolve(output), { recursive: false });
    for (const file of ['report.html', 'report.json', 'discovery.json']) {
      let content = await readFile(join(work, file), 'utf8');
      for (const secret of [token, env.NUTRIPLAN_ZAP_PASSWORD, env.NUTRIPLAN_ZAP_EMAIL].filter(
        (value): value is string => !!value,
      ))
        content = content.replaceAll(secret, '[REDACTED]');
      await writeFile(join(resolve(output), file), content, { mode: 0o600 });
    }
    const summary = {
      date: new Date().toISOString(),
      image: zapImage,
      target: origin,
      mode: 'baseline',
      authenticated,
      counts,
      highGatePassed: counts.high === 0,
      scope: 'Local passive scan of seeded GET routes; not a complete active API audit',
    };
    await writeFile(join(resolve(output), 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    return summary;
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await rm(work, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const target = process.env.NUTRIPLAN_ZAP_TARGET ?? 'http://127.0.0.1:8080';
  const output =
    process.env.NUTRIPLAN_ZAP_OUTPUT ??
    `security/zap/reports/${new Date().toISOString().replaceAll(':', '-')}`;
  if (args.some((arg) => arg !== '--authenticated'))
    throw new Error('Supported option: --authenticated');
  try {
    const summary = await runZapBaseline({
      target,
      output,
      authenticated: args.includes('--authenticated'),
    });
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.highGatePassed ? 0 : 1;
  } catch {
    console.error(
      'ZAP scan failed. Check the local target, test-account environment, Docker image and output directory.',
    );
    process.exitCode = 3;
  }
}
