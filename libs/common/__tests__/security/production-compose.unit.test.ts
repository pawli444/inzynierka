import {
  productionApps,
  validateProductionCompose,
} from '../../../../scripts/security/production-compose.ts';

function fixture() {
  const services: Record<string, Record<string, unknown>> = {
    postgres: { image: 'nutriplan-postgres:16-2026.11.16', mem_limit: 1073741824, cpus: 2 },
    redis: { image: `redis@sha256:${'a'.repeat(64)}`, mem_limit: 268435456, cpus: 1 },
    migrations: {
      image: 'nutriplan-migrations:2026.11.16',
      read_only: true,
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
      mem_limit: 536870912,
      cpus: 1,
    },
  };
  for (const name of productionApps)
    services[name] = {
      image: `nutriplan-${name}:2026.11.16`,
      read_only: true,
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
      tmpfs: ['/tmp:rw,noexec,nosuid,size=64m'],
      mem_limit: 536870912,
      cpus: 1,
      depends_on: { migrations: { condition: 'service_completed_successfully' } },
      environment: {
        NODE_ENV: 'production',
        LOG_LEVEL: 'info',
        ALLOWED_ORIGINS: 'https://nutriplan.example',
        ...(name === 'notifications-service' ? { EMAIL_TRANSPORT: 'noop' } : {}),
      },
    };
  services['api-gateway'].ports = [{ host_ip: '127.0.0.1', target: 8080 }];
  return { name: 'nutriplan-prod', services };
}
it('accepts isolated databases and restricted applications without SendGrid', () => {
  expect(validateProductionCompose(fixture())).toEqual([]);
});
it.each(['0.0.0.0', '127.0.0.1'])(
  'rejects a database port accidentally inherited on %s',
  (host_ip) => {
    const config = fixture();
    config.services.postgres.ports = [{ host_ip, target: 5432 }];
    expect(validateProductionCompose(config)).toContain('postgres: published ports are forbidden');
  },
);
it('rejects public plaintext API, writable services and moving image tags', () => {
  const config = fixture();
  config.services['api-gateway'].ports = [{ host_ip: '0.0.0.0', target: 8080 }];
  config.services['users-service'].read_only = false;
  config.services['menu-service'].image = 'nutriplan-menu-service:latest';
  expect(validateProductionCompose(config)).toHaveLength(3);
});
it('rejects development origins and a disabled inbox dependency without exposing values', () => {
  const config = fixture();
  config.services['users-service'].environment = {
    NODE_ENV: 'production',
    LOG_LEVEL: 'debug',
    ALLOWED_ORIGINS: 'http://private.invalid',
  };
  config.services['notifications-service'].depends_on = {
    ...(config.services['notifications-service'].depends_on as Record<string, unknown>),
    mailhog: {},
  };
  const issues = validateProductionCompose(config);
  expect(issues).toHaveLength(3);
  expect(issues.join()).not.toContain('private.invalid');
});
it('fails closed for malformed configuration', () => {
  expect(validateProductionCompose({ services: null })).not.toEqual([]);
});
it.each(['users-service', 'postgres', 'migrations'])(
  'rejects host source/data mounts in %s',
  (service) => {
    const config = fixture();
    config.services[service].volumes = [{ type: 'bind', target: '/app', read_only: true }];
    expect(validateProductionCompose(config)).toContain(
      `${service}: host source/data bind mounts are forbidden`,
    );
  },
);
it('permits a read-only runtime certificate without permitting writable host mounts', () => {
  const config = fixture();
  config.services['payments-service'].volumes = [
    { type: 'bind', target: '/run/provider-ca.pem', read_only: true },
  ];
  expect(validateProductionCompose(config)).toEqual([]);
  config.services['payments-service'].volumes = [
    { type: 'bind', target: '/run/provider-ca.pem', read_only: false },
  ];
  expect(validateProductionCompose(config)).toContain(
    'payments-service: host source/data bind mounts are forbidden',
  );
});
it('rejects reuse of the development project and missing database resource limits', () => {
  const config = fixture();
  config.name = 'nutriplan';
  delete config.services.postgres.mem_limit;
  expect(validateProductionCompose(config)).toHaveLength(2);
});

function tlsFixture() {
  const config = fixture();
  config.services['api-gateway'].ports = [];
  config.services['api-gateway'].networks = {
    default: {},
    'tls-edge': { ipv4_address: '172.30.252.3' },
  };
  (config.services['api-gateway'].environment as Record<string, string>).TRUSTED_PROXY_IPS =
    '172.30.252.2';
  config.services['tls-proxy'] = {
    image: 'nutriplan-tls-proxy:1.30.6-patched',
    user: '101:101',
    read_only: true,
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    mem_limit: 134217728,
    cpus: 1,
    environment: { TLS_SERVER_NAME: 'localhost' },
    ports: [{ target: 8080 }, { target: 8443 }],
    networks: { 'tls-edge': { ipv4_address: '172.30.252.2' } },
    // Compose omits a false create_host_path value from its rendered JSON.
    volumes: [{ type: 'bind', target: '/run/tls', read_only: true, bind: {} }],
  };
  return config;
}
it('accepts TLS with no gateway port and exact proxy trust', () => {
  expect(validateProductionCompose(tlsFixture(), { tls: true })).toEqual([]);
});
it('rejects a plaintext bypass and a broad forwarding trust list in TLS mode', () => {
  const config = tlsFixture();
  config.services['api-gateway'].ports = [{ host_ip: '127.0.0.1', target: 8080 }];
  (config.services['api-gateway'].environment as Record<string, string>).TRUSTED_PROXY_IPS =
    '0.0.0.0/0';
  expect(validateProductionCompose(config, { tls: true })).toHaveLength(2);
});
it('rejects auto-created or writable certificate mounts', () => {
  const config = tlsFixture();
  config.services['tls-proxy'].volumes = [
    { type: 'bind', target: '/run/tls', read_only: false, bind: { create_host_path: true } },
  ];
  expect(validateProductionCompose(config, { tls: true })).toContain(
    'tls-proxy: existing read-only certificate directory required',
  );
});
it('rejects hostname configuration injection', () => {
  const config = tlsFixture();
  config.services['tls-proxy'].environment = { TLS_SERVER_NAME: 'localhost\n;' };
  expect(validateProductionCompose(config, { tls: true })).toContain(
    'tls-proxy: valid certificate hostname required',
  );
});
it('rejects starting an application before schema migrations have completed', () => {
  const config = fixture();
  config.services['users-service'].depends_on = { migrations: { condition: 'service_started' } };
  expect(validateProductionCompose(config)).toContain(
    'users-service: successful migrations must precede startup',
  );
});
it('rejects the proxy and gateway sharing one address', () => {
  const config = tlsFixture();
  config.services['api-gateway'].networks = {
    default: {},
    'tls-edge': { ipv4_address: '172.30.252.2' },
  };
  expect(validateProductionCompose(config, { tls: true })).toContain(
    'tls-proxy: isolated edge network and exact gateway trust address required',
  );
});
