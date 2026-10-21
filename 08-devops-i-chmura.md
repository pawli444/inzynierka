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
      POSTGRES_MULTIPLE_DATABASES: users,menu,orders,recommendations,payments,notifications,delivery
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./scripts/init-multiple-dbs.sh:/docker-entrypoint-initdb.d/init.sh
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U nutriplan"]
      interval: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes --requirepass ${REDIS_PASSWORD}
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]

  users-service:
    build: { context: ., dockerfile: services/users-service/Dockerfile }
    environment:
      DATABASE_URL: postgresql://nutriplan:${POSTGRES_PASSWORD}@postgres:5432/users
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
    image: mailhog/mailhog
    ports: ["8025:8025"]

volumes:
  pgdata:
```

### Kluczowe zasady

1. **`depends_on` z `condition: service_healthy`**, nie zwykłe `depends_on` —
   inaczej serwis wystartuje przed gotowością bazy i padnie w pętli restartów.
2. **Tylko gateway wystawia port na hosta.** Serwisy komunikują się w sieci Dockera
   po nazwach kontenerów. To też odwzorowanie produkcyjnej topologii.
3. **`docker-compose.override.yml`** dla dev: bind mounty, `nodemon`, wystawione porty serwisów,
   Adminer. Override jest wczytywany automatycznie i nie trafia do produkcji.
4. **Migracje przy starcie:** `npx prisma migrate deploy && node src/index.js`
   w entrypoincie — świeży klon repo działa bez ręcznych kroków.

### Dockerfile (build wieloetapowy, użytkownik nie-root)

```dockerfile
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
COPY services/users-service/package*.json ./services/users-service/
COPY libs/ ./libs/
RUN npm ci --omit=dev

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY services/users-service ./services/users-service
COPY libs ./libs
RUN npx prisma generate --schema services/users-service/prisma/schema.prisma
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3001/health || exit 1
CMD ["sh", "-c", "npx prisma migrate deploy --schema services/users-service/prisma/schema.prisma && node services/users-service/src/index.js"]
```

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
	docker compose exec menu-service npx prisma db seed
test:      ## Testy jednostkowe i integracyjne
	docker compose -f docker-compose.test.yml run --rm test
bench:     ## Badanie porównawcze algorytmów
	docker compose exec recommendations-service npm run benchmark -- --runs 30
load:      ## Testy obciążeniowe
	k6 run load-tests/load.js
zap:       ## Skan bezpieczeństwa
	./security/run-zap.sh
```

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
- `GET /health` (liveness) i `GET /health/ready` (sprawdza DB + Redis)
- Redakcja wrażliwych pól w logach

**Rozszerzenie (jeśli starczy czasu):**
- `prom-client` w każdym serwisie → `/metrics`
- Prometheus + Grafana w compose, dashboard: RPS, latencja p50/p95/p99, błędy, czas solvera
- Wykres „czas generowania planu w czasie” to bardzo dobry materiał do pracy

## 8.5. Lokalnie vs. chmura — porównanie (rozdział pracy)

### Kryteria

| Kryterium | Docker Compose lokalnie | Railway.app | AWS (ECS Fargate + RDS) |
|---|---|---|---|
| **Koszt startowy** | 0 zł (sprzęt własny) | ~5 USD/mies. hobby | ~60–120 USD/mies. przy 7 serwisach |
| **Koszt bazy** | 0 | wliczone/plan | RDS db.t4g.micro ~15 USD/mies. |
| **Czas wdrożenia** | minuty | ~godzina | 1–3 dni (VPC, IAM, ECS, ALB) |
| **Skalowanie horyzontalne** | brak (jedna maszyna) | automatyczne, ograniczone | pełne, auto scaling per serwis |
| **Wysoka dostępność** | brak | podstawowa | multi-AZ, SLA 99,99 % |
| **TLS/certyfikaty** | ręcznie (mkcert/nginx) | automatycznie | ACM, automatycznie |
| **Zarządzanie sekretami** | plik `.env` | zmienne środowiskowe platformy | Secrets Manager / Parameter Store |
| **Kopie zapasowe** | ręczne `pg_dump` | automatyczne snapshoty | automatyczne, point-in-time recovery |
| **Monitoring** | własny (Grafana) | wbudowane metryki i logi | CloudWatch, X-Ray |
| **Bezpieczeństwo sieci** | sieć Dockera | izolacja platformy | VPC, security groups, prywatne podsieci |
| **Vendor lock-in** | brak | niski (obrazy Docker) | wysoki (ECS, IAM, RDS) |
| **Próg wiedzy** | niski | niski | wysoki |
| **Przydatność do pracy inż.** | ✅ idealne do rozwoju i demo | ✅ demo online małym kosztem | ⚠️ dużo pracy, mało wartości dydaktycznej |

### Rekomendacja

1. **Rozwój i demonstracja na obronie:** Docker Compose lokalnie — pełna kontrola,
   zero kosztów, brak ryzyka „padł internet i nie ma demo”.
2. **Środowisko publiczne:** Railway.app — najlepszy stosunek nakładu do efektu.
   Wdrażasz z repo, dostajesz HTTPS i domenę, mieści się w budżecie studenckim.
3. **AWS:** opisz w pracy jako projekt architektury docelowej (diagram: ALB → ECS Fargate →
   RDS Multi-AZ → ElastiCache, Secrets Manager, CloudWatch) z wyliczeniem kosztów
   z AWS Pricing Calculator. **Nie musisz tego uruchamiać** — analiza porównawcza
   z konkretnymi liczbami jest wartościowsza niż niedokończone wdrożenie.

> Uwaga praktyczna: 7 osobnych serwisów w chmurze to 7 płatnych instancji.
> Przy wdrożeniu produkcyjnym rozważ konsolidację (np. notifications + delivery w jednym
> procesie) i **opisz ten kompromis w pracy** — to dojrzała obserwacja architektoniczna:
> mikroserwisy mają koszt, który trzeba uzasadnić skalą.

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
BCRYPT_ROUNDS=12

# --- Komunikacja wewnętrzna ---
SERVICE_TOKEN=                   # nagłówek X-Service-Token dla tras /internal/*

# --- Stripe (WYŁĄCZNIE klucze testowe) ---
STRIPE_SECRET_KEY=sk_test_
STRIPE_WEBHOOK_SECRET=whsec_
STRIPE_SUCCESS_URL=http://localhost:5173/orders/success
STRIPE_CANCEL_URL=http://localhost:5173/orders/cancel

# --- SendGrid ---
SENDGRID_API_KEY=
EMAIL_FROM=noreply@nutriplan.local
EMAIL_TRANSPORT=mailhog          # mailhog | sendgrid

# --- Groq (AI) ---
GROQ_API_KEY=
GROQ_MODEL=llama-3.3-70b-versatile
GROQ_TIMEOUT_MS=15000

# --- OpenRouteService ---
ORS_API_KEY=
ORS_BASE_URL=https://api.openrouteservice.org
DEPOT_LAT=52.2297
DEPOT_LNG=21.0122

# --- Optymalizacja ---
OPTIMIZER_STRATEGY=milp          # milp | genetic | greedy
OPTIMIZER_TIME_LIMIT_MS=10000
GA_POPULATION=150
GA_GENERATIONS=500
GA_CROSSOVER_RATE=0.85
GA_MUTATION_RATE=0.03

# --- Tryby testowe (dla k6 i CI) ---
STRIPE_MOCK=false
GROQ_MOCK=false
ORS_MOCK=false
```

**Zasada:** `.env.example` zawiera **wszystkie** klucze z pustymi wartościami i jest w repo.
`.env` z wartościami jest w `.gitignore` i nigdy nie trafia do gita.
