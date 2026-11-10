# Pilot I-036 — 2026-11-10

Sprawdzono generator, pełny runner i zapis CSV. Nie jest to końcowe badanie
porównawcze z I-039. Nie przeprowadzono jeszcze strojenia I-038.

## Konfiguracja i pochodzenie danych

```bash
npm run benchmark -- --scenarios all --instances 1 --runs 2 --time-limit-ms 1000 --storage csv --out benchmarks/pilot/all-scenarios.csv
```

- Split: `tuning`; master seed: `nutriplan-benchmark-v1`; generator: `synthetic-v1`.
- 10 scenariuszy × 1 instancja × 3 metody × 2 próby = 60 pomiarów.
- Dodatkowo 90 odrzuconych rozgrzewek, po trzy w tym samym workerze co pomiary.
- Pula pełna po filtrach twardych, bez Top-N i bez fallbacku.
- Limit natywny każdej metody 1000 ms, watchdog 2000 ms.
- Sesja: `06df3a9e-e2c4-40e3-beb9-291e4a65e225`.
- Commit bazowy: `904893204777c5d26829f70fc0e7c6a4ef204f31`, z niezatwierdzonymi zmianami.
- Hash źródeł w momencie uruchomienia:
  `7bd28653349daa83e591c7581c646d4250c66bce20e508cb7f731e5f59320cd7`.

Sprzęt zgłoszony przez środowisko: Intel Core i5-12450H, 12 procesorów logicznych,
16616558592 bajtów RAM, Linux x64 / WSL2 `6.18.54.1-microsoft-standard-WSL2`,
Node `v24.21.0`. Czas całej sesji z rozgrzewką i zapisem: około 84,4 s.
Nie kontrolowano obciążenia sprzętu jak w końcowym eksperymencie.

Surowe wyniki i manifest znajdują się w `benchmarks/pilot/` kopii roboczej;
są także dostarczone w osobnym archiwum `inzynierka-i036-pilot.zip`.
Pliki wynikowe są ignorowane w Git. Każdy wiersz zawiera seed instancji, seed
solvera, SHA-256 danych i wejścia, pełne parametry GA, sprzęt i diagnostykę.

## Kontrola wyników

| Metoda | FEASIBLE | TIMEOUT | INFEASIBLE | NO_FEASIBLE_PLAN | ERROR |
| ------ | -------: | ------: | ---------: | ---------------: | ----: |
| MILP   |        8 |      10 |          2 |                0 |     0 |
| GA     |       18 |       0 |          2 |                0 |     0 |
| Greedy |       18 |       0 |          0 |                2 |     0 |
| Razem  |       44 |      10 |          4 |                2 |     0 |

Każdy z 44 zaakceptowanych planów został oceniony niezależnym ewaluatorem
na kanonicznych posiłkach z puli. Brak kandydata nie ma metryk jakości — pola
te są puste w CSV (`null` po odczycie). Wszystkie pomiary miały trzy zakończone
rozgrzewki. Greedy powtórzył wartość celu na tych samych instancjach; MILP
ma dodatkowy test powtarzalnego, potwierdzonego optimum na małej instancji
bez przerwania limitem.

S8 zwrócił kosztowy dowód niewykonalności w prechecku MILP i GA; greedy
nie znalazł dopuszczalnego planu. To oczekiwany brak wyniku, a nie błąd harnessu.
Timeouty MILP przy 1 s są poprawnymi wynikami pilota. Nie są podstawą wniosku
o przewadze GA: finalne limity wynoszą osobno 10 s i 4 s, a pilot ma zbyt mało
niezależnych instancji i powtórzeń.

## Awaryjne przerwanie

```bash
npm run benchmark -- --scenarios S9 --instances 1 --runs 1 --time-limit-ms 1000 --hard-timeout-ms 1 --purpose watchdog-check --storage csv --out benchmarks/pilot/watchdog.csv
```

Osobna sesja `78dd1047-92f6-4cf3-b078-77fa2f160308` zapisała trzy TIMEOUT
(MILP, GA, greedy), bez odzyskanego kandydata i bez fikcyjnych metryk jakości.
Czas ma oznaczenie `watchdog-elapsed`. Te pomiary sprawdzają przerwanie workera;
nie wolno ich agregować z porównaniem metod.

## Weryfikacja bazy

Prisma potwierdził poprawność schematu `BenchmarkRun`. Test integracyjny
stosuje wersjonowaną migrację w losowym schemacie testowym i sprawdza identyczne
rekordy CSV/PostgreSQL, dwukrotny import bez duplikatów i odrzucenie konfliktu
treści. Próba uruchomienia zatrzymała się przed utworzeniem schematu na
`connect EPERM 127.0.0.1:5433`. Nie potwierdzono rzeczywistego zapisu do bazy;
to był pozostały warunek pełnego zamknięcia I-036 podczas przygotowania patcha.

Po zastosowaniu patcha w `/home/pawli/projects/inzynierka` na Linuxie
(2026-11-10) uruchomiono lokalny PostgreSQL 16 z `docker-compose.test.yml`.
Test integracyjny uruchomiony poza sandboxem przeszedł: zapisano sześć rekordów
do CSV i PostgreSQL, potwierdzono ich zgodność, dwukrotny import bez duplikatów
i odrzucenie zmienionej treści pod tym samym ID.

```bash
npm run test:integration -- services/recommendations-service/__tests__/benchmark.integration.test.ts
```

Przeszło także 125 testów jednostkowych, `npm run typecheck` i `npm run lint`.
Dodatkowy pilot S2/S8 na rzeczywistych workerach zapisał sześć pomiarów bez
błędów do `benchmarks/pilot/linux-verification.csv` wraz z manifestem.
Wyniki tego sprawdzenia nie zastępują końcowego badania I-039.
