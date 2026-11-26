# I-135 — instrukcja uruchomienia i przygotowanie danych demo

Data: 2026-11-23. **Status: częściowe — przygotowanie i automatyczna weryfikacja.**
Nie potwierdzono jeszcze przejścia instrukcji przez osobę nieznającą projektu.

## Wykonany zakres

- Przepisano [README](../README.md) zgodnie z obecną aplikacją: role i funkcje,
  wymagania, klucze API, start, frontend, konta demo, webhook Stripe, testy,
  benchmarki, k6/ZAP, diagnoza błędów, struktura, deklaracja ISC i źródła danych.
- Dodano trzy [rzeczywiste zrzuty publicznych stron Reacta](../docs/screenshots/manifest.json).
  Nie pokazują fikcyjnych wyników solvera ani płatności; sprawdzono ich podglądy.
- `make up` uruchamia najpierw zależności, generuje pięć klientów Prisma
  i migruje wszystkie siedem baz, dopiero potem uruchamia aplikacje.
  `make frontend` uruchamia Vite w osobnym terminalu.
- `make seed` przekazuje jawny URL menu z aktualnym portem PostgreSQL, importuje
  dane i tworzy lokalne konta CLIENT/ADMIN/COURIER. Hasła są losowe i osobne,
  zapisane w ignorowanym `.demo-accounts.json` z uprawnieniami 600.
  Powtórzenie nie resetuje hasła, roli ani istniejącego konta.
- Narzędzie kont odrzuca tryb produkcyjny i zewnętrzny host bazy.
  Nie dodaje publicznego endpointu tworzenia administratorów. Użytkownik
  samodzielnie uzupełnia profil i adres; seed kont nie udaje gotowej sagi.
- Poprawiono metadane benchmarku: odwołanie do usuniętego `jest.config.js`
  zastąpiono rzeczywistym `jest.config.ts`. Bez tej zmiany pilot z instrukcji
  kończył się ENOENT jeszcze przed rozpoczęciem pomiarów.
- Migrator SQL raportuje bezpieczny kod błędu (np. SQLSTATE), bez URL i credentials.

## Sprawdzenia

1. [Osobny PostgreSQL](reports/i135-setup-b08d6b1c-e8c8-471b-8e9e-e10da54f544b.json):
   **PASS, 18,784 s**. Migracje siedmiu baz, import menu i trzy role, powtórny seed,
   niezmienione hashe haseł/role/datowanie, uprawnienia pliku, brak haseł w output,
   blokada produkcji, zewnętrznego hosta oraz kolizji istniejącego konta.
   Fikstura usuwa prywatny kontener/tmpfs i pliki z hasłami. Nie używa `.env`
   użytkownika ani jego wolumenów.
2. **40 testów / 5 zestawów benchmarku — PASS**:

   ```bash
   node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --selectProjects recommendations-service --testPathPatterns='benchmark.*\.unit\.test\.ts$' --no-cache
   ```

3. Pilot CLI: **3 zapisane wiersze, 0 błędów**, S1/tuning, jedna instancja,
   jedna próba pomiarowa i trzy rozgrzewki dla każdej metody, limit 1 s / watchdog 2 s.
   [CSV](reports/i135/results.csv) i [manifest](reports/i135/results.csv.manifest.json).
   To kontrola działania polecenia README, a nie nowe badanie końcowe I-039.
   Historycznych danych badania ani zamrożonych parametrów nie nadpisano.
4. `make help`, `make bench`, suche rozwinięcie `make up seed frontend`, sprawdzenie
   wszystkich lokalnych linków README, lint i pełna kontrola typów — **PASS**.
5. `npm run diagrams:check` — **PASS**; I-134 zachowuje zgodność po tych zmianach.
   `npm run openapi:validate` — **PASS**, 64/64 operacje, 16 dokumentów,
   2235 przykładów (operacje powtarzają się w agregacji i dokumentach serwisów).
6. Najnowsza weryfikacja trybu developerskiego [raport](reports/i135-setup-b3e96568-18b2-457d-a681-4cc21a29688c.json)
   — **PASS, 23,554 s** — dodatkowo odrzuca brak `NODE_ENV`, tryb produkcyjny
   i zewnętrzny host bazy. Osobny test [`.dockerignore`](reports/i135-dockerignore.json)
   — **PASS** — potwierdził, że prywatny plik kont demo nie trafia do obrazu.
7. Ponowna kontrola 2026-11-24 objęła 82 testy frontendu, jego kompilację
   do tymczasowego katalogu i sprawdzenie 13 par diagramów po przeglądzie źródeł.
   Smoke k6 ukończył 10 zakupów z lokalnym mockiem płatności.
   [Raport I-069](reports/i069-offline-purchase.json).
8. Po migracjach subskrypcji 2026-11-26 powtórzono udokumentowany test
   `node --import tsx scripts/verify-dev-setup.ts`. W 36,0 s potwierdził migracje
   siedmiu baz, seed menu i trzech kont demo oraz bezpieczeństwo ponownego seedu.
   Przeszły też 92 testy Reacta, kompilacja frontendu, `make wait`, `make bench`,
   pilot CSV na instancji S1, kontrola typów, lint i walidacja OpenAPI dla 95
   operacji. Wszystkie 23 lokalne linki w README prowadzą do istniejących plików
   lub katalogów.
   Standardowy runner integracyjny z losowaniem przeprowadził 287 testów oraz
   potwierdził pokrycie 95/95 operacji HTTP. Test zapisu benchmarku porównuje
   wiersze własnej sesji, dzięki czemu kolejność testów nie wpływa na pomiar.
   [Raport integracji](reports/i062-final-integration.json).
   [Raport migracji i seedu](reports/i135-setup-21eb0433-eace-4e95-9e08-32bf6c5d747f.json).

Pierwszy filtr testów przypadkowo łączył `.unit.test.ts$|benchmark`, przez co
uruchomił także integrację PostgreSQL bez bazy na porcie 5433: ten przypadek
zakończył się ECONNREFUSED. Nie przedstawiamy go jako poprawnej integracji.
Powyższe ponowienie wybiera wyłącznie jednostkowe zestawy benchmarku i przeszło.

Pierwsza próba fikstury baz zgłosiła brak bazy notifications (3D000) przy wcześniej
zbudowanym obrazie. Fikstura montuje teraz aktualny skrypt tworzenia siedmiu baz
z repozytorium tylko do odczytu. Poprawiona próba przeszła. W zwykłym `make up`
PostgreSQL jest budowany z aktualnego Dockerfile i tego samego skryptu.

## Pełny automatyczny start od zera

Weryfikację wykonuje istniejąca osłona cold z dodatkowym trybem:

```bash
node scripts/production/cold-check.ts --onboarding
```

Eksportuje wyłącznie źródła, uruchamia początkowo pusty silnik Docker w osobnym
kontenerze, instaluje Node/npm/Make/OpenSSL/Git i wykonuje `npm ci` oraz kroki
README. Nie montuje socketu hosta ani jego zależności, cache, envów i certyfikatów.
Magazyn Dockera ma tmpfs 7 GiB z kontrolą zużycia, workspace 2 GiB, a cały helper
limit 10 GiB RAM / 4 CPU i niezależny timeout. Wymaga 12 GiB RAM hosta.

Korzysta z `STRIPE_MOCK=true` i pustych pól klucza oraz sekretu webhooka.
Sprawdza logowanie trzech ról przez gateway i users-service, zaimportowane
menu, OpenAPI oraz wejście Reacta i proxy API/Swagger przez `make frontend`.
Konto demonstracyjne klienta generuje i akceptuje plan 7 dni × 5 posiłków.
Test wysyła lokalną płatność przez API, sprawdza jej kwotę i czeka, aż saga
zmieni stan zamówienia na `CONFIRMED`.

To kontener ze współdzielonym jądrem hosta, nie drugi komputer ani próba przez
niezależnego człowieka. Wyniku nie wolno utożsamiać z pełnym odbiorem I-135.

Rozszerzona próba z 2026-11-25 przeszła w **4 min 43 s**. Czas obejmuje
przygotowanie pustego silnika Docker, instalację zależności, `make up`,
`make seed`, trzy logowania, generowanie planu, potwierdzenie zamówienia
i start frontendu z proxy. Po zakończeniu liczba kontenerów i wolumenów
w silniku testowym wyniosła zero. [Raport próby](reports/i135-cold-ecee2672-3095-4335-a118-381863c5c4cc.json).

Ponowna próba z 2026-11-26, po dodaniu migracji subskrypcji, przeszła w
**7 min 10 s**. Potwierdziła logowanie wszystkich trzech ról, plan z 35
posiłkami, płatność lokalnym mockiem i stan `CONFIRMED`. Sprawdziła też
frontend Vite oraz jego proxy do API i Swaggera. Usunięto tymczasowy silnik
Dockera wraz z jego kontenerami i wolumenami.
[Raport ponownej próby](reports/i135-cold-9d49de52-5f6f-4e59-9d32-5379a875c1ae.json).

`make zap` po pobraniu przypiętego obrazu sprawdziło lokalne `/health`.
Odpowiedź miała status HTTP 200. Raport zawierał jeden wpis informacyjny,
zero Low, Medium i High. To pasywne sprawdzenie jednego adresu.

`npm run test:e2e -- --build` na wydaniu `2fae2fa` wykonało wszystkie trzy
scenariusze w Chromium bez ponowień. Świeży stos wykonał migracje, zarejestrował
klienta, potwierdził zamówienie po lokalnej płatności i pokazał dodany przez
administratora posiłek w menu klienta. Obrazy zbudowano w prywatnym silniku
Dockera z osobnym wolumenem roboczym. Runner usunął kontenery, obrazy sesji
i cache tego silnika.

Pierwsza próba `make load` w prywatnym Dockerze ujawniła błąd odczytu pliku
`0600` z danymi syntetycznymi. Kontener k6 używa teraz UID i GID użytkownika
Linuksa. Przy uruchomieniu jako root plik i katalog wyników dostają właściciela
`1000:1000`, a k6 zachowuje uprawnienia zwykłego użytkownika. Przed powtórką
potwierdzono odczyt pliku `0600` i zapis raportu przez rzeczywisty kontener.

Pełny scenariusz `smoke` k6 z poprawką przeszedł na świeżym projekcie Compose.
Obsłużył 95 żądań, potwierdził 8 z 8 zamówień i zaliczył wszystkie progi.
Dla CRUD odnotowano p95 = 168,3 ms i p99 = 440,8 ms. Skrypt zapisał wykresy
PNG oraz SVG. Przebieg wykorzystał bezpośrednio wewnętrzny runner wywoływany
przez `make load` i osobny eksport wykresów. Próba całego polecenia w zagnieżdżonym
silniku po poprawce przekroczyła limit czasu podczas startu stosu. W obu próbach
użyto lokalnego mocka płatności i usunięto kontenery testowe.

## Pozostały odbiór

W aktualnym środowisku deweloperskim ponownie potwierdzono `make wait`,
`make bench`, lokalne uruchomienie frontendu i bramy API, walidację OpenAPI
oraz kompilację produkcyjną frontendu. Chromium sprawdziło również wejście
bez konta na ekran informacji o usłudze i kalkulator. To dodatkowe sprawdzenia
lokalne na maszynie z istniejącymi zależnościami.

Do odbioru pozostaje uruchomienie na czystej maszynie w <15 minut, przejście
instrukcji przez osobę nieznającą projektu oraz pełne potwierdzenie poleceń
README, w tym procedury ze Stripe CLI na własnym koncie testowym.

Nie aktywowano SendGrid ani workflow. Tymczasowe browsery, biblioteki, PNG
podglądowe, cache Vite/Jest i pliki robocze z I-133/I-134 usunięto: **310,7 MiB**.
Oryginalne wolumeny projektu pozostały.
