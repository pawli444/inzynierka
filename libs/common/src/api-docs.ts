import express, { type Express } from 'express';
import { readFileSync } from 'node:fs';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

export type ApiDocsService =
  | 'api-gateway'
  | 'users-service'
  | 'menu-service'
  | 'recommendations-service'
  | 'orders-service'
  | 'payments-service'
  | 'notifications-service'
  | 'delivery-service';

/** Public contracts only; no environment variables, internal routes or live tokens. */
export function attachApiDocs(app: Express, service: ApiDocsService): void {
  const file = service === 'api-gateway' ? 'openapi.json' : `services/${service}.json`;
  const specification = JSON.parse(
    readFileSync(new URL(`../../../docs/openapi/${file}`, import.meta.url), 'utf8'),
  );
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/openapi.json', (_req, res) => res.json(specification));
  // Relax the JSON-only CSP for the documentation document/assets, not API routes.
  router.use(
    helmet.contentSecurityPolicy({
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        frameAncestors: ["'none'"],
      },
    }),
  );
  const options = {
    customSiteTitle: `NutriPlan — ${service}`,
    swaggerOptions: {
      url: './openapi.json',
      validatorUrl: null,
      queryConfigEnabled: false,
      persistAuthorization: false,
      withCredentials: true,
      displayRequestDuration: true,
    },
  };
  // Each app gets its own initializer; shared swaggerUi.serve uses mutable global state.
  router.use(swaggerUi.serveFiles(undefined, options));
  router.get('/', swaggerUi.setup(undefined, options));
  app.get('/docs', (req, res, next) => {
    if (req.path.endsWith('/')) return next();
    res.redirect(308, '/docs/');
  });
  app.use('/docs', router);
}
