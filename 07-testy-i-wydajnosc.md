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
| `genetic-optimizer` | operatory osobno: selekcja, krzyżowanie, mutacja zachowuje kategorię; monotoniczność najlepszego fitness; determinizm przy ustalonym ziarnie |
| `order-state-machine` | wszystkie legalne przejścia + odrzucenie nielegalnych |
| `content-based-filter` | filtrowanie alergenów (0 fałszywych negatywów!), scoring, top-N |
| `route-optimizer` | NN na macierzy o znanym rozwiązaniu; 2-opt nie pogarsza trasy |

**Wzorzec testu (przykład realny):**

```js
describe('calculateBMR', () => {
  // Mężczyzna 30 lat, 180 cm, 80 kg → 10*80 + 6.25*180 - 5*30 + 5 = 1780
  it('liczy BMR mężczyzny wg Mifflin-St Jeor', () => {
    expect(calculateBMR({ sex: 'MALE', weightKg: 80, heightCm: 180, age: 30 })).toBe(1780);
  });

  // Kobieta 25 lat, 165 cm, 60 kg → 10*60 + 6.25*165 - 5*25 - 161 = 1345.25 → 1345
  it('liczy BMR kobiety wg Mifflin-St Jeor', () => {
    expect(calculateBMR({ sex: 'FEMALE', weightKg: 60, heightCm: 165, age: 25 })).toBe(1345);
  });

  it('nie pozwala zejść poniżej minimum bezpieczeństwa', () => {
    const t = calculateTargets({ sex: 'FEMALE', weightKg: 45, heightCm: 155, age: 22,
                                 activityLevel: 'SEDENTARY', goal: 'WEIGHT_LOSS' });
    expect(t.targetCalories).toBeGreaterThanOrEqual(1200);
  });
});
```

**Test właściwościowy dla solverów** (bardzo mocny argument w pracy):

```js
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
- Redis: prawdziwy kontener (jest lekki) albo `ioredis-mock`

**Minimalny zestaw scenariuszy per serwis:**

```
users-service
  ✓ POST /auth/register → 201 + użytkownik w bazie + hasło zahashowane
  ✓ POST /auth/register z istniejącym e-mailem → 409, bez ujawniania szczegółów
  ✓ POST /auth/login poprawne dane → 200 + access token + cookie refresh
  ✓ POST /auth/login błędne hasło → 401, komunikat identyczny jak przy złym e-mailu
  ✓ 6. nieudana próba logowania → 429
  ✓ POST /auth/refresh z użytym tokenem → 401 + unieważnienie całej rodziny
  ✓ GET /users/me bez tokenu → 401
  ✓ GET /users/:id cudzego użytkownika → 403

recommendations-service
  ✓ POST /meal-plans/generate → 201, plan na 7 dni × N slotów
  ✓ wygenerowany plan nie zawiera alergenów z profilu
  ✓ każdy dzień mieści się w korytarzu ±8 % celu kalorycznego
  ✓ brak rozwiązania dopuszczalnego → 422 z czytelnym komunikatem
  ✓ przekroczenie rate limitu → 429

payments-service
  ✓ webhook z nieprawidłowym podpisem → 400, brak zmiany stanu
  ✓ ten sam event.id dwa razy → drugi raz no-op (idempotencja)
  ✓ checkout.session.completed → Payment=SUCCEEDED + zdarzenie payment.succeeded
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
| **Load** | ramp 0→100 VU / 5 min, plateau 10 min | Zachowanie przy spodziewanym ruchu |
| **Stress** | ramp do 500 VU stopniami | Znalezienie punktu załamania |
| **Spike** | 10 → 1000 VU w 30 s | Odporność na nagły skok |
| **Soak** | 100 VU / 2 h | Wycieki pamięci, degradacja połączeń |

### Progi akceptacji

```js
// load-tests/load.js
export const options = {
  stages: [
    { duration: '2m', target: 100 },
    { duration: '10m', target: 100 },
    { duration: '2m', target: 0 },
  ],
  thresholds: {
    http_req_duration:            ['p(95)<500', 'p(99)<1000'],
    'http_req_duration{name:generatePlan}': ['p(95)<3000'],
    http_req_failed:              ['rate<0.01'],
    checks:                       ['rate>0.99'],
  },
};
```

### Ważne zasady

- **Nie obciążaj zewnętrznych API.** Uruchom testy z `STRIPE_MOCK=true`, `GROQ_MOCK=true`,
  `ORS_MOCK=true` — inaczej wyczerpiesz darmowe limity w kilkanaście sekund
  i dostaniesz wyniki mierzące cudzy rate limiter, nie swój system.
- Mierz osobno endpointy tanie (`GET /meals`) i drogie (`POST /meal-plans/generate`).
  Uśrednienie ich razem daje bezużyteczną liczbę.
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
| Manipulacja ceną | Wyślij zamówienie ze zmienioną kwotą w body | Serwer liczy cenę sam, ignoruje wejście |
| Reuse refresh tokenu | Użyj tego samego refresh tokenu dwa razy | 401 + unieważnienie rodziny |
| Brute force | 10 × złe hasło | 429 po 5. próbie |
| Sfałszowany webhook | POST na `/webhooks/stripe` bez podpisu | 400, brak zmiany stanu zamówienia |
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

**Progi pokrycia (`jest.config.js`):**

```js
coverageThreshold: {
  global: { branches: 60, functions: 70, lines: 70, statements: 70 },
  './src/services/optimizers/': { branches: 80, functions: 90, lines: 90, statements: 90 },
}
```

Solvery mają wyższy próg — to najważniejszy i najbardziej podatny na błędy kod w projekcie.

## 7.8. Zestawienie raportów do pracy dyplomowej

| Raport | Źródło | Rozdział pracy |
|---|---|---|
| Porównanie MILP vs. GA vs. baseline | `benchmarks/results.csv` + wykresy | Badanie własne — rdzeń |
| Strojenie parametrów GA | grid search | Badanie własne |
| Porównanie NN vs. NN+2-opt | `delivery-service` benchmark | Optymalizacja logistyki |
| Pokrycie testami | `coverage/lcov-report` | Zapewnienie jakości |
| Wyniki k6 (przed/po optymalizacji) | `load-tests/results/` | Wydajność i skalowalność |
| OWASP ZAP (przed/po poprawkach) | `security/zap-*.html` | Bezpieczeństwo |
| Czas i koszt integracji AI | tabela `AiMessage` | Integracja AI |
