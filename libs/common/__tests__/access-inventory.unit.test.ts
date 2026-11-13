import { readFile } from 'node:fs/promises';
import { inventoryResourceRoutes } from '../../../scripts/audit-access-routes.ts';

it('requires an audited policy and existing negative test for every parameterized resource endpoint', async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL('../../../security/access-control-routes.json', import.meta.url),
      'utf8',
    ),
  );
  const routes = await inventoryResourceRoutes();
  const key = (route: { method: string; path: string; file: string }) =>
    `${route.file}:${route.method}:${route.path}`;
  expect(routes.map(key).sort()).toEqual(manifest.routes.map(key).sort());
  expect(new Set(manifest.routes.map(key)).size).toBe(manifest.routes.length);
  const policies = [
    'OWNER_ALL_ROLES',
    'OWNER_OR_ADMIN',
    'COURIER_OWNER',
    'COURIER_OWNER_OR_ADMIN_READ',
    'ADMIN',
    'SERVICE_TOKEN',
    'SERVICE_TOKEN_AND_OWNER',
    'PUBLIC_AVAILABLE_CATALOG',
  ];
  for (const route of manifest.routes) {
    expect(policies).toContain(route.policy);
    const evidence = await readFile(
      new URL('../../../' + route.test.file, import.meta.url),
      'utf8',
    );
    expect(evidence).toContain(route.test.title);
    expect(route.test.file).toMatch(/\.(?:integration|unit)\.test\.ts$/);
  }
});
