# NutriPlan

NutriPlan is a planned catering platform that creates weekly meal plans for a user's nutrition
goals and restrictions. Its research component compares MILP and genetic-algorithm optimizers.

## Current development foundation

The repository is an npm-workspaces monorepo using TypeScript. EPIC-01 provides PostgreSQL, Redis,
local email preview, shared backend utilities, a minimal API gateway, and a users-service health
endpoint. Product features are added in later epics.

## Requirements

- Node.js 20 (`nvm use` when using nvm)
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

`make test` starts the isolated test databases, runs the unit and integration suites, then stops
the test stack. To start only its databases manually:

```sh
docker compose -f docker-compose.test.yml up -d --wait
```

## Workspaces

- `services/users-service` — first service scaffold
- `services/api-gateway` — public API entry point
- `services/payments-service` — durable Stripe Checkout sessions (I-065)
- `libs/common` — shared backend infrastructure
- `libs/contracts` — shared event and DTO schemas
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
