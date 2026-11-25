# 02. Architektura systemu

## 2.1. Diagram wysokopoziomowy

```
                          ┌──────────────────────────┐
                          │   Frontend (React 18)    │
                          │   Vite + React Query     │
                          └────────────┬─────────────┘
                                       │ HTTPS / REST
                          ┌────────────▼─────────────┐
                          │   API Gateway (:8080)    │
                          │  routing, CORS, rate     │
                          │  limit, weryfikacja JWT  │
                          └────────────┬─────────────┘
        ┌───────────┬───────────┬──────┴─────┬───────────┬───────────┬──────────┐
        │           │           │            │           │           │          │
  ┌─────▼────┐ ┌────▼────┐ ┌────▼─────┐ ┌────▼─────┐ ┌───▼─────┐ ┌───▼─────┐ ┌──▼──────┐
  │  users   │ │  menu   │ │  orders  │ │ recommen-│ │payments │ │notifica-│ │delivery │
  │  :3001   │ │  :3002  │ │  :3003   │ │  dations │ │  :3005  │ │  tions  │ │  :3007  │
  │          │ │         │ │          │ │  :3004   │ │         │ │  :3006  │ │         │
  └─────┬────┘ └────┬────┘ └────┬─────┘ └────┬─────┘ └───┬─────┘ └───┬─────┘ └──┬──────┘
        │           │           │            │           │           │          │
        └───────────┴───────────┴────────┬───┴───────────┴───────────┴──────────┘
                                         │
                    ┌────────────────────┴────────────────────┐
                    │                                         │
            ┌───────▼────────┐                       ┌────────▼────────┐
            │  PostgreSQL 16 │                       │     Redis 7     │
            │ baza per serwis│                       │ cache + Streams │
            └────────────────┘                       └─────────────────┘

  Systemy zewnętrzne:  Stripe API │ SendGrid │ Groq API (Llama 3) │ OpenRouteService
```

## 2.2. Odpowiedzialności mikroserwisów

| Serwis | Port | Odpowiedzialność | Integracje |
|---|---|---|---|
| **api-gateway** | 8080 | Pojedynczy punkt wejścia, routing, CORS, rate limit, weryfikacja podpisu JWT, korelacja request-id | — |
| **users-service** | 3001 | Rejestracja, logowanie, JWT + refresh, profil żywieniowy, BMR/TDEE, alergie i preferencje, adresy | — |
| **menu-service** | 3002 | Katalog posiłków, składniki, makroskładniki, kategorie, alergeny, ceny, dostępność | — |
| **orders-service** | 3003 | Tworzenie zamówień na plan, pozycje, statusy, historia, saga płatności | Redis Streams + outbox |
| **recommendations-service** | 3004 | Content-based filtering, silnik optymalizacji (MILP + GA), benchmark, doradca AI | Groq API |
| **payments-service** | 3005 | Stripe Checkout Session, webhooki, idempotencja, zwroty | Stripe |
| **notifications-service** | 3006 | Kolejka i wysyłka e-maili, szablony, historia wysyłek | SendGrid |
| **delivery-service** | 3007 | Planowanie dostaw, macierz odległości, optymalizacja trasy (nearest neighbor), przystanki | OpenRouteService |

## 2.3. Zasady architektoniczne

1. **Database per service** — każdy serwis ma własną bazę PostgreSQL. Żaden serwis nie czyta
   bezpośrednio tabel innego serwisu. Wyłącznie REST lub zdarzenia.
2. **Brak współdzielonych transakcji** — spójność ostateczna (eventual consistency) przez zdarzenia.
   Przepływ zamówienie→płatność realizowany jako saga z kompensacją.
3. **Stateless serwisy** — cały stan w PostgreSQL/Redis, dzięki temu skalowanie horyzontalne.
4. **Gateway weryfikuje JWT** i przekazuje `X-User-Id` / `X-User-Role` w nagłówkach;
   serwisy dodatkowo weryfikują podpis (defense in depth, brak zaufania do sieci wewnętrznej).
5. **Idempotencja** — endpointy przyjmujące zdarzenia zewnętrzne (webhooki Stripe) i konsumenci
   Streams muszą być idempotentni (klucz zdarzenia w bazie, w transakcji z obsługą).
6. **Wspólny pakiet `libs/common`** — logger, obsługa błędów, middleware auth, klient Redis,
   schematy walidacji. Bez duplikacji kodu między serwisami.

## 2.4. Komunikacja synchroniczna (REST)

Przykłady zależności między serwisami:

| Wywołujący | Wywoływany | Cel |
|---|---|---|
| recommendations | users | `GET /internal/users/:id/nutrition-profile` — cel kaloryczny, makro, alergie |
| recommendations | menu | `GET /internal/meals?available=true` — pula posiłków do optymalizacji |
| orders | recommendations | `POST /internal/meal-plans/:id/validate-order` — walidacja aktualnego profilu/oferty i zweryfikowana migawka planu |
| payments | orders | `GET /internal/orders/:id` — kwota do zapłaty |
| delivery | orders | `GET /internal/orders/:id` — migawka adresu i daty dostawy z zamówienia |
| notifications | users | `GET /internal/users/:id/contact` — minimalne dane odbiorcy e-mail |

Endpointy `/internal/*` nie są wystawiane przez gateway — dostępne wyłącznie w sieci
Docker i chronione nagłówkiem `X-Service-Token`.

## 2.5. Komunikacja asynchroniczna (Redis Streams + outbox)

### Katalog zdarzeń

| Kanał | Producent | Konsumenci | Payload (skrót) |
|---|---|---|---|
| `user.registered` | users | notifications | `{userId, email, firstName}` |
| `user.profile.updated` | users | recommendations | `{userId, targetCalories, macros}` |
| `order.created` | orders | recommendations, notifications | `{orderId, mealPlanId, userId, amount, currency}` |
| `order.status.changed` | orders | odbiorcy zmian operacyjnych | `{orderId, userId, from, to, reason, actorId?, sourceEventId?}` |
| `payment.succeeded` | payments | orders, notifications | `{orderId, paymentId, sessionId, amount, currency, paidAt}` |
| `payment.failed` | payments | notifications | `{orderId, sessionId, reason}` — nieudana próba, bez anulowania zamówienia |
| `payment.expired` | payments | orders, notifications | `{orderId, sessionId, expiredAt}` — potwierdzone wygaśnięcie sesji |
| `order.confirmed` | orders | delivery, notifications | `{orderId, userId, deliveryDates[]}` |
| `order.cancelled` | orders | payments, delivery, notifications | `{orderId, reason}` |
| `delivery.scheduled` | delivery | notifications | `{orderId, date, eta}` |
| `delivery.completed` | delivery | orders, notifications | `{orderId, deliveryId, deliveryDate, deliveredAt}` |
| `mealplan.generated` | recommendations | notifications | `{userId, planId, weekStart}` |

### Format koperty zdarzenia

```json
{
  "eventId": "uuid-v4",
  "type": "payment.succeeded",
  "version": 1,
  "occurredAt": "2026-09-01T10:15:00.000Z",
  "correlationId": "uuid-v4",
  "producer": "payments-service",
  "aggregateId": "payment-uuid",
  "sequence": 1,
  "payload": { }
}
```

**Przepływ obowiązkowy:**

1. Producent zapisuje zmianę domenową i `OutboxEvent` w jednej transakcji PostgreSQL.
   Dotyczy każdego producenta zdarzeń biznesowych, w szczególności orders i payments.
2. Worker dopisuje kopertę przez `XADD` do strumienia `nutriplan:{typ_zdarzenia}`.
   Oznacza outbox jako opublikowany dopiero po sukcesie; awaria między tymi krokami
   może dać duplikat o tym samym `eventId`, co jest oczekiwane.
3. Każdy serwis odbiorczy ma **osobną grupę konsumentów**. Grupa `orders` oraz grupa
   `notifications` otrzymają własną kopię zdarzenia; repliki jednego serwisu współdzielą grupę.
4. Konsument w jednej transakcji zapisuje efekt i `ProcessedEvent(eventId)`.
   `XACK` wykonuje dopiero po zatwierdzeniu transakcji. Duplikat nie ponawia efektu.
5. Worker odzyskuje porzucone wiadomości (`XAUTOCLAIM`), ponawia błędy, a po wyczerpaniu
   prób trwale zapisuje wiadomość w kolejce błędów (DLQ), z możliwością ręcznego ponowienia.

Redis ma wolumen oraz AOF (`appendonly yes`, jawnie opisane `appendfsync`). Retencja
strumienia nie usuwa zdarzeń oczekujących na obsługę grup; dokumentujemy ograniczenia
trwałości przy utracie całej instancji/dysku. Nie obiecujemy przetwarzania dokładnie raz:
to dostarczenie co najmniej raz z idempotentnymi efektami w bazie.

Pub/Sub może służyć wyłącznie do nietrwałych sygnałów, np. unieważnienia cache z TTL.
Sam outbox połączony z Pub/Sub nie zabezpiecza nieobecnego odbiorcy.
Podstawa: [semantyka Pub/Sub](https://redis.io/docs/latest/develop/pubsub/)
i [Redis Streams](https://redis.io/docs/latest/develop/data-types/streams/).

**Test akceptacyjny:** zatrzymaj orders-service, zarejestruj płatność, uruchom orders
ponownie — zdarzenie zostaje odebrane, a zamówienie aktualizuje się dokładnie raz.
Osobno sprawdź awarię odbiorcy po zapisie w bazie, ale przed `XACK`.

### Odtworzenie po całkowitej utracie danych Redis

PostgreSQL jest źródłem stanu biznesowego i zachowanych zdarzeń. `PUBLISHED` potwierdza
wyłącznie `XADD`; nie określa odbiorców, którzy zakończyli obsługę. Zwykły restart z AOF
i zachowanym wolumenem wznawia strumienie i grupy. Pełną utratę tego wolumenu obsługujemy
osobną, udokumentowaną procedurą, bez obietnicy nieograniczonej historii:

1. Wstrzymaj publikację i konsumentów, zachowując nowe zmiany w outboxach PostgreSQL.
2. Odtwórz puste strumienie oraz wszystkie wymagane grupy z początkiem `0-0`, nie `$`.
3. Ponownie opublikuj wszystkie zachowane zdarzenia z wybranego okna, również PUBLISHED,
   z oryginalnym `eventId`, typem, payloadem i wersją. Nie zgaduj, kto ich nie odebrał.
4. Zachowaj kolejność danego agregatu u producenta: `aggregateId` i rosnące `sequence`.
   Zdarzenia z różnych serwisów mogą przyjść później; konsument weryfikuje stan i odkłada
   wiadomości, których poprzednik jeszcze nie został obsłużony, zamiast tracić je przez ACK.
5. Wznów odbiorców. `ProcessedEvent` w ich PostgreSQL pomija już wykonane efekty;
   nowe efekty i identyfikator są jedną transakcją przed XACK. Następnie wznów publikację.

Retencja do replay w MVP: **30 dni** dla opublikowanego outboxu i co najmniej **31 dni**
dla `ProcessedEvent`. Oczekujące/DEAD zdarzenia nie są czyszczone automatycznie.
Retencję outboxu licz od pierwszego publishedAt, którego replay nie zmienia;
ProcessedEvent zachowaj co najmniej 31 dni od processedAt, aby replay nie przeżył deduplikacji.
Ponowienie nie otrzymuje nowego `eventId`. Poza tym oknem potrzebne są backupy lub
uzgodnienie stanu domenowego; replay nie odtworzy usuniętych wpisów. Awaria PostgreSQL
nie jest naprawiana outboxem — wymaga kopii zapasowej. Odbiorca po przerwie dłuższej
niż okno deduplikacji wymaga ręcznego uzgodnienia, zamiast ślepego wykonania starych pending.
Te ograniczenia opisuje ADR-002.

## 2.6. Struktura repozytorium (monorepo)

```
nutriplan/
├── docker-compose.yml
├── docker-compose.override.yml      # dev: hot reload, wystawione porty
├── docker-compose.test.yml          # izolowane bazy do testów integracyjnych
├── .env.example
├── Makefile                         # skróty: make up, make seed, make test
├── package.json                     # npm workspaces
├── libs/
│   ├── common/                      # logger, errors, middleware, klient Redis, event bus
│   ├── contracts/                   # typy DTO i schematy zdarzeń współdzielone
│   └── testing/                     # helpery testowe, fabryki danych
├── services/
│   ├── api-gateway/
│   ├── users-service/
│   ├── menu-service/
│   ├── orders-service/
│   ├── recommendations-service/
│   ├── payments-service/
│   ├── notifications-service/
│   └── delivery-service/
├── frontend/
├── benchmarks/                      # skrypty badania MILP vs GA + wyniki (CSV, wykresy)
├── load-tests/                      # scenariusze k6
├── security/                        # konfiguracja i raporty OWASP ZAP
├── docs/                            # ADR, diagramy, materiały do pracy
└── .github/workflows/               # wyłączone workflow w archiwum
```

### Struktura pojedynczego serwisu

```
services/users-service/
├── Dockerfile
├── package.json
├── prisma/
│   ├── schema.prisma
│   └── seed.ts
└── src/
    ├── index.ts            # bootstrap serwera
    ├── app.ts             # konfiguracja Express (helmet, cors, routery)
    ├── config/            # wczytanie i walidacja zmiennych środowiskowych
    ├── routes/            # definicje tras + walidatory
    ├── controllers/       # warstwa HTTP (bez logiki biznesowej)
    ├── services/          # logika domenowa — tu żyje sedno
    ├── repositories/      # dostęp do danych (Prisma)
    ├── events/            # publikacja i subskrypcja zdarzeń
    ├── middleware/
    └── __tests__/
```

## 2.7. Alokacja portów

| Komponent | Port |
|---|---|
| frontend (Vite dev) | 5173 |
| api-gateway | 8080 |
| users-service | 3001 |
| menu-service | 3002 |
| orders-service | 3003 |
| recommendations-service | 3004 |
| payments-service | 3005 |
| notifications-service | 3006 |
| delivery-service | 3007 |
| PostgreSQL | 5432 |
| Redis | 6379 |
| Adminer (dev) | 8081 |
| Mailpit (dev, podgląd e-maili) | 8025 |

## 2.8. Standard API

- Wersjonowanie w ścieżce: `/api/v1/...`
- Format błędu (RFC 7807-lite), spójny we wszystkich serwisach:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Nieprawidłowe dane wejściowe",
    "details": [{ "field": "email", "issue": "Nieprawidłowy format" }],
    "correlationId": "uuid-v4"
  }
}
```

- Paginacja: `?page=1&limit=20`, odpowiedź `{ data: [], meta: { page, limit, total, totalPages } }`
- Każdy serwis wystawia `GET /health` (liveness) i `GET /health/ready` (readiness: DB + Redis)
- Każdy serwis wystawia dokumentację OpenAPI pod `/docs` (swagger-ui-express)

### Routing i kontrakty obowiązujące od pierwszego endpointu

| Ścieżki publicznego API | Serwis docelowy |
|---|---|
| `/api/v1/auth/*`, `/api/v1/users/*`, `/api/v1/admin/users/*` | users-service |
| `/api/v1/meals/*`, `/api/v1/admin/meals/*` | menu-service |
| `/api/v1/meal-plans/*`, `/api/v1/ai/*`, `/api/v1/admin/benchmarks/*`, `/api/v1/recommendations/*` | recommendations-service |
| `/api/v1/orders/*`, `/api/v1/admin/orders/*` | orders-service |
| `/api/v1/payments/*`, `/api/v1/admin/payments/*` | payments-service |
| `/api/v1/notifications/*`, `/api/v1/admin/notifications/*` | notifications-service |
| `/api/v1/routes/*`, `/api/v1/deliveries/*`, `/api/v1/delivery/*`, `/api/v1/admin/routes/*`, `/api/v1/admin/deliveries/*` | delivery-service |

Prefiks obejmuje również sam zasób, np. `/api/v1/meals`. Trasy administracyjne mają
konkretne mapowania; `/api/v1/admin/*` nie jest kierowane zbiorczo do jednego serwisu.
Nowy endpoint trafia równocześnie do OpenAPI, routera gatewaya i kontraktu DTO w TypeScript.
I-133 jest końcowym przeglądem dokumentacji, nie momentem rozpoczęcia jej pisania.

Bez access JWT dostępne są wyłącznie jawnie wskazane trasy: register/login/refresh,
reset hasła, publiczne odczyty menu, health oraz webhook Stripe. Refresh wymaga własnego
cookie i kontroli Origin/CSRF; webhook własnego podpisu Stripe. Gateway zachowuje
niezmienione bajty webhooka i kieruje go przed parserem JSON. Logout nie wymaga
ważnego access JWT — identyfikuje i unieważnia sesję na podstawie refresh cookie.
`/internal/*` zawsze pozostaje zablokowane na gatewayu.

Timeouty gatewaya: 5 s dla CRUD, 12 s dla generowania (limit aplikacji 8 s),
20 s dla czatu AI i narracji zamówionej przy wyjaśnieniu planu. Żądanie do
dostawcy AI ma limit 15 s. Cele p95 dotyczą konkretnych
zestawów pomiarowych z dokumentu 07; timeout jest granicą awaryjną, nie celem wydajności.

### Kontrakt konta i sesji — I-010/I-011/I-096

Wszystkie ścieżki poniżej mają prefiks `/api/v1`. `PublicUser` zawiera wyłącznie
`id`, `email`, `firstName`, `lastName`, `role`, `emailVerified`; nigdy hash ani token refresh.

| Endpoint | Wejście | Sukces |
|---|---|---|
| `POST /auth/register` | email, password, firstName, lastName | 201 `{data:{user:PublicUser}}`, bez automatycznego logowania |
| `POST /auth/login` | email, password | 200 `{data:{accessToken,expiresIn:900,user:PublicUser}}` + refresh cookie i cookie CSRF |
| `POST /auth/refresh` | refresh cookie + nagłówek CSRF, bez access JWT | 200 `{data:{accessToken,expiresIn:900}}` + rotowane refresh cookie |
| `POST /auth/logout` | cookie bieżącej sesji, kontrola Origin/CSRF | 204, unieważnienie rodziny refresh i usunięcie cookies; powtórka bez aktywnej sesji też 204 |
| `GET /users/me` | Bearer access JWT | 200 `{data:{user:PublicUser}}` |

Walidacja wejścia → 400, duplikat adresu → 409, błędne dane logowania/refresh → 401,
niedozwolony Origin/CSRF → 403, limit → 429. Zajęty e-mail można rozpoznać po 409;
nie deklarujemy całkowitego ukrycia istnienia konta przy rejestracji.

Cookies są host-only, bez `Domain`; cookie `refresh_token` ma `Path=/api/v1/auth`, HttpOnly,
SameSite=Strict i Secure w produkcji. Lokalnie HTTP jest dozwolone wyłącznie w dev/test
z Secure=false. Cookie `csrf_token` jest czytelne dla JS i ma Path=/; nagłówek to `X-CSRF-Token`, a token jest podpisany
i związany z rodziną sesji. Frontend i API działają pod tą samą witryną; produkcyjnie
preferowany wspólny origin z reverse proxy. Frontend po refresh pobiera `/users/me`; nie odtwarza danych
użytkownika z nieaktualnego stanu. Logowanie/reset też mają kontrolę Origin.

Wylogowanie, zmiana hasła i wykrycie reuse blokują przyszłe odświeżenia. W MVP już
wydany access JWT może pozostawać ważny do końca swoich 15 minut; UI czyści go od razu.
Natychmiastowe odwołanie access JWT wymagałoby dodatkowej kontroli stanu sesji i nie jest
obietnicą tej wersji. Zasady są takie same w dokumentach 06 i E02/E10.

### Zachowanie przy awarii Redis

Cache może zostać pominięty. Publikacja zdarzeń czeka w outboxie, a konsumenci wznawiają
pracę po powrocie Redis. Endpointy wymagające limitowania sesji/AI/płatności odmawiają
operacji z 503, jeżeli nie da się egzekwować ochrony; nie deklarujemy dostępności całego
systemu bez Redis. Webhook po poprawnej weryfikacji może zapisać stan i outbox w PostgreSQL.

## 2.9. Decyzje architektoniczne do udokumentowania (ADR)

Zapisz w `docs/adr/` — będą potrzebne w pracy dyplomowej:

- **ADR-001** Monorepo (npm workspaces) zamiast polyrepo
- **ADR-002** Redis Streams + outbox + idempotencja zamiast RabbitMQ/Kafka — dostarczenie, retencja i ograniczenia trwałości
- **ADR-003** Database per service zamiast wspólnej bazy
- **ADR-004** `glpk.js` (WASM) zamiast osobnego serwisu Python z OR-Tools
- **ADR-005** Autorska implementacja GA zamiast gotowej biblioteki
- **ADR-006** Refresh token w httpOnly cookie zamiast localStorage
- **ADR-007** OpenRouteService zamiast Google Maps Distance Matrix
