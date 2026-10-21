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
            │ baza per serwis│                       │ cache + Pub/Sub │
            └────────────────┘                       └─────────────────┘

  Systemy zewnętrzne:  Stripe API │ SendGrid │ Groq API (Llama 3) │ OpenRouteService
```

## 2.2. Odpowiedzialności mikroserwisów

| Serwis | Port | Odpowiedzialność | Integracje |
|---|---|---|---|
| **api-gateway** | 8080 | Pojedynczy punkt wejścia, routing, CORS, rate limit, weryfikacja podpisu JWT, korelacja request-id | — |
| **users-service** | 3001 | Rejestracja, logowanie, JWT + refresh, profil żywieniowy, BMR/TDEE, alergie i preferencje, adresy | — |
| **menu-service** | 3002 | Katalog posiłków, składniki, makroskładniki, kategorie, alergeny, ceny, dostępność | — |
| **orders-service** | 3003 | Tworzenie zamówień na plan, pozycje, statusy, historia, saga płatności | Redis Pub/Sub |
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
   Pub/Sub muszą być idempotentni (klucz zdarzenia w bazie).
6. **Wspólny pakiet `libs/common`** — logger, obsługa błędów, middleware auth, klient Redis,
   schematy walidacji. Bez duplikacji kodu między serwisami.

## 2.4. Komunikacja synchroniczna (REST)

Przykłady zależności między serwisami:

| Wywołujący | Wywoływany | Cel |
|---|---|---|
| recommendations | users | `GET /internal/users/:id/nutrition-profile` — cel kaloryczny, makro, alergie |
| recommendations | menu | `GET /internal/meals?available=true` — pula posiłków do optymalizacji |
| orders | recommendations | `GET /internal/meal-plans/:id` — walidacja planu przy składaniu zamówienia |
| orders | menu | `GET /internal/meals/prices` — wycena pozycji |
| payments | orders | `GET /internal/orders/:id` — kwota do zapłaty |
| delivery | users | `GET /internal/users/:id/address` — adres dostawy |

Endpointy `/internal/*` nie są wystawiane przez gateway — dostępne wyłącznie w sieci
Docker i chronione nagłówkiem `X-Service-Token`.

## 2.5. Komunikacja asynchroniczna (Redis Pub/Sub)

### Katalog zdarzeń

| Kanał | Producent | Konsumenci | Payload (skrót) |
|---|---|---|---|
| `user.registered` | users | notifications | `{userId, email, firstName}` |
| `user.profile.updated` | users | recommendations | `{userId, targetCalories, macros}` |
| `order.created` | orders | payments, notifications | `{orderId, userId, amount, currency}` |
| `payment.succeeded` | payments | orders, notifications, delivery | `{orderId, paymentId, amount}` |
| `payment.failed` | payments | orders, notifications | `{orderId, reason}` |
| `order.confirmed` | orders | delivery, notifications | `{orderId, userId, deliveryDates[]}` |
| `order.cancelled` | orders | payments, delivery, notifications | `{orderId, reason}` |
| `delivery.scheduled` | delivery | notifications | `{orderId, date, eta}` |
| `delivery.completed` | delivery | orders, notifications | `{orderId, deliveredAt}` |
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
  "payload": { }
}
```

> **Uwaga o Redis Pub/Sub:** nie gwarantuje dostarczenia (fire-and-forget, brak persystencji).
> Dla zdarzeń krytycznych (`payment.succeeded`) stosujemy wzorzec **transactional outbox**:
> zdarzenie zapisywane w tabeli `outbox_events` w tej samej transakcji co zmiana stanu,
> a osobny worker publikuje je i oznacza jako wysłane. Alternatywa do omówienia w pracy:
> Redis Streams z grupami konsumentów lub RabbitMQ.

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
└── .github/workflows/               # CI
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
    ├── index.js            # bootstrap serwera
    ├── app.js             # konfiguracja Express (helmet, cors, routery)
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
| MailHog (dev, podgląd e-maili) | 8025 |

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

## 2.9. Decyzje architektoniczne do udokumentowania (ADR)

Zapisz w `docs/adr/` — będą potrzebne w pracy dyplomowej:

- **ADR-001** Monorepo (npm workspaces) zamiast polyrepo
- **ADR-002** Redis Pub/Sub + outbox zamiast RabbitMQ/Kafka — uzasadnienie i ograniczenia
- **ADR-003** Database per service zamiast wspólnej bazy
- **ADR-004** `glpk.js` (WASM) zamiast osobnego serwisu Python z OR-Tools
- **ADR-005** Autorska implementacja GA zamiast gotowej biblioteki
- **ADR-006** Refresh token w httpOnly cookie zamiast localStorage
- **ADR-007** OpenRouteService zamiast Google Maps Distance Matrix
