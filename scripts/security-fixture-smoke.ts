import { createSecurityFixture } from './security/fixture.ts';
import { verifySecurityFixture } from './security/verify-fixture.ts';
import { runZapBaseline } from './zap-baseline.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--zap')) throw new Error('Supported option: --zap');
const fixture = await createSecurityFixture();
try {
  const probes = await verifySecurityFixture(fixture);
  console.log(JSON.stringify({ services: 7, roles: 3, probesPassed: probes.length }));
  if (args.includes('--zap')) {
    const root = resolve(
      `security/zap/reports/application-${new Date().toISOString().replaceAll(':', '-')}`,
    );
    await mkdir(root);
    await writeFile(root + '/probes.json', JSON.stringify(probes, null, 2) + '\n');
    for (const role of ['client', 'admin', 'courier'] as const) {
      const paths = probes
        .filter((probe) => probe.role === role && probe.status === 200 && !probe.path.includes('?'))
        .map((probe) => probe.path);
      const summary = await runZapBaseline({
        target: fixture.gateway,
        output: root + '/' + role,
        authenticated: true,
        paths,
        env: { NUTRIPLAN_ZAP_TOKEN: fixture.tokens[role] },
      });
      console.log(
        JSON.stringify({ role, counts: summary.counts, highGatePassed: summary.highGatePassed }),
      );
      if (!summary.highGatePassed) process.exitCode = 1;
    }
  }
} finally {
  await fixture.close();
}
