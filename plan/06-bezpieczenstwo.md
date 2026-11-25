# 06. Bezpieczeństwo

## 6.1. Uwierzytelnianie i autoryzacja

### Schemat tokenów

| Token | Czas życia | Miejsce przechowywania | Zawartość |
|---|---|---|---|
| **Access token** (JWT) | 15 min | pamięć aplikacji React (nigdy localStorage) | `sub`, `role`, `iat`, `exp`, `jti`, `iss`, `aud` |
| **Refresh token** | 7 dni | HttpOnly + SameSite=Strict, Secure w produkcji, host-only, Path=/api/v1/auth | losowe 256 bit, w bazie tylko **hash** |

**Dlaczego nie localStorage:** token w localStorage jest odczytywalny przez dowolny skrypt
na stronie — jeden udany XSS oznacza przejęcie konta. Cookie `httpOnly` nie jest dostępne dla JS.

### Rotacja refresh tokenów z wykrywaniem ponownego użycia

1. Każdy refresh token ma `familyId` i jest jednorazowy; token zapisujemy wyłącznie jako SHA-256.
2. W jednej transakcji z blokadą/warunkowym UPDATE sprawdzamy token, zużywamy go i tworzymy następcę.
3. Reuse powoduje unieważnienie całej rodziny. Transakcja zatwierdza ten zapis,
   a dopiero po jej zakończeniu handler zwraca 401; rzucenie wyjątku wewnątrz transakcji
   nie może cofnąć unieważnienia. Dwa równoległe żądania nie tworzą dwóch następców.
4. Frontend serializuje odświeżanie w jednej karcie. Jednoczesne używanie wielu kart
   może przy ścisłym reuse wymusić ponowne logowanie — jawne ograniczenie MVP.
5. Logout/zmiana hasła/reuse blokują refresh, ale istniejący access JWT może działać
   jeszcze do 15 min. Natychmiastowa revokacja JWT nie jest częścią MVP.

Kontrakty odpowiedzi i cookies są w §2.8 architektury. Dev/test na lokalnym HTTP
używa Secure=false, produkcja wymaga Secure=true i HTTPS. Usunięcie cookie zachowuje
jego Path i pozostałe atrybuty. JWT ma jawny algorytm HS256 oraz stałe issuer/audience.

### Hasła

- bcrypt, **salt rounds ≥12**, koszt zmierzony na sprzęcie projektu; nie zakładamy stałych 250 ms
- Minimum 10 znaków, maksimum 72 bajty UTF-8; dłuższe wejście odrzucamy bez obcinania.
  [bcrypt ogranicza wejście do 72 bajtów](https://github.com/kelektiv/node.bcrypt.js).
- Sprawdzenie hasła wobec listy najczęstszych haseł (`zxcvbn` lub lista blokowana)
- Reset hasła: jednorazowy token, ważny 30 min, hash w bazie, unieważnienie po użyciu
- **Brak enumeracji użytkowników:** odpowiedź „Jeśli konto istnieje, wysłaliśmy e-mail”
  jest identyczna niezależnie od tego, czy e-mail istnieje; czas odpowiedzi wyrównany

### Autoryzacja

- Kontrola ról na poziomie middleware: `requireRole('ADMIN')`
- **Kontrola własności zasobu (IDOR)** — najczęściej pomijana:
  `GET /orders/:id` musi sprawdzić, że `order.userId === req.user.id` (lub rola ADMIN).
  Sam fakt bycia zalogowanym nie uprawnia do cudzego zamówienia.

---

## 6.2. OWASP Top 10 — mapa zabezpieczeń

| Kategoria | Zagrożenie w projekcie | Zabezpieczenie |
|---|---|---|
| **A01 Broken Access Control** | Dostęp do cudzych zamówień/planów przez podmianę ID | Middleware weryfikujący własność zasobu; testy negatywne dla każdego chronionego endpointu |
| **A02 Cryptographic Failures** | Hasła, tokeny, dane zdrowotne (waga, cel) | bcrypt ≥12, TLS 1.2+, tokeny hashowane w bazie, brak logowania danych wrażliwych |
| **A03 Injection** | SQL Injection, XSS | Prisma (zapytania parametryzowane, zero `$queryRawUnsafe`), sanityzacja wejścia, React escapuje domyślnie, brak `dangerouslySetInnerHTML` |
| **A04 Insecure Design** | Brak limitów, brak modelowania zagrożeń | Rate limiting, limity rozmiaru payloadu, maszyna stanów zamówień, walidacja reguł biznesowych po stronie serwera |
| **A05 Security Misconfiguration** | Domyślne hasła, stack trace w produkcji, CORS `*` | Helmet.js, `NODE_ENV=production`, generyczne błędy 500, CORS whitelist, wyłączony `x-powered-by` |
| **A06 Vulnerable Components** | Podatne zależności npm | lokalny `npm audit`, Dependabot, przypięte wersje, minimalne obrazy `node:24-alpine` |
| **A07 Auth Failures** | Brute force, credential stuffing, słabe sesje | Rate limit 5 prób/15 min na IP+email, blokada konta po 10 próbach, rotacja refresh tokenów |
| **A08 Data Integrity Failures** | Sfałszowany webhook Stripe | **Weryfikacja podpisu `stripe-signature`** na surowym body + idempotencja po `event.id` |
| **A09 Logging Failures** | Brak śladu audytowego / logowanie sekretów | Pino ze strukturą JSON, `correlationId`, redakcja pól (`password`, `token`, `authorization`), audyt logowań i zmian statusów |
| **A10 SSRF** | Adresy URL od użytkownika (avatar, webhook) | Whitelist domen, brak pobierania dowolnych URL-i, walidacja schematu |

---

## 6.3. Konfiguracja obronna (konkrety)

### Helmet + CORS

```ts
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://js.stripe.com'],
      frameSrc: ['https://js.stripe.com', 'https://hooks.stripe.com'],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'", process.env.API_URL],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: [],
    },
  },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
}));

app.use(cors({
  origin: process.env.ALLOWED_ORIGINS.split(','),   // NIGDY '*' przy credentials
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
}));
app.disable('x-powered-by');
```

### Rate limiting (warstwowy, w Redis — wspólny dla wszystkich instancji)

| Zakres | Limit |
|---|---|
| Globalny na IP | 100 żądań / 15 min |
| `POST /auth/login` | 5 prób / 15 min na (IP + email) |
| `POST /auth/register` | 3 / godz. na IP |
| `POST /auth/password-reset/request` | 3 / godz. na e-mail |
| `POST /meal-plans/generate` | 10 / godz. na użytkownika (kosztowne obliczeniowo!) |
| `POST /ai/conversations/:id/messages` + opis narracyjny planu | Wspólnie 20 / godz. na użytkownika (koszt API + nadużycia) |
| `POST /payments/checkout` | 10 / godz. na użytkownika |

Przy dostępnym Redisie liczniki są wspólne dla instancji i przeżywają restart
procesu aplikacji. Wcześniej przyjęty w I-047 fallback gatewaya, generowania
i AI podczas awarii Redisa działa tylko w pamięci pojedynczej instancji; nie
zapewnia wtedy wspólnego ani trwałego limitu. Operacje kont i Checkout zwracają
503, jeśli ich licznik Redis jest niedostępny. Dowody i zakres:
[rate-limiting-audit.md](../security/rate-limiting-audit.md).

### Walidacja wejścia

```ts
body('email').isEmail().normalizeEmail().isLength({ max: 254 }),
body('password').isLength({ min: 10 }).custom(v => Buffer.byteLength(v, 'utf8') <= 72),
body('weightKg').isFloat({ min: 30, max: 300 }),
body('heightCm').isInt({ min: 100, max: 250 }),
body('birthDate').isISO8601().custom(isAdult),
body('goal').isIn(['WEIGHT_LOSS', 'MUSCLE_GAIN', 'MAINTENANCE']),
```

Zasada: **whitelist, nie blacklist**. Odrzucaj wszystko, co nie pasuje do oczekiwanego formatu.
Dodatkowo `express.json({ limit: '100kb' })` — ochrona przed payload DoS.
`isAdult` oznacza 18+ w zakresie MVP. Parser JSON omija webhook Stripe: podpis wymaga
oryginalnych bajtów, które gateway musi zachować.

### CSRF

Refresh token jest w cookie, więc endpoint `/auth/refresh` jest podatny na CSRF.
Zabezpieczenia: `SameSite=Strict` + weryfikacja nagłówka `Origin` + token CSRF
(wzorzec double-submit) dla operacji zmieniających stan wywoływanych z cookie.

### Sekrety

- Wyłącznie zmienne środowiskowe; `.env` w `.gitignore`, `.env.example` bez rzeczywistych sekretów
- **Sprawdź historię gita** przed publikacją repo: `git log -p | grep -iE 'sk_live|api[_-]key'`
- Lokalne skanowanie sekretów przez `gitleaks`. GitHub secret scanning pozostaje osobnym punktem I-117.
- Klucze Stripe: wyłącznie `sk_test_*` / `pk_test_*` — klucz produkcyjny nigdy nie trafia do projektu
- Rotacja kluczy przed oddaniem pracy, jeśli repo jest publiczne

### Bezpieczeństwo kontenerów

- Obrazy `node:24-alpine`, build wieloetapowy
- **Użytkownik nie-root** w kontenerze (`USER node`)
- Brak wystawiania portów baz danych na zewnątrz w konfiguracji produkcyjnej
- `read_only: true` + `cap_drop: [ALL]` dla serwisów aplikacyjnych
- Skan obrazów: `docker scout cves` lub Trivy

---

## 6.4. Bezpieczeństwo warstwy AI

| Zagrożenie | Zabezpieczenie |
|---|---|
| Prompt injection (użytkownik próbuje zmienić instrukcje) | Sztywny prompt systemowy, dane użytkownika w osobnej sekcji, walidacja długości, odrzucanie treści sterujących |
| Wyciek danych osobowych do zewnętrznego API | Minimalny kontekst bez identyfikatorów, redakcja swobodnego tekstu i informacja o przetwarzaniu; danych żywieniowych nie uznajemy automatycznie za anonimowe |
| Halucynacje wartości odżywczych | AI **nie generuje planu** — plan pochodzi z solvera; AI tylko wyjaśnia |
| Nadużycie kosztowe / DoS | Rate limit, limit tokenów w odpowiedzi, timeout 15 s |
| Porady medyczne | Klauzula w prompcie systemowym i w UI; odmowa odpowiedzi na pytania medyczne (leki, choroby) |

---

## 6.5. Checklista przed oddaniem

- [ ] Żaden sekret nie występuje w repozytorium ani w historii commitów
- [ ] Endpointy modyfikujące dane mają właściwe zabezpieczenie: sesję i uprawnienia, token resetu albo podpis webhooka zgodnie z mapą wyjątków §2.8
- [ ] Każdy endpoint z parametrem `:id` ma test negatywny „cudzy zasób → 403/404”
- [ ] Rate limiting działa na wszystkich wrażliwych trasach (zweryfikowane testem)
- [ ] Helmet włączony we wszystkich serwisach, CSP nie jest w trybie report-only
- [ ] CORS ograniczony do konkretnych domen
- [ ] Webhook Stripe weryfikuje podpis i jest idempotentny
- [ ] Błędy w produkcji nie ujawniają stack trace ani szczegółów bazy
- [ ] `npm audit` bez podatności High/Critical
- [ ] Raport OWASP ZAP bez alertów High; alerty Medium opisane i uzasadnione
- [ ] Hasła: bcrypt z kosztem zgodnym z konfiguracją i co najmniej 12, zweryfikowanym w metadanych hasha
- [ ] Logi nie zawierają haseł, tokenów ani nagłówków autoryzacji
