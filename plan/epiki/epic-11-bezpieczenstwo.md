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
- [x] **Skan aktywny z uwierzytelnieniem** — konfiguracja kontekstu ZAP z tokenem JWT
  (bez tego skan sprawdzi tylko strony publiczne i nic nie znajdzie)
- [x] Skrypt uwierzytelniania i wykluczenie `/auth/logout` ze skanu — lokalny baseline i aktywny skan z JWT
- [x] Import definicji OpenAPI do ZAP — 63/63 operacje działającej aplikacji, logout jawnie wykluczony; zakres aktywnej fazy opisany w raporcie
- [x] **Raport przed poprawkami** → naprawa → **raport po poprawkach**
- [x] Uzasadnienie każdego pozostałego alertu Medium (fałszywy alarm / akceptowane ryzyko)
- [x] Zapis raportów HTML w `security/` — pilot i końcowe raporty trzech ról

**Kryteria akceptacji:**
- [x] Skan aktywny obejmuje endpointy chronione (widoczne w drzewie ZAP)
- [x] Zero alertów High/Critical w raporcie końcowym
- [x] Porównanie przed/po z liczbą alertów per kategoria
- [ ] Skan pasywny działa w CI i blokuje PR przy nowym alercie High

> I-115 pozostaje częściowe: workflow CI są wyłączone zgodnie z decyzją użytkownika.
> Lokalnie wykonano aktywny skan JWT dla trzech ról na siedmiu usługach,
> import 63 operacji (logout wykluczony) i 22 900 oznaczonych żądań po poprawkach,
> bez High/Medium/Low. Naprawiono klasyfikację błędów kodowania żądań (500 → 415/400).
> Raport precyzuje podniesiony budżet limiterów, wyłączenia aktywnej fazy,
> kontrolowane integracje i oddzielne dowody HTTP. Odczyt produkcyjnego bcrypt
> z I-112 nadal otwarty. [Raport](../../security/zap/active-scan.md).

---

### I-116 — Ręczne testy penetracyjne

**Etykiety:** `security` `P1` · **Estymata:** 6 h · **Zależności:** I-115

**Cel:** wykrycie podatności logiki biznesowej, których skanery nie znajdują.

**Zadania:**
- [x] Wykonanie scenariuszy z tabeli w [07-testy-i-wydajnosc.md §7.6](../07-testy-i-wydajnosc.md)
- [x] **Manipulacja ceną** — zamówienie ze zmienioną kwotą w body
- [x] **Sfałszowany webhook Stripe** — próba potwierdzenia zamówienia bez płatności
- [x] Eskalacja uprawnień (CLIENT → ADMIN)
- [x] IDOR na wszystkich typach zasobów
- [x] Race condition: dwa równoległe zamówienia z tego samego planu
- [x] Prompt injection w czacie AI
- [x] Nadużycie kosztowe: masowe generowanie planów
- [x] Dokumentacja: podatność / wpływ / dowód / poprawka

**Kryteria akceptacji:**
- [x] Wszystkie scenariusze wykonane i udokumentowane
- [x] Każda znaleziona podatność naprawiona i pokryta testem regresyjnym
- [x] Raport `security/manual-pentest.md` gotowy do włączenia do pracy

> Wykonano 2026-11-16: dziesięć grup prób przez HTTP na izolowanym środowisku
> siedmiu serwisów, ze standardowymi limitami. Nowych podatności w tych próbach
> nie stwierdzono; dodano regresję. [Raport i ograniczenia](../../security/manual-pentest.md).
> I-115 nadal częściowe (CI wyłączone); ten status nie został zmieniony.

---

### I-117 — Bezpieczeństwo zależności i sekretów

**Etykiety:** `security` `P0` · **Estymata:** 3 h · **Zależności:** I-007

**Zadania:**
- [ ] `npm audit --audit-level=high` w CI (blokuje merge)
- [x] Dependabot lub Renovate dla aktualizacji zależności
- [x] `gitleaks` — skan **całej historii gita**, nie tylko HEAD
- [ ] GitHub secret scanning włączony
- [x] Weryfikacja: żaden klucz API nie występuje w repo
- [x] Skan obrazów Docker (Trivy lub `docker scout cves`)
- [ ] Rotacja wszystkich kluczy przed upublicznieniem repozytorium

**Kryteria akceptacji:**
- [x] `gitleaks detect --source . --log-opts="--all"` → zero znalezisk
- [x] Zero podatności High/Critical w zależnościach i obrazach
- [x] `.env` nie występuje w żadnym commicie w historii

> Częściowo wykonane 2026-11-16. Dodano lokalne skany npm/Gitleaks/Trivy,
> instalator narzędzi, konfigurację Dependabot i regresję błędów skanera.
> Gitleaks: 0 nierozstrzygniętych znalezisk po pięciu dokładnych wyjątkach
> dla danych syntetycznych; szablony `.env.example` są dozwolone.
> Końcowy skan wszystkich 12 obrazów i npm: 0 High/Critical; bramka lokalna przechodzi.
> Poprawiono helper PostgreSQL i libpq Adminera; MailHog zastąpiono Mailpit,
> z zachowaniem zgodności lokalnego `.env`. Wszystkie 224 integracje przechodzą.
> CI, GitHub secret scanning i rotacja kluczy pozostają otwarte.
> [Wyniki, dowody i ograniczenia](../../security/dependency-audit.md).

---

### I-118 — Bezpieczeństwo kontenerów i konfiguracja produkcyjna

**Etykiety:** `security` `infra` `P1` · **Estymata:** 4 h · **Zależności:** I-002

> Ukończono 2026-11-16 w obowiązkowym wariancie lokalnym z certyfikatem
> developerskim (§8.5 planu). Pełny stos ośmiu aplikacji i workerów przeszedł
> przepływy HTTPS z readonly: konto, profil, optymalizacja, zamówienie,
> płatność i dostawa. Migracje siedmiu baz wykonują się przed startem aplikacji.
> Potwierdzono `whoami=node`, prywatne porty baz, limity i przypiętą bazę Node.
> Dostawcy w teście są kontrolowani: Stripe przez rzeczywisty SDK z lokalnym
> HTTPS, ORS mock, e-mail noop. Publiczna domena pozostaje opcjonalnym I-131;
> nie odhaczono późniejszych zadań I-130/I-131.
> [Kryteria i dowody](../../security/production/system-verification.md).
> [Uruchomienie](../../security/production/README.md),
> [TLS](../../security/production/tls.md),
> [ograniczenia kontenerów](../../security/container-hardening.md).

**Zadania:**
- [x] `USER node` we wszystkich aplikacyjnych Dockerfile'ach, migratorze i szablonie (infrastruktura używa własnych kont systemowych)
- [x] `read_only: true` + `cap_drop: [ALL]` dla serwisów aplikacyjnych
- [x] Brak wystawiania portów baz danych w konfiguracji produkcyjnej
- [x] Limity zasobów (`mem_limit`, `cpus`) — ochrona przed wyczerpaniem zasobów przez jeden serwis
- [x] Obrazy przypięte do konkretnych wersji (nie `latest`)
- [x] `docker-compose.prod.yml` z hardeningiem
- [x] Konfiguracja TLS (nginx + certyfikat) dla wdrożenia

**Kryteria akceptacji:**
- [x] `docker exec <serwis> whoami` → `node`, nie `root`
- [x] Port 5432 niedostępny z zewnątrz w konfiguracji produkcyjnej
- [x] System działa poprawnie z systemem plików tylko do odczytu
