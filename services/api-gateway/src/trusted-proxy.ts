import { isIP } from 'node:net';

const normalizedIp = (ip: string) => ip.replace(/^::ffff:/, '');
export function parseTrustedProxyIps(value = ''): string[] {
  const ips = value
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
  if (ips.some((ip) => isIP(ip) === 0))
    throw new Error('TRUSTED_PROXY_IPS must contain exact IP addresses, without CIDR or wildcards');
  return [...new Set(ips.map(normalizedIp))];
}

/** Only the immediate, explicitly configured proxy may supply forwarding headers. */
export function trustedProxy(ips: string[] = []) {
  const allowed = new Set(ips.map(normalizedIp));
  return (ip: string, hop: number) => hop === 0 && allowed.has(normalizedIp(ip));
}
