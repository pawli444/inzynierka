# 06. Bezpieczeństwo

## 6.1. Uwierzytelnianie i autoryzacja

### Schemat tokenów

| Token | Czas życia | Miejsce przechowywania | Zawartość |
|---|---|---|---|
| **Access token** (JWT) | 15 min | pamięć aplikacji React (nigdy localStorage) | `sub`, `role`, `iat`, `exp`, `jti` |
| **Refresh token** | 7 dni | httpOnly + Secure + SameSite=Strict cookie | losowe 256 bit, w bazie tylko **hash** |

**Dlaczego nie localStorage:** token w localStorage jest odczytywalny przez dowolny skrypt
na stronie — jeden udany XSS oznacza przejęcie konta. Cookie `httpOnly` nie jest dostępne dla JS.

### Rotacja refresh tokenów z wykrywaniem ponownego użycia

1. Każdy refresh token ma `familyId` (rodzinę) i jest jednorazowy.
2. Przy odświeżeniu: stary token unieważniany, wydawany nowy w tej samej rodzinie.
3. **Jeśli przyjdzie token już unieważniony** → uznaj to za kradzież → unieważnij
   **całą rodzinę** i wymuś ponowne logowanie.

```js
// pseudokod
const stored = await findByHash(sha256(incomingToken));
if (!stored) throw new UnauthorizedError('INVALID_REFRESH_TOKEN');
if (stored.revokedAt) {
  await revokeFamily(stored.familyId);       // wykryto reuse — atak
  throw new UnauthorizedError('TOKEN_REUSE_DETECTED');
}
```

### Hasła

- bcrypt, **salt rounds ≥ 12** (przy 12 hash trwa ~250 ms — akceptowalne, kosztowne dla atakującego)
- Minimalne wymagania: 10 znaków, sprawdzenie wobec listy najczęstszych haseł (`zxcvbn`)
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
| **A06 Vulnerable Components** | Podatne zależności npm | `npm audit` w CI, Dependabot, przypięte wersje, minimalne obrazy `node:20-alpine` |
| **A07 Auth Failures** | Brute force, credential stuffing, słabe sesje | Rate limit 5 prób/15 min na IP+email, blokada konta po 10 próbach, rotacja refresh tokenów |
| **A08 Data Integrity Failures** | Sfałszowany webhook Stripe | **Weryfikacja podpisu `stripe-signature`** na surowym body + idempotencja po `event.id` |
| **A09 Logging Failures** | Brak śladu audytowego / logowanie sekretów | Pino ze strukturą JSON, `correlationId`, redakcja pól (`password`, `token`, `authorization`), audyt logowań i zmian statusów |
| **A10 SSRF** | Adresy URL od użytkownika (avatar, webhook) | Whitelist domen, brak pobierania dowolnych URL-i, walidacja schematu |

---

## 6.3. Konfiguracja obronna (konkrety)

### Helmet + CORS

```js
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
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
}));
app.disable('x-powered-by');
```

### Rate limiting (warstwowy, w Redis — wspólny dla wszystkich instancji)

| Zakres | Limit |
|---|---|
| Globalny na IP | 100 żądań / 15 min |
| `POST /auth/login` | 5 prób / 15 min na (IP + email) |
| `POST /auth/register` | 3 / godz. na IP |
| `POST /auth/password-reset` | 3 / godz. na e-mail |
| `POST /recommendations/generate` | 10 / godz. na użytkownika (kosztowne obliczeniowo!) |
| `POST /ai/chat` | 20 / godz. na użytkownika (koszt API + nadużycia) |

### Walidacja wejścia

```js
body('email').isEmail().normalizeEmail().isLength({ max: 254 }),
body('password').isLength({ min: 10, max: 128 }),
body('weightKg').isFloat({ min: 30, max: 300 }),
body('heightCm').isInt({ min: 100, max: 250 }),
body('birthDate').isISO8601().custom(isAdult),
body('goal').isIn(['WEIGHT_LOSS', 'MUSCLE_GAIN', 'MAINTENANCE']),
```

Zasada: **whitelist, nie blacklist**. Odrzucaj wszystko, co nie pasuje do oczekiwanego formatu.
Dodatkowo `express.json({ limit: '100kb' })` — ochrona przed payload DoS.

### CSRF

Refresh token jest w cookie, więc endpoint `/auth/refresh` jest podatny na CSRF.
Zabezpieczenia: `SameSite=Strict` + weryfikacja nagłówka `Origin` + token CSRF
(wzorzec double-submit) dla operacji zmieniających stan wywoływanych z cookie.

### Sekrety

- Wyłącznie zmienne środowiskowe; `.env` w `.gitignore`, `.env.example` bez wartości
- **Sprawdź historię gita** przed publikacją repo: `git log -p | grep -iE 'sk_live|api[_-]key'`
- Skanowanie sekretów w CI: `gitleaks` lub GitHub secret scanning
- Klucze Stripe: wyłącznie `sk_test_*` / `pk_test_*` — klucz produkcyjny nigdy nie trafia do projektu
- Rotacja kluczy przed oddaniem pracy, jeśli repo jest publiczne

### Bezpieczeństwo kontenerów

- Obrazy `node:20-alpine`, build wieloetapowy
- **Użytkownik nie-root** w kontenerze (`USER node`)
- Brak wystawiania portów baz danych na zewnątrz w konfiguracji produkcyjnej
- `read_only: true` + `cap_drop: [ALL]` dla serwisów aplikacyjnych
- Skan obrazów: `docker scout cves` lub Trivy

---

## 6.4. Bezpieczeństwo warstwy AI

| Zagrożenie | Zabezpieczenie |
|---|---|
| Prompt injection (użytkownik próbuje zmienić instrukcje) | Sztywny prompt systemowy, dane użytkownika w osobnej sekcji, walidacja długości, odrzucanie treści sterujących |
| Wyciek danych osobowych do zewnętrznego API | Do Groq trafiają wyłącznie zanonimizowane dane (wiek, waga, cel) — bez imienia, e-maila, adresu |
| Halucynacje wartości odżywczych | AI **nie generuje planu** — plan pochodzi z solvera; AI tylko wyjaśnia |
| Nadużycie kosztowe / DoS | Rate limit, limit tokenów w odpowiedzi, timeout 15 s |
| Porady medyczne | Klauzula w prompcie systemowym i w UI; odmowa odpowiedzi na pytania medyczne (leki, choroby) |

---

## 6.5. Checklista przed oddaniem

- [ ] Żaden sekret nie występuje w repozytorium ani w historii commitów
- [ ] Wszystkie endpointy modyfikujące dane wymagają uwierzytelnienia
- [ ] Każdy endpoint z parametrem `:id` ma test negatywny „cudzy zasób → 403/404”
- [ ] Rate limiting działa na wszystkich wrażliwych trasach (zweryfikowane testem)
- [ ] Helmet włączony we wszystkich serwisach, CSP nie jest w trybie report-only
- [ ] CORS ograniczony do konkretnych domen
- [ ] Webhook Stripe weryfikuje podpis i jest idempotentny
- [ ] Błędy w produkcji nie ujawniają stack trace ani szczegółów bazy
- [ ] `npm audit` bez podatności High/Critical
- [ ] Raport OWASP ZAP bez alertów High; alerty Medium opisane i uzasadnione
- [ ] Hasła: bcrypt ≥ 12 rund, zweryfikowane w bazie (hash zaczyna się od `$2b$12$`)
- [ ] Logi nie zawierają haseł, tokenów ani nagłówków autoryzacji
