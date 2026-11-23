# NutriPlan

NutriPlan is a planned catering platform that creates weekly meal plans for a user's nutrition
goals and restrictions. Its research component compares MILP and genetic-algorithm optimizers.

## Current development foundation

The repository is an npm-workspaces monorepo using TypeScript. EPIC-01 provides PostgreSQL, Redis,
local email preview, shared backend utilities, a minimal API gateway, and a users-service health
endpoint. Product features are added in later epics.

## Requirements

- Node.js 24 (`nvm use` when using nvm)
- npm 10 or newer
- Docker Engine with the Docker Compose plugin
- OpenSSL (used only to generate local development secrets)

## Start locally

```sh
npm install
test -f .env || cp .env.example .env
./scripts/generate-secrets.sh
docker compose up --build -d
docker compose ps
```

The gateway is available at <http://localhost:8080/health>. Adminer is at
<http://localhost:8081> and Mailpit is at <http://localhost:8025>.

Payments now require a Stripe **test** secret (`STRIPE_SECRET_KEY=sk_test_…`)
in `.env`. Before starting payments against a new database, generate its Prisma
client and run `npm run db:migrate:payments`. See
[`docs/payments-service.md`](docs/payments-service.md) for the Checkout API,
retry behavior and the remaining webhook/Saga work. SendGrid is not required.

Swagger UI is available at `/docs/` on the gateway and each service. The gateway
aggregates all 64 public API operations. See the [API documentation guide](docs/api-documentation.md)
for JWT authorization, examples and the Postman collection.

Useful commands:

```sh
make help
make logs
make down
npm run lint
npm run typecheck
npm test
make test
```

`npm test` builds the test runner and runs all backend unit/integration suites on a fresh,
private Docker network without Internet access or published ports. It needs no API keys,
creates its own databases and removes its containers/data afterwards. The first build
installs dependencies with network access; test execution itself is offline.
`make test` additionally runs the frontend tests and build. For fast host-only unit tests,
use `npm run test:unit`. [Test infrastructure and reproducibility](testing/README.md).
To start only the traditional test databases manually:

```sh
docker compose -f docker-compose.test.yml up -d --wait
```

## Workspaces

- `services/users-service` — first service scaffold
- `services/api-gateway` — public API entry point
- `services/payments-service` — durable Stripe Checkout sessions (I-065)
- `libs/common` — shared backend infrastructure
- `libs/contracts` — shared event and DTO schemas
- `libs/testing` — test fixtures, authentication helpers, safe database reset and provider mocks
- `templates/service` — source used by `npm run create-service -- <name> <port>`

Create another backend workspace with:

```sh
npm run create-service -- demo 3099
npm install
```

See [`plan/README.md`](plan/README.md) for the product plan and [`plan/epiki/README.md`](plan/epiki/README.md)
for the backlog.

Lokalna skrzynka to Mailpit (nazwy usług i zmiennych `mailhog`/`MAILHOG_*` pozostają
dla zgodności istniejącego `.env`). Obrazy PostgreSQL i Adminera budują się z
`docker/`, z poprawkami zależności. [Audyt i polecenia bezpieczeństwa](security/dependency-audit.md).
