import { request as httpRequest } from 'node:http';
import { request as httpsRequest, type Agent } from 'node:https';

/** Check the built SPA and gateway on the real, certificate-validated TLS listener. */
export async function verifyProductionFrontend(options: {
  agent: Agent;
  httpsPort: number;
  httpPort: number;
}) {
  const checks: { path: string; status: number; contentType?: string }[] = [];
  function get(path: string, tls = true) {
    return new Promise<{
      status: number;
      body: string;
      headers: import('node:http').IncomingHttpHeaders;
    }>((resolve, reject) => {
      const request = tls ? httpsRequest : httpRequest;
      const req = request(
        {
          hostname: 'localhost',
          family: 4,
          port: tls ? options.httpsPort : options.httpPort,
          path,
          headers: { Host: 'localhost' },
          agent: tls ? options.agent : undefined,
          signal: AbortSignal.timeout(10000),
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('error', reject);
          res.on('end', () => {
            checks.push({
              path,
              status: res.statusCode!,
              contentType: res.headers['content-type'],
            });
            resolve({ status: res.statusCode!, body, headers: res.headers });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
  const redirect = await get('/login?next=%2Fplanner', false);
  if (
    redirect.status !== 308 ||
    redirect.headers.location !== 'https://localhost/login?next=%2Fplanner'
  )
    throw new Error('Production HTTP redirect failed');
  const index = await get('/');
  if (
    index.status !== 200 ||
    !index.body.includes('id="root"') ||
    !index.headers['content-type']?.includes('text/html')
  )
    throw new Error('Built frontend is not served');
  if (
    !index.headers['strict-transport-security'] ||
    index.headers['x-content-type-options'] !== 'nosniff'
  )
    throw new Error('Static frontend security headers missing');
  for (const path of ['/login', '/planner', '/orders/success']) {
    const route = await get(path);
    if (route.status !== 200 || route.body !== index.body)
      throw new Error(`SPA route failed: ${path}`);
  }
  const assets = [...index.body.matchAll(/(?:src|href)="(\/assets\/[^"?]+\.(?:js|css))"/g)].map(
    (match) => match[1],
  );
  if (!assets.some((path) => path.endsWith('.js')) || !assets.some((path) => path.endsWith('.css')))
    throw new Error('Frontend references no built JS/CSS assets');
  for (const path of new Set(assets)) {
    const asset = await get(path);
    const mime = path.endsWith('.css') ? 'text/css' : 'javascript';
    if (
      asset.status !== 200 ||
      !asset.headers['content-type']?.includes(mime) ||
      asset.body.length < 100 ||
      !asset.headers['cache-control']?.includes('max-age=31536000') ||
      !asset.headers['strict-transport-security']
    )
      throw new Error(`Production asset failed: ${path}`);
  }
  const missing = await get('/assets/not-a-real-build.js');
  if (missing.status !== 404) throw new Error('Missing asset was masked by SPA fallback');
  const api = await get('/api/v1/not-a-real-endpoint');
  if (api.status !== 404 || !api.headers['content-type']?.includes('application/json'))
    throw new Error('API was masked by SPA fallback');
  const health = await get('/health');
  if (health.status !== 200 || !health.headers['content-type']?.includes('application/json'))
    throw new Error('Gateway health was masked by SPA fallback');
  const documentation = await get('/docs/');
  if (documentation.status !== 200 || !documentation.body.includes('swagger-ui-bundle.js'))
    throw new Error('Swagger documentation was masked by SPA fallback');
  const specification = await get('/docs/openapi.json');
  if (
    specification.status !== 200 ||
    !specification.headers['content-type']?.includes('application/json') ||
    JSON.parse(specification.body).openapi !== '3.0.3'
  )
    throw new Error('Public OpenAPI document unavailable through production TLS');
  return {
    httpRedirect: true,
    spaHistoryFallback: true,
    apiSeparated: true,
    documentationSeparated: true,
    hashedAssetsCached: true,
    missingAsset404: true,
    checks,
  };
}
