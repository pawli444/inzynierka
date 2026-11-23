import { productionApps } from '../security/production-compose.ts';
import { resolve } from 'node:path';

export function resilienceOverride({
  certificates,
  nodeImage,
  key,
}: {
  certificates: string;
  nodeImage: string;
  key: string;
}) {
  const q = JSON.stringify;
  return `services:
${[
  ...productionApps.filter((name) => name !== 'recommendations-service'),
  'postgres',
  'redis',
  'tls-proxy',
]
  .map(
    (name) => `  ${name}:
    healthcheck:
      interval: 2s
      start_period: 10s
      start_interval: 1s
`,
  )
  .join('')}  recommendations-service:
    healthcheck:
      interval: 2s
      start_period: 10s
      start_interval: 1s
    environment:
      NODE_EXTRA_CA_CERTS: /run/groq-ca.pem
    volumes:
      - ${q(certificates + '/fullchain.pem:/run/groq-ca.pem:ro')}
    depends_on:
      fixture-groq: { condition: service_healthy }
  fixture-groq:
    image: ${q(nodeImage)}
    user: '1000:1000'
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    sysctls: { net.ipv4.ip_unprivileged_port_start: '0' }
    tmpfs: ['/tmp:rw,noexec,nosuid,size=32m,mode=1777']
    mem_limit: 128m
    cpus: 0.5
    environment:
      FIXTURE_GROQ_KEY: ${q(key)}
      NODE_EXTRA_CA_CERTS: /run/provider-certs/fullchain.pem
    volumes:
      - ${q(resolve('scripts/resilience/groq-provider.ts') + ':/fixture/provider.ts:ro')}
      - ${q(certificates + ':/run/provider-certs:ro')}
    command: ['node', '/fixture/provider.ts']
    networks:
      default:
        aliases: [api.groq.com]
    healthcheck:
      test: ['CMD', 'node', '-e', "fetch('https://api.groq.com/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
      interval: 2s
      timeout: 3s
      retries: 20
`;
}
