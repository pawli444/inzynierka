import { z } from 'zod';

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
export function validateProductionCompose(input: unknown): string[] {
  const parsed = composeSchema.safeParse(input);
  if (!parsed.success) return ['Invalid rendered Compose structure'];
  const { services } = parsed.data;
  const issues: string[] = [];
  if (parsed.data.name === 'nutriplan')
    issues.push('Production must use a different Compose project from development');
  for (const name of ['postgres', 'redis', ...productionApps])
    if (!services[name]) issues.push(`${name}: missing required service`);
  for (const [name, service] of Object.entries(services)) {
    if (name !== 'api-gateway' && service.ports.length)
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
  const ports = services['api-gateway']?.ports ?? [];
  if (ports.length !== 1 || ports[0].host_ip !== '127.0.0.1' || ports[0].target !== 8080)
    issues.push('api-gateway: exactly one loopback HTTP listener required until TLS is configured');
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
