import { readFile, readdir, writeFile } from 'node:fs/promises';
import { sample } from 'openapi-sampler';
import type { JSONSchema7 } from 'json-schema';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

// These fixtures describe formats, not database records or an executable seed.
const properties: Record<string, unknown> = {
  email: 'demo@example.test',
  firstName: 'Anna',
  lastName: 'Przykładowa',
  password: 'Przyklad!Haslo123',
  oldPassword: 'Poprzednie!Haslo123',
  birthDate: '1995-06-15',
  heightCm: 175,
  weightKg: 70,
  weekStart: '2026-11-30',
  date: '2026-11-30',
  slug: 'owsianka-z-owocami',
  postalCode: '00-001',
  street: 'ul. Przykładowa 1',
  city: 'Warszawa',
  latitude: 52.2297,
  longitude: 21.0122,
  timeWindowFrom: '06:00',
  timeWindowTo: '10:00',
  departureTime: '06:00',
  label: 'Dom',
  description: 'Przykładowy posiłek demonstracyjny.',
  content: 'Jak zwiększyć ilość białka w moim jadłospisie?',
  calories: 500,
  proteinG: 20,
  carbsG: 60,
  fatG: 20,
  pricePln: 2500,
  weightG: 350,
};
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
// OpenAPI uses these additional numeric/string formats.
ajv.addFormat('int32', { type: 'number', validate: Number.isInteger });
ajv.addFormat('int64', { type: 'number', validate: Number.isInteger });
ajv.addFormat('float', { type: 'number', validate: Number.isFinite });
ajv.addFormat('double', { type: 'number', validate: Number.isFinite });
ajv.addFormat('password', true);
const directory = new URL('../docs/openapi/', import.meta.url);
const methods = new Set(['get', 'post', 'put', 'patch', 'delete']);
type Fields = Record<string, unknown>;
function object(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function resolve(value: unknown, document: Fields): Fields {
  if (!object(value)) throw new Error('Expected OpenAPI object');
  if (typeof value.$ref === 'string') {
    if (!value.$ref.startsWith('#/')) throw new Error('Only local references are supported');
    let target: unknown = document;
    for (const key of value.$ref.slice(2).split('/')) {
      if (!object(target)) throw new Error('Missing ref');
      target = target[key.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return resolve(target, document);
  }
  return value;
}
function annotate(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(annotate);
    return;
  }
  if (!object(value)) return;
  if (typeof value.pattern === 'string' && value.pattern.includes(':')) {
    try {
      if (ajv.validate(value, '06:00')) value.example = '06:00';
    } catch {
      // A property with unresolved references is sampled using the full document later.
    }
  }
  if (object(value.properties))
    for (const [name, child] of Object.entries(value.properties)) {
      if (object(child) && name in properties && !('$ref' in child)) {
        try {
          if (ajv.validate(child, properties[name])) child.example = properties[name];
        } catch {
          /* Referenced schemas are sampled later. */
        }
      }
    }
  Object.values(value).forEach(annotate);
}
const errors: Record<string, string> = {
  '400': 'VALIDATION_ERROR',
  '401': 'UNAUTHORIZED',
  '403': 'FORBIDDEN',
  '404': 'NOT_FOUND',
  '409': 'CONFLICT',
  '413': 'PAYLOAD_TOO_LARGE',
  '415': 'UNSUPPORTED_MEDIA_TYPE',
  '429': 'RATE_LIMITED',
  '500': 'INTERNAL_ERROR',
  '503': 'SERVICE_UNAVAILABLE',
};
let requests = 0,
  responses = 0,
  parameters = 0;
for (const name of (await readdir(directory))
  .filter((name) => name.endsWith('.json') && name !== 'openapi.json')
  .sort()) {
  const url = new URL(name, directory);
  const document: Fields = JSON.parse(await readFile(url, 'utf8'));
  annotate(document);
  const paths = resolve(document.paths, document);
  for (const [path, item] of Object.entries(paths))
    for (const [method, raw] of Object.entries(resolve(item, document))) {
      if (!methods.has(method)) continue;
      const operation = resolve(raw, document);
      for (const rawParameter of [
        ...(Array.isArray(resolve(item, document).parameters)
          ? (resolve(item, document).parameters as unknown[])
          : []),
        ...(Array.isArray(operation.parameters) ? operation.parameters : []),
      ]) {
        const parameter = resolve(rawParameter, document);
        if (parameter.schema) {
          parameter.example = sample(
            parameter.schema as JSONSchema7,
            { quiet: true, enablePatterns: true },
            document,
          );
          if (typeof parameter.name === 'string' && parameter.name in properties) {
            try {
              if (ajv.validate(parameter.schema as object, properties[parameter.name]))
                parameter.example = properties[parameter.name];
            } catch {
              // The complete validator resolves referenced parameter schemas.
            }
          }
          parameters++;
        }
      }
      if (operation.requestBody) {
        const body = resolve(operation.requestBody, document);
        for (const [type, rawMedia] of Object.entries(resolve(body.content, document))) {
          const media = resolve(rawMedia, document);
          if (media.schema) {
            media.example = sample(
              media.schema as JSONSchema7,
              { skipReadOnly: true, quiet: true, enablePatterns: true },
              document,
            );
            requests++;
          }
          // CSV imports need the real column contract, not a generic string.
          if (path.includes('/admin/meals/import')) {
            const csv =
              'name,description,category,pricePln,weightG,calories,proteinG,carbsG,fatG,ingredients\nOwsianka,Przykladowa owsianka z owocami,BREAKFAST,2500,350,500,20,60,20,oats:80\n';
            media.example = type === 'application/json' ? { csv } : csv;
          }
          if (path === '/api/v1/admin/meals' || path === '/api/v1/admin/meals/{id}') {
            if (object(media.example)) media.example.ingredients = [{ code: 'oats', amountG: 80 }];
          }
          if (path === '/api/v1/admin/orders/{id}/status')
            media.example = {
              status: 'IN_PREPARATION',
              expectedStatus: 'CONFIRMED',
              reason: 'Rozpoczęto przygotowanie zamówienia.',
            };
          if (path === '/api/v1/payments/webhook')
            media.example = {
              id: 'evt_documentation_example',
              object: 'event',
              type: 'checkout.session.completed',
              data: {
                object: {
                  id: 'cs_test_documentation_example',
                  object: 'checkout.session',
                  payment_status: 'paid',
                  metadata: { orderId: '00000000-0000-4000-8000-000000000001' },
                },
              },
            };
        }
      }
      for (const [status, rawResponse] of Object.entries(resolve(operation.responses, document))) {
        const response = resolve(rawResponse, document);
        if (!response.content) continue;
        for (const rawMedia of Object.values(resolve(response.content, document))) {
          const media = resolve(rawMedia, document);
          if (!media.schema) continue;
          media.example = sample(
            media.schema as JSONSchema7,
            { skipWriteOnly: true, quiet: true, enablePatterns: true },
            document,
          );
          if (errors[status] && object(media.example) && object(media.example.error))
            media.example.error.code = errors[status];
          responses++;
        }
      }
    }
  await writeFile(url, JSON.stringify(document, null, 2) + '\n');
}
console.log(
  `Added ${requests} request media examples, ${responses} response examples, ${parameters} parameter examples.`,
);
