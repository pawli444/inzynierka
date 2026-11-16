import {
  productionApps,
  validateProductionCompose,
} from '../../../../scripts/security/production-compose.ts';

function fixture() {
  const services: Record<string, Record<string, unknown>> = {
    postgres: { image: 'nutriplan-postgres:16-2026.11.16', mem_limit: 1073741824, cpus: 2 },
    redis: { image: `redis@sha256:${'a'.repeat(64)}`, mem_limit: 268435456, cpus: 1 },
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
  config.services['notifications-service'].depends_on = { mailhog: {} };
  const issues = validateProductionCompose(config);
  expect(issues).toHaveLength(3);
  expect(issues.join()).not.toContain('private.invalid');
});
it('fails closed for malformed configuration', () => {
  expect(validateProductionCompose({ services: null })).not.toEqual([]);
});
it('rejects reuse of the development project and missing database resource limits', () => {
  const config = fixture();
  config.name = 'nutriplan';
  delete config.services.postgres.mem_limit;
  expect(validateProductionCompose(config)).toHaveLength(2);
});
