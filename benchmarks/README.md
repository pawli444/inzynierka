# Instancje badania porównawczego — I-036

Pomiar tras NN i NN + 2-opt ma osobny [raport I-088](routing-report.md) z danymi
i poleceniem odtworzenia. Poniższa instrukcja dotyczy algorytmów jadłospisu.
[Pilotaż I-041](hybrid-report.md) porównuje cztery warianty w budżecie 4 s
i mierzy wpływ granicy funkcji celu na etap MILP.

Harness badania zgodny z [metodyką §4.5](../plan/04-optymalizacja-badanie.md):
generator S1–S10, runner MILP/GA/greedy, rozgrzewka, wspólny pomiar i ewaluacja,
zapis CSV/PostgreSQL oraz ponowny import po przerwaniu. Raporty i wykresy opisuje
[instrukcja I-037](reporting.md); strojenie należy do I-038, końcowe badanie do I-039.

Po zastosowaniu patcha w repozytorium na Linuxie (2026-11-10) potwierdzono
rzeczywisty zapis CSV/PostgreSQL, idempotentny import i wykrywanie konfliktów
testem integracyjnym na lokalnym PostgreSQL 16. Przeszło również 125 testów
jednostkowych, sprawdzanie typów i lint oraz krótki pilot CSV S2/S8.

## Generowanie

Z katalogu głównego repozytorium, po instalacji zależności:

```bash
npm run benchmark:instances -- --split tuning
npm run benchmark:instances -- --split evaluation
```

Każde polecenie tworzy 50 instancji: 10 scenariuszy × 5 niezależnie zasianych
menu/profili. Domyślne pliki to `benchmarks/instances/tuning.json` oraz
`benchmarks/instances/evaluation.json`; wygenerowane pliki są ignorowane w Git.
Pliki wynikowe nie są nadpisywane. Można podać `--instances 10`, `--seed pilot-v1`
oraz `--out /tmp/pilot-tuning.json`. Minimum to pięć instancji na scenariusz.
Te same argumenty i wersja generatora dają identyczną zawartość pliku.

## Dane i kontrola poprawności

- S1/S3: 100 posiłków, S2/S4–S7/S10: 300, S8: 50, S9: 500; kategorie są równoliczne.
- Cele kcal, budżety, alergeny S6, dieta S7 i korytarz S10 pochodzą z planu.
  Pola `pricePln` oraz `weeklyBudgetPln` przechowują **grosze**, zgodnie z domeną.
- Menu ma kontrolowany rozrzut kcal ±45% względem udziału danej kategorii;
  udziały białka i tłuszczu też są zróżnicowane. Energia jest zgodna z makro
  (4/4/9 kcal/g, błąd zaokrąglenia poniżej 0,02 kcal).
- S1–S7, S9, S10 zawierają cztery bezpieczne posiłki na kategorię, z których
  utworzono świadectwo: 7 dni × 5 slotów, maksymalnie dwa użycia posiłku.
  Mają kcal w granicy ±1,5% i małe wahania makro; świadectwo jest sprawdzane
  wspólnym `evaluatePlan` oraz filtrami diety/alergenów, na rzeczywistych danych menu.
- S8: każdy posiłek kosztuje co najmniej 800 groszy. Dolna granica kosztu
  dowolnego planu wynosi co najmniej 35 × 800 = 28000 > 25000 groszy.
  Niewykonalność nie zależy od wyniku heurystyki.
- Osobne seedy pochodzą z krotki: wersja generatora, master seed, split,
  scenariusz, indeks instancji. Makro profilu i menu różnią się między instancjami.
  Zapisany SHA-256 obejmuje profil, reguły oraz całe menu; nie zawiera czasu generacji.

To dane syntetyczne z celowo zapewnioną wykonalnością, a nie próbka rzeczywistej
oferty cateringu. Wbudowane bezpieczne posiłki mogą ułatwiać zadanie i wpływać na
porównanie metod. W pracy trzeba opisać to ograniczenie; wykonalność nie oznacza
znanego optimum, a brak znalezionego planu przez algorytm nie oznacza niewykonalności.

## Wejście do runnera

```ts
import {
  benchmarkSolverInput,
  generateBenchmarkInstance,
} from '../services/recommendations-service/src/benchmark/instances.ts';

const instance = generateBenchmarkInstance({
  scenarioId: 'S2',
  split: 'tuning',
  instanceIndex: 0,
});
const { profile, mealPool, rules } = benchmarkSolverInput(instance);
const result = await optimizer.solve(profile, mealPool, {
  rules,
  seed: 'separate-solver-run-seed',
  timeLimitMs: 10_000,
});
```

`benchmarkSolverInput` waliduje instancję i zwraca świeżą kopię profilu, reguł
oraz pełnej puli po filtrach twardych. Nie przycina Top-N, nie włącza fallbacku
i nie przekazuje świadectwa ani dowodu do solvera. Każda metoda powinna otrzymać
osobną kopię tych samych danych. Kolejność jest stała; identyfikatory, nazwy i
pozycje posiłków nie oznaczają wprost przynależności do świadectwa.

Seedy danych i seedy uruchomień solverów to osobne wielkości. Runner zapisuje
oba, hash danych i faktycznego wejścia po filtrowaniu, wersję kodu, konfigurację
oraz sprzęt. Niezależnie ocenia każdy plan na kanonicznych danych wejściowych,
sprawdza zgodność algorytmu i nie przejmuje jego deklarowanych metryk.
Brak kandydata oznacza `null` dla wszystkich metryk jakości. Błędne deklaracje
wykonalności są zapisywane jako `ERROR`; proces kończy się wtedy kodem 1.

Weryfikacja generatora:

```bash
npm test -- services/recommendations-service/__tests__/benchmark-instances.unit.test.ts
npm run typecheck
npm run lint
```

## Pilot i pełne przebiegi

Krótki pilot bez połączenia z bazą, 60 zapisanych pomiarów i 90 rozgrzewek:

```bash
npm run benchmark -- --scenarios all --instances 1 --runs 2 --time-limit-ms 1000 --storage csv --out benchmarks/pilot/all-scenarios.csv
```

Pilot na `tuning` służy sprawdzeniu narzędzia. Jedna instancja i dwie próby
nie pozwalają wyciągać wniosków statystycznych ani wybierać zwycięzcy.
Wynik tego pilota i ograniczenia opisuje [pilot-i036.md](pilot-i036.md).

Do I-038 można przekazać konfigurację GA przez `--ga-config tuning.json`, np.
`{"populationSize":100,"crossoverRate":0.85,"mutationRate":0.03}`. Pozostałe
parametry mają jawne wartości domyślne zapisane w każdym rekordzie. Seed solvera
i limit pochodzą z runnera; plik konfiguracji nie może ich nadpisać.

Po zamrożeniu parametrów w I-038 końcowe badanie I-039 ma osobne przebiegi:

```bash
npm run benchmark -- --scenarios all --split evaluation --purpose final --runs 30 --out benchmarks/results-10s.csv
npm run benchmark -- --scenarios all --split evaluation --purpose final --runs 30 --time-limit-ms 4000 --out benchmarks/results-4s.csv
```

Każdy przebieg daje 10 × 5 × 3 × 30 = 4500 rekordów. Może trwać wiele godzin.
Nie uruchomiono go w ramach I-036, bo wcześniej trzeba ukończyć strojenie.
`--pool top-n` jest osobnym wariantem do badania wpływu przycięcia; domyślny
wariant `full` przekazuje każdej metodzie tę samą pełną pulę po filtrach twardych.

## Rozgrzewka, czas i awarie

Metody działają kolejno. Każda para (instancja, metoda) ma własny stały worker.
MILP raz ładuje WASM i wywołuje ten sam solver, GA używa tego samego rdzenia
`genetic-core.ts`, a baseline klasy `GreedyOptimizer`. Trzy pierwsze wywołania
w tym workerze są odrzucane. Nie tworzymy nowego workera dla każdego pomiaru.

`solveTimeMs` to wspólna miara czasu ściennego **wewnątrz workera**, od wejścia
do zwrócenia wyniku: obejmuje budowę modelu/kontekstu, filtrowanie solvera i jego
pracę. Nie obejmuje uruchomienia workera, IPC, sieci, dysku, zapisu bazy ani
niezależnej ewaluacji przez runner. `nativeSolveTimeMs` zachowuje oryginalny czas
metody, a `transportTimeMs` dodatkowo obejmuje komunikację z workerem.
Nie należy mieszać tych trzech miar. Limit natywny ma rozdzielczość pełnych sekund
ze względu na GLPK; domyślnie wynosi 10 s dla każdej metody.

Watchdog ma dodatkową sekundę na obsługę wyniku. Gdy zabije worker, nie znamy
wewnętrznego czasu ani kandydata: `timingKind=watchdog-elapsed`,
`nativeSolveTimeMs=null`, status `TIMEOUT`. Po restarcie runner ponawia rozgrzewkę;
`warmupCompleted` pozwala odróżnić skuteczne rozgrzanie od serii awarii.
Kontrola awaryjnego przerwania jest osobnym, oznaczonym eksperymentem:

```bash
npm run benchmark -- --scenarios S9 --instances 1 --runs 1 --time-limit-ms 1000 --hard-timeout-ms 1 --purpose watchdog-check --storage csv --out benchmarks/pilot/watchdog.csv
```

Rekordów `watchdog-check` nie wolno używać w porównaniu jakości i czasu metod.
`FEASIBLE` po natywnym limicie jest poprawnym wynikiem; historia GA i powód stopu
trafiają do `diagnostics`. S8 jest wykrywany przez wspólny precheck kosztu;
nie jest dowodem zdolności samego GA do rozstrzygania niewykonalności.

## Panel administratora

Ekran `/admin/benchmarks` pokazuje zapisane pomiary oraz mediany według
algorytmu. Filtry obejmują scenariusz, algorytm i sesję. Bez wskazania sesji
podsumowanie wybiera najnowszą pasującą sesję. Mediana czasu obejmuje wszystkie
próby, a mediana Z obejmuje rozwiązania dopuszczalne. Gdy ich brakuje, mediana
Z ma wartość `null`.

Po migracji recommendations istniejący CSV można dodać poleceniem
`npm run benchmark:import -- --csv ścieżka/do/results.csv`. Jeśli plik ma
rozszerzenie `.csv.gz`, użyj rozpakowanej kopii. Panel czyta te same pomiary
z PostgreSQL i działa również w kontenerze z systemem plików tylko do odczytu.
Test integracyjny sprawdza zgodność listy i median z danymi w archiwum I-034.

Przycisk **Uruchom pomiar** wykonuje krótki przebieg demonstracyjny na osobnym
identyfikatorze sesji. Używa jednej instancji syntetycznej, trzech rozgrzewek
i jednego pomiaru dla każdej metody. Redis pozwala uruchomić jedną demonstrację
naraz i przechowuje status przez dobę. Pomiary pozostają w PostgreSQL także
po wygaśnięciu statusu. Odświeżenie panelu zachowuje podgląd aktywnego pomiaru.
Po przerwaniu procesu wykonane pomiary pozostają
dostępne, a zadanie przechodzi w stan przerwania po wygaśnięciu blokady.
Pełny protokół badawczy uruchamia polecenie CLI opisane poniżej.

## PostgreSQL i odtwarzanie wyników

Domyślny tryb `both` wymaga CSV i PostgreSQL. Baza to `recommendations`, tworzona
przez istniejący skrypt infrastruktury. Adres połączenia pochodzi z
`BENCHMARK_DATABASE_URL` albo z lokalnych `POSTGRES_PASSWORD`/`POSTGRES_PORT`.
Hasła i adres połączenia nie trafiają do rekordów ani manifestu.

```bash
npm run db:migrate:recommendations
npm run benchmark -- --scenarios S2,S8 --instances 1 --runs 2 --time-limit-ms 1000 --out benchmarks/results-db-pilot.csv
npm run benchmark:import -- --csv benchmarks/results-db-pilot.csv
```

Migrację wersjonuje Prisma. Harness zapisuje parametryzowanym zapytaniem `pg`
do `BenchmarkRun`; kolumny pozwalają filtrować sesję/metodę/status, a `record`
zawiera pełne metryki, konfigurację, diagnostykę i sprzęt. Powtórzenie importu
identycznego ID i rekordu jest idempotentne; zmiana treści pod tym samym ID jest
odrzucana. Konflikt innego ID dla tego samego pomiaru chroni indeks unikalny.

CSV jest synchronizowany na dysk przed insertem. Po błędzie zapisu runner
zatrzymuje się; nie udaje atomowości pliku i bazy. Import uzupełnia brakujący
wiersz po awarii. Kolejne uruchomienie wymaga nowej nazwy pliku — nie nadpisuje
istniejących wyników. Manifest `<plik.csv>.manifest.json` zapisuje stan sesji
(`running`, `complete`, `complete-with-errors`, `failed`, `interrupted`).
SIGINT/SIGTERM zachowuje zakończone pomiary i zatrzymuje dalsze wywołania.

Wersję kodu opisują commit, `codeDirty` oraz SHA-256 zawartości źródeł, schematów
i lockfile, uwzględniający też nowe pliki. `codeDirty=null` oznacza niedostępne
polecenie Git, nie czyste repozytorium. CPU, RAM, system i Node są zapisywane
w każdym rekordzie. Nie obejmuje to obciążenia innych procesów — końcowe badanie
trzeba wykonać w kontrolowanych warunkach na jednym opisanym sprzęcie.

Test integracyjny stosuje migrację do własnego losowego schematu, zapisuje te
same wyniki do CSV i bazy, sprawdza ponowny import oraz konflikty treści.
Nie resetuje danych users/menu. Po uruchomieniu PostgreSQL testowego:

```bash
npm run test:integration -- services/recommendations-service/__tests__/benchmark.integration.test.ts
```

Obsługuje `TEST_RECOMMENDATIONS_DATABASE_URL`, ogólne `TEST_DATABASE_URL` albo
domyślną testową bazę na porcie 5433. Test potwierdzono na Linuxie po uruchomieniu
`docker compose -f docker-compose.test.yml up -d --wait postgres-test`;
test wymaga dostępu do lokalnego portu PostgreSQL poza sandboxem.
