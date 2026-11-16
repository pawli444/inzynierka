# I-115 — aktywny skan z JWT

16 listopada 2026 uruchomiono rzeczywisty ZAP na izolowanej aplikacji, osobno
jako CLIENT, ADMIN i COURIER. Każda rola otrzymała świeże siedem schematów bazy,
stan fixture i token wydany przez produkcyjny issuer. Specyfikację 64 operacji
wiązano z istniejącymi identyfikatorami zasobów; po wykluczeniu logout importer
potwierdził wszystkie 63 pozostałe operacje w historii działającej aplikacji.

## Odtworzenie

Wymagane Node/zależności projektu, wygenerowane klienty Prisma oraz obraz ZAP
przypięty digestem w zap-baseline.ts (polecenie pull w README).

```bash
docker compose -f docker-compose.test.yml up -d --wait
npm run openapi:build
npm run security:zap:active
docker compose -f docker-compose.test.yml down
```

Opcjonalnie `npm run security:zap:active -- --role=client` (także admin/courier).
NUTRIPLAN_ACTIVE_OUTPUT wskazuje nowy katalog raportów. Runner sam tworzy cel
na loopback; nie przyjmuje adresu do atakowania, danych produkcyjnych ani kluczy
zewnętrznych dostawców. [Fixture](application-fixture.md) określa dane i atrapy
integracji. Każdą rolę kończy usunięcie serwerów, własnych schematów i kluczy Redis.

## Metoda i zakres

- Obraz ZAP przypięty digestem; `-silent` wyłącza aktualizacje dodatków podczas
  uruchomienia. Polityka API-Minimal, siła LOW, dwa wątki, limit reguły 1 minuta,
  limit skanu 8 minut, twarde zatrzymanie kontenera po 10 minutach. Kontener:
  2 GiB, 2 CPU, JVM 1 GiB (pilot przed korektą korzystał z automatycznej sterty).
- Osobny nazwany kontekst ogranicza cel do `/api/v1/`. Replacer dołącza JWT tylko
  do dokładnego originu fixture. Preflight i kontrola po skanie wymagają 200
  na users/me. Import musi też potwierdzić poprawny chroniony odczyt właściwy
  dla roli (własny plan, administracja użytkownikami lub dzisiejsza trasa).
- Hook przekazuje contextId do importera przypiętej wersji ZAP, zachowując
  węzły ścieżek z parametrami. Podmienia przykłady tylko w tymczasowej kopii
  specyfikacji; oryginalne kontrakty pozostają bez danych konkretnej instancji.
- Logout jest usunięty ze specyfikacji skanu i wykluczony w kontekście.
  Login i generowanie planu są importowane, ale wykluczone z aktywnej fazy:
  blokady kont i koszt solvera mają osobne testy uwierzytelniania, I-114 i optymalizatora.
- Wyłącznie w fixture podniesiono budżet limiterów do 1 000 000. Liczniki nadal
  działają w Redis; argument konstruktora pozwala testowi podstawić fabrykę
  limiterów. Punkty startowe usług używają bez zmian produkcyjnych wartości.
  Brak opcji środowiskowej lub parametru HTTP wyłączającego limity. Testy I-114
  potwierdzają zwykłe progi, dodatkowy test fixture sprawdza licznik przy progu 200.
- ZAP oznacza żądania aktywne X-ZAP-Scan-ID. W evidence są liczniki według reguł,
  metod/ścieżek i kodów odpowiedzi, bez JWT. `activeRequests` liczy żądania z tym
  oznaczeniem; pozostałe próby importu/probe również są w zbiorczych statusach.
  Status 0 oznacza brak parsowalnej odpowiedzi, nie sukces ani HTTP 500.
- Wynik jest niekompletny przy brakach importu, 429, utracie JWT, braku aktywnych
  żądań na chronionych operacjach, przekroczeniu czasu lub niedokończonej regule.
  Sam licznik postępu 100% nie wystarcza. High lub niekompletny przebieg daje
  niezerowy kod wyjścia. Medium/Low są zachowywane do przeglądu, bez ignorowania.

Fixture korzysta z kontrolowanych dostawców, nie uruchamia workerów i nie bada
TLS ani produkcyjnych kontenerów. Uprawnienia w trakcie skanu odpowiadają danej
roli: 403 na operacji administracyjnej w przebiegu CLIENT jest prawidłową odmową.
Raport nie oznacza, że wszystkie role wykonały każdą operację z sukcesem.

## Przed poprawkami i po poprawkach

| Przebieg        | Żądania aktywne | High | Medium | Low | Info |
| --------------- | --------------: | ---: | -----: | --: | ---: |
| Pilot CLIENT    |            7674 |    0 |      0 |   1 |    2 |
| Końcowy CLIENT  |            7660 |    0 |      0 |   0 |    2 |
| Końcowy ADMIN   |            7646 |    0 |      0 |   0 |    2 |
| Końcowy COURIER |            7594 |    0 |      0 |   0 |    2 |

Łącznie po poprawkach: 22 900 oznaczonych żądań. Wszystkie wybrane reguły mają
stan Complete, import 63/63 i poprawny odczyt users/me przed/po.
Medium nie zgłoszono; nie ma alertów tego poziomu wymagających akceptacji ryzyka.

Low w pilocie (skrypt ZAP 100000) dotyczył 503 webhooka Stripe, ponieważ fixture
nie miała skonfigurowanego sekretu podpisu. Dodano losowy sekret **wyłącznie
środowiska testowego**. Niepodpisane zdarzenie daje teraz 400; test integracyjny
to potwierdza. Jest to poprawka konfiguracji fixture, bez rotacji kluczy użytkownika.

Równoległe, bezpośrednie próby HTTP ujawniły błąd klasyfikowania transportu:
nieznany charset, nieobsługiwane Content-Encoding i uszkodzony gzip dawały 500.
Wspólny normalizeError zwraca teraz odpowiednio 415, 415 i 400, bez stack trace
ani treści błędu biblioteki. Obsłużono także uszkodzony deflate i błędy rozmiaru/
przerwania odczytu; poprawny gzip nadal daje prawidłowy JSON.
[request-encoding-comparison.json](request-encoding-comparison.json) zawiera
wyniki przed/po. Te błędy wykryły dedykowane próby HTTP, a nie automatyczna
reguła ZAP; pokrywa je request-encoding.unit.test.ts. OpenAPI opisuje odpowiedź 415.

Porównanie obejmuje alerty i odpowiedzi protokołu. Liczba żądań może się zmieniać
przez dane/nonce i rozgałęzienia reguł; nie wyciągano wniosków o wydajności.

## Artefakty

- [Pilot CLIENT](reports/active-2026-11-16T13-52-57.376Z/client/report.html)
- [Końcowy CLIENT](reports/active-2026-11-16T14-02-37.188Z/client/report.html)
- [Końcowy ADMIN](reports/active-2026-11-16T14-02-37.188Z/admin/report.html)
- [Końcowy COURIER](reports/active-2026-11-16T14-02-37.188Z/courier/report.html)
- [Porównanie maszynowe](active-comparison.json)

Każdy katalog zawiera także JSON ZAP, summary z hashem specyfikacji i obrazu,
import-evidence, active-evidence (w tym surowy postęp reguł), probes i oczyszczoną
diagnostykę. JWT są usuwane przed zapisem. Nieudane próby konfiguracji narzędzia
zakończyły się błędem, nie zostały zaliczone do raportów bezpieczeństwa.

Pełne make test po zmianach API: 398 jednostkowych, 82 frontendu, 223 integracyjne
oraz build frontendu. Po dodaniu dodatkowej bramki kompletności reguł uruchomiono
ponownie wszystkie 400 testów jednostkowych i sprawdzono bramkę na wszystkich trzech zapisanych wynikach;
ponowiono też test integracyjny z negatywnym webhookiem. TypeScript i lint przechodzą.

I-115 pozostaje częściowe ze względu na świadomie wyłączone workflow CI.
Prace lokalne (kontekst, import, skan aktywny, poprawki i raporty) są wykonane
w opisanym zakresie. Produkcyjny odczyt bcrypt z I-112 nadal jest oddzielnie otwarty.

Konfigurację sprawdzono według oficjalnych dokumentacji:
[API Scan](https://www.zaproxy.org/docs/docker/api-scan/),
[Scan Hooks](https://www.zaproxy.org/docs/docker/scan-hooks/),
[Active Scan options](https://www.zaproxy.org/docs/desktop/ui/dialogs/options/ascan/).
