import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { productionApps } from './security/production-compose.ts';

type PromData = {
  resultType: string;
  result: Array<{
    metric: Record<string, string>;
    value?: [number, string];
    values?: Array<[number, string]>;
  }>;
};
type PromResponse = { status: string; data: PromData };
type Dashboard = {
  dashboard: {
    uid: string;
    panels: Array<{ id: number; title: string; targets: Array<{ expr: string }> }>;
  };
};

/** Optional I-126 sidecars. Never connects to the developer stack or reads its .env. */
export async function startObservabilityFixture({
  project,
  temporary,
  token,
  compose,
}: {
  project: string;
  temporary: string;
  token: string;
  compose: (args: string[], input?: string) => string;
}) {
  if (!/^nutriplan-load-[a-f0-9]{8}$/.test(project)) throw new Error('Expected private k6 project');
  const directory = join(temporary, 'monitoring');
  await mkdir(directory, { mode: 0o700 });
  const password = randomBytes(32).toString('base64url');
  await writeFile(join(directory, 'service-token'), token, { mode: 0o444 });
  await writeFile(join(directory, 'grafana-password'), password, { mode: 0o444 });
  await chmod(join(directory, 'service-token'), 0o444);
  await chmod(join(directory, 'grafana-password'), 0o444);
  const overlay = join(directory, 'compose.yml');
  const q = JSON.stringify;
  await writeFile(
    overlay,
    `services:
  prometheus:
    ports: !reset []
    restart: 'no'
    volumes: !override
      - ${q(resolve('docker/observability/prometheus.yml') + ':/etc/prometheus/prometheus.yml:ro')}
      - ${q(resolve('docker/observability/nutriplan-alerts.yml') + ':/etc/prometheus/nutriplan-alerts.yml:ro')}
    tmpfs: ['/prometheus:rw,nosuid,size=64m,mode=1777']
  grafana:
    ports: !reset []
    restart: 'no'
    volumes: !override
      - ${q(resolve('docker/observability/grafana/provisioning') + ':/etc/grafana/provisioning:ro')}
      - ${q(resolve('docker/observability/grafana/dashboards') + ':/etc/grafana/dashboards:ro')}
    tmpfs: ['/var/lib/grafana:rw,nosuid,size=128m,mode=1777', '/tmp:rw,noexec,nosuid,size=32m,mode=1777']
networks:
  default:
    external: true
    name: ${project}_default
`,
  );
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NUTRIPLAN_MONITORING_SECRETS_DIR: directory,
  };
  for (const key of [
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH',
    'XDG_RUNTIME_DIR',
  ])
    if (process.env[key]) env[key] = process.env[key];
  const monitorProject = project.replace('nutriplan-load-', 'nutriplan-observe-');
  function monitor(args: string[]) {
    const result = spawnSync(
      'docker',
      [
        'compose',
        '--env-file',
        '/dev/null',
        '-p',
        monitorProject,
        '-f',
        resolve('docker-compose.override.yml'),
        '-f',
        overlay,
        '--profile',
        'observability',
        ...args,
      ],
      { encoding: 'utf8', env, timeout: 90000, maxBuffer: 1024 * 1024 },
    );
    if (result.status !== 0 || result.error) {
      // Do not include rendered environment or secret-file contents in diagnostics.
      throw new Error(
        'Monitoring Compose failed: ' +
          String(result.stderr || result.error)
            .replaceAll(token, '[redacted]')
            .replaceAll(password, '[redacted]')
            .slice(-3000),
      );
    }
    return result.stdout.trim();
  }
  const stop = () => {
    monitor(['down', '--volumes', '--remove-orphans', '--timeout', '5']);
  };
  const rendered = JSON.parse(monitor(['config', '--format', 'json']));
  if (
    Object.values(rendered.services).some(
      (service) => (service as { ports?: unknown[] }).ports?.length,
    )
  )
    throw new Error('Monitoring test must not publish ports');
  const network = spawnSync(
    'docker',
    ['network', 'inspect', `${project}_default`, '--format', '{{.Internal}}'],
    { encoding: 'utf8', env, timeout: 10000 },
  );
  if (network.status !== 0 || network.stdout.trim() !== 'true')
    throw new Error('Monitoring test requires an internal fixture network');
  try {
    monitor(['up', '-d', '--pull', 'never', 'prometheus', 'grafana']);
  } catch (error) {
    stop();
    throw error;
  }
  const remote = <T>(url: string, body?: unknown, authorization?: string) => {
    const script = `import fs from 'node:fs';const s=JSON.parse(fs.readFileSync(0,'utf8'));const r=await fetch(s.url,{method:s.body?'POST':'GET',headers:{...(s.authorization?{Authorization:s.authorization}:{}),'Content-Type':'application/json'},...(s.body?{body:JSON.stringify(s.body)}:{}),signal:AbortSignal.timeout(10000)});console.log(JSON.stringify({status:r.status,body:await r.json()}));`;
    return JSON.parse(
      compose(
        ['exec', '-T', 'api-gateway', 'node', '--input-type=module', '-e', script],
        JSON.stringify({ url, body, authorization }),
      ),
    ) as { status: number; body: T };
  };
  return {
    stop,
    async capture(output: string) {
      const metadata = JSON.parse(await readFile(join(output, 'metadata.json'), 'utf8'));
      const query = (expression: string) => {
        const response = remote<PromResponse>(
          'http://prometheus:9090/api/v1/query?query=' + encodeURIComponent(expression),
        );
        if (response.status !== 200 || response.body.status !== 'success')
          throw new Error('Prometheus query failed');
        return response.body.data;
      };
      const up = query('up{job="nutriplan"}');
      const ready = up.result
        .filter((row) => row.value?.[1] === '1')
        .map((row) => row.metric.service)
        .sort();
      if (JSON.stringify(ready) !== JSON.stringify([...productionApps].sort()))
        throw new Error('Not all eight metrics targets are up');
      const dashboard = remote<Dashboard>(
        'http://grafana:3000/api/dashboards/uid/nutriplan-overview',
        undefined,
        'Basic ' + Buffer.from('admin:' + password).toString('base64'),
      );
      if (dashboard.status !== 200 || dashboard.body.dashboard.panels.length !== 9)
        throw new Error('Dashboard provisioning failed');
      const auth = 'Basic ' + Buffer.from('admin:' + password).toString('base64');
      const health = remote<{ status: string }>(
        'http://grafana:3000/api/datasources/uid/nutriplan-prometheus/health',
        undefined,
        auth,
      );
      if (health.status !== 200 || health.body.status !== 'OK')
        throw new Error('Grafana datasource is unhealthy');
      const frames = remote<{ results?: { A?: { error?: unknown; frames?: unknown[] } } }>(
        'http://grafana:3000/api/ds/query',
        {
          from: String(metadata.measurementStartedAt),
          to: String(metadata.measurementEndedAt),
          queries: [
            {
              refId: 'A',
              datasource: { type: 'prometheus', uid: 'nutriplan-prometheus' },
              expr: 'up{job="nutriplan"}',
              range: true,
              intervalMs: 5000,
              maxDataPoints: 100,
            },
          ],
        },
        auth,
      );
      if (
        frames.status !== 200 ||
        frames.body.results?.A?.error ||
        frames.body.results?.A?.frames?.length !== 8
      )
        throw new Error('Grafana did not return eight service data frames');
      const series: unknown[] = [];
      for (const panel of dashboard.body.dashboard.panels) {
        const expression = panel.targets[0].expr
          .replaceAll('$service', '.*')
          .replaceAll('$__rate_interval', '30s');
        const params = new URLSearchParams({
          query: expression,
          start: String(metadata.measurementStartedAt / 1000),
          end: String(metadata.measurementEndedAt / 1000),
          step: '5',
        });
        const response = remote<PromResponse>(
          'http://prometheus:9090/api/v1/query_range?' + params,
        );
        if (response.status !== 200 || response.body.status !== 'success')
          throw new Error('Dashboard panel query failed: ' + panel.id);
        series.push({ title: panel.title, expression, ...response.body.data });
      }
      const report = {
        task: 'I-126',
        date: new Date().toISOString(),
        project: monitorProject,
        measurementStartedAt: metadata.measurementStartedAt,
        measurementEndedAt: metadata.measurementEndedAt,
        targets: up.result,
        dashboardUid: dashboard.body.dashboard.uid,
        panels: 9,
        grafanaDatasourceHealthy: true,
        grafanaServiceFrames: 8,
        externalProviderCalls: metadata.externalAttempts,
        scope:
          'Real production entrypoints, private k6 smoke and optional monitoring; not a repeat of the I-125 performance phase.',
        series,
      };
      await writeFile(join(output, 'observability.json'), JSON.stringify(report, null, 2) + '\n', {
        flag: 'wx',
      });
      return { targets: ready.length, panels: 9 };
    },
  };
}
