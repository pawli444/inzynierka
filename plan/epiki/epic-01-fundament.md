# EPIC-01 — Fundament i infrastruktura

**Faza:** 0 (tydzień 1–2) · **Kamień milowy:** M0 · **Estymata:** ~46 h

**Cel epiku:** działający szkielet monorepo z konteneryzacją, wspólną biblioteką,
gatewayem i CI — fundament, na którym każdy kolejny serwis powstaje w kilka godzin, nie dni.

---

### I-001 — Inicjalizacja monorepo (npm workspaces)

**Etykiety:** `infra` `P0` · **Estymata:** 4 h · **Zależności:** —

**Cel:** repozytorium z workspace'ami, lintem i konwencją commitów, gotowe na dodawanie serwisów.

**Zadania:**
- [ ] `npm init` + konfiguracja `workspaces`: `services/*`, `libs/*`, `frontend`
- [ ] ESLint + Prettier + `eslint-config-prettier`, wspólna konfiguracja w katalogu głównym
- [ ] `.gitignore` (`.env`, `node_modules`, `coverage`, `dist`, `*.log`)
- [ ] `.editorconfig`, `.nvmrc` (Node 20)
- [ ] Struktura katalogów: `services/`, `libs/`, `frontend/`, `docs/adr/`, `scripts/`, `benchmarks/`, `load-tests/`, `security/`
- [ ] Commitlint + husky (konwencja `feat(scope): ...`)
- [ ] README z opisem projektu i instrukcją uruchomienia

**Kryteria akceptacji:**
- [ ] `npm run lint` przechodzi na pustym repo
- [ ] Commit niezgodny z konwencją jest odrzucany przez hook
- [ ] Repo na GitHubie, pierwszy commit wypchnięty

---

### I-002 — Docker Compose: PostgreSQL, Redis, narzędzia developerskie

**Etykiety:** `infra` `P0` · **Estymata:** 6 h · **Zależności:** I-001

**Cel:** jednym poleceniem podnosi się kompletna infrastruktura danych.

**Zadania:**
- [ ] `docker-compose.yml`: `postgres:16-alpine`, `redis:7-alpine`, `adminer`, `mailhog`
- [ ] Skrypt `scripts/init-multiple-dbs.sh` tworzący 7 baz (jedna na serwis)
- [ ] Healthchecki (`pg_isready`, `redis-cli ping`) z `interval` i `retries`
- [ ] Wolumeny nazwane dla trwałości danych
- [ ] Redis z `requirepass` i `appendonly yes`
- [ ] `.env.example` z pełną listą zmiennych (bez wartości)
- [ ] `docker-compose.test.yml` — izolowane bazy na porcie innym niż dev

**Kryteria akceptacji:**
- [ ] `docker compose up -d` → wszystkie kontenery `healthy` w < 60 s
- [ ] `docker compose exec postgres psql -U nutriplan -l` pokazuje 7 baz
- [ ] Adminer na `:8081` łączy się z bazą, MailHog na `:8025` odpowiada
- [ ] `docker compose down -v && docker compose up -d` odtwarza środowisko od zera

---

### I-003 — Szablon mikroserwisu + generator

**Etykiety:** `infra` `P0` · **Estymata:** 6 h · **Zależności:** I-001

**Cel:** nowy mikroserwis powstaje jednym poleceniem, ze spójną strukturą.

**Zadania:**
- [ ] Katalog `templates/service/` ze strukturą: `src/{routes,controllers,services,repositories,middleware,config,events}`, `prisma/`, `__tests__/`
- [ ] Dockerfile wieloetapowy (`node:20-alpine`, `USER node`, `HEALTHCHECK`)
- [ ] `src/config/env.js` — walidacja zmiennych środowiskowych z fail-fast przy starcie
- [ ] `src/app.js` z helmet, cors, json limit, `GET /health` i `GET /health/ready`
- [ ] Skrypt `scripts/create-service.js <nazwa> <port>` kopiujący i parametryzujący szablon
- [ ] `jest.config.js` w szablonie

**Kryteria akceptacji:**
- [ ] `node scripts/create-service.js demo 3099` tworzy działający serwis
- [ ] Wygenerowany serwis startuje w Dockerze i zwraca 200 na `/health`
- [ ] Brak zmiennej wymaganej → serwis nie startuje i loguje czytelny błąd

---

### I-004 — Konwencja API i obsługa błędów

**Etykiety:** `infra` `backend` `P0` · **Estymata:** 4 h · **Zależności:** I-001

**Cel:** wszystkie serwisy zwracają błędy i paginację w identycznym formacie.

**Zadania:**
- [ ] Klasa bazowa `AppError` + podklasy: `ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `RateLimitError`
- [ ] Globalny error handler mapujący wyjątki na kody HTTP i format `{ error: { code, message, details, correlationId } }`
- [ ] Ukrywanie szczegółów przy `NODE_ENV=production` (brak stack trace w odpowiedzi)
- [ ] Mapowanie błędów Prisma (`P2002` → 409, `P2025` → 404)
- [ ] Helper paginacji: `{ data, meta: { page, limit, total, totalPages } }`
- [ ] Dokument `docs/api-conventions.md`

**Kryteria akceptacji:**
- [ ] Nieobsłużony wyjątek zwraca 500 bez stack trace w trybie produkcyjnym
- [ ] Naruszenie unikalności w bazie zwraca 409 z kodem `CONFLICT`
- [ ] Test jednostkowy dla każdego typu błędu

---

### I-005 — Biblioteka współdzielona `libs/common`

**Etykiety:** `infra` `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-004

**Cel:** zero duplikacji kodu infrastrukturalnego między siedmioma serwisami.

**Zadania:**
- [ ] Logger `pino` z JSON, poziomami i **redakcją pól** (`password`, `token`, `authorization`, `cookie`)
- [ ] Middleware `requestId` — generuje/propaguje `X-Correlation-Id`
- [ ] Middleware `authenticate` (weryfikacja JWT) i `requireRole(...roles)`
- [ ] Middleware `requireOwnership(getOwnerId)` — ochrona przed IDOR
- [ ] Klient Redis (singleton, reconnect, obsługa błędów)
- [ ] `EventBus`: `publish(type, payload)` i `subscribe(type, handler)` z kopertą zdarzenia
- [ ] Fabryka rate limitera opartego na Redis
- [ ] Klient HTTP do wywołań `/internal/*` z nagłówkiem `X-Service-Token` i timeoutem
- [ ] `libs/contracts` — typy DTO i schematy zdarzeń

**Kryteria akceptacji:**
- [ ] Testy jednostkowe dla `EventBus`, `authenticate`, redakcji logów
- [ ] Log z polem `password` nie zawiera jego wartości (test)
- [ ] `correlationId` przechodzi przez gateway do serwisu i pojawia się w logach obu

---

### I-006 — api-gateway

**Etykiety:** `infra` `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-005

**Cel:** jeden punkt wejścia dla frontendu, z bezpieczeństwem brzegowym.

**Zadania:**
- [ ] `http-proxy-middleware`: routing `/api/v1/{users,menu,orders,recommendations,payments,delivery}/*`
- [ ] Weryfikacja JWT na brzegu, przekazanie `X-User-Id` i `X-User-Role`
- [ ] Whitelist tras publicznych (rejestracja, logowanie, menu, health)
- [ ] Globalny rate limit (Redis) + CORS z listą dozwolonych originów
- [ ] Helmet z CSP, `x-powered-by` wyłączone
- [ ] **Blokada tras `/internal/*`** — gateway nigdy ich nie proxuje
- [ ] Agregujący `GET /health` odpytujący wszystkie serwisy
- [ ] Obsługa niedostępności serwisu → 503 z czytelnym komunikatem (bez ujawniania topologii)

**Kryteria akceptacji:**
- [ ] Żądanie bez tokenu na chronioną trasę → 401 **z gatewaya**, bez dotarcia do serwisu
- [ ] `curl localhost:8080/api/v1/users/internal/...` → 404
- [ ] Przekroczenie limitu → 429 z nagłówkiem `Retry-After`
- [ ] Wyłączenie jednego serwisu nie wywraca gatewaya

---

### I-007 — CI (GitHub Actions)

**Etykiety:** `infra` `testing` `P1` · **Estymata:** 5 h · **Zależności:** I-003

**Cel:** każdy push weryfikowany automatycznie.

**Zadania:**
- [ ] Workflow `ci.yml`: lint → testy jednostkowe → testy integracyjne (services: postgres, redis) → coverage
- [ ] `npm audit --audit-level=high` jako osobny krok
- [ ] Cache `node_modules` po `package-lock.json`
- [ ] Upload raportu pokrycia jako artefakt
- [ ] Branch protection na `main`: wymagane zielone CI

**Kryteria akceptacji:**
- [ ] PR z błędem lintu jest blokowany
- [ ] Testy integracyjne działają w CI (baza z usług GitHub Actions)
- [ ] Czas przebiegu CI < 8 min

---

### I-008 — Makefile i skrypty operacyjne

**Etykiety:** `infra` `P2` · **Estymata:** 3 h · **Zależności:** I-002

**Cel:** codzienne operacje jednym krótkim poleceniem.

**Zadania:**
- [ ] `make up`, `down`, `reset`, `logs`, `seed`, `test`, `bench`, `load`, `zap`
- [ ] `make help` z opisami celów
- [ ] Skrypt `scripts/wait-for-healthy.sh` używany w CI i przy starcie
- [ ] Skrypt `scripts/generate-secrets.sh` (openssl) wypełniający lokalny `.env`

**Kryteria akceptacji:**
- [ ] `make reset && make seed` odtwarza pełne środowisko z danymi w < 5 min
- [ ] `make help` wypisuje wszystkie dostępne cele
