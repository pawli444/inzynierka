import { z } from 'zod';
import { isIP } from 'node:net';

export const productionApps = [
  'api-gateway',
  'users-service',
  'menu-service',
  'recommendations-service',
  'orders-service',
  'payments-service',
  'notifications-service',
  'delivery-service',
] as const;
const composeSchema = z.object({
  name: z.string(),
  services: z.record(
    z.string(),
    z.object({
      image: z.string(),
      ports: z.array(z.object({ host_ip: z.string().optional(), target: z.number() })).default([]),
      profiles: z.array(z.string()).default([]),
      environment: z.record(z.string(), z.string()).default({}),
      read_only: z.boolean().optional(),
      cap_drop: z.array(z.string()).default([]),
      security_opt: z.array(z.string()).default([]),
      tmpfs: z.array(z.string()).default([]),
      mem_limit: z.coerce.number().optional(),
      cpus: z.coerce.number().optional(),
      depends_on: z.record(z.string(), z.unknown()).default({}),
      user: z.string().optional(),
      networks: z
        .record(z.string(), z.object({ ipv4_address: z.string().optional() }).nullable())
        .default({}),
      volumes: z
        .array(
          z.object({
            type: z.string().optional(),
            target: z.string(),
            read_only: z.boolean().optional(),
            bind: z.object({ create_host_path: z.boolean().optional() }).optional(),
          }),
        )
        .default([]),
    }),
  ),
});
const httpsOrigin = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
};

/** Validate rendered Compose only; errors never include environment values. */
export function validateProductionCompose(input: unknown, { tls = false } = {}): string[] {
  const parsed = composeSchema.safeParse(input);
  if (!parsed.success) return ['Invalid rendered Compose structure'];
  const { services } = parsed.data;
  const issues: string[] = [];
  if (parsed.data.name === 'nutriplan')
    issues.push('Production must use a different Compose project from development');
  for (const name of ['postgres', 'redis', 'migrations', ...productionApps])
    if (!services[name]) issues.push(`${name}: missing required service`);
  for (const name of ['postgres', 'redis', 'migrations', ...productionApps]) {
    if (
      services[name]?.volumes.some(
        (volume) =>
          volume.type === 'bind' && !(volume.target.startsWith('/run/') && volume.read_only),
      )
    )
      issues.push(`${name}: host source/data bind mounts are forbidden`);
  }
  for (const [name, service] of Object.entries(services)) {
    if (name !== 'api-gateway' && !(tls && name === 'tls-proxy') && service.ports.length)
      issues.push(`${name}: published ports are forbidden`);
    if (!/@sha256:[a-f0-9]{64}$/.test(service.image) && !/:(?:v?\d)[\w.-]*$/.test(service.image))
      issues.push(`${name}: concrete image version or digest required`);
    if (['mailhog', 'adminer'].includes(name) && !service.profiles.includes('development-tools'))
      issues.push(`${name}: development tool must require an explicit profile`);
    if (
      ['postgres', 'redis'].includes(name) &&
      !(Number(service.mem_limit) > 0 && Number(service.cpus) > 0)
    )
      issues.push(`${name}: memory/CPU limits missing`);
  }
  for (const name of productionApps) {
    const service = services[name];
    if (!service) continue;
    if (
      (service.depends_on.migrations as { condition?: unknown } | undefined)?.condition !==
      'service_completed_successfully'
    )
      issues.push(`${name}: successful migrations must precede startup`);
    if (
      service.read_only !== true ||
      !service.cap_drop.includes('ALL') ||
      !service.security_opt.includes('no-new-privileges:true')
    )
      issues.push(`${name}: filesystem/capability restrictions missing`);
    if (
      !service.tmpfs.some(
        (mount) =>
          mount.startsWith('/tmp:') && mount.includes('noexec') && mount.includes('nosuid'),
      )
    )
      issues.push(`${name}: restricted temporary filesystem missing`);
    if (!(Number(service.mem_limit) > 0 && Number(service.cpus) > 0))
      issues.push(`${name}: memory/CPU limits missing`);
    if (
      service.environment.NODE_ENV !== 'production' ||
      !['info', 'warn', 'error', 'fatal', 'silent'].includes(service.environment.LOG_LEVEL)
    )
      issues.push(`${name}: production environment/logging required`);
    if (
      !(service.environment.ALLOWED_ORIGINS ?? '')
        .split(',')
        .every((origin) => httpsOrigin(origin.trim()))
    )
      issues.push(`${name}: HTTPS origins required`);
  }
  const migrations = services.migrations;
  if (
    migrations &&
    (migrations.read_only !== true ||
      !migrations.cap_drop.includes('ALL') ||
      !migrations.security_opt.includes('no-new-privileges:true') ||
      !(Number(migrations.mem_limit) > 0 && Number(migrations.cpus) > 0))
  )
    issues.push('migrations: restricted non-serving runtime required');
  const ports = services['api-gateway']?.ports ?? [];
  if (!tls && (ports.length !== 1 || ports[0].host_ip !== '127.0.0.1' || ports[0].target !== 8080))
    issues.push('api-gateway: exactly one loopback HTTP listener required until TLS is configured');
  if (tls) {
    if (ports.length) issues.push('api-gateway: published ports must be removed behind TLS');
    const proxy = services['tls-proxy'];
    if (!proxy) issues.push('tls-proxy: required for TLS mode');
    else {
      if (
        proxy.ports.length !== 2 ||
        ![8080, 8443].every((port) => proxy.ports.some((entry) => entry.target === port))
      )
        issues.push('tls-proxy: HTTP redirect and HTTPS listeners required');
      if (
        proxy.user !== '101:101' ||
        proxy.read_only !== true ||
        !proxy.cap_drop.includes('ALL') ||
        !proxy.security_opt.includes('no-new-privileges:true')
      )
        issues.push('tls-proxy: unprivileged restricted runtime required');
      if (!(Number(proxy.mem_limit) > 0 && Number(proxy.cpus) > 0))
        issues.push('tls-proxy: resource limits required');
      if (
        !proxy.volumes.some(
          (volume) =>
            volume.type === 'bind' &&
            volume.target === '/run/tls' &&
            volume.read_only === true &&
            volume.bind !== undefined &&
            volume.bind.create_host_path !== true,
        )
      )
        issues.push('tls-proxy: existing read-only certificate directory required');
      const ip = proxy.networks['tls-edge']?.ipv4_address;
      const gatewayIp = services['api-gateway']?.networks['tls-edge']?.ipv4_address;
      if (
        !ip ||
        isIP(ip) !== 4 ||
        services['api-gateway']?.environment.TRUSTED_PROXY_IPS !== ip ||
        Object.keys(proxy.networks).join() !== 'tls-edge' ||
        !gatewayIp ||
        isIP(gatewayIp) !== 4 ||
        gatewayIp === ip
      )
        issues.push('tls-proxy: isolated edge network and exact gateway trust address required');
      const hostname = proxy.environment.TLS_SERVER_NAME ?? '';
      if (
        hostname.length > 253 ||
        /[^a-z0-9.-]/i.test(hostname) ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(
          hostname,
        )
      )
        issues.push('tls-proxy: valid certificate hostname required');
    }
  } else if (services['tls-proxy']) issues.push('TLS proxy requires explicit TLS validation mode');
  const notifications = services['notifications-service'];
  if (
    notifications &&
    (!['noop', 'sendgrid'].includes(notifications.environment.EMAIL_TRANSPORT) ||
      'mailhog' in notifications.depends_on)
  )
    issues.push(
      'notifications-service: disable the development inbox dependency and select noop/sendgrid',
    );
  return issues;
}
