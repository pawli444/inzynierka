import { mkdir, readFile, writeFile } from 'node:fs/promises';
import SwaggerParser from '@apidevtools/swagger-parser';

type Parameter = {
  name: string;
  in: string;
  required?: boolean;
  example?: unknown;
  schema?: { default?: unknown; type?: string };
};
type Media = { example?: unknown };
type Operation = {
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  security?: Record<string, unknown>[];
  parameters?: Parameter[];
  requestBody?: { content: Record<string, Media> };
  responses: Record<string, { description: string; content?: Record<string, Media> }>;
};
const spec = await SwaggerParser.validate(
  JSON.parse(await readFile(new URL('../docs/openapi/openapi.json', import.meta.url), 'utf8')),
  { resolve: { external: false }, dereference: { circular: false } },
);
const variables = new Map<string, string>([
  ['baseUrl', 'http://localhost:8080'],
  ['accessToken', ''],
  ['stripeSignature', ''],
]);
const folders = new Map<string, unknown[]>();
const identifier = (path: string, name: string) =>
  name !== 'id'
    ? name
    : path.includes('/addresses')
      ? 'addressId'
      : path.includes('/conversations')
        ? 'conversationId'
        : path.includes('/meal-plans')
          ? 'mealPlanId'
          : path.includes('/meals')
            ? 'mealId'
            : path.includes('/orders')
              ? 'orderId'
              : path.includes('/notifications')
                ? 'notificationId'
                : path.includes('/deliveries')
                  ? 'deliveryId'
                  : path.includes('/routes')
                    ? 'routeId'
                    : path.includes('/users')
                      ? 'userId'
                      : 'id';
function bodyVariables(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bodyVariables);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (/Id$/.test(key) && typeof child === 'string') {
        variables.set(key, '');
        return [key, `{{${key}}}`];
      }
      return [key, bodyVariables(child)];
    }),
  );
}
for (const [path, item] of Object.entries(spec.paths ?? {}))
  for (const [method, raw] of Object.entries(item ?? {})) {
    if (!['get', 'post', 'patch', 'put', 'delete'].includes(method)) continue;
    const operation = raw as Operation;
    let route = path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
      const key = identifier(path, name);
      variables.set(key, '');
      return `{{${key}}}`;
    });
    const query = (operation.parameters ?? [])
      .filter((p) => p.in === 'query')
      .map((p) => ({
        key: p.name,
        value: String(
          ['date', 'weekStart'].includes(p.name)
            ? '2026-11-30'
            : (p.example ?? p.schema?.default ?? ''),
        ),
        disabled: !p.required,
        description: 'Przykład z OpenAPI; włącz świadomie opcjonalny filtr.',
      }));
    if (query.some((p) => !p.disabled))
      route +=
        '?' +
        query
          .filter((p) => !p.disabled)
          .map((p) => `${p.key}=${p.value}`)
          .join('&');
    const headers = (operation.parameters ?? [])
      .filter((p) => p.in === 'header')
      .map((p) => ({
        key: p.name,
        value:
          p.name.toLowerCase() === 'stripe-signature'
            ? '{{stripeSignature}}'
            : String(p.example ?? ''),
        description:
          p.name.toLowerCase() === 'stripe-signature'
            ? 'Podpis świeżego zdarzenia; nie jest generowany przez kolekcję.'
            : '',
      }));
    const requiresBearer =
      operation.security?.some((requirement) => 'bearerAuth' in requirement) ?? false;
    const request: Record<string, unknown> = {
      method: method.toUpperCase(),
      auth: requiresBearer
        ? { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] }
        : { type: 'noauth' },
      header: headers,
      url: {
        raw: '{{baseUrl}}' + route,
        host: ['{{baseUrl}}'],
        path: path
          .split('/')
          .filter(Boolean)
          .map((piece) =>
            piece.replace(
              /\{([^}]+)\}/g,
              (_match, name: string) => `{{${identifier(path, name)}}}`,
            ),
          ),
        query,
      },
      description: [
        operation.description,
        'Przykład dokumentacyjny. ID muszą należeć do Twoich danych i konta; odpowiedzi nie są zapisem rzeczywistego środowiska.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    };
    const content = operation.requestBody?.content;
    if (content) {
      const [type, media] =
        Object.entries(content).find(([type]) => type === 'application/json') ??
        Object.entries(content)[0];
      headers.push({ key: 'Content-Type', value: type, description: '' });
      request.body = {
        mode: 'raw',
        raw:
          typeof media.example === 'string'
            ? media.example
            : JSON.stringify(bodyVariables(media.example), null, 2),
        options: { raw: { language: type === 'application/json' ? 'json' : 'text' } },
      };
    }
    const response = Object.entries(operation.responses).map(([status, value]) => {
      const media = Object.entries(value.content ?? {})[0];
      const stream = media?.[0] === 'text/event-stream';
      return {
        name: value.description,
        originalRequest: stream
          ? { ...request, header: [...headers, { key: 'Accept', value: media[0] }] }
          : request,
        status: value.description,
        code: Number(status),
        header: media ? [{ key: 'Content-Type', value: media[0] }] : [],
        body:
          stream && typeof media[1].example === 'string'
            ? media[1].example
            : media
              ? JSON.stringify(media[1].example, null, 2)
              : '',
      };
    });
    const entry: Record<string, unknown> = {
      name: operation.summary ?? operation.operationId,
      request,
      response,
    };
    if (operation.operationId === 'login')
      entry.event = [
        {
          listen: 'test',
          script: {
            type: 'text/javascript',
            exec: [
              'if (pm.response.code === 200) {',
              '  const token = pm.response.json().data?.accessToken;',
              "  if (typeof token === 'string') pm.collectionVariables.set('accessToken', token);",
              '}',
            ],
          },
        },
      ];
    const tag = operation.tags?.[0] ?? 'NutriPlan';
    const group = folders.get(tag) ?? [];
    group.push(entry);
    folders.set(tag, group);
  }
const collection = {
  info: {
    name: 'NutriPlan - publiczne API',
    description: `${[...folders.values()].reduce((sum, items) => sum + items.length, 0)} operacji z OpenAPI. Dane demonstracyjne, bez sekretów. Ustaw lokalny baseUrl, zaloguj się, wpisz ID własnych rekordów. Kolekcja zawiera operacje zmieniające dane - nie uruchamiaj całego zestawu automatycznie. Webhook Stripe wywołuj przez Stripe CLI.`,
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  variable: [...variables]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value, type: 'string' })),
  event: [
    {
      listen: 'prerequest',
      script: {
        type: 'text/javascript',
        exec: [
          "const csrf = pm.cookies.get('csrf_token');",
          "if (csrf) pm.request.headers.upsert({key: 'X-CSRF-Token', value: csrf});",
        ],
      },
    },
  ],
  item: [...folders].map(([name, item]) => ({ name, item })),
};
await mkdir(new URL('../docs/postman/', import.meta.url), { recursive: true });
await writeFile(
  new URL('../docs/postman/nutriplan.postman_collection.json', import.meta.url),
  JSON.stringify(collection, null, 2) + '\n',
);
console.log(
  'Exported',
  [...folders.values()].reduce((sum, items) => sum + items.length, 0),
  'Postman requests; credential variables are blank.',
);
