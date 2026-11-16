# EPIC-11 — Bezpieczeństwo

**Faza:** 0–6 (praca ciągła, przegląd w tyg. 38–40) · **Kamień milowy:** M5 · **Estymata:** ~50 h

**Cel epiku:** systematyczne zabezpieczenie systemu i **udokumentowany audyt** — rozdział pracy
o bezpieczeństwie z raportem przed/po. Część zadań realizowana na bieżąco w epikach E02–E10;
tutaj domykamy je audytem i testami penetracyjnymi.

Podstawa: [../06-bezpieczenstwo.md](../06-bezpieczenstwo.md)

---

### I-110 — Hardening nagłówków i konfiguracji (wszystkie serwisy)

**Etykiety:** `security` `P0` · **Estymata:** 5 h · **Zależności:** I-006

**Zadania:**
- [x] Helmet z pełną CSP we wszystkich serwisach i na gatewayu
- [x] HSTS (`max-age=31536000`, `includeSubDomains`)
- [x] `x-powered-by` wyłączone wszędzie
- [x] CORS z whitelistą originów — **nigdy `*` przy `credentials: true`**
- [x] `express.json({ limit: '100kb' })` — ochrona przed payload DoS; delivery/akcje notifications mają ostrzejsze limity, import menu jawny wyjątek 1 MiB
- [x] Wyłączenie stack trace przy `NODE_ENV=production`
- [x] `trust proxy` skonfigurowane poprawnie (inaczej rate limit po IP nie działa za gatewayem)

**Kryteria akceptacji:**
- [x] `curl -I` pokazuje komplet nagłówków bezpieczeństwa
- [x] Żądanie z niedozwolonego originu → zablokowane przez CORS
- [x] Payload 1 MB → 413, nie crash
- [x] Rate limit poprawnie rozpoznaje IP klienta za gatewayem (test)

---

### I-111 — Audyt kontroli dostępu (IDOR)

**Etykiety:** `security` `P0` · **Estymata:** 8 h · **Zależności:** I-059, I-045

> Najczęstsza i najpoważniejsza podatność w aplikacjach tego typu. Skanery automatyczne
> **jej nie wykrywają** — wymaga ręcznej weryfikacji każdego endpointu.

**Zadania:**
- [x] Inwentaryzacja wszystkich endpointów z parametrem identyfikatora zasobu
- [x] Weryfikacja `requireOwnership` na każdym z nich
- [x] **Test negatywny dla każdego endpointu:** użytkownik A próbuje odczytać/zmodyfikować zasób użytkownika B
- [x] Weryfikacja tras administracyjnych (`requireRole('ADMIN')`)
- [x] Weryfikacja tras kuriera (`requireRole('COURIER')`)
- [x] Sprawdzenie, że `/internal/*` nie są osiągalne przez gateway
- [x] Tabela pokrycia w `security/access-control-audit.md`

**Kryteria akceptacji:**
- [x] Każdy endpoint z `:id` ma automatyczny test „cudzy zasób → 403/404”
- [x] Zero endpointów bez kontroli własności lub roli
- [x] Tabela audytu kompletna (endpoint / wymagana rola / kontrola własności / test)

---

### I-112 — Audyt uwierzytelniania i sesji

**Etykiety:** `security` `P0` · **Estymata:** 6 h · **Zależności:** I-011, I-017

**Zadania:**
- [x] Weryfikacja algorytmu JWT — odrzucenie tokenu z `alg: none` i `alg: HS256` podpisanego innym kluczem
- [x] Weryfikacja `exp`, `iat`, `iss`, `aud`
- [x] Test manipulacji `role` w payloadzie tokenu
- [x] Test reuse refresh tokenu → unieważnienie rodziny
- [x] Weryfikacja atrybutów cookie (`httpOnly`, `Secure`, `SameSite`)
- [x] Sprawdzenie unieważnienia sesji po zmianie hasła
- [ ] Weryfikacja liczby rund bcrypt w bazie produkcyjnej — narzędzie read-only gotowe, brak wykonanego odczytu produkcji

**Kryteria akceptacji:**
- [x] Token z `alg: none` → 401
- [x] Zmodyfikowany payload → 401
- [x] Cookie ma atrybuty z §2.8: Secure=true dla produkcji, lokalny dev/test HTTP dopuszcza false; Path zgadza się przy ustawianiu i usuwaniu
- [x] Zestaw testów w `libs/common/__tests__/security/auth.unit.test.ts`

---

> I-112 jest częściowe: kod JWT/sesji i testy gotowe; odczyt kosztów bcrypt
> z właściwej bazy produkcyjnej pozostaje do wykonania. Zob. [audyt](../../security/authentication-audit.md).

### I-113 — Audyt walidacji danych wejściowych

**Etykiety:** `security` `P0` · **Estymata:** 6 h · **Zależności:** I-010, I-024, I-045, I-055, I-066, I-075, I-089

**Zadania:**
- [x] Przegląd wszystkich endpointów `POST`/`PATCH`/`PUT` pod kątem walidatorów
- [x] Podejście whitelist: odrzucanie nieznanych pól w body
- [x] Weryfikacja braku `$queryRawUnsafe` / `$executeRawUnsafe` w kodzie (grep)
- [x] Testy z ładunkami: SQLi (`' OR 1=1--`), XSS (`<script>`), NoSQLi, path traversal, bardzo długie ciągi, wartości ujemne, przepełnienie liczbowe
- [x] Walidacja typów plików i rozmiaru przy imporcie CSV
- [x] Sanityzacja danych wyświetlanych w e-mailach (HTML injection)

**Kryteria akceptacji:**
- [x] Każdy endpoint modyfikujący dane ma walidator
- [x] Zero użyć surowego SQL z interpolacją
- [x] Zestaw testów fuzzingowych przechodzi bez błędów 500

> Audyt obejmuje 37 tras modyfikujących dane (także DELETE), testy HTTP
> oraz zapis i wyszukiwanie w PostgreSQL. Spis i dowody:
> [security/input-validation-audit.md](../../security/input-validation-audit.md).

---

### I-114 — Weryfikacja rate limitingu

**Etykiety:** `security` `P0` · **Estymata:** 4 h · **Zależności:** I-017, I-049

**Zadania:**
- [x] Weryfikacja limitów na wszystkich wrażliwych trasach (wg tabeli w [06-bezpieczenstwo.md](../06-bezpieczenstwo.md))
- [x] Licznik w **Redis** (nie w pamięci procesu) — działa przy wielu instancjach
- [x] Nagłówki `RateLimit-*` i `Retry-After`
- [x] Test: czy limit nie jest omijalny przez zmianę nagłówka `X-Forwarded-For`
- [x] Osobne limity dla operacji kosztownych (generowanie planu, czat AI)

**Kryteria akceptacji:**
- [x] Test automatyczny dla każdego limitu
- [x] Podmiana `X-Forwarded-For` nie omija limitu
- [x] Restart serwisu nie resetuje liczników (są w Redis)

> Wspólne liczniki, nagłówki, podszywanie się pod IP, współbieżność i odtworzenie
> instancji potwierdzono na rzeczywistym Redisie. Dodano brakujący limit rejestracji.
> Tryb awaryjny z I-047 i granice gwarancji opisuje
> [security/rate-limiting-audit.md](../../security/rate-limiting-audit.md).

---

### I-115 — Skanowanie OWASP ZAP

**Etykiety:** `security` `testing` `P0` · **Estymata:** 8 h · **Zależności:** I-110…I-114

**Cel:** udokumentowany audyt automatyczny — materiał do rozdziału pracy.

**Zadania:**
- [ ] Skan pasywny (`zap-baseline.py`) w CI przy każdym PR
- [ ] **Skan aktywny z uwierzytelnieniem** — konfiguracja kontekstu ZAP z tokenem JWT
  (bez tego skan sprawdzi tylko strony publiczne i nic nie znajdzie)
- [x] Skrypt uwierzytelniania i wykluczenie `/auth/logout` ze skanu — lokalny baseline; integracja z aktywnym skanem pozostaje otwarta
- [ ] Import definicji OpenAPI do ZAP (pełne pokrycie endpointów) — kompatybilność 63 operacji z wykluczonym logout potwierdzona na syntetycznym celu; import do działającej aplikacji pozostaje otwarty
- [ ] **Raport przed poprawkami** → naprawa → **raport po poprawkach**
- [ ] Uzasadnienie każdego pozostałego alertu Medium (fałszywy alarm / akceptowane ryzyko)
- [x] Zapis raportów HTML w `security/` — pierwszy lokalny smoke scan, nie raport końcowy

**Kryteria akceptacji:**
- [ ] Skan aktywny obejmuje endpointy chronione (widoczne w drzewie ZAP)
- [ ] Zero alertów High/Critical w raporcie końcowym
- [ ] Porównanie przed/po z liczbą alertów per kategoria
- [ ] Skan pasywny działa w CI i blokuje PR przy nowym alercie High

> I-115 pozostaje częściowe. Działa lokalny baseline z logowaniem, pozytywnym
> odczytem chronionej trasy i raportami HTML/JSON. Nie wykonano pełnego skanu
> aktywnego, importu OpenAPI ani porównania przed/po. Jest spis 64 zewnętrznych
> operacji i `audit:openapi` do sprawdzania kompletności specyfikacji.
> OpenAPI wszystkich 64 operacji przechodzi walidację i kontrolę zgodności
> z routerami. Działa agregacja `openapi:build` i test importera ZAP (63/63
> operacje, logout wykluczony). Izolowane siedem usług i trzy role przeszły
> 33 sprawdzenia HTTP oraz trzy pasywne baselines bez High/Medium/Low.
> Pełny import i aktywny skan działającej aplikacji pozostają otwarte.
> CI pozostaje wyłączone
> zgodnie z decyzją użytkownika. Zakres i instrukcja:
> [security/zap/README.md](../../security/zap/README.md).

---

### I-116 — Ręczne testy penetracyjne

**Etykiety:** `security` `P1` · **Estymata:** 6 h · **Zależności:** I-115

**Cel:** wykrycie podatności logiki biznesowej, których skanery nie znajdują.

**Zadania:**
- [ ] Wykonanie scenariuszy z tabeli w [07-testy-i-wydajnosc.md §7.6](../07-testy-i-wydajnosc.md)
- [ ] **Manipulacja ceną** — zamówienie ze zmienioną kwotą w body
- [ ] **Sfałszowany webhook Stripe** — próba potwierdzenia zamówienia bez płatności
- [ ] Eskalacja uprawnień (CLIENT → ADMIN)
- [ ] IDOR na wszystkich typach zasobów
- [ ] Race condition: dwa równoległe zamówienia z tego samego planu
- [ ] Prompt injection w czacie AI
- [ ] Nadużycie kosztowe: masowe generowanie planów
- [ ] Dokumentacja: podatność / wpływ / dowód / poprawka

**Kryteria akceptacji:**
- [ ] Wszystkie scenariusze wykonane i udokumentowane
- [ ] Każda znaleziona podatność naprawiona i pokryta testem regresyjnym
- [ ] Raport `security/manual-pentest.md` gotowy do włączenia do pracy

---

### I-117 — Bezpieczeństwo zależności i sekretów

**Etykiety:** `security` `P0` · **Estymata:** 3 h · **Zależności:** I-007

**Zadania:**
- [ ] `npm audit --audit-level=high` w CI (blokuje merge)
- [ ] Dependabot lub Renovate dla aktualizacji zależności
- [ ] `gitleaks` — skan **całej historii gita**, nie tylko HEAD
- [ ] GitHub secret scanning włączony
- [ ] Weryfikacja: żaden klucz API nie występuje w repo
- [ ] Skan obrazów Docker (Trivy lub `docker scout cves`)
- [ ] Rotacja wszystkich kluczy przed upublicznieniem repozytorium

**Kryteria akceptacji:**
- [ ] `gitleaks detect --source . --log-opts="--all"` → zero znalezisk
- [ ] Zero podatności High/Critical w zależnościach i obrazach
- [ ] `.env` nie występuje w żadnym commicie w historii

---

### I-118 — Bezpieczeństwo kontenerów i konfiguracja produkcyjna

**Etykiety:** `security` `infra` `P1` · **Estymata:** 4 h · **Zależności:** I-002

**Zadania:**
- [ ] `USER node` we wszystkich Dockerfile'ach (brak root)
- [ ] `read_only: true` + `cap_drop: [ALL]` dla serwisów aplikacyjnych
- [ ] Brak wystawiania portów baz danych w konfiguracji produkcyjnej
- [ ] Limity zasobów (`mem_limit`, `cpus`) — ochrona przed wyczerpaniem zasobów przez jeden serwis
- [ ] Obrazy przypięte do konkretnych wersji (nie `latest`)
- [ ] `docker-compose.prod.yml` z hardeningiem
- [ ] Konfiguracja TLS (nginx + certyfikat) dla wdrożenia

**Kryteria akceptacji:**
- [ ] `docker exec <serwis> whoami` → `node`, nie `root`
- [ ] Port 5432 niedostępny z zewnątrz w konfiguracji produkcyjnej
- [ ] System działa poprawnie z systemem plików tylko do odczytu
