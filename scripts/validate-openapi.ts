import { readdir, readFile } from 'node:fs/promises';
import SwaggerParser from '@apidevtools/swagger-parser';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { inventoryHttpRoutes } from './audit-access-routes.ts';
import { checkOpenApiCoverage } from './audit-openapi.ts';
import assert from 'node:assert/strict';
import { parse } from 'csv-parse/sync';
import { createMealSchema } from '../services/menu-service/src/menu/validation.ts';
import { mealInputFromCsvRow } from '../services/menu-service/src/menu/importer.ts';
import { adminNextStates } from '../services/orders-service/src/states.ts';

const directory = new URL('../docs/openapi/', import.meta.url);
const files = [
  ...(await readdir(directory)).filter((name) => name.endsWith('.json')),
  ...(await readdir(new URL('services/', directory)))
    .filter((name) => name.endsWith('.json'))
    .map((name) => 'services/' + name),
];
let examples = 0,
  operations = 0;
function jsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonSchema);
  if (!value || typeof value !== 'object') return value;
  const result = Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, jsonSchema(child)]),
  );
  // OpenAPI 3.0 uses draft-04's boolean exclusive bounds; Ajv defaults to draft-07.
  for (const bound of ['Minimum', 'Maximum'])
    if (typeof result['exclusive' + bound] === 'boolean') {
      const key = bound.toLowerCase();
      if (result['exclusive' + bound] === true && typeof result[key] === 'number') {
        result['exclusive' + bound] = result[key];
        delete result[key];
      } else delete result['exclusive' + bound];
    }
  return result;
}
for (const file of files.sort()) {
  const original = JSON.parse(await readFile(new URL(file, directory), 'utf8'));
  // The official OpenAPI parser validates structure/references; Ajv checks actual examples.
  const spec = await SwaggerParser.validate(structuredClone(original), {
    resolve: { external: false },
    dereference: { circular: false },
  });
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  for (const name of ['int32', 'int64'])
    ajv.addFormat(name, { type: 'number', validate: Number.isInteger });
  for (const name of ['float', 'double'])
    ajv.addFormat(name, { type: 'number', validate: Number.isFinite });
  ajv.addFormat('password', true);
  function validate(schema: object, example: unknown, location: string) {
    const check = ajv.compile(jsonSchema(schema) as object);
    if (!check(example)) throw new Error(`${file} ${location}: ${JSON.stringify(check.errors)}`);
    examples++;
  }
  for (const [path, item] of Object.entries(spec.paths ?? {}))
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (!['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(method)) continue;
      operations++;
      const op = operation as {
        parameters?: { schema?: object; example?: unknown }[];
        requestBody?: { content: Record<string, { schema?: object; example?: unknown }> };
        responses: Record<
          string,
          { content?: Record<string, { schema?: object; example?: unknown }> }
        >;
      };
      for (const parameter of op.parameters ?? []) {
        if (parameter.schema) {
          if (parameter.example === undefined)
            throw new Error(`Missing parameter example: ${file} ${path}`);
          validate(parameter.schema, parameter.example, `${method} ${path} parameter`);
        }
      }
      for (const [type, media] of Object.entries(op.requestBody?.content ?? {})) {
        if (!media.schema) throw new Error(`Missing request schema: ${file} ${path}`);
        if (media.example === undefined)
          throw new Error(`Missing request example: ${file} ${path}`);
        validate(media.schema, media.example, `${method} ${path} ${type} request`);
      }
      for (const [status, response] of Object.entries(op.responses))
        for (const [type, media] of Object.entries(response.content ?? {})) {
          if (!media.schema) throw new Error(`Missing response schema: ${file} ${path}`);
          if (media.example === undefined)
            throw new Error(`Missing response example: ${file} ${path}`);
          validate(media.schema, media.example, `${method} ${path} ${status} ${type}`);
        }
    }
  if (file === 'openapi.json') {
    const coverage = checkOpenApiCoverage(original, await inventoryHttpRoutes());
    if (coverage.missing.length || coverage.extra.length) throw new Error(JSON.stringify(coverage));
    console.log(`Public API coverage: ${coverage.documented}/${coverage.total}`);
    const meal =
      original.paths['/api/v1/admin/meals'].post.requestBody.content['application/json'].example;
    createMealSchema.parse(meal); // Includes macro/calorie consistency, beyond JSON Schema.
    const csv =
      original.paths['/api/v1/admin/meals/import'].post.requestBody.content['text/csv'].example;
    const rows = parse(csv, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
    assert.equal(rows.length, 1);
    createMealSchema.parse(mealInputFromCsvRow(rows[0]));
    const transition =
      original.paths['/api/v1/admin/orders/{id}/status'].patch.requestBody.content[
        'application/json'
      ].example;
    assert.ok(adminNextStates(transition.expectedStatus).includes(transition.status));
    const plan =
      original.paths['/api/v1/meal-plans/generate'].post.requestBody.content['application/json']
        .example;
    assert.equal(new Date(plan.weekStart).getUTCDay(), 1);
    console.log(
      'Domain examples: meal macros, CSV import, admin transition and Monday weekStart verified',
    );
  }
  console.log('Validated', file);
}
console.log(
  `Validated ${files.length} OpenAPI 3.0 documents, ${operations} operations including repeated service bundles, ${examples} examples.`,
);
