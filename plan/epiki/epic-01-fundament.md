# EPIC-01 - Fundament i infrastruktura

**Faza:** 0 (tydzień 1–3) · **Kamień milowy:** M0 · **Estymata:** ~54 h

> Korekta planu nie jest audytem implementacji. Dotychczasowe oznaczenia `[x]` pozostają
> historycznym zapisem; nowe wymagania mają osobne pozycje `[ ]` do sprawdzenia.

**Cel epiku:** działający szkielet monorepo z konteneryzacją, wspólną biblioteką,
gatewayem i lokalnymi narzędziami testowymi - fundament, na którym każdy kolejny serwis powstaje w kilka godzin, nie dni.

---

### I-001 - Inicjalizacja monorepo (npm workspaces)

**Etykiety:** `infra` `P0` · **Estymata:** 6 h · **Zależności:** -

**Cel:** repozytorium z workspace'ami, lintem i konwencją commitów, gotowe na dodawanie serwisów.

**Zadania:**
- [x] `npm init` + konfiguracja `workspaces`: `services/*`, `libs/*`, `frontend`
- [x] ESLint + Prettier + `eslint-config-prettier`, wspólna konfiguracja w katalogu głównym
- [x] `.gitignore` (`.env`, `node_modules`, `coverage`, `dist`, `*.log`)
- [x] `.editorconfig`, `.nvmrc` (bazowa konfiguracja wersji Node)
- [x] Ujednolicenie `.nvmrc`, CI i obrazów Docker do Node.js 24 LTS zgodnie z aktualnym planem
- [x] Struktura katalogów: `services/`, `libs/`, `frontend/`, `docs/adr/`, `scripts/`, `benchmarks/`, `load-tests/`, `security/`
- [x] Commitlint + husky (konwencja `feat(scope): ...`)
- [x] README z opisem projektu i instrukcją uruchomienia

**Kryteria akceptacji:**
- [x] `npm run lint` przechodzi na pustym repo
- [x] Commit niezgodny z konwencją jest odrzucany przez hook
- [x] Repo na GitHubie, pierwszy commit wypchnięty

Odbiór 24.11.2026. W oddzielnym klonie `npm run prepare` zainstalował Husky.
Próba błędnego commita zakończyła się odrzuceniem bez zmiany `HEAD`, a poprawny
Conventional Commit przeszedł. Node 24 potwierdzono w `.nvmrc`, wyłączonym pliku
CI i 21 etapach bazowych 12 Dockerfile'i. Przypięty obraz uruchomił Node v24.22.3.

---

### I-002 - Docker Compose: PostgreSQL, Redis, narzędzia developerskie

**Etykiety:** `infra` `P0` · **Estymata:** 6 h · **Zależności:** I-001

**Cel:** jednym poleceniem podnosi się kompletna infrastruktura danych.

**Zadania:**
- [x] `docker-compose.yml`: `postgres:16-alpine`, `redis:7-alpine`, `adminer`, `mailhog`
- [x] Skrypt `scripts/init-multiple-dbs.sh` tworzący 7 baz (jedna na serwis)
- [x] Healthchecki (`pg_isready`, `redis-cli ping`) z `interval` i `retries`
- [x] Wolumeny nazwane dla trwałości danych
- [x] Redis z `requirepass` i `appendonly yes`
- [x] `.env.example` z pełną listą zmiennych (bez rzeczywistych sekretów)
- [x] `docker-compose.test.yml` - izolowane bazy na porcie innym niż dev

**Kryteria akceptacji:**
- [x] `docker compose up -d` → wszystkie kontenery `healthy` w < 60 s
- [x] `docker compose exec postgres psql -U nutriplan -l` pokazuje 7 baz
- [x] Adminer na `:8081` łączy się z bazą, MailHog na `:8025` odpowiada
- [x] `docker compose down -v && docker compose up -d` odtwarza środowisko od zera

Odbiór 24.11.2026 na osobnym projekcie Compose z aktualnie zbudowanym obrazem
PostgreSQL. Adminer na `8081` wyświetlił tabelę utworzoną w bazie `users`, a
Mailpit na `8025` zwrócił skrzynkę. Start trwał 17 s. Po `down -v` start trwał
16 s i odtworzył siedem baz. Tabela i klucz Redis z poprzedniego uruchomienia
zniknęły wraz z wolumenami próby.

---

### I-003 - Szablon mikroserwisu + generator

**Etykiety:** `infra` `P0` · **Estymata:** 6 h · **Zależności:** I-001

**Cel:** nowy mikroserwis powstaje jednym poleceniem, ze spójną strukturą.

**Zadania:**
- [x] Katalog `templates/service/` ze strukturą: `src/{routes,controllers,services,repositories,middleware,config,events}`, `prisma/`, `__tests__/`
- [x] Dockerfile wieloetapowy (`USER node`, `HEALTHCHECK`)
- [x] Docelowy obraz bazowy `node:24-alpine` oraz kompilacja TypeScript do `dist/`
- [x] `src/config/env.ts` - walidacja zmiennych środowiskowych z fail-fast przy starcie
- [x] `src/app.ts` z helmet, cors, json limit, `GET /health` i `GET /health/ready`
- [x] Skrypt `scripts/create-service.ts <nazwa> <port>` kopiujący i parametryzujący szablon
- [x] Konfiguracja Jest w szablonie

**Kryteria akceptacji:**
- [x] `npm run create-service -- demo 3099` tworzy działający serwis
- [x] Wygenerowany serwis startuje w Dockerze i zwraca 200 na `/health`
- [x] Brak zmiennej wymaganej → serwis nie startuje i loguje czytelny błąd

Odbiór 24.11.2026. W oddzielnym klonie wygenerowano `demo-service` i zbudowano
go na Node v24.22.3. Proces uruchomiony jako `node` korzystał z `dist/index.js`.
`/health` i `/health/ready` zwróciły HTTP 200 na porcie 3099 z izolowanym
PostgreSQL i Redis. Bez `DATABASE_URL` obraz zakończył start komunikatem o
brakującej zmiennej.

---

### I-004 - Konwencja API i obsługa błędów

**Etykiety:** `infra` `backend` `P0` · **Estymata:** 4 h · **Zależności:** I-001

**Cel:** wszystkie serwisy zwracają błędy i paginację w identycznym formacie.

**Zadania:**
- [x] Klasa bazowa `AppError` + podklasy: `ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `RateLimitError`
- [x] Globalny error handler mapujący wyjątki na kody HTTP i format `{ error: { code, message, details, correlationId } }`
- [x] Ukrywanie szczegółów przy `NODE_ENV=production` (brak stack trace w odpowiedzi)
- [x] Mapowanie błędów Prisma (`P2002` → 409, `P2025` → 404)
- [x] Helper paginacji: `{ data, meta: { page, limit, total, totalPages } }`
- [x] Dokument `docs/api-conventions.md`
- [x] Kontrakty DTO w TypeScript i OpenAPI aktualizowane wraz z każdym endpointem; routing zgodny z §2.8 planu architektury

**Kryteria akceptacji:**
- [x] Nieobsłużony wyjątek zwraca 500 bez stack trace w trybie produkcyjnym
- [x] Naruszenie unikalności w bazie zwraca 409 z kodem `CONFLICT`
- [x] Test jednostkowy dla każdego typu błędu

Odbiór 24.11.2026. Walidator OpenAPI potwierdził 64/64 publicznych operacji
i 2235 przykładów. Przeszło 14 testów gatewaya, 15 wspólnego kontraktu błędów
oraz 11 integracyjnych testów kont na odrębnym PostgreSQL i Redis. Powtórzona
rejestracja zwróciła `409 CONFLICT`, a odpowiedź produkcyjnego `500` zawierała
wyłącznie publiczny kod, komunikat i identyfikator korelacji.

---

### I-005 - Biblioteka współdzielona `libs/common`

**Etykiety:** `infra` `backend` `P0` · **Estymata:** 14 h · **Zależności:** I-002, I-004

**Cel:** zero duplikacji kodu infrastrukturalnego między siedmioma serwisami.

**Zadania:**
- [x] Logger `pino` z JSON, poziomami i **redakcją pól** (`password`, `token`, `authorization`, `cookie`)
- [x] Middleware `requestId` - generuje/propaguje `X-Correlation-Id`
- [x] Middleware `authenticate` (weryfikacja JWT) i `requireRole(...roles)`
- [x] Middleware `requireOwnership(getOwnerId)` - ochrona przed IDOR
- [x] Klient Redis (singleton, reconnect, obsługa błędów)
- [x] `EventBus`: `publish(type, payload)` i `subscribe(type, handler)` z kopertą zdarzenia
- [x] Docelowy adapter Redis Streams: `XADD`, osobne grupy per serwis, ACK po transakcji, odzyskiwanie pending, retry i DLQ (§2.5)
- [x] Wspólne narzędzia outbox/ProcessedEvent; producent i konsument przechowują własny stan w swoich bazach
- [x] Fabryka rate limitera opartego na Redis
- [x] Klient HTTP do wywołań `/internal/*` z nagłówkiem `X-Service-Token` i timeoutem
- [x] `libs/contracts` - typy DTO i schematy zdarzeń

**Kryteria akceptacji:**
- [x] Testy jednostkowe dla `EventBus`, `authenticate`, redakcji logów
- [x] Test integracyjny Streams: odbiorca wyłączony w chwili publikacji odbiera zdarzenie po powrocie; duplikat nie powiela efektu
- [x] Log z polem `password` nie zawiera jego wartości (test)
- [x] `correlationId` przechodzi przez gateway do serwisu i pojawia się w logach obu

Odbiór 24.11.2026. Przeszły 44 testy jednostkowe oraz 10 testów na izolowanych
PostgreSQL i Redis. Potwierdzono odbiór przez później uruchomionego konsumenta,
odzyskanie `pending` po utracie ACK, zapis DLQ, odtworzenie z Outbox i pojedynczy
efekt po duplikacie. Nowy test odczytał ten sam `correlationId` z odpowiedzi
HTTP i logów JSON gatewaya oraz serwisu użytkowników. Test redakcji sprawdził
pole `password`.

---

### I-006 - api-gateway

**Etykiety:** `infra` `backend` `P0` · **Estymata:** 10 h · **Zależności:** I-005

**Cel:** jeden punkt wejścia dla frontendu, z bezpieczeństwem brzegowym.

**Zadania:**
- [x] `http-proxy-middleware`: routing `/api/v1/{users,menu,orders,recommendations,payments,delivery}/*`
- [x] Weryfikacja JWT na brzegu, przekazanie `X-User-Id` i `X-User-Role`
- [x] Whitelist tras publicznych (rejestracja, logowanie, menu, health)
- [x] Globalny rate limit (Redis) + CORS z listą dozwolonych originów
- [x] Helmet z CSP, `x-powered-by` wyłączone
- [x] **Blokada tras `/internal/*`** - gateway nigdy ich nie proxuje
- [x] Agregujący `GET /health` odpytujący wszystkie serwisy
- [x] Obsługa niedostępności serwisu → 503 z czytelnym komunikatem (bez ujawniania topologii)
- [x] Docelowe mapowania tras zasobów i `/admin/*` według tabeli §2.8; obsługa bazowej ścieżki i podścieżek
- [x] Jawne wyjątki JWT dla refresh/logout i webhooka, z ich własnymi zabezpieczeniami; webhook przekazywany z niezmienionym body
- [x] Timeouty per trasa: CRUD 5 s, generowanie 12 s, czat 20 s; blokada `/internal/*` dla każdego prefiksu

**Kryteria akceptacji:**
- [x] Żądanie bez tokenu na chronioną trasę → 401 **z gatewaya**, bez dotarcia do serwisu
- [x] `curl localhost:8080/api/v1/users/internal/...` → 404
- [x] Przekroczenie limitu → 429 z nagłówkiem `Retry-After`
- [x] Wyłączenie jednego serwisu nie wywraca gatewaya

Odbiór 24.11.2026. Przeszły 42 testy gatewaya i walidacja 64/64 tras OpenAPI.
Test proxy potwierdził przypisanie limitów 5, 12 i 20 s, a zawieszony odczyt
zwrócił 503, gdy gateway nadal odpowiadał na inne żądania. Gateway odrzucił
żądanie bez JWT przed proxy. Odpowiedź 429 zawierała `Retry-After`, a lokalny `curl` dostał 404
dla ścieżki wewnętrznej. Po utracie jednego serwisu `/health` zachował HTTP 200
z informacją o degradacji.

---

### I-007 - CI (GitHub Actions)

**Etykiety:** `infra` `testing` `P0` · **Estymata:** 5 h · **Zależności:** I-003

**Status: poza zakresem.** GitHub Actions pozostają wyłączone. Checklistę
poniżej zachowano jako historię prac. Weryfikację wykonujemy lokalnie.

**Pierwotny cel:** każdy push weryfikowany automatycznie.

**Zadania:**
- [x] Workflow `ci.yml`: lint → testy jednostkowe → testy integracyjne (services: postgres, redis) → coverage
- [x] `npm audit --audit-level=high` jako osobny krok
- [x] Cache `node_modules` po `package-lock.json`
- [x] Upload raportu pokrycia jako artefakt
- [ ] Branch protection na `main`: wymagane zielone CI

**Kryteria akceptacji:**
- [ ] PR z błędem lintu jest blokowany
- [ ] Testy integracyjne działają w CI (baza z usług GitHub Actions)
- [ ] Czas przebiegu CI < 8 min

---

### I-008 - Makefile i skrypty operacyjne

**Etykiety:** `infra` `P0` · **Estymata:** 3 h · **Zależności:** I-002

**Cel:** codzienne operacje jednym krótkim poleceniem.

**Zadania:**
- [x] `make up`, `down`, `reset`, `logs`, `seed`, `test`, `bench`, `load`, `zap`
- [x] `make help` z opisami celów
- [x] Skrypt `scripts/wait-for-healthy.sh` używany w CI i przy starcie
- [x] Skrypt `scripts/generate-secrets.sh` (openssl) wypełniający lokalny `.env`

**Kryteria akceptacji:**
- [x] `make reset && make seed` odtwarza pełne środowisko z danymi w < 5 min
- [x] `make help` wypisuje wszystkie dostępne cele

Odbiór 24.11.2026. W osobnym klonie i projekcie Compose polecenia zakończyły się
w 4 min 27,9 s, łącznie z budowaniem obrazów i migracjami. Gateway potwierdził
zdrowie wszystkich siedmiu usług. W bazie zapisano 180 posiłków i trzy role
kont demonstracyjnych. Po próbie usunięto jej kontenery i wolumeny.

> Aktualizacja infrastruktury I-117: PostgreSQL 16 i Adminer mają lokalne obrazy
> z poprawionymi zależnościami (`docker/`), a usługę `mailhog` obsługuje Mailpit.
> Nie zmienia to statusów powyższych zadań. [Raport](../../security/dependency-audit.md).
