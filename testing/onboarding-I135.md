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

Używa syntetycznej konfiguracji Stripe, bez wywołań do dostawcy. Kontroluje
logowanie trzech ról przez prawdziwy gateway i users-service, zaimportowane menu,
OpenAPI oraz wejście Reacta i proxy API/Swagger uruchomione przez `make frontend`.
Nie wykonuje ponownie testu płatności ani całego badania solverów.

To kontener ze współdzielonym jądrem hosta, nie drugi komputer ani próba przez
niezależnego człowieka. Wyniku nie wolno utożsamiać z pełnym odbiorem I-135.

Ostatnia próba: [raport cold start](reports/i135-cold-f2e7e5bf-c950-49bd-a9b2-6fab6a5bab77.json)
— **PASS, 4 min 49 s**. W pustym, odizolowanym silniku Docker
przeszły instalacja zależności, `make up`, `make seed`, trzy logowania przez
gateway, menu, OpenAPI oraz frontend z proxy. Fikstura zakończyła sprzątanie;
nie pozostały jej kontenery ani wolumeny. Raport podaje zużycie szczytowe i zakres
testu, ale nadal nie jest testem osobnej maszyny ani ręcznego odbioru.

## Pozostały odbiór

Pozostają nieodhaczone kryteria w planie: uruchomienie na czystej maszynie
w <15 minut, przejście instrukcji przez osobę nieznającą projektu oraz pełne
potwierdzenie wszystkich poleceń README. Automatyczne próby i wcześniejsze
raporty testów wskazują wykonany zakres; nie zastępują brakującego odbioru.

Nie aktywowano SendGrid ani workflow. Tymczasowe browsery, biblioteki, PNG
podglądowe, cache Vite/Jest i pliki robocze z I-133/I-134 usunięto: **310,7 MiB**.
Oryginalne wolumeny projektu pozostały.
