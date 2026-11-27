import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
type Fields = Record<string, unknown>;
interface Document {
  openapi: string;
  paths: Record<string, Fields>;
  components?: Record<string, Fields>;
  security?: unknown;
}
function sameJson(left: unknown, right: unknown) {
  const canonical = (value: unknown) =>
    JSON.stringify(value, (_key, child: unknown) =>
      child && typeof child === 'object' && !Array.isArray(child)
        ? Object.fromEntries(
            Object.entries(child).sort(([left], [right]) => left.localeCompare(right)),
          )
        : child,
    );
  return canonical(left) === canonical(right);
}
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);
export function bundleOpenApi(modules: { name: string; document: Document }[]) {
  const bundle = {
    openapi: '3.0.3',
    info: {
      title: 'NutriPlan API',
      version: '1.0.0',
      description:
        'Agregacja zaimplementowanych kontraktów. Zakres pokrycia sprawdza audit:openapi; wygenerowanie pliku nie oznacza pełnego audytu ZAP.',
    },
    servers: [{ url: '/' }],
    paths: {} as Record<string, Fields>,
    components: {} as Record<string, Fields>,
    'x-nutriplan-modules': modules.map((module) => module.name),
  };
  const operationIds = new Set<string>();
  for (const { name, document } of modules) {
    if (document.openapi !== '3.0.3' || !document.paths || typeof document.paths !== 'object')
      throw new Error(`Invalid OpenAPI module: ${name}`);
    for (const [path, item] of Object.entries(document.paths) as [string, Fields][]) {
      const target = (bundle.paths[path] ??= {});
      for (const [key, original] of Object.entries(item)) {
        if (key in target) throw new Error(`Duplicate path field: ${path} ${key}`);
        const value = structuredClone(original);
        if (methods.has(key)) {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new Error(`Invalid operation in ${name}`);
          const operation = value as Fields;
          if (typeof operation.operationId !== 'string' || operationIds.has(operation.operationId))
            throw new Error(`Missing or duplicate operationId in ${name}`);
          operationIds.add(operation.operationId as string);
          operation.security ??= structuredClone(document.security ?? []);
        }
        target[key] = value;
      }
    }
    for (const [section, entries] of Object.entries(document.components ?? {}) as [
      string,
      Fields,
    ][]) {
      const target = (bundle.components[section] ??= {});
      for (const [key, value] of Object.entries(entries)) {
        if (key in target && !sameJson(target[key], value))
          throw new Error(`Conflicting component: ${section}/${key}`);
        target[key] = structuredClone(value);
      }
    }
  }
  return bundle;
}
export async function readOpenApiModules() {
  const directory = new URL('../docs/openapi/', import.meta.url);
  const files = (await readdir(directory))
    .filter((file) => file.endsWith('.json') && file !== 'openapi.json')
    .sort();
  return Promise.all(
    files.map(async (name) => ({
      name,
      document: JSON.parse(await readFile(new URL(name, directory), 'utf8')),
    })),
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const modules = await readOpenApiModules();
  await writeFile(
    new URL('../docs/openapi/openapi.json', import.meta.url),
    JSON.stringify(bundleOpenApi(modules), null, 2) + '\n',
  );
  const services: Record<string, string[]> = {
    'users-service': ['auth.json', 'users-profile.json'],
    'menu-service': ['menu.json'],
    'recommendations-service': ['recommendations.json'],
    'orders-service': ['orders.json'],
    'payments-service': ['payments.json'],
    'notifications-service': ['notifications.json'],
    'delivery-service': ['delivery.json'],
  };
  await mkdir(new URL('../docs/openapi/services/', import.meta.url), { recursive: true });
  for (const [name, sources] of Object.entries(services)) {
    const specification = bundleOpenApi(modules.filter((module) => sources.includes(module.name)));
    specification.info.title = `NutriPlan - ${name}`;
    await writeFile(
      new URL(`../docs/openapi/services/${name}.json`, import.meta.url),
      JSON.stringify(specification, null, 2) + '\n',
    );
  }
  console.log(`Bundled ${modules.length} OpenAPI modules`);
}
