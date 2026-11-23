# 08. DevOps, konteneryzacja i chmura

## 8.1. Docker Compose — środowisko lokalne

```yaml
# docker-compose.yml (szkielet)
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: nutriplan
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_MULTIPLE_DATABASES: nutriplan_users,nutriplan_menu,nutriplan_orders,nutriplan_recommendations,nutriplan_payments,nutriplan_notifications,nutriplan_delivery
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./docker/postgres/init-multiple-dbs.sh:/docker-entrypoint-initdb.d/init.sh:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U nutriplan"]
      interval: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    command: ["redis-server", "--appendonly", "yes", "--appendfsync", "always", "--requirepass", "${REDIS_PASSWORD}"]
    environment:
      REDIS_PASSWORD: ${REDIS_PASSWORD}
    volumes:
      - redisdata:/data
    healthcheck:
      test: ["CMD-SHELL", "REDISCLI_AUTH=$$REDIS_PASSWORD redis-cli ping"]

  users-service:
    build: { context: ., dockerfile: services/users-service/Dockerfile }
    environment:
      DATABASE_URL: postgresql://nutriplan:${POSTGRES_PASSWORD}@postgres:5432/nutriplan_users
      REDIS_URL: redis://:${REDIS_PASSWORD}@redis:6379
      JWT_SECRET: ${JWT_SECRET}
    depends_on:
      postgres: { condition: service_healthy }
      redis:    { condition: service_healthy }
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:3001/health"]

  # ... pozostałe serwisy analogicznie

  api-gateway:
    build: { context: ., dockerfile: services/api-gateway/Dockerfile }
    ports: ["8080:8080"]
    depends_on:
      users-service: { condition: service_healthy }

  mailhog:                       # podgląd e-maili w dev, zamiast realnego SendGrid
    image: axllent/mailpit:v1.33.1
    ports: ["8025:8025"]

volumes:
  pgdata:
  redisdata:
```

### Kluczowe zasady

1. **`depends_on` z `condition: service_healthy`**, nie zwykłe `depends_on` —
   inaczej serwis wystartuje przed gotowością bazy i padnie w pętli restartów.
2. **Tylko gateway wystawia port na hosta.** Serwisy komunikują się w sieci Dockera
   po nazwach kontenerów. To też odwzorowanie produkcyjnej topologii.
3. **`docker-compose.override.yml`** dla dev: bind mounty, `tsx watch`, opcjonalnie porty serwisów,
   Adminer. Override jest wczytywany automatycznie i nie trafia do produkcji.
4. **Migracje:** osobny jednorazowy proces/obraz z Prisma CLI, uruchamiany przed aplikacją.
   Runner startuje po sukcesie migracji i wykonuje `node dist/index.js`, nie surowy TS.
   Prisma CLI nie może znikać przez `--omit=dev` zanim wykonają się migracje.

### Dockerfile (build wieloetapowy, użytkownik nie-root)

```dockerfile
FROM node:24-alpine AS build
WORKDIR /app
COPY . .
RUN npm ci
RUN npx prisma generate --schema services/users-service/prisma/schema.prisma
RUN npm run build

FROM build AS migrations
CMD ["npx", "prisma", "migrate", "deploy", "--schema", "services/users-service/prisma/schema.prisma"]

FROM build AS production-deps
RUN npm prune --omit=dev

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-deps --chown=node:node /app /app
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3001/health || exit 1
CMD ["node", "services/users-service/dist/index.js"]
```

To szkic: rootowy `build` kompiluje kontrakty, common i serwisy we właściwej kolejności.
`.dockerignore` wyklucza `.env`, `node_modules`, raporty i pliki robocze.
Compose uruchamia etap `migrations` jako zadanie jednorazowe, a runner zależy od jego sukcesu.

## 8.2. Makefile — skróty operacyjne

```makefile
up:        ## Uruchom całe środowisko
	docker compose up -d --build
down:      ## Zatrzymaj i usuń
	docker compose down
reset:     ## Wyczyść dane i postaw od zera
	docker compose down -v && docker compose up -d --build
logs:      ## Logi wszystkich serwisów
	docker compose logs -f --tail=100
seed:      ## Załaduj dane testowe
	npm run seed:menu
test:      ## Testy jednostkowe i integracyjne
	docker compose -f docker-compose.test.yml run --rm test
bench:     ## Badanie porównawcze algorytmów
	npm run benchmark -- --runs 30
load:      ## Testy obciążeniowe
	k6 run load-tests/load.ts
zap:       ## Skan bezpieczeństwa
	./security/run-zap.sh
```

Polecenia npm administrujące danymi i uruchamiające badania wykonujemy na hoście
z katalogu repozytorium. Obrazy uruchomieniowe serwisów zawierają Node/tsx, bez
globalnego npm/npx; npm pozostaje w etapie budowania zależności. Powyższy fragment
jest szkicem; bieżące skróty i ich status opisuje rootowy `Makefile`.

## 8.3. CI/CD (GitHub Actions)

| Workflow | Wyzwalacz | Kroki |
|---|---|---|
| `ci.yml` | push, PR | lint → testy jednostkowe → testy integracyjne (usługi PG+Redis) → coverage → `npm audit` |
| `docker.yml` | push do `main` | build obrazów wszystkich serwisów → skan Trivy → push do GHCR |
| `security.yml` | harmonogram tygodniowy | `gitleaks` + ZAP baseline na środowisku staging |
| `deploy.yml` | tag `v*` | deploy do Railway/AWS |

Wymuś w ustawieniach repo: **brak merge do `main` bez zielonego CI**.

## 8.4. Obserwowalność

**Minimum (obowiązkowe):**
- Logi strukturalne JSON (pino) z `correlationId` przekazywanym przez gateway do wszystkich serwisów
- `GET /health` (liveness) i `GET /health/ready` (DB + wymagane połączenia; awaria cache i brokera rozróżniona według dokumentu 02)
- Redakcja wrażliwych pól w logach

**Rozszerzenie (jeśli starczy czasu):**
- `prom-client` w każdym serwisie → `/metrics`
- Prometheus + Grafana w compose, dashboard: RPS, latencja p50/p95/p99, błędy, czas solvera
- Wykres „czas generowania planu w czasie” to bardzo dobry materiał do pracy

## 8.5. Lokalnie vs. chmura — porównanie (rozdział pracy)

Obowiązkowe jest uruchomienie lokalne oraz analiza wariantu chmurowego. I-131 jest
opcjonalne: bez niego raport opisuje wycenę modelową, a nie rzeczywisty pomiar chmury.

| Kryterium | Docker Compose lokalnie | Railway | AWS ECS/Fargate + RDS |
|---|---|---|---|
| Koszt | sprzęt, energia i czas utrzymania | według aktualnego planu i zasobów | kalkulator dla wybranej konfiguracji/regionu |
| CPU/RAM i repliki | jawne limity na własnej maszynie | zasoby i repliki według planu | osobno dla zadań ECS, RDS i cache |
| Skalowanie | ograniczone zasobami maszyny | zależne od konfiguracji platformy | polityki autoskalowania do zaprojektowania |
| Dostępność | jedna maszyna, brak HA | zależna od usług i planu | projekt HA i kopii zapasowych, bez przypisywania całej aplikacji SLA pojedynczej usługi |
| TLS | lokalny certyfikat/reverse proxy | konfiguracja domeny i TLS | ACM/ALB i konfiguracja domeny |
| Sekrety | ignorowany .env | ustawienia platformy | Secrets Manager/Parameter Store |
| Backup | własne kopie i próby odtworzenia | opcje wybranego planu i bazy | polityka backupu RDS i test odtwarzania |
| Monitoring | logi, docker stats, opcjonalnie Grafana | narzędzia platformy | CloudWatch i własne metryki |
| Sieć | prywatna sieć Compose | prywatna komunikacja usług | VPC, podsieci i security groups |
| Przenoszenie | standardowe obrazy i bazy | opis zależności od platformy | opis zależności od IAM/ECS/RDS |

Dla każdego wariantu wyceny podaj datę, region, walutę, CPU/RAM, repliki, godziny
pracy, bazę i jej pojemność, transfer oraz żądania/sekundę (RPS). Liczba zarejestrowanych
użytkowników nie wyznacza sama kosztu. Porównuj te same wymagania dostępności;
konfiguracja lokalna i AWS Multi-AZ nie są równoważne pod tym względem.

Źródła do wyceny: [AWS Pricing Calculator](https://calculator.aws/)
i [cennik Railway](https://railway.com/pricing). Zapisz wynik kalkulatora i założenia
jako załącznik, zamiast wpisywać nieaktualną stałą cenę do planu.

Siedem mikroserwisów oznacza siedem odpowiedzialności/procesów, nie automatycznie
siedem osobno opłacanych maszyn. Liczbę kontenerów, replik i jednostek rozliczeniowych
pokaż w wybranej konfiguracji. Ewentualna konsolidacja może być wnioskiem z analizy;
wersja projektu do obrony zachowuje siedem serwisów z opisu pracy.

## 8.6. Zmienne środowiskowe (`.env.example`)

```bash
# --- Wspólne ---
NODE_ENV=development
LOG_LEVEL=debug
ALLOWED_ORIGINS=http://localhost:5173

# --- Bazy ---
POSTGRES_PASSWORD=
REDIS_PASSWORD=

# --- Auth ---
JWT_SECRET=                      # min. 32 znaki losowe: openssl rand -base64 48
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
JWT_ISSUER=nutriplan-users
JWT_AUDIENCE=nutriplan-api
BCRYPT_ROUNDS=12

# --- Komunikacja wewnętrzna ---
SERVICE_TOKEN=                   # nagłówek X-Service-Token dla tras /internal/*

# --- Stripe (WYŁĄCZNIE klucze testowe) ---
STRIPE_SECRET_KEY=              # pełny klucz testowy sk_test_...
STRIPE_WEBHOOK_SECRET=          # pełny sekret listenera/endpointu whsec_...
STRIPE_SUCCESS_URL=http://localhost:5173/orders/success
STRIPE_CANCEL_URL=http://localhost:5173/orders/cancel
CHECKOUT_TTL_MINUTES=60

# --- SendGrid ---
SENDGRID_API_KEY=
EMAIL_FROM=noreply@nutriplan.local
EMAIL_TRANSPORT=mailhog          # mailhog | sendgrid

# --- Groq (AI) ---
GROQ_API_KEY=
GROQ_MODEL=openai/gpt-oss-120b
GROQ_TIMEOUT_MS=15000

# --- OpenRouteService ---
ORS_API_KEY=
ORS_BASE_URL=https://api.heigit.org/openrouteservice
ORS_GEOCODING_BASE_URL=https://api.heigit.org/pelias/v1
DEPOT_LAT=52.2297
DEPOT_LNG=21.0122

# --- Optymalizacja ---
OPTIMIZER_STRATEGY=milp          # milp | genetic | greedy
GENERATION_DEADLINE_MS=8000
OPTIMIZER_TIME_LIMIT_MS=4000     # metoda główna aplikacji; badanie ustawia 10000
BENCHMARK_TIME_LIMIT_MS=10000    # równy limit wszystkich metod, bez fallbacku
OPTIMIZER_TOP_N=40              # 0 wyłącza przycięcie w badaniu
DEFAULT_WEEKLY_BUDGET_GR=70000
OBJECTIVE_W_CALORIES=0.5         # start pilota, po kalibracji zamrożone wartości
OBJECTIVE_W_COST=0.2
OBJECTIVE_W_MACROS=0.3
OUTBOX_RETENTION_DAYS=30
PROCESSED_EVENT_RETENTION_DAYS=31
GA_POPULATION=150
GA_GENERATIONS=500
GA_CROSSOVER_RATE=0.85
GA_MUTATION_RATE=0.03

# --- Tryby testowe (dla k6 i CI) ---
STRIPE_MOCK=false
GROQ_MOCK=false
ORS_MOCK=false
```

**Zasada:** `.env.example` zawiera wszystkie klucze; sekrety mają puste wartości,
a bezpieczne ustawienia mogą pokazywać wartości domyślne. `sk_test_`/`whsec_` powyżej
to opisy prefiksów, nie poprawne klucze. `.env` jest ignorowany i nie trafia do gita.

Bieżące źródła integracji (sprawdzone 2026-10-31):

- [Groq: lista modeli](https://console.groq.com/docs/models) i [wycofania](https://console.groq.com/docs/deprecations): Llama 3.3 nie jest modelem dla zwykłego konta Free/Developer; używamy konfigurowalnego modelu przez klucz Groq.
- [Migracja ORS do HeiGIT](https://ask.openrouteservice.org/t/deprecating-api-openrouteservice-org-in-favour-of-api-heigit-org/7912): macierz/trasy i geokodowanie mają różne bazowe adresy. Konto i klucz: [HeiGIT Account](https://account.heigit.org/).
- [Parametry sesji Stripe](https://docs.stripe.com/api/checkout/sessions/create): expires_at jest zapisany przy utworzeniu; lokalny termin nie zastępuje stanu sesji.
- [Idempotencja Stripe](https://docs.stripe.com/api/idempotent_requests): powtórzenia używają identycznych parametrów, a zapis klucza nie jest bezterminowy; odzyskanie po awarii ma jawne okno i ścieżkę ręcznej weryfikacji.
