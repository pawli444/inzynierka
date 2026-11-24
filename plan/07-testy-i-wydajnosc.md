# 07. Testy i wydajność

## 7.1. Piramida testów

```
        ╱╲          E2E (Playwright) — 5 %
       ╱  ╲         3–5 kluczowych ścieżek użytkownika
      ╱────╲
     ╱      ╲       Integracyjne (Jest + Supertest) — 25 %
    ╱        ╲      endpointy z prawdziwą bazą testową
   ╱──────────╲
  ╱            ╲    Jednostkowe (Jest) — 70 %
 ╱______________╲   logika domenowa, kalkulatory, solvery, ewaluator
```

## 7.2. Testy jednostkowe

**Priorytet — te moduły muszą mieć wysokie pokrycie:**

| Moduł | Co testować |
|---|---|
| `nutrition-calculator` | BMR/TDEE dla obu płci, wszystkich poziomów aktywności i celów; wartości brzegowe; podłoga kaloryczna |
| `evaluatePlan` | MAPE kalorii i makro, różnorodność, wykrywanie naruszeń — na ręcznie policzonych przykładach |
| `milp-optimizer` | poprawność modelu na małej instancji o znanym optimum; wykrycie braku rozwiązania; respektowanie limitu czasu |
| `genetic-optimizer` | operatory, zachowanie kategorii, elityzm według dopuszczalności i Z; determinizm przy seedzie oraz stałym budżecie generacji |
| `order-state-machine` | wszystkie legalne przejścia + odrzucenie nielegalnych |
| `content-based-filter` | filtrowanie alergenów (0 fałszywych negatywów!), scoring, top-N |
| `route-optimizer` | NN na macierzy o znanym rozwiązaniu; 2-opt nie pogarsza trasy |

**Wzorzec testu (przykład realny):**

```ts
describe('calculateBMR', () => {
  // Mężczyzna 30 lat, 180 cm, 80 kg → 10*80 + 6.25*180 - 5*30 + 5 = 1780
  it('liczy BMR mężczyzny wg Mifflin-St Jeor', () => {
    expect(calculateBMR({ sex: 'MALE', weightKg: 80, heightCm: 180, age: 30 })).toBe(1780);
  });

  // Kobieta 25 lat, 165 cm, 60 kg → 10*60 + 6.25*165 - 5*25 - 161 = 1345.25 → 1345
  it('liczy BMR kobiety wg Mifflin-St Jeor', () => {
    expect(calculateBMR({ sex: 'FEMALE', weightKg: 60, heightCm: 165, age: 25 })).toBe(1345);
  });

  it('stosuje skonfigurowaną dolną granicę prototypu', () => {
    const t = calculateTargets({ sex: 'FEMALE', weightKg: 45, heightCm: 155, age: 22,
                                 activityLevel: 'SEDENTARY', goal: 'WEIGHT_LOSS' });
    expect(t.targetCalories).toBeGreaterThanOrEqual(1200);
  });
});
```

**Test właściwościowy dla solverów** (bardzo mocny argument w pracy):

```ts
it('żaden wygenerowany plan nie zawiera alergenu użytkownika', () => {
  fc.assert(fc.property(arbitraryProfile(), arbitraryMenu(), (profile, menu) => {
    const plan = optimize(profile, menu);
    if (!plan.feasible) return true;
    return plan.items.every(i => !intersects(i.allergens, profile.allergens));
  }), { numRuns: 200 });
});
```

## 7.3. Testy integracyjne

- Jest + **Supertest**, osobna baza testowa (`docker-compose.test.yml`)
- Reset bazy między testami: `TRUNCATE ... RESTART IDENTITY CASCADE` (szybsze niż migracje)
- Zewnętrzne API **zawsze mockowane** (`nock` lub `msw`): Stripe, SendGrid, Groq, ORS
- Redis: prawdziwy kontener dla Streams, grup i odzyskiwania pending; mock tylko do izolowanych testów cache
- Obowiązkowe testy: odbiorca offline przy publikacji, crash po transakcji przed XACK,
  ponowienie outboxu po XADD przed oznaczeniem PUBLISHED, retry i trwała DLQ
- Pełna utrata danych Redis z zachowanym PostgreSQL: grupy od 0-0, replay oryginalnych
  eventId i kolejności, brak powielenia efektów; retencja replay 30 dni i deduplikacji ≥31 dni
- Wyścigi zamówienia/płatności: dwa POST orders z tym samym planem, ponowienie po utracie
  odpowiedzi, failed→paid tej samej sesji, spóźniony sukces, potwierdzone wygaśnięcie i rekoncyliacja

**Minimalny zestaw scenariuszy per serwis:**

```
users-service
  ✓ POST /auth/register → 201 + użytkownik w bazie + hasło zahashowane
  ✓ POST /auth/register z istniejącym e-mailem → 409, ogólny komunikat; udokumentowane ograniczenie enumeracji
  ✓ POST /auth/login poprawne dane → 200 + access token + cookie refresh
  ✓ POST /auth/login błędne hasło → 401, komunikat identyczny jak przy złym e-mailu
  ✓ 6. nieudana próba logowania → 429
  ✓ POST /auth/refresh z użytym tokenem → 401 + unieważnienie całej rodziny
  ✓ GET /users/me bez tokenu → 401
  ✓ GET /admin/users jako CLIENT → 403 (bez dodawania publicznego endpointu cudzych profili)
  ✓ równoległy refresh nie tworzy dwóch następców, reuse zatwierdza unieważnienie przed 401
  ✓ POST /auth/logout → 204 i brak możliwości kolejnego odświeżenia

recommendations-service
  ✓ POST /meal-plans/generate → 201, plan na 7 dni × 5 slotów
  ✓ wygenerowany plan nie zawiera alergenów z profilu
  ✓ każdy dzień mieści się w korytarzu ±8 % celu kalorycznego
  ✓ brak rozwiązania dopuszczalnego → 422 z czytelnym komunikatem
  ✓ limit czasu bez poprawnego wyniku → 504 OPTIMIZER_TIMEOUT, brak zamawialnego planu
  ✓ niepoprawny kandydat nie może zostać zaakceptowany ani zamówiony
  ✓ przekroczenie rate limitu → 429

payments-service
  ✓ webhook z nieprawidłowym podpisem → 400, brak zmiany stanu
  ✓ ten sam event.id dwa razy → drugi raz no-op (idempotencja)
  ✓ checkout.session.completed → Payment=SUCCEEDED + zdarzenie payment.succeeded
  ✓ failed próby nie anuluje zamówienia, a expired jest weryfikowane u Stripe
  ✓ webhook i rekoncyliacja tego samego sukcesu tworzą jeden efekt/outbox
```

## 7.4. Testy E2E (opcjonalne, ale robią wrażenie)

Playwright, 3–5 ścieżek:
1. rejestracja → profil → generowanie planu → widok planu
2. plan → zamówienie → Stripe (karta testowa) → potwierdzenie
3. logowanie admina → dodanie posiłku → widoczność w menu

## 7.5. Testy obciążeniowe (k6)

### Scenariusze

| Typ | Profil obciążenia | Cel |
|---|---|---|
| **Smoke** | 1 VU / 1 min | Czy w ogóle działa — uruchamiany w CI |
| **Load CRUD** | ramp 0→100 VU / 2 min, plateau 10 min | Odczyty i zapisy bez solvera/AI/zewnętrznej płatności |
| **Generowanie** | 1 VU przez 3 min; potem oddzielnie 2 i 4 równoległe operacje | Czas generacji i kolejka workerów |
| **Stress** | ramp do 500 VU stopniami | Znalezienie punktu załamania |
| **Spike** | 10 → 1000 VU w 30 s | Odporność na nagły skok |
| **Soak** | 100 VU / 2 h | Wycieki pamięci, degradacja połączeń |

### Progi akceptacji

```ts
// load-tests/load.ts
export const options = {
  stages: [
    { duration: '2m', target: 100 },
    { duration: '10m', target: 100 },
    { duration: '2m', target: 0 },
  ],
  thresholds: {
    'http_req_duration{workload:crud}': ['p(95)<500', 'p(99)<1000'],
    http_req_failed:              ['rate<0.01'],
    checks:                       ['rate>0.99'],
  },
};
```

To konfiguracja dla `load.ts` z operacjami CRUD tagowanymi `workload=crud`.
`generate.ts` ma osobny scenariusz 1 VU i próg
`http_req_duration{workload:generatePlan}: p(95)<3000`. Nie nakładaj ogólnego progu
500 ms na solver, AI i zewnętrzne checkouty. Testy 2/4 generacji oraz stress pokazują
granicę wydajności i częstość timeoutów; nie obiecujemy 200 równoległych solverów.
P95 <3 s jest celem do zweryfikowania, a nie podstawą ukrywania wolnych lub nieudanych prób.

### Ważne zasady

- **Nie obciążaj zewnętrznych API.** Uruchom testy z `STRIPE_MOCK=true`, `GROQ_MOCK=true`,
  `ORS_MOCK=true` — inaczej wyczerpiesz darmowe limity w kilkanaście sekund
  i dostaniesz wyniki mierzące cudzy rate limiter, nie swój system.
- Mierz osobno endpointy tanie (`GET /meals`) i drogie (`POST /meal-plans/generate`).
  Uśrednienie ich razem daje bezużyteczną liczbę.
- Raport podaje model CPU, limit CPU/RAM kontenerów, wersje narzędzi, liczbę workerów,
  pulę połączeń, wielkość bazy, cache cold/warm oraz osiągnięty RPS. Przyjmij 1 aktywnego
  solvera na przydzielony rdzeń i ograniczoną kolejkę; przepełnienie daje 429/503.
- Używaj osobnego profilu limitów tylko dla izolowanego `NODE_ENV=test`, puli użytkowników
  i przygotowanych sesji; produkcja ma odrzucać taki profil przy starcie. Osobne testy
  sprawdzają realne limity bezpieczeństwa. Bez tego jeden adres IP generatora k6 może
  wyczerpać limit i mierzyć głównie odpowiedzi 429.
- Zbieraj metryki systemowe równolegle (`docker stats`, CPU/RAM per kontener) — to pokazuje,
  **który serwis** jest wąskim gardłem.
- Każdy test uruchom **dwa razy**: przed optymalizacją i po. Porównanie przed/po
  to gotowy, mocny rozdział pracy.

### Typowe wąskie gardła i ich naprawa

| Objaw | Przyczyna | Naprawa |
|---|---|---|
| p95 rośnie liniowo z VU od początku | Brak connection poola / za mały | `connection_limit` w Prisma, PgBouncer |
| `GET /meals` wolne | Brak indeksów, N+1 zapytań | Indeksy na `(category, isAvailable)`, `include` zamiast pętli |
| `generate` blokuje cały serwis | Solver zajmuje event loop | `worker_threads` lub kolejka zadań + odpowiedź asynchroniczna |
| Skoki latencji co kilkadziesiąt sekund | GC / logowanie synchroniczne | Pino w trybie async, limit rozmiaru logów |
| Błędy 500 przy dużym obciążeniu | Wyczerpanie połączeń do bazy | Limit pool + kolejkowanie + circuit breaker |

## 7.6. Testy bezpieczeństwa

### OWASP ZAP

```bash
# Skan pasywny (szybki, w CI przy każdym PR)
docker run --rm -v $(pwd)/security:/zap/wrk \
  ghcr.io/zaproxy/zaproxy:stable zap-baseline.py \
  -t http://host.docker.internal:8080 -r zap-baseline.html

# Skan aktywny z uwierzytelnieniem (przed oddaniem, długi)
docker run --rm -v $(pwd)/security:/zap/wrk \
  ghcr.io/zaproxy/zaproxy:stable zap-full-scan.py \
  -t http://host.docker.internal:8080 -r zap-full.html -z "-config replacer.full_list..."
```

**Kluczowe:** skan bez uwierzytelnienia sprawdzi tylko strony publiczne i nic nie znajdzie.
Skonfiguruj ZAP z tokenem JWT, żeby przeskanował chronione endpointy — dopiero to jest
prawdziwy test.

### Ręczna weryfikacja (skan automatyczny tego nie wykryje)

| Test | Jak wykonać | Oczekiwane |
|---|---|---|
| IDOR | Zaloguj się jako user A, wywołaj `GET /orders/{id_usera_B}` | 403 lub 404 |
| Eskalacja uprawnień | Jako CLIENT wywołaj `POST /admin/meals` | 403 |
| Manipulacja ceną | Wyślij zamówienie ze zmienioną kwotą w body | 400 dla niedozwolonego pola; serwer wycenia z własnych danych |
| Reuse refresh tokenu | Użyj tego samego refresh tokenu dwa razy | 401 + unieważnienie rodziny |
| Brute force | 10 × złe hasło | 429 po 5. próbie |
| Sfałszowany webhook | POST na `/api/v1/payments/webhook` bez podpisu | 400, brak zmiany stanu zamówienia |
| Wyciek błędów | Wywołaj błąd 500 w produkcji | Brak stack trace w odpowiedzi |
| Zmiana JWT | Zmodyfikuj `role` w tokenie i wyślij | 401 (nieprawidłowy podpis) |
| JWT `alg: none` | Podmień algorytm na `none` | 401 |

## 7.7. Pokrycie i CI

```yaml
# .github/workflows/ci.yml — szkielet
jobs:
  test:
    services:
      postgres: { image: postgres:16, env: { POSTGRES_PASSWORD: test } }
      redis:    { image: redis:7 }
    steps:
      - run: npm ci
      - run: npm run lint
      - run: npx prisma migrate deploy
      - run: npm test -- --coverage
      - run: npm audit --audit-level=high
```

**Progi pokrycia (`jest.config.ts`, fragment konfiguracji):**

```ts
coverageThreshold: {
  global: { branches: 60, functions: 70, lines: 70, statements: 70 },
  './src/services/optimizers/': { branches: 80, functions: 90, lines: 90, statements: 90 },
}
```

Solvery mają wyższy próg — to najważniejszy i najbardziej podatny na błędy kod w projekcie.

## 7.8. Zestawienie raportów do pracy dyplomowej

Wersjonowane dowody, rozdziały i załączniki są zebrane w [pakiecie I-136](../docs/thesis/README.md).

| Raport | Źródło | Rozdział pracy |
|---|---|---|
| Porównanie MILP vs. GA vs. baseline | `benchmarks/results.csv` + wykresy | Badanie własne — rdzeń |
| Strojenie parametrów GA | grid search | Badanie własne |
| Wynik nearest neighbor; NN+2-opt tylko po I-088 | `delivery-service` pomiar / opcjonalny benchmark | Optymalizacja logistyki |
| Pokrycie testami | `coverage/lcov-report` | Zapewnienie jakości |
| Wyniki k6 (przed/po optymalizacji) | `load-tests/results/` | Wydajność i skalowalność |
| OWASP ZAP (przed/po poprawkach) | `security/zap-*.html` | Bezpieczeństwo |
| Czas i koszt integracji AI | tabela `AiMessage` | Integracja AI |
