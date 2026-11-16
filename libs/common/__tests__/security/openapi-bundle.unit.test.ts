import { readFile } from 'node:fs/promises';
import { bundleOpenApi, readOpenApiModules } from '../../../../scripts/bundle-openapi.ts';
import { inventoryHttpRoutes } from '../../../../scripts/audit-access-routes.ts';
import { checkOpenApiCoverage } from '../../../../scripts/audit-openapi.ts';
const operation = (operationId: string) => ({
  operationId,
  responses: { '200': { description: 'OK' } },
});
const module = (name: string, paths: object, security: object[] = []) => ({
  name,
  document: { openapi: '3.0.3', paths, security },
});
it('preserves module authentication defaults and explicit public exceptions', () => {
  const protectedModule = module(
    'protected',
    {
      '/protected': { get: operation('protected') },
      '/public': { get: { ...operation('public'), security: [] } },
    },
    [{ bearerAuth: [] }],
  );
  const result = bundleOpenApi([protectedModule]);
  expect(result.paths['/protected'].get.security).toEqual([{ bearerAuth: [] }]);
  expect(result.paths['/public'].get.security).toEqual([]);
  expect(protectedModule.document.paths['/protected'].get.security).toBeUndefined();
});
it('refuses operation and component collisions instead of silently overwriting contracts', () => {
  const first = module('first', { '/one': { get: operation('same') } });
  expect(() =>
    bundleOpenApi([first, module('second', { '/two': { get: operation('same') } })]),
  ).toThrow('operationId');
  expect(() => bundleOpenApi([first, first])).toThrow('Duplicate path');
  expect(() =>
    bundleOpenApi([
      {
        ...first,
        document: { ...first.document, components: { schemas: { Value: { type: 'string' } } } },
      },
      {
        ...module('second', {}),
        document: {
          openapi: '3.0.3',
          paths: {},
          components: { schemas: { Value: { type: 'number' } } },
        },
      },
    ]),
  ).toThrow('Conflicting component');
});
it('keeps every supplied module complete against its implemented service routes', async () => {
  const modules = await readOpenApiModules();
  const routes = await inventoryHttpRoutes();
  const profile = modules.find((module) => module.name === 'users-profile.json')!;
  const coverage = checkOpenApiCoverage(
    profile.document,
    routes.filter((route) => route.file.endsWith('/nutrition/routes.ts')),
  );
  expect(coverage.total).toBeGreaterThan(0);
  expect(coverage.documented).toBe(coverage.total);
  expect(coverage.missing).toEqual([]);
  expect(coverage.extra).toEqual([]);
  const menu = modules.find((module) => module.name === 'menu.json');
  if (menu) {
    const report = checkOpenApiCoverage(
      menu.document,
      routes.filter((route) => route.file.startsWith('services/menu-service/')),
    );
    expect(report.missing).toEqual([]);
    expect(report.extra).toEqual([]);
  }
  for (const service of ['orders', 'payments', 'notifications', 'delivery', 'recommendations']) {
    const module = modules.find((module) => module.name === `${service}.json`)!;
    const report = checkOpenApiCoverage(
      module.document,
      routes.filter((route) => route.file.startsWith(`services/${service}-service/`)),
    );
    expect(report.total).toBeGreaterThan(0);
    expect(report.documented).toBe(report.total);
    expect(report.missing).toEqual([]);
    expect(report.extra).toEqual([]);
  }
  const complete = checkOpenApiCoverage(bundleOpenApi(modules), routes);
  expect(complete.missing).toEqual([]);
  expect(complete.extra).toEqual([]);
  const saved = JSON.parse(
    await readFile(new URL('../../../../docs/openapi/openapi.json', import.meta.url), 'utf8'),
  );
  expect(saved).toEqual(bundleOpenApi(modules));
});
