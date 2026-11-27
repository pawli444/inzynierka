# EPIC-04 - ⭐ Silnik optymalizacji i badanie porównawcze

**Faza:** 2 (tydzień 12–23) · **Kamień milowy:** M2 · **Estymata:** ~128 h · **Serwis:** recommendations-service (3004)

> **To jest rdzeń pracy dyplomowej.** Epik realizuje wymóg „przetestowane zostaną co najmniej
> 2 algorytmy optymalizacji, porównane pod względem czasu działania, jakości rozwiązania
> i zgodności z wymaganiami użytkownika; zaimplementowany zostanie lepszy z nich”.
>
> **Kolejność wynika z zależności.** W szczególności I-030 (ewaluator)
> musi powstać **przed** jakimkolwiek solverem - bez wspólnej miary porównanie jest bezwartościowe.

Podstawa teoretyczna: [../04-optymalizacja-badanie.md](../04-optymalizacja-badanie.md)

---

### I-030 - Ewaluator planu (wspólna funkcja oceny)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 8 h · **Zależności:** I-014, I-023

> **Pisz to jako pierwsze.** Bez wspólnej, niezależnej od algorytmu funkcji oceny nie da się
> uczciwie porównać MILP i GA - każdy zwracałby wynik we własnej skali.

**Cel:** jedna funkcja `evaluatePlan(plan, profile)` oceniająca dowolny plan, niezależnie od
tego, który algorytm go wygenerował.

**Zadania:**
- [x] Struktura danych planu (`MealPlanCandidate`) niezależna od solvera
- [x] `calorieMape` - średni bezwzględny błąd procentowy kalorii per dzień
- [x] `macroMape` - MAPE dla białka, węglowodanów i tłuszczu
- [x] `totalCost` - suma cen tygodniowych
- [x] `diversityScore` - unikalne posiłki / liczba slotów **oraz** entropia Shannona
- [x] `constraintViolations` - lista naruszeń z typem i wielkością
- [x] `feasible` - czy wszystkie ograniczenia twarde spełnione
- [x] `objectiveValue` - **znormalizowana** wartość funkcji celu z wagami z konfiguracji
- [x] Konfigurowalne wagi $w_1, w_2, w_3$ i tolerancje przez ENV

**Kryteria akceptacji:**
- [x] Testy jednostkowe na ręcznie policzonych przykładach (min. 8 przypadków)
- [x] Plan idealny pod względem kcal i makro → `objectiveValue = w2 × koszt / budżet`
- [x] Przy identycznych kcal i makro tańszy poprawny plan ma niższe `objectiveValue`
- [x] Plan z alergenem → `feasible = false` i wpis w `constraintViolations`
- [x] Funkcja jest **czysta** - brak dostępu do bazy, brak efektów ubocznych
- [x] Pokrycie ≥ 95 %

---

### I-031 - Algorytm zachłanny (baseline i fallback)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 6 h · **Zależności:** I-030

> Bez baseline'u nie da się wykazać, że MILP i GA cokolwiek wnoszą. Recenzent zapyta o to
> niemal na pewno. Pełni też rolę awaryjnego fallbacku w produkcji.

**Cel:** najprostszy działający generator planu - punkt odniesienia dla obu metod.

**Zadania:**
- [x] Dla każdego slotu: wybierz posiłek o kaloryczności najbliższej pozostałemu budżetowi / liczbę pozostałych slotów
- [x] Uwzględnienie podziału kalorii między sloty (śniadanie 25 %, II śniadanie 15 %, obiad 30 %, przekąska 10 %, kolacja 20 %)
- [x] Filtrowanie alergenów przed wyborem (ograniczenie twarde)
- [x] Unikanie powtórzeń w obrębie dnia
- [x] Interfejs `Optimizer` wspólny dla wszystkich trzech implementacji: `solve(profile, mealPool, options) → { plan, solveTimeMs, feasible }`
- [x] Pomiar czasu wykonania

**Kryteria akceptacji:**
- [x] Na wykonalnym przykładzie bazowym zwraca plan 7 × 5 w < 50 ms; dla pozostałych przypadków jawnie raportuje brak poprawnego planu
- [x] Plan nie zawiera alergenów użytkownika (test właściwościowy, 200 losowych profili)
- [x] Implementuje wspólny interfejs `Optimizer`
- [x] Każdy kandydat przechodzi `evaluatePlan`; do fallbacku dopuszczony wyłącznie wynik z `feasible = true`

---

### I-032 - Content-based filtering (przygotowanie puli posiłków)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 10 h · **Zależności:** I-030

**Cel:** przefiltrowana i spersonalizowana pula posiłków wejściowych dla solvera.

**Zadania:**
- [x] **Filtrowanie twarde:** alergeny, typ diety, nielubiane składniki, `isAvailable = false`
- [x] Budowa wektora cech posiłku: `[kcal_norm, %białka, %węgli, %tłuszczu, cena_norm, tagi one-hot]`
- [x] Budowa wektora preferencji z profilu; historia zamówień wzbogaca go dopiero, gdy istnieje
- [x] Podobieństwo kosinusowe, ranking
- [x] Zróżnicowana pula do 40/kategorię: 20 CBF + 5 tanich + 5 białko/kcal + 5 z różnych przedziałów kcal + 5 losowych (§4.8)
- [x] Najpierw filtry twarde, potem deduplikacja, uzupełnienie puli, stabilne remisy po ID; zapis seeda i wersji doboru
- [x] Identyczna pula dla każdej metody; wyłączanie przycięcia w podstawowym benchmarku
- [x] **Zabezpieczenie:** liczba posiłków po filtrach twardych ≥ `ceil(7/Rmax)` w każdej kategorii, czyli 4 przy `Rmax=2`; mniejsza pula → `INSUFFICIENT_MEALS`
- [x] Liczebność to tylko warunek konieczny; przy braku rozwiązania po top-N rozszerzenie do pełnej puli w pozostałym limicie czasu
- [x] Cache wektora preferencji w Redis

> Pełna pula jest już zwracana obok puli Top-N; retry w pozostałym limicie zostanie
> podłączony w kaskadzie I-035, ponieważ to warstwa strategii zarządza czasem solverów.

**Kryteria akceptacji:**
- [x] **Zero fałszywych negatywów przy alergenach** - test właściwościowy na 500 losowych kombinacji
- [x] Użytkownik wegański dostaje wyłącznie posiłki z tagiem `VEGAN`
- [x] Pomiar wpływu top-N na czas, jakość i wykonalność; przy równych kategoriach 300 → 5×40 = 200 kandydatów
- [x] Pula 4 posiłków na kategorię nie jest automatycznie odrzucana za rzekomy zakaz powtórzeń
- [x] Powtórzenie tych samych danych/konfiguracji/seeda zwraca te same unikalne ID; pule obejmują też wysokokaloryczne posiłki
- [x] Za mała pula → 422 z komunikatem, nie 500

Odbiór 24.11.2026. Harness I-036 wykonał 72 sparowane próby dla puli 300 i 200.
W limicie 2 s MILP uzyskał 16/24 planów na pełnej puli i 24/24 po przycięciu.
Raport zawiera czasy, statusy, różnice Z i surowe dane. [Pomiar](../../benchmarks/i032-top-n/README.md).

---

### I-033 - Solver MILP (glpk.js)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 16 h · **Zależności:** I-032

**Cel:** dokładne rozwiązanie zadania optymalizacji metodą programowania całkowitoliczbowego.

**Zadania:**
- [x] Integracja `glpk.js`; **przed implementacją** proof-of-concept na instancji 3 posiłki × 2 dni
- [x] Budowa zmiennych binarnych $x_{i,d,s}$ tylko dla dozwolonych par (kategoria posiłku = slot)
- [x] Funkcja celu Z identyczna z ewaluatorem: średnie względne odchylenia kcal/makro i koszt jako część budżetu
- [x] **Linearyzacja wartości bezwzględnej** przez zmienne $p^+, p^-$ i równanie bilansowe
- [x] Ograniczenia C1–C9 wg [04-optymalizacja-badanie.md §4.2](../04-optymalizacja-badanie.md)
- [x] `tmlim`: 10 s w badaniu podstawowym, 4 s w wariancie aplikacyjnym; odebranie GLP_FEAS/GLP_OPT i niezależna ewaluacja kandydata
- [x] Bez obietnicy przerywania MIP flagą JS; natywny limit, margines na wynik, awaryjny watchdog całej operacji 8 s
- [x] Rozróżnienie statusów: `OPTIMAL`, `FEASIBLE` (przerwane limitem), `INFEASIBLE`, `TIMEOUT`
- [x] Mapowanie rozwiązania solvera → struktura `MealPlanCandidate`
- [x] Uruchamianie w `worker_threads` - solver nie może blokować event loopa
- [x] Logowanie rozmiaru modelu (liczba zmiennych, ograniczeń) i czasu

**Kryteria akceptacji:**
- [x] Na instancji o znanym optimum solver zwraca dokładnie to optimum (test jednostkowy)
- [x] Scenariusz S8 (celowo niedopuszczalny) → status `INFEASIBLE` + komunikat wskazujący, które ograniczenie nie może być spełnione
- [x] Przekroczenie limitu czasu nie zawiesza requestu - zwraca najlepsze rozwiązanie lub fallback
- [x] Solver działający 10 s **nie blokuje** innych żądań do serwisu (test równoległy)
- [x] Przerwanie limitem z poprawnym incumbentem zwraca FEASIBLE; brak kandydata nie jest zamieniany w fikcyjny plan
- [x] Na bazowych wykonalnych instancjach S1–S7 znajduje poprawny plan; każdy zwrócony plan przechodzi `evaluatePlan`, timeout jest odrębnym wynikiem pomiaru

Odbiór 24.11.2026. MILP wyznaczył poprawny plan dla pierwszej instancji
ewaluacyjnej każdego scenariusza S1–S7. Powtórna ewaluacja dała zero naruszeń.
Podczas natywnego solve S10 trwającego 10,042 s serwis odpowiedział HTTP 200
na 40 żądań `/health`. Najdłuższa odpowiedź trwała 44,6 ms. Statusy i czasy
są w [raporcie](../../testing/reports/i033-milp-validation.json), a próbę można
odtworzyć przez [skrypt](../../scripts/verify-milp-isolation.ts).

---

### I-034 - Algorytm genetyczny

**Etykiety:** `backend` `research` `P0` · **Estymata:** 18 h · **Zależności:** I-031, I-032

**Cel:** metaheurystyczne rozwiązanie tego samego zadania - druga metoda do porównania.

**Zadania:**
- [x] Reprezentacja chromosomu: wektor 35 genów, gen losowany z puli **właściwej kategorii** (poprawność strukturalna z konstrukcji)
- [x] Ta sama funkcja Z i C1–C9 co MILP; kary za naruszenia oraz selekcja z pierwszeństwem osobników dopuszczalnych (§4.3)
- [x] Inicjalizacja: losowa + 10 % osobników z heurystyki zachłannej (seeding)
- [x] Selekcja turniejowa ($k = 3$)
- [x] Krzyżowanie jednorodne ($p_c$ z konfiguracji)
- [x] Mutacja przez podmianę posiłku w obrębie kategorii ($p_m$ z konfiguracji)
- [x] **Mutacja ukierunkowana:** 20 % mutacji celuje w dzień o największym odchyleniu kalorycznym
- [x] Elityzm (3 najlepsze osobniki przechodzą bez zmian)
- [x] Trzy warunki stopu: max generacji, stagnacja (60 generacji bez poprawy), deadline sprawdzany między generacjami; 10 s badawczo, 4 s jako metoda główna aplikacji
- [x] **Deterministyczny generator losowy z ziarnem** (`seedrandom`) - powtarzalność testów i badania
- [x] Rejestrowanie historii zbieżności (best/avg fitness per generacja) do wykresu
- [x] Uruchamianie w `worker_threads`

**Kryteria akceptacji:**
- [x] Elityzm nie pogarsza najlepszego osobnika według porządku dopuszczalność → naruszenia → Z
- [x] Ten sam seed i stały budżet generacji, bez stopu zegarowego → identyczny wynik
- [x] Każdy gen zawsze wskazuje posiłek właściwej kategorii (test właściwościowy, 1000 mutacji)
- [x] Test operatorów osobno: selekcja, krzyżowanie, mutacja
- [x] Historia zbieżności eksportowalna do CSV
- [x] Dla bazowej instancji S2 znajduje poprawny plan w budżecie aplikacyjnym 4 s na opisanym sprzęcie; raportuje także nieudane próby

Odbiór 24.11.2026. Próba I-036 na bazowej instancji S2 dała 5/5 poprawnych
planów GA w limicie 4 s. Najwolniejszy wynik trwał 1710,20 ms. Raport
zawiera również licznik nieudanych prób i dane sprzętu. [Pomiar](../../benchmarks/i034-s2/README.md).

---

### I-035 - Interfejs strategii i wybór algorytmu przez konfigurację

**Etykiety:** `backend` `P0` · **Estymata:** 4 h · **Zależności:** I-031, I-033, I-034

**Cel:** przełączanie solvera bez zmiany kodu - kluczowe dla demonstracji na obronie.

**Zadania:**
- [x] `OptimizerFactory` wybierająca implementację wg `OPTIMIZER_STRATEGY` (`milp` / `genetic` / `greedy`)
- [x] Możliwość wymuszenia algorytmu parametrem żądania (tylko dla roli ADMIN)
- [x] Kaskada po timeout/awarii: najlepszy poprawny kandydat → inna metoda → greedy, tylko w pozostałym limicie całej generacji 8 s
- [x] FEASIBLE z metody głównej jest poprawnym wynikiem; fallback nie jest konieczny dla samego braku dowodu optimum
- [x] Potwierdzone `INFEASIBLE` pełnej puli po filtrach twardych → 422 bez próby rozwiązania identycznego modelu przez GA
- [x] Brak wyniku po top-N → rozszerzenie puli; brak wyniku przed terminem → 504 `OPTIMIZER_TIMEOUT`, nie fałszywy dowód niewykonalności
- [x] Niezależny `evaluatePlan` przed każdym zwrotem; brak akceptowania wyniku z naruszeniami twardymi
- [x] Flaga wyłączająca fallback w benchmarkach
- [x] Zapis użytego algorytmu w polu `MealPlan.algorithm`
- [x] Log z informacją o zadziałaniu fallbacku

**Kryteria akceptacji:**
- [x] Zmiana `OPTIMIZER_STRATEGY` + restart → inny algorytm w odpowiedzi (pole `algorithm`)
- [x] Timeout bez kandydata uruchamia fallback tylko przy dostępnym czasie; poprawny wynik wraca do użytkownika, brak poprawnego wyniku daje 504
- [x] CLIENT nie może wymusić algorytmu parametrem (ignorowany lub 403)

> Rdzeń strategii I-035 jest gotowy. Od 2026-11-11 warstwa trwałego zapisu
> z I-045 zapisuje także `MealPlan.algorithm`. Warstwa HTTP nadal wymaga
> podłączenia w starszym stanie; obecnie I-045 wystawia API i ma testy HTTP
> odmowy wymuszenia metody przez CLIENT. Pełny zakres I-035 nie jest ponownie
> zamykany przez sam audyt.

---

### I-036 - Harness benchmarkowy

**Etykiety:** `research` `testing` `P0` · **Estymata:** 14 h · **Zależności:** I-035

**Cel:** powtarzalne, zautomatyzowane badanie porównawcze generujące dane do pracy.

**Zadania:**
- [x] Definicja S1–S10; min. 5 instancji/scenariusz, osobne tuning/evaluation, kontrola wykonalności wg §4.5
- [x] Generator syntetycznych menu o zadanym rozmiarze (100 / 300 / 500) z kontrolowanym rozrzutem
- [x] Runner: scenariusz × instancja × algorytm × N powtórzeń (domyślnie 30); narzędzie i pilot teraz, finalne użycie w I-039 po I-038
- [x] **Ocena każdego wyniku wspólnym `evaluatePlan`** - niezależnie od algorytmu
- [x] Zapis do tabeli `BenchmarkRun` **oraz** do `benchmarks/results.csv`
- [x] Rozgrzewka JIT przed pomiarem (odrzucenie pierwszych 3 uruchomień)
- [x] Pomiar czasu wyłącznie solvera (bez I/O bazy i sieci)
- [x] Ten sam limit 10 s i dane dla trzech metod; fallback wyłączony, top-N wyłączony w podstawowym porównaniu
- [x] Zapis seedów, parametrów, statusów, wersji kodu/danych i sprzętu; brak kandydata → metryki jakości null
- [x] `npm run benchmark -- --scenarios all --runs 30 --out results.csv`
- [x] Wyświetlanie postępu i szacowanego czasu; pełne badanie może trwać wiele godzin, najpierw wykonaj krótki pilot

**Kryteria akceptacji:**
- [x] Pilot obejmuje poprawne wyniki, timeout i brak rozwiązania; konfiguracja pełnego przebiegu 10 × min. 5 × 3 × 30 jest gotowa do użycia po strojeniu
- [x] `results.csv` zawiera wszystkie metryki z [§4.5](../04-optymalizacja-badanie.md)
- [x] Bez przerwania limitem MILP i greedy powtarzają wartość celu; czas wykonania nie musi być identyczny
- [x] Wyniki zapisane również w bazie; panel benchmarków jest osobnym rozszerzeniem I-052

> Implementacja harnessu I-036 jest gotowa: generator, stałe workery z rozgrzewką,
> pomiary bez I/O, niezależna kontrola wyników, CSV, adapter PostgreSQL, migracja
> Prisma, manifest sesji i idempotentny import po awarii. Domyślnie zapis CSV+DB;
> tryb offline wymaga jawnego `--storage csv`. Instrukcja: [benchmarks/README.md](../../benchmarks/README.md).
>
> Pilot tuning: 60 pomiarów S1–S10, limit 1 s, 1 instancja/scenariusz, 2 próby/metodę;
> 44 FEASIBLE, 10 TIMEOUT, 4 INFEASIBLE, 2 NO_FEASIBLE_PLAN, 0 ERROR.
> Osobny `watchdog-check` potwierdza awaryjne przerwanie wszystkich trzech metod.
> To weryfikacja narzędzia, nie końcowe badanie ani wybór algorytmu.
> Dane i sprzęt opisuje [pilot-i036.md](../../benchmarks/pilot-i036.md).
>
> **Zapis w rzeczywistym PostgreSQL potwierdzono na Linuxie 2026-11-10.**
> Po zastosowaniu patcha test integracyjny przeszedł na lokalnym PostgreSQL 16:
> zgodne rekordy CSV↔DB, dwukrotny import bez duplikatów i wykrywanie konfliktów.
> Przeszło 125 testów jednostkowych, sprawdzanie typów i lint; dodatkowy pilot
> S2/S8 zapisał sześć pomiarów bez błędów. Test bazy wymagał uruchomienia poza
> sandboxem. Nie uruchomiono końcowego evaluation przed strojeniem I-038.

---

### I-037 - Generator raportu i wykresów

**Etykiety:** `research` `docs` `P0` · **Estymata:** 8 h · **Zależności:** I-036

**Cel:** gotowe tabele i wykresy do wklejenia do pracy dyplomowej.

**Zadania:**
- [x] `npm run benchmark:report` - wczytanie CSV, agregacja
- [x] Statystyki opisowe per (scenariusz, algorytm): mediana, średnia, odchylenie std., min, max, p95
- [x] Wykres 1: boxplot czasu działania per algorytm i scenariusz
- [x] Wykres 2: boxplot `objectiveValue`
- [x] Wykres 3: krzywa zbieżności GA (best/avg fitness vs. generacja)
- [x] Wykres 4: skalowalność - czas vs. rozmiar menu (100/300/500)
- [x] Wykres 5: różnorodność diety per algorytm
- [x] Eksport tabel w formacie markdown i LaTeX
- [x] Wykresy PNG w rozdzielczości ≥ 300 dpi (jakość druku)

**Kryteria akceptacji:**
- [x] `npm run benchmark:report` generuje 5 wykresów i 3 tabele w `benchmarks/report/`
- [x] Wykresy mają podpisy osi, legendy i jednostki
- [x] Tabele markdown wklejają się do pracy bez ręcznych poprawek

> I-037 wykonane i sprawdzone 2026-11-10: `benchmark:report`, pięć PNG o nominalnym
> DPI 320 oraz trzy tabele Markdown/LaTeX. Pilot S1–S10: 60 pomiarów; sprawdzono
> metadane DPI, zgodność źródeł, obsługę starszych CSV i odmowę nadpisania raportu.
> Przeszło 140 testów jednostkowych, lint i typecheck. Instrukcja i definicje
> statystyk: [benchmarks/reporting.md](../../benchmarks/reporting.md).
> To generator raportów; strojenie I-038 i końcowe badanie I-039 pozostają kolejnymi zadaniami.

---

### I-038 - Strojenie parametrów GA (grid search)

**Etykiety:** `research` `P0` · **Estymata:** 14 h · **Zależności:** I-036

**Cel:** uzasadniony dobór parametrów algorytmu genetycznego - osobny rozdział pracy.

**Zadania:**
- [x] Siatka: $p_c \in \{0{,}7; 0{,}85; 0{,}95\}$ × $p_m \in \{0{,}01; 0{,}03; 0{,}05; 0{,}10\}$ × populacja $\in \{50; 100; 150; 300\}$ = 48 kombinacji
- [x] 10 uruchomień na kombinację, na 3 scenariuszach w split=tuning; instancje i seedy rozłączne z evaluation
- [x] Metryki: odsetek poprawnych wyników, mediana Z wśród poprawnych, czas, generacje do zbieżności
- [x] Heatmapa jakości w funkcji $p_c$ i $p_m$
- [x] Analiza kompromisu jakość/czas dla rozmiaru populacji
- [x] Pilot wspólnych wag i granic C3–C5 tylko na tuning: wariant startowy i 0.45/0.10/0.45, kilka profili; brak traktowania kosztu jako tie-breaker
- [x] Porównanie konfiguracji wag według rzeczywistych błędów/kosztu/wykonalności, bez bezpośredniego porównywania Z liczonych z innymi wagami
- [x] Zapis wybranej konfiguracji jako domyślnej w `.env.example`

**Kryteria akceptacji:**
- [x] Raport z tabelą 48 kombinacji i uzasadnieniem wyboru
- [x] Heatmapa PNG gotowa do pracy
- [x] Wybrane parametry faktycznie ustawione jako domyślne w kodzie
- [x] Konfiguracja zamrożona i gotowa do finalnej oceny w I-039; brak uzależnienia ukończenia tuningu od wyników evaluation
- [x] Jedne zamrożone wagi i reguły obowiązują wszystkie metody oraz ewaluator

> Na zbiorze tuning wykonano 1440 prób GA dla 48 konfiguracji i 480 pomiarów
> kalibracji. Wybrano populację 300, krzyżowanie 0,70 i mutację 0,03. Zamrożono
> wagi 0,45/0,10/0,45 (kcal/koszt/makro) i granice C3–C5: ±8% kcal, co najmniej
> 85% celu białka i najwyżej 115% celu tłuszczu. Tabelę, wykresy i dane pomiarowe
> zawiera [raport I-038](../../benchmarks/tuning/report.md).

---

### I-039 - Analiza statystyczna i wnioski

**Etykiety:** `research` `docs` `P0` · **Estymata:** 12 h · **Zależności:** I-037, I-038

**Cel:** rzetelna, statystycznie uzasadniona odpowiedź na pytanie „który algorytm jest lepszy”.

> 2026-11-11: przygotowano analizę sparowanych agregatów instancji (`benchmark:analyze`),
> Shapiro–Wilk, Wilcoxon, efekt rangowo-dwuseryjny i korektę Holma.
> [Protokół i uruchomienie](../../benchmarks/analysis-protocol.md).
> Dodano `benchmark:final`: sekwencyjne pomiary 4 s/10 s, kontrolę kompletności,
> raporty i analizę, z trwałym statusem oraz logiem. Przed evaluation zapisano
> również regułę normalizacji punktów wymaganą przez §4.7; I-040 pozostaje otwarte.
> 2026-11-23: ukończono i zarchiwizowano 4500 pomiarów przy 4 s bez `ERROR`.
> Przebieg 10 s uruchomił się na tej samej wersji kodu. Metodyka i dane 4 s są
> w [częściowym rozdziale I-039](../../docs/thesis/badanie-porownawcze.md).
> Dla limitu 4 s wygenerowano też wykresy, testy parowane i interpretację H1–H5.
> 2026-11-24: przerwany przebieg 10 s wyłączono z analizy. Uruchomiono pełne
> ponowienie limitu 10 s z tym samym odciskiem źródeł. Sesja 4 s jest zachowana.
> **I-039 ukończone 2026-11-24.** Oba przebiegi mają po 4500 pomiarów bez
> `ERROR`, na tych samych 50 instancjach. Zweryfikowano raporty, wykresy 320 dpi,
> testy i odtworzenie bazy. [Rozdział i artefakty końcowe](../../docs/thesis/badanie-porownawcze.md).

**Zadania:**
- [x] Finalne uruchomienie narzędzia z I-036 na evaluation po zamrożeniu I-038; 10 scenariuszy × min. 5 instancji × 3 metody × 30 powtórzeń
- [x] Osobny przebieg przy 4 s obok podstawowego 10 s; oddzielne agregaty, bez fallbacku i bez strojenia do evaluation
- [x] Wygenerowanie finalnych tabel/wykresów narzędziem z I-037; pilot nie zastępuje końcowego badania
- [x] Test normalności rozkładów (Shapiro-Wilk)
- [x] Test istotności różnic: Wilcoxon signed-rank (lub t-Studenta przy normalności)
- [x] Wielkość efektu dobrana do testu i parowania instancji; założenia i definicja podane w raporcie
- [x] Weryfikacja hipotez H1–H5 z [§4.6](../04-optymalizacja-badanie.md)
- [x] Analiza zachowania na scenariuszach brzegowych (S8 niedopuszczalny, S9 skalowalność, S10 wąski korytarz)
- [x] Analiza powtarzalności GA (rozrzut między uruchomieniami) i jej konsekwencji dla UX
- [x] **Rzetelny opis wyników negatywnych** - jeśli hipoteza się nie potwierdziła, opisz to wprost
- [x] Rozdział `docs/thesis/badanie-porownawcze.md`

**Kryteria akceptacji:**
- [x] Każda hipoteza omówiona z danymi i ograniczeniami; test istotności tylko tam, gdzie ma sens, bez wymuszania rozstrzygnięcia
- [x] Testy parowane na agregatach niezależnych instancji, nie na 30 powtórzeniach tego samego menu udających niezależne problemy
- [x] Wnioski oparte na danych z `results.csv`, każda liczba w tekście ma pokrycie w danych
- [x] Opisane ograniczenia badania (walidacja zagrożeń dla trafności wyników)

---

### I-040 - Wybór i wdrożenie zwycięskiego algorytmu

**Etykiety:** `backend` `research` `P0` · **Estymata:** 4 h · **Zależności:** I-039

**Cel:** realizacja wymogu „zaimplementowany zostanie lepszy z algorytmów”.

> **I-040 ukończone 2026-11-24.** Dla budżetu 4 s GA znalazł 1350/1350
> dopuszczalnych planów na wykonalnych instancjach, a MILP 1199/1350.
> GA jest domyślny. Test HTTP potwierdza zarówno domyślny GA, jak i MILP na
> żądanie administratora. [ADR-008](../../docs/adr/ADR-008-default-optimizer.md).

**Zadania:**
- [x] Wybór na podstawie wariantu aplikacyjnego 4 s: poprawność i odsetek planów, przy remisie ocena z §4.7; wyniki 10 s opisane osobno
- [x] Tabela punktacji w dokumentacji
- [x] Ustawienie zwycięzcy jako `OPTIMIZER_STRATEGY` domyślnego
- [x] Zachowanie drugiego algorytmu w kodzie (przełączalny - demo na obronie)
- [x] ADR-008 dokumentujący decyzję i jej uzasadnienie

**Kryteria akceptacji:**
- [x] Decyzja udokumentowana liczbami, nie intuicją
- [x] Domyślna konfiguracja używa wybranego algorytmu
- [x] Przełączenie na drugi algorytm nadal działa (test)

---

### I-041 - Rozwiązanie hybrydowe: granica wyniku GA w MILP

**Etykiety:** `research` `P3` · **Estymata:** 8 h · **Zależności:** I-040

> Rozszerzenie. Jeśli starczy czasu - mocny argument na ocenę wyróżniającą.

**Cel:** połączenie szybkości metaheurystyki z dokładnością metody dokładnej.

**Zadania:**
- [x] GA generuje rozwiązanie w ograniczonym czasie (np. 1 s)
- [x] Wartość funkcji celu z GA jako ograniczenie górne w modelu MILP (cutoff)
- [x] Pomiar przyspieszenia MILP dzięki ograniczeniu przestrzeni przeszukiwania
- [x] Dodanie hybrydy jako czwartego wariantu w benchmarku
- [x] Analiza: czy hybryda bije obie metody osobno

**Kryteria akceptacji:**
- [x] Hybryda uwzględniona w `results.csv` i raporcie
- [x] Zmierzone i opisane przyspieszenie (lub jego brak)

[Raport](../../benchmarks/hybrid-report.md) obejmuje cztery warianty na 10
instancjach i sparowany pomiar kontrolny. W przyjętym limicie granica nie
przyspieszyła etapu MILP, a sam GA uzyskał lepszy lub równy wynik hybrydzie.

---

### I-042 - Re-optymalizacja z blokadą wybranych posiłków

**Etykiety:** `backend` `P2` · **Estymata:** 6 h · **Zależności:** I-040

**Cel:** użytkownik podmienia jeden posiłek, reszta planu dostosowuje się automatycznie.

**Zadania:**
- [x] Pole `isLocked` w `MealPlanItem`
- [x] `POST /api/v1/meal-plans/:id/reoptimize` z listą zablokowanych pozycji
- [x] Modyfikacje tylko DRAFT; zaakceptowany/zamówiony plan wymaga nowej kopii i ponownej akceptacji
- [x] W MILP: ustalenie $x_{i,d,s} = 1$ dla zablokowanych (fixed variables)
- [x] W GA: zablokowane geny wyłączone z mutacji i krzyżowania
- [x] `POST /api/v1/meal-plans/:id/items/:itemId/swap` - podmiana pojedynczego posiłku + re-optymalizacja reszty dnia
- [x] Zwrócenie porównania metryk przed/po (użytkownik widzi wpływ swojej zmiany)

**Kryteria akceptacji:**
- [x] Zablokowany posiłek pozostaje w planie po re-optymalizacji (test)
- [x] Re-optymalizacja jednego dnia trwa < 1 s
- [x] Zablokowanie wszystkich pozycji → plan bez zmian, brak błędu

Ukończono 2026-11-25. Pomiar pojedynczej podmiany z PostgreSQL i Redisem
na kontrolowanym katalogu dał mniej niż sekundę dla całego żądania HTTP.
Testy potwierdziły blokady w obu solverach oraz zachowanie zawartości planu
po zablokowaniu wszystkich pozycji. [Edycja szkicu](../../docs/plan-lifecycle.md#edycja-szkicu).
