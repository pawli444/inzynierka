# NutriPlan

Aplikacja do układania tygodniowej diety cateringowej oraz obsługi zamówień
i dostaw. Frontend jest napisany w React/TSX, backend w TypeScript. Projekt
zawiera też osobne badanie porównawcze algorytmów MILP, genetycznego i zachłannego.

Klient zakłada konto, uzupełnia profil żywieniowy i ograniczenia, generuje plan
7 dni × 5 posiłków, akceptuje go i składa zamówienie. Płatności działają w trybie
**testowym Stripe**. Administrator zarządza katalogiem, zamówieniami i trasami,
a kurier potwierdza dostawy. Czat i opis planu korzystają opcjonalnie z Groq;
wybór posiłków wykonują algorytmy, a wynik sprawdza niezależny walidator C1–C9.

![Strona główna działającego frontendu](docs/screenshots/home.png)

[Logowanie](docs/screenshots/login.png) ·
[Jak to działa](docs/screenshots/how-it-works.png) ·
[Architektura i 13 diagramów](docs/diagrams/README.md) ·
[API / Postman](docs/api-documentation.md) ·
[Materiały do pracy](docs/thesis/README.md)

Zrzuty pokazują rzeczywiste publiczne strony Reacta. Nie są dowodem wykonania
płatności ani wygenerowania planu; pochodzenie opisuje [manifest](docs/screenshots/manifest.json).

## Wymagania

- Linux lub WSL2; w WSL trzymaj repozytorium w katalogu Linuksa, np. `~/projects`.
- Node.js **24**, npm, Git, GNU Make, OpenSSL i curl. Przy nvm: `nvm install && nvm use`.
- Docker Engine/Desktop z działającym `docker compose` v2 i prawem uruchamiania kontenerów.
- Internet podczas instalacji i pierwszego budowania; klucze dostawców dla używanych integracji.
- Wolne miejsce na obrazy i cache budowania. Duży test od zera opisany poniżej
  wymaga co najmniej 12 GiB RAM; nie jest częścią zwykłego startu aplikacji.

Wszystkie dalsze polecenia wykonuj w głównym katalogu repozytorium.

## Klucze i konfiguracja

| Zmienna w `.env`                                                     | Kiedy potrzebna                                            | Skąd ją wziąć                                                          |
| -------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `SERVICE_TOKEN` | Zawsze                                                     | Generuje lokalny skrypt z następnej sekcji                             |
| `STRIPE_SECRET_KEY=sk_test_…`                                        | Gdy payments-service łączy się ze Stripe                   | Własny sandbox / tryb testowy w [Stripe](https://docs.stripe.com/keys) |
| `STRIPE_WEBHOOK_SECRET=whsec_…`                                      | Do potwierdzania płatności testowych przez lokalny webhook | Osobny sekret ze Stripe CLI; instrukcja poniżej                        |
| `GROQ_API_KEY`                                                       | Czat i narracja po zgodzie użytkownika                     | [GroqCloud → API Keys](https://console.groq.com/keys)                  |
| `ORS_API_KEY`                                                        | Rzeczywiste geokodowanie i wyznaczanie tras                | [Panel HeiGIT / ORS](https://playground.heigit.org/)                   |
| `SENDGRID_API_KEY`, `EMAIL_FROM`, `SENDGRID_DAILY_LIMIT`             | Dopiero gdy wybierzesz `EMAIL_TRANSPORT=sendgrid`          | Konto SendGrid, zweryfikowany nadawca i limit konta                    |

Groq i ORS nie blokują samego startu. Bez Groq czat nie wygeneruje odpowiedzi.
Dla demonstracji tras bez klucza ORS można jawnie ustawić `ORS_MOCK=true`;
wynik jest wtedy symulacją. Testy API płatności mogą działać lokalnie bez
klucza Stripe przy `STRIPE_MOCK=true` i `NODE_ENV=development` lub `test`.
Instrukcję zawiera [dokumentacja płatności](docs/payments-service.md#lokalne-testy-płatności).
Frontend przekierowuje do Checkout i nie potrzebuje klucza `pk_test_…`.
Pozostaw `EMAIL_TRANSPORT=mailhog`: wiadomości odbierze lokalny **Mailpit**.
Nazwy `mailhog` i `MAILHOG_*` zachowano dla zgodności konfiguracji.

Domyślną strategią generowania planu jest `genetic`. Wartość
`OPTIMIZER_STRATEGY` zapisana wcześniej w `.env` nadal obowiązuje. Administrator
może dla pojedynczego żądania wybrać MILP bez restartu.
[Decyzja i wyniki pomiarów](docs/adr/ADR-008-default-optimizer.md).

Klucze pozostają w ignorowanym `.env`; nie dodawaj ich do plików TSX ani zmiennych
`VITE_*`. Pełna lista ustawień znajduje się w [.env.example](.env.example).

## Uruchomienie deweloperskie krok po kroku

1. Pobierz kod i zainstaluj zależności:

   ```bash
   git clone https://github.com/pawli444/inzynierka.git
   cd inzynierka
   npm ci
   ```

2. Przygotuj konfigurację:

   ```bash
   test -f .env || cp .env.example .env
   ./scripts/generate-secrets.sh
   ```

   Skrypt uzupełnia tylko puste sekrety lokalne. Na początek pozostaw domyślne
   porty i transport Mailpit. W `.env` wybierz tryb płatności.

   - **Lokalne testy API:** ustaw `STRIPE_MOCK=true` i pozostaw puste
     `STRIPE_SECRET_KEY` i `STRIPE_WEBHOOK_SECRET`.
   - **Stripe Checkout w przeglądarce:** pozostaw `STRIPE_MOCK=false` i ustaw
     testowy `STRIPE_SECRET_KEY`. Sekret webhooka uzupełnia Stripe CLI według
     [instrukcji poniżej](#potwierdzanie-płatności-lokalnych).

3. Uruchom backend, migracje i dane demonstracyjne:

   ```bash
   make up
   make seed
   docker compose ps
   curl --fail http://localhost:8080/health
   ```

   `make up` najpierw uruchamia PostgreSQL, Redis i narzędzia lokalne, generuje
   pięć klientów Prisma i migruje **siedem baz**, następnie uruchamia osiem
   aplikacji backendowych. Nie trzeba ręcznie eksportować `DATABASE_URL`.
   `make seed` importuje 226 składników i 180 posiłków oraz tworzy trzy konta demo.
   Pierwsze budowanie wymaga pobrania zależności i trwa dłużej niż kolejne starty.

4. W drugim terminalu, w tym samym repozytorium, uruchom frontend:

   ```bash
   make frontend
   ```

   Otwórz **<http://localhost:5173>**. Ten terminal pozostaje zajęty przez Vite;
   `Ctrl+C` zatrzymuje frontend. Zmiany TSX odświeżają się automatycznie.
   Backend działa w kontenerach i po zmianie jego kodu wymaga ponownego `make up`.

| Adres                          | Zastosowanie                                                       |
| ------------------------------ | ------------------------------------------------------------------ |
| <http://localhost:5173>        | Aplikacja React                                                    |
| <http://localhost:8080/health> | Zdrowie gatewaya                                                   |
| <http://localhost:8080/docs/>  | Swagger UI: 95 publicznych operacji                                |
| <http://localhost:8025>        | Mailpit: lokalne wiadomości, także reset hasła                     |
| <http://localhost:8081>        | Adminer: serwer `postgres`, użytkownik `nutriplan`, hasło z `.env` |

Zatrzymanie backendu z zachowaniem danych: `make down`. Logi: `make logs`.
Konfiguracja deweloperska jest przeznaczona do lokalnej pracy.
Oddzielną instalację z TLS, migratorem, ograniczeniami kontenerów i kopiami opisuje
[instrukcja produkcyjna](docs/production.md).

## Konta demonstracyjne i pierwsze użycie

`make seed` tworzy `demo-client@nutriplan.local`, `demo-admin@nutriplan.local`
i `demo-courier@nutriplan.local`. Każde konto dostaje inne losowe hasło.
Odczytaj je lokalnie w **`.demo-accounts.json`**. Plik jest ignorowany przez Git i Docker
i ma uprawnienia 600. Nie ma wspólnego hasła wpisanego w repozytorium.

Seed kont działa wyłącznie w `development`/`test` i dla lokalnej bazy users.
Ponowne uruchomienie zachowuje hasła i role. Jeśli pod adresem demo istnieje inne
konto, skrypt odmówi jego zastąpienia. Możesz też samodzielnie zarejestrować
zwykłe konto klienta przez interfejs. Konta admina i kuriera nie powstają przez
publiczny formularz rejestracji.

Zaloguj się klientem, przejdź do profilu i uzupełnij dane oraz budżet tygodniowy,
a potem do planu posiłków. Wybierz przyszły tydzień zaczynający się w poniedziałek; pierwsza dostawa
musi być oddalona o co najmniej 48 godzin.
Plan może nie istnieć dla zbyt niskiego budżetu lub sprzecznych ograniczeń;
interfejs pokaże diagnozę. Do zamówienia potrzebny jest aktualny zaakceptowany
plan i adres. Administrator znajdzie katalog pod `/admin/menu`, a kurier swoją
trasę pod `/courier/route`.

Zmianę lub reset hasła wykonasz przez endpointy auth w Swaggerze: własne hasło
pod `/users/me/password`, reset przez `/auth/password-reset/request` i
`/auth/password-reset/confirm` z tokenem z wiadomości w Mailpit.
Jeśli zmienisz hasło demo, prywatny plik przestaje być jego aktualnym źródłem;
seed nie nadpisze zmiany. Profil/adresy wypełnia użytkownik, nie generator kont.

## Potwierdzanie płatności lokalnych

Po zainstalowaniu Stripe CLI i ustawieniu prawidłowego klucza testowego:

```bash
npm run stripe:setup
docker compose up -d --force-recreate payments-service
npm run stripe:listen
```

Pierwsze polecenie zapisuje osobny sekret webhooka w `.env`; drugie przekazuje go
kontenerowi. Listener pozostaw uruchomiony podczas płatności. Korzystaj z metod
płatności opisanych w [dokumentacji testowej Stripe](https://docs.stripe.com/testing).
Sam powrót przeglądarki z Checkout nie jest dowodem opłacenia zamówienia.
[Szczegóły integracji](docs/payments-service.md).

## Testy, badania i narzędzia

Podstawowa kontrola lokalna:

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run test:frontend
npm run build:frontend
npm run openapi:validate
npm run diagrams:check
```

`make up` generuje klientów Prisma potrzebnych typom i testom jednostkowym.
Same testy jednostkowe/frontendu nie potrzebują uruchomionego backendu.

Pełne testy backendu i integracji używają osobnego, usuwanego środowiska Docker,
bez prywatnych kluczy i bez danych użytkownika:

```bash
npm test
npm run test:integration
make test
npm run test:e2e -- --build
```

`make test` łączy backend, frontend i build frontendu. Playwright jest osobnym
zestawem. Pierwsze przygotowanie obrazów wymaga sieci, a cięższe próby potrzebują
więcej miejsca; scenariusze i raporty opisuje [testing/README.md](testing/README.md).
Workflow GitHub pozostają wyłączone.

Przed pełnym badaniem można obejrzeć opcje i wykonać mały pilot zapisujący wyłącznie CSV:

```bash
make bench
npm run benchmark -- --scenarios S1 --split tuning --instances 1 --runs 1 --warmups 3 --time-limit-ms 1000 --hard-timeout-ms 2000 --storage csv --out benchmarks/results-readme-pilot.csv
```

To pilot, nie nowe badanie końcowe. Pliki wynikowe nie są nadpisywane; przy
ponownym uruchomieniu wybierz nową nazwę. Badanie końcowe ma osobny protokół,
zamrożone parametry i PostgreSQL: [benchmarks/README.md](benchmarks/README.md).

Izolowany smoke k6 zapisuje też wykresy. Do przygotowania wykresów potrzebujesz
Pythona 3, modułu `venv` i pip. Przy pierwszym uruchomieniu przygotuj środowisko
Pythona, a potem uruchom test:

```bash
npm run benchmark:report:setup
make load
```

`make load` buduje aktualne obrazy i uruchamia osobny stos. [Opcje k6](load-tests/README.md).

Do lokalnego pasywnego testu ZAP najpierw uruchom API przez `make up`, a przy
pierwszym uruchomieniu pobierz przypięty obraz zgodnie z instrukcją ZAP.
Następnie `make zap` sprawdzi `/health`. [Przygotowanie ZAP](security/zap/README.md#uruchomienie-powtarzalnego-smoke-testu).

Nie uruchamiaj pełnego badania, E2E i obciążenia jednocześnie na jednym komputerze.

Weryfikacja nowych helperów migracji/seedu na osobnym, usuwanym PostgreSQL:

```bash
node --import tsx scripts/verify-dev-setup.ts
```

Wymaga lokalnego obrazu `nutriplan-postgres:16-patched` z `make up`.
Nie zastępuje sprawdzenia całej instrukcji przez osobę nieznającą projektu.

## Rozwiązywanie problemów

| Objaw                                            | Co sprawdzić / zrobić                                                                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Connection url is empty` / Prisma               | Uruchom `make up`; helper buduje i przekazuje URL. Samo `DATABASE_URL=…` w poprzedniej linii powłoki bez `export` nie przekazuje zmiennej procesowi npm.                                                                                    |
| `connection failed`, `ECONNREFUSED`              | `docker compose ps` i `make logs`; sprawdź, czy PostgreSQL/Redis są zdrowe i czy migracje się zakończyły.                                                                                                                                   |
| Nieprawidłowe hasło PostgreSQL po zmianie `.env` | Hasło zapisane w istniejącym wolumenie nie zmienia się od edycji pliku. Przywróć konfigurację zgodną z tą bazą albo wykonaj świadomą zmianę hasła w bazie.                                                                                  |
| Port 5432, 6379, 8080 lub 5173 jest zajęty       | Zatrzymaj poprzednią instancję. Porty infrastruktury można zmienić przez `POSTGRES_PORT`/`REDIS_PORT`; helper migracji/seedu uwzględnia port PostgreSQL. Zmiana portu gatewaya wymaga także aktualizacji proxy w `frontend/vite.config.ts`. |
| payments-service nie startuje                    | Do Stripe Checkout ustaw `STRIPE_SECRET_KEY=sk_test_…`. Do lokalnych testów API ustaw `STRIPE_MOCK=true` w środowisku `development` lub `test`.                                                                                             |
| Zamówienie nadal oczekuje na płatność            | Sprawdź `stripe:listen`, sekret webhooka i logi payments/orders; ponownie utwórz kontener po zmianie sekretu.                                                                                                                               |
| Czat bez odpowiedzi                              | Sprawdź `GROQ_API_KEY`, zgodę na przetwarzanie, dostępność modelu i limit dostawcy.                                                                                                                                                         |
| Geokodowanie/trasa nie działa                    | Sprawdź ORS, limity i adres; po wyczerpaniu limitu poczekaj. `ORS_MOCK=true` służy wyłącznie jawnej symulacji.                                                                                                                              |
| Wiadomość nie przychodzi na prawdziwą skrzynkę   | Domyślnie odbiera ją Mailpit pod portem 8025. SendGrid nie jest potrzebny do tej ścieżki.                                                                                                                                                   |
| Brak planu / 422 / 504                           | Przeczytaj diagnozę budżetu/ograniczeń; 504 oznacza brak poprawnego wyniku w limicie czasu, nie dowód braku rozwiązania.                                                                                                                    |

Po pracy zatrzymuj własne serwery i kontenery. Raporty E2E/k6 są w ignorowanych
katalogach `testing/e2e-results` i `testing/load-results`; po zachowaniu potrzebnych
wyników można usunąć własne niepotrzebne przebiegi. Nie usuwaj wolumenów bazy
w celu czyszczenia cache. [Backup i odtwarzanie](docs/production-backup.md).

## Struktura i dokumentacja

| Katalog                                         | Zawartość                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| `frontend/`                                     | React, TSX, formularze, role i interfejs klienta/admina/kuriera                      |
| `services/`                                     | Gateway oraz users, menu, recommendations, orders, payments, notifications, delivery |
| `libs/common`, `libs/contracts`, `libs/testing` | Wspólne mechanizmy, kontrakty i narzędzia testowe                                    |
| `data/`                                         | Deterministyczne dane posiłków i składników                                          |
| `benchmarks/`                                   | Protokół i wyniki badania algorytmów                                                 |
| `docs/`                                         | Instrukcje usług, ADR, OpenAPI i diagramy                                            |
| `testing/`, `security/`, `load-tests/`          | Testy, scenariusze i raporty weryfikacji                                             |
| `docker/`, `scripts/`                           | Obrazy, konfiguracja i narzędzia operacyjne                                          |
| `plan/`                                         | Cel, wymagania i uporządkowany backlog epików                                        |

[Plan projektu](plan/README.md) · [Backlog](plan/epiki/README.md) ·
[Metryki i monitoring](testing/observability-I126.md) ·
[Odporność i zdarzenia](docs/resilience.md) ·
[Analiza kosztów](docs/thesis/chmura-vs-lokalnie.md)

## Dane i licencja

Manifest projektu deklaruje **ISC**; [tekst i identyfikator licencji w SPDX](https://spdx.org/licenses/ISC.html).
Zależności zachowują własne licencje.

Katalog żywieniowy jest zbiorem badawczym MVP: zaokrąglone dane referencyjne
opracowano na podstawie ogólnych rekordów USDA FoodData Central, energię
ujednolicono regułą Atwatera, a ceny są syntetyczne. Nie jest to bieżący cennik
cateringu ani baza kliniczna. [Źródła, ograniczenia i odtworzenie danych](data/README.md).
