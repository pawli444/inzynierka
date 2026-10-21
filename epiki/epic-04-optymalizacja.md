# EPIC-04 — ⭐ Silnik optymalizacji i badanie porównawcze

**Faza:** 2 (tydzień 6–10) · **Kamień milowy:** M2 · **Estymata:** ~110 h · **Serwis:** recommendations-service (3004)

> **To jest rdzeń pracy dyplomowej.** Epik realizuje wymóg „przetestowane zostaną co najmniej
> 2 algorytmy optymalizacji, porównane pod względem czasu działania, jakości rozwiązania
> i zgodności z wymaganiami użytkownika; zaimplementowany zostanie lepszy z nich”.
>
> **Kolejność issues jest istotna i nie należy jej zmieniać.** W szczególności I-030 (ewaluator)
> musi powstać **przed** jakimkolwiek solverem — bez wspólnej miary porównanie jest bezwartościowe.

Podstawa teoretyczna: [../04-optymalizacja-badanie.md](../04-optymalizacja-badanie.md)

---

### I-030 — Ewaluator planu (wspólna funkcja oceny)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 8 h · **Zależności:** I-013, I-022

> **Pisz to jako pierwsze.** Bez wspólnej, niezależnej od algorytmu funkcji oceny nie da się
> uczciwie porównać MILP i GA — każdy zwracałby wynik we własnej skali.

**Cel:** jedna funkcja `evaluatePlan(plan, profile)` oceniająca dowolny plan, niezależnie od
tego, który algorytm go wygenerował.

**Zadania:**
- [ ] Struktura danych planu (`MealPlanCandidate`) niezależna od solvera
- [ ] `calorieMape` — średni bezwzględny błąd procentowy kalorii per dzień
- [ ] `macroMape` — MAPE dla białka, węglowodanów i tłuszczu
- [ ] `totalCost` — suma cen tygodniowych
- [ ] `diversityScore` — unikalne posiłki / liczba slotów **oraz** entropia Shannona
- [ ] `constraintViolations` — lista naruszeń z typem i wielkością
- [ ] `feasible` — czy wszystkie ograniczenia twarde spełnione
- [ ] `objectiveValue` — **znormalizowana** wartość funkcji celu z wagami z konfiguracji
- [ ] Konfigurowalne wagi $w_1, w_2, w_3$ i tolerancje przez ENV

**Kryteria akceptacji:**
- [ ] Testy jednostkowe na ręcznie policzonych przykładach (min. 8 przypadków)
- [ ] Plan idealny (dokładnie cel kaloryczny i makro) → `objectiveValue` bliskie 0
- [ ] Plan z alergenem → `feasible = false` i wpis w `constraintViolations`
- [ ] Funkcja jest **czysta** — brak dostępu do bazy, brak efektów ubocznych
- [ ] Pokrycie ≥ 95 %

---

### I-031 — Algorytm zachłanny (baseline i fallback)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 6 h · **Zależności:** I-030

> Bez baseline'u nie da się wykazać, że MILP i GA cokolwiek wnoszą. Recenzent zapyta o to
> niemal na pewno. Pełni też rolę awaryjnego fallbacku w produkcji.

**Cel:** najprostszy działający generator planu — punkt odniesienia dla obu metod.

**Zadania:**
- [ ] Dla każdego slotu: wybierz posiłek o kaloryczności najbliższej pozostałemu budżetowi / liczbę pozostałych slotów
- [ ] Uwzględnienie podziału kalorii między sloty (śniadanie 25 %, II śniadanie 15 %, obiad 30 %, przekąska 10 %, kolacja 20 %)
- [ ] Filtrowanie alergenów przed wyborem (ograniczenie twarde)
- [ ] Unikanie powtórzeń w obrębie dnia
- [ ] Interfejs `Optimizer` wspólny dla wszystkich trzech implementacji: `solve(profile, mealPool, options) → { plan, solveTimeMs, feasible }`
- [ ] Pomiar czasu wykonania

**Kryteria akceptacji:**
- [ ] Zwraca kompletny plan 7 dni × N slotów w < 50 ms
- [ ] Plan nie zawiera alergenów użytkownika (test właściwościowy, 200 losowych profili)
- [ ] Implementuje wspólny interfejs `Optimizer`
- [ ] Wynik przechodzi przez `evaluatePlan` bez błędów

---

### I-032 — Content-based filtering (przygotowanie puli posiłków)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 8 h · **Zależności:** I-030

**Cel:** przefiltrowana i spersonalizowana pula posiłków wejściowych dla solvera.

**Zadania:**
- [ ] **Filtrowanie twarde:** alergeny, typ diety, nielubiane składniki, `isAvailable = false`
- [ ] Budowa wektora cech posiłku: `[kcal_norm, %białka, %węgli, %tłuszczu, cena_norm, tagi one-hot]`
- [ ] Budowa wektora preferencji użytkownika z profilu + historii zamówień
- [ ] Podobieństwo kosinusowe, ranking
- [ ] Przycięcie do top-N w każdej kategorii (konfigurowalne, domyślnie 60)
- [ ] **Zabezpieczenie:** jeśli po filtrowaniu w którejkolwiek kategorii zostało < 7 posiłków → błąd `INSUFFICIENT_MEALS` z czytelnym komunikatem (nie da się ułożyć tygodnia bez powtórzeń)
- [ ] Cache wektora preferencji w Redis

**Kryteria akceptacji:**
- [ ] **Zero fałszywych negatywów przy alergenach** — test właściwościowy na 500 losowych kombinacji
- [ ] Użytkownik wegański dostaje wyłącznie posiłki z tagiem `VEGAN`
- [ ] Przycięcie puli z 300 do 5×60 skraca czas MILP (zmierzone i udokumentowane)
- [ ] Za mała pula → 422 z komunikatem, nie 500

---

### I-033 — Solver MILP (glpk.js)

**Etykiety:** `backend` `research` `P0` · **Estymata:** 16 h · **Zależności:** I-032

**Cel:** dokładne rozwiązanie zadania optymalizacji metodą programowania całkowitoliczbowego.

**Zadania:**
- [ ] Integracja `glpk.js`; **przed implementacją** proof-of-concept na instancji 3 posiłki × 2 dni
- [ ] Budowa zmiennych binarnych $x_{i,d,s}$ tylko dla dozwolonych par (kategoria posiłku = slot)
- [ ] Funkcja celu ze **znormalizowanymi** składnikami: odchylenie kcal, koszt, odchylenie makro
- [ ] **Linearyzacja wartości bezwzględnej** przez zmienne $p^+, p^-$ i równanie bilansowe
- [ ] Ograniczenia C1–C9 wg [04-optymalizacja-badanie.md §4.2](../04-optymalizacja-badanie.md)
- [ ] **Twardy limit czasu** (`tmlim`, domyślnie 10 s) + zwrócenie najlepszego znalezionego rozwiązania
- [ ] Rozróżnienie statusów: `OPTIMAL`, `FEASIBLE` (przerwane limitem), `INFEASIBLE`, `TIMEOUT`
- [ ] Mapowanie rozwiązania solvera → struktura `MealPlanCandidate`
- [ ] Uruchamianie w `worker_threads` — solver nie może blokować event loopa
- [ ] Logowanie rozmiaru modelu (liczba zmiennych, ograniczeń) i czasu

**Kryteria akceptacji:**
- [ ] Na instancji o znanym optimum solver zwraca dokładnie to optimum (test jednostkowy)
- [ ] Scenariusz S8 (celowo niedopuszczalny) → status `INFEASIBLE` + komunikat wskazujący, które ograniczenie nie może być spełnione
- [ ] Przekroczenie limitu czasu nie zawiesza requestu — zwraca najlepsze rozwiązanie lub fallback
- [ ] Solver działający 10 s **nie blokuje** innych żądań do serwisu (test równoległy)
- [ ] Wygenerowany plan przechodzi `evaluatePlan` z `feasible = true` dla scenariuszy S1–S7

---

### I-034 — Algorytm genetyczny

**Etykiety:** `backend` `research` `P0` · **Estymata:** 18 h · **Zależności:** I-032

**Cel:** metaheurystyczne rozwiązanie tego samego zadania — druga metoda do porównania.

**Zadania:**
- [ ] Reprezentacja chromosomu: wektor 35 genów, gen losowany z puli **właściwej kategorii** (poprawność strukturalna z konstrukcji)
- [ ] Funkcja przystosowania z karami: kcal, makro, budżet, powtórzenia, ograniczenia twarde (waga ×10)
- [ ] Inicjalizacja: losowa + 10 % osobników z heurystyki zachłannej (seeding)
- [ ] Selekcja turniejowa ($k = 3$)
- [ ] Krzyżowanie jednorodne ($p_c$ z konfiguracji)
- [ ] Mutacja przez podmianę posiłku w obrębie kategorii ($p_m$ z konfiguracji)
- [ ] **Mutacja ukierunkowana:** 20 % mutacji celuje w dzień o największym odchyleniu kalorycznym
- [ ] Elityzm (3 najlepsze osobniki przechodzą bez zmian)
- [ ] Trzy warunki stopu: max generacji, stagnacja (60 generacji bez poprawy), limit czasu
- [ ] **Deterministyczny generator losowy z ziarnem** (`seedrandom`) — powtarzalność testów i badania
- [ ] Rejestrowanie historii zbieżności (best/avg fitness per generacja) do wykresu
- [ ] Uruchamianie w `worker_threads`

**Kryteria akceptacji:**
- [ ] Najlepszy fitness jest **monotonicznie niemalejący** (elityzm działa) — test
- [ ] Ten sam seed → identyczny wynik (test determinizmu)
- [ ] Każdy gen zawsze wskazuje posiłek właściwej kategorii (test właściwościowy, 1000 mutacji)
- [ ] Test operatorów osobno: selekcja, krzyżowanie, mutacja
- [ ] Historia zbieżności eksportowalna do CSV
- [ ] Dla scenariusza S2 znajduje rozwiązanie dopuszczalne w < 5 s

---

### I-035 — Interfejs strategii i wybór algorytmu przez konfigurację

**Etykiety:** `backend` `P1` · **Estymata:** 4 h · **Zależności:** I-031, I-033, I-034

**Cel:** przełączanie solvera bez zmiany kodu — kluczowe dla demonstracji na obronie.

**Zadania:**
- [ ] `OptimizerFactory` wybierająca implementację wg `OPTIMIZER_STRATEGY` (`milp` / `genetic` / `greedy`)
- [ ] Możliwość wymuszenia algorytmu parametrem żądania (tylko dla roli ADMIN)
- [ ] **Kaskada fallbacku:** MILP timeout/infeasible → GA → greedy → 422
- [ ] Zapis użytego algorytmu w polu `MealPlan.algorithm`
- [ ] Log z informacją o zadziałaniu fallbacku

**Kryteria akceptacji:**
- [ ] Zmiana `OPTIMIZER_STRATEGY` + restart → inny algorytm w odpowiedzi (pole `algorithm`)
- [ ] Symulowany timeout MILP → plan generowany przez GA, użytkownik dostaje wynik
- [ ] CLIENT nie może wymusić algorytmu parametrem (ignorowany lub 403)

---

### I-036 — Harness benchmarkowy

**Etykiety:** `research` `testing` `P0` · **Estymata:** 12 h · **Zależności:** I-035

**Cel:** powtarzalne, zautomatyzowane badanie porównawcze generujące dane do pracy.

**Zadania:**
- [ ] Definicja 10 scenariuszy S1–S10 w `benchmarks/scenarios.json` (wg [§4.5](../04-optymalizacja-badanie.md))
- [ ] Generator syntetycznych menu o zadanym rozmiarze (100 / 300 / 500) z kontrolowanym rozrzutem
- [ ] Runner: scenariusz × algorytm × N powtórzeń (domyślnie 30)
- [ ] **Ocena każdego wyniku wspólnym `evaluatePlan`** — niezależnie od algorytmu
- [ ] Zapis do tabeli `BenchmarkRun` **oraz** do `benchmarks/results.csv`
- [ ] Rozgrzewka JIT przed pomiarem (odrzucenie pierwszych 3 uruchomień)
- [ ] Pomiar czasu wyłącznie solvera (bez I/O bazy i sieci)
- [ ] `npm run benchmark -- --scenarios all --runs 30 --out results.csv`
- [ ] Wyświetlanie postępu (badanie trwa dziesiątki minut)

**Kryteria akceptacji:**
- [ ] Pełny przebieg 10 scenariuszy × 3 algorytmy × 30 powtórzeń kończy się bez błędów
- [ ] `results.csv` zawiera wszystkie metryki z [§4.5](../04-optymalizacja-badanie.md)
- [ ] Powtórzenie badania z tym samym seedem daje identyczne wyniki dla MILP i greedy
- [ ] Wyniki zapisane również w bazie (widoczne w panelu admina)

---

### I-037 — Generator raportu i wykresów

**Etykiety:** `research` `docs` `P1` · **Estymata:** 8 h · **Zależności:** I-036

**Cel:** gotowe tabele i wykresy do wklejenia do pracy dyplomowej.

**Zadania:**
- [ ] `npm run benchmark:report` — wczytanie CSV, agregacja
- [ ] Statystyki opisowe per (scenariusz, algorytm): mediana, średnia, odchylenie std., min, max, p95
- [ ] Wykres 1: boxplot czasu działania per algorytm i scenariusz
- [ ] Wykres 2: boxplot `objectiveValue`
- [ ] Wykres 3: krzywa zbieżności GA (best/avg fitness vs. generacja)
- [ ] Wykres 4: skalowalność — czas vs. rozmiar menu (100/300/500)
- [ ] Wykres 5: różnorodność diety per algorytm
- [ ] Eksport tabel w formacie markdown i LaTeX
- [ ] Wykresy PNG w rozdzielczości ≥ 300 dpi (jakość druku)

**Kryteria akceptacji:**
- [ ] `npm run benchmark:report` generuje 5 wykresów i 3 tabele w `benchmarks/report/`
- [ ] Wykresy mają podpisy osi, legendy i jednostki
- [ ] Tabele markdown wklejają się do pracy bez ręcznych poprawek

---

### I-038 — Strojenie parametrów GA (grid search)

**Etykiety:** `research` `P1` · **Estymata:** 10 h · **Zależności:** I-036

**Cel:** uzasadniony dobór parametrów algorytmu genetycznego — osobny rozdział pracy.

**Zadania:**
- [ ] Siatka: $p_c \in \{0{,}7; 0{,}85; 0{,}95\}$ × $p_m \in \{0{,}01; 0{,}03; 0{,}05; 0{,}10\}$ × populacja $\in \{50; 100; 150; 300\}$ = 48 kombinacji
- [ ] 10 uruchomień na kombinację, na 3 reprezentatywnych scenariuszach
- [ ] Metryki: mediana fitness, mediana czasu, liczba generacji do zbieżności
- [ ] Heatmapa jakości w funkcji $p_c$ i $p_m$
- [ ] Analiza kompromisu jakość/czas dla rozmiaru populacji
- [ ] Zapis wybranej konfiguracji jako domyślnej w `.env.example`

**Kryteria akceptacji:**
- [ ] Raport z tabelą 48 kombinacji i uzasadnieniem wyboru
- [ ] Heatmapa PNG gotowa do pracy
- [ ] Wybrane parametry faktycznie ustawione jako domyślne w kodzie

---

### I-039 — Analiza statystyczna i wnioski

**Etykiety:** `research` `docs` `P0` · **Estymata:** 10 h · **Zależności:** I-037, I-038

**Cel:** rzetelna, statystycznie uzasadniona odpowiedź na pytanie „który algorytm jest lepszy”.

**Zadania:**
- [ ] Test normalności rozkładów (Shapiro-Wilk)
- [ ] Test istotności różnic: Wilcoxon signed-rank (lub t-Studenta przy normalności)
- [ ] Wielkość efektu: Cliff's delta lub Cohen's d
- [ ] Weryfikacja hipotez H1–H5 z [§4.6](../04-optymalizacja-badanie.md)
- [ ] Analiza zachowania na scenariuszach brzegowych (S8 niedopuszczalny, S9 skalowalność, S10 wąski korytarz)
- [ ] Analiza powtarzalności GA (rozrzut między uruchomieniami) i jej konsekwencji dla UX
- [ ] **Rzetelny opis wyników negatywnych** — jeśli hipoteza się nie potwierdziła, opisz to wprost
- [ ] Rozdział `docs/thesis/badanie-porownawcze.md`

**Kryteria akceptacji:**
- [ ] Każda hipoteza ma jednoznaczne rozstrzygnięcie z wartością p
- [ ] Wnioski oparte na danych z `results.csv`, każda liczba w tekście ma pokrycie w danych
- [ ] Opisane ograniczenia badania (walidacja zagrożeń dla trafności wyników)

---

### I-040 — Wybór i wdrożenie zwycięskiego algorytmu

**Etykiety:** `backend` `research` `P0` · **Estymata:** 4 h · **Zależności:** I-039

**Cel:** realizacja wymogu „zaimplementowany zostanie lepszy z algorytmów”.

**Zadania:**
- [ ] Ocena ważona wg kryteriów z [§4.7](../04-optymalizacja-badanie.md) (jakość 35 %, czas 25 %, dopuszczalność 20 %, powtarzalność 10 %, różnorodność 10 %)
- [ ] Tabela punktacji w dokumentacji
- [ ] Ustawienie zwycięzcy jako `OPTIMIZER_STRATEGY` domyślnego
- [ ] Zachowanie drugiego algorytmu w kodzie (przełączalny — demo na obronie)
- [ ] ADR-008 dokumentujący decyzję i jej uzasadnienie

**Kryteria akceptacji:**
- [ ] Decyzja udokumentowana liczbami, nie intuicją
- [ ] Domyślna konfiguracja używa wybranego algorytmu
- [ ] Przełączenie na drugi algorytm nadal działa (test)

---

### I-041 — Rozwiązanie hybrydowe: GA jako warm start dla MILP

**Etykiety:** `research` `P3` · **Estymata:** 8 h · **Zależności:** I-040

> Rozszerzenie. Jeśli starczy czasu — mocny argument na ocenę wyróżniającą.

**Cel:** połączenie szybkości metaheurystyki z dokładnością metody dokładnej.

**Zadania:**
- [ ] GA generuje rozwiązanie w ograniczonym czasie (np. 1 s)
- [ ] Wartość funkcji celu z GA jako ograniczenie górne w modelu MILP (cutoff)
- [ ] Pomiar przyspieszenia MILP dzięki ograniczeniu przestrzeni przeszukiwania
- [ ] Dodanie hybrydy jako czwartego wariantu w benchmarku
- [ ] Analiza: czy hybryda bije obie metody osobno

**Kryteria akceptacji:**
- [ ] Hybryda uwzględniona w `results.csv` i raporcie
- [ ] Zmierzone i opisane przyspieszenie (lub jego brak)

---

### I-042 — Re-optymalizacja z blokadą wybranych posiłków

**Etykiety:** `backend` `P2` · **Estymata:** 6 h · **Zależności:** I-040

**Cel:** użytkownik podmienia jeden posiłek, reszta planu dostosowuje się automatycznie.

**Zadania:**
- [ ] Pole `isLocked` w `MealPlanItem`
- [ ] `POST /api/v1/meal-plans/:id/reoptimize` z listą zablokowanych pozycji
- [ ] W MILP: ustalenie $x_{i,d,s} = 1$ dla zablokowanych (fixed variables)
- [ ] W GA: zablokowane geny wyłączone z mutacji i krzyżowania
- [ ] `POST /api/v1/meal-plans/:id/items/:itemId/swap` — podmiana pojedynczego posiłku + re-optymalizacja reszty dnia
- [ ] Zwrócenie porównania metryk przed/po (użytkownik widzi wpływ swojej zmiany)

**Kryteria akceptacji:**
- [ ] Zablokowany posiłek pozostaje w planie po re-optymalizacji (test)
- [ ] Re-optymalizacja jednego dnia trwa < 1 s
- [ ] Zablokowanie wszystkich pozycji → plan bez zmian, brak błędu
