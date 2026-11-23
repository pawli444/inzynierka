import { productionApps } from '../security/production-compose.ts';
import type { FaultTarget, ResilienceControl } from './scenarios.ts';

type Container = {
  Id: string;
  Config: { Labels: Record<string, string> };
  State: { StartedAt: string; Health?: { Status: string } };
  RestartCount: number;
};
const targets = new Set([
  'menu-service',
  'recommendations-service',
  'redis',
  'postgres',
  'fixture-groq',
]);
export function assertFaultTarget(project: string, action: string, service: string) {
  if (
    !/^nutriplan-chaos-[a-f0-9]{8}$/.test(project) ||
    !targets.has(service) ||
    !['stop', 'start', 'restart'].includes(action) ||
    (service === 'postgres' && action !== 'restart')
  )
    throw new Error('Fault injection is restricted to an owned NutriPlan chaos fixture');
}

export function createResilienceControl({
  project,
  compose,
  inspect,
  record,
}: {
  project: string;
  compose(args: string[]): string;
  inspect(ids: string[]): Container[];
  record(row: Record<string, unknown>): void;
}): ResilienceControl {
  const owned = (names: string[]) => {
    const ids = compose(['ps', '-a', '-q', ...names])
      .split(/\s+/)
      .filter(Boolean);
    if (ids.length !== names.length) throw new Error('Missing fault fixture containers');
    const containers = inspect(ids);
    if (
      containers.some(
        (c) =>
          c.Config.Labels['com.docker.compose.project'] !== project ||
          !names.includes(c.Config.Labels['com.docker.compose.service']),
      )
    )
      throw new Error('Container does not belong to this chaos fixture');
    return containers;
  };
  return {
    record,
    change(action, service: FaultTarget) {
      assertFaultTarget(project, action, service);
      owned([service]);
      compose(
        action === 'stop'
          ? ['stop', '--timeout', '1', service]
          : action === 'start'
            ? ['start', service]
            : ['restart', '--no-deps', '--timeout', '1', service],
      );
    },
    ready() {
      const ports = [3001, 3002, 3003, 3004, 3005, 3006, 3007];
      const names = [
        'users-service',
        'menu-service',
        'orders-service',
        'recommendations-service',
        'payments-service',
        'notifications-service',
        'delivery-service',
      ];
      const urls = names.map((name, i) => `http://${name}:${ports[i]}/health/ready`);
      try {
        const script = `const urls=${JSON.stringify(urls)};console.log(JSON.stringify(await Promise.all(urls.map(async url=>{try{return(await fetch(url,{signal:AbortSignal.timeout(1200)})).status}catch{return 0}}))));`;
        const statuses: number[] = JSON.parse(
          compose(['exec', '-T', 'api-gateway', 'node', '-e', script]),
        );
        return (
          statuses.length === 7 &&
          statuses.every((value) => value === 200) &&
          owned(['fixture-groq'])[0].State.Health?.Status === 'healthy'
        );
      } catch {
        return false;
      }
    },
    appProcesses() {
      const rows = owned([...productionApps]);
      return Object.fromEntries(
        [...productionApps].map((name) => {
          const c = rows.find((row) => row.Config.Labels['com.docker.compose.service'] === name)!;
          return [name, { id: c.Id, startedAt: c.State.StartedAt, restarts: c.RestartCount }];
        }),
      );
    },
    cacheErrors() {
      let errors = 0;
      for (const line of compose([
        'logs',
        '--no-log-prefix',
        '--no-color',
        'recommendations-service',
      ]).split('\n'))
        try {
          if (JSON.parse(line).event === 'pool_cache_error') errors++;
        } catch {
          /* Non-JSON server output. */
        }
      return errors;
    },
  };
}
