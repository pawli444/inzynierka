import { resolve, join } from 'node:path';
import { productionApps } from '../security/production-compose.ts';

export function loadRunnerIdentity() {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (uid === undefined || gid === undefined) throw new Error('The load runner requires Linux');
  return uid === 0 ? { uid: 1000, gid: 1000 } : { uid, gid };
}

export function loadOverride(options: {
  temporary: string;
  output: string;
  project: string;
  image: string;
  trace?: boolean;
  stripeMock?: boolean;
}) {
  const q = JSON.stringify;
  const { uid, gid } = loadRunnerIdentity();
  return `services:
${productionApps
  .map(
    (name) => `  ${name}:
    environment:
      NODE_OPTIONS: '--import=/fixture/network-audit.ts'
${options.trace ? "      NUTRIPLAN_PERF_TRACE: '1'\n" : ''}${
      ['api-gateway', 'recommendations-service'].includes(name)
        ? `      NODE_ENV: test
      RATE_LIMIT_PROFILE: load
      NUTRIPLAN_LOAD_TEST_ID: ${q(options.project)}
`
        : ''
    }${name === 'payments-service' && options.stripeMock ? "      NODE_ENV: test\n      STRIPE_MOCK: 'true'\n" : ''}    volumes:
      - ${q(resolve('scripts/load/network-audit.ts') + ':/fixture/network-audit.ts:ro')}
${name === 'menu-service' ? `      - ${q(resolve('data') + ':/app/data:ro')}\n` : ''}    healthcheck:
      interval: 2s
      start_period: 10s
      start_interval: 1s
`,
  )
  .join('')}
${
  options.trace
    ? `  postgres:
    command: ['postgres', '-c', 'shared_preload_libraries=pg_stat_statements', '-c', 'pg_stat_statements.track=all', '-c', 'track_io_timing=on']
`
    : ''
}
  tls-proxy:
    healthcheck:
      interval: 2s
      start_period: 10s
      start_interval: 1s
  fixture-k6:
    image: ${q(options.image)}
    profiles: [load-generator]
    user: ${q(`${uid}:${gid}`)}
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    tmpfs: ['/tmp:rw,noexec,nosuid,size=32m,mode=1777']
    mem_limit: 2g
    cpus: 2.0
    network_mode: service:tls-proxy
    volumes:
      - ${q(resolve('load-tests') + ':/scripts:ro')}
      - ${q(join(options.temporary, 'load-users.json') + ':/fixture/users.json:ro')}
      - ${q(options.output + ':/results:rw')}
networks:
  tls-edge:
    internal: true
`;
}
