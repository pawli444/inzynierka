# 04. Optymalizacja jadłospisu — analiza i badanie porównawcze

To rdzeń naukowy pracy. Dokument definiuje zadanie optymalizacji, dwa podejścia do jego
rozwiązania, metodykę porównania i sposób wyboru algorytmu do wdrożenia.

---

## 4.1. Sformułowanie problemu

**Dane wejściowe:**

- $M = \{1, \dots, m\}$ — zbiór dostępnych posiłków w menu,
- $D = \{1, \dots, 7\}$ — dni horyzontu planowania (tydzień),
- $S = \{1, \dots, s\}$ — sloty posiłkowe w ciągu dnia (śniadanie, II śniadanie, obiad, przekąska, kolacja),
- dla każdego posiłku $i$: $kcal_i$, $b_i$ (białko), $w_i$ (węglowodany), $t_i$ (tłuszcz), $c_i$ (cena), $kat_i$ (kategoria), $A_i$ (zbiór alergenów),
- profil użytkownika: cel kaloryczny $C$, cele makro $B^*, W^*, T^*$, zbiór zakazanych alergenów $A^-$, budżet $Budget$.

**Szukane:** przypisanie posiłku do każdej pary (dzień, slot), które minimalizuje odchylenie
od celów żywieniowych i koszt, przy zachowaniu ograniczeń twardych.

**Klasyfikacja problemu:** wariant *diet problem* (Stigler, 1945) rozszerzony o wymiar czasowy,
przypisanie kategorii i ograniczenie różnorodności. W wersji z decyzjami binarnymi jest to
problem **NP-trudny** (uogólnienie problemu plecakowego z wieloma wyborami) — co uzasadnia
zestawienie metody dokładnej z metaheurystyką.

---

## 4.2. Model matematyczny (MILP)

### Zmienne decyzyjne

$$x_{i,d,s} \in \{0,1\} \quad — \text{posiłek } i \text{ przypisany do dnia } d, \text{slotu } s$$

$$p_d^{+}, p_d^{-} \ge 0 \quad — \text{dodatnie i ujemne odchylenie kaloryczne w dniu } d$$

### Funkcja celu

$$\min \; Z = w_1 \sum_{d \in D} \frac{p_d^{+} + p_d^{-}}{C} + w_2 \frac{\sum_{i,d,s} c_i x_{i,d,s}}{Budget} + w_3 \sum_{d,g} \frac{q_{d,g}^{+} + q_{d,g}^{-}}{G_g^*}$$

gdzie $g \in \{\text{białko}, \text{węglowodany}, \text{tłuszcz}\}$, a $q$ to zmienne odchylenia makro
(analogiczne do $p$). Wagi domyślne: $w_1 = 0{,}5$, $w_2 = 0{,}2$, $w_3 = 0{,}3$.
Wszystkie składniki są **znormalizowane**, dzięki czemu są porównywalne mimo różnych jednostek.

> Wartość bezwzględna $|x|$ nie jest liniowa — dlatego stosujemy standardową linearyzację
> przez parę zmiennych nieujemnych $p^+ , p^-$ i równanie bilansowe. To jeden z ciekawszych
> punktów do opisania w pracy.

### Ograniczenia

**(C1) Dokładnie jeden posiłek na slot:**
$$\sum_{i \in M_s} x_{i,d,s} = 1 \qquad \forall d \in D,\; s \in S$$
gdzie $M_s = \{i : kat_i = s\}$ — tylko posiłki właściwej kategorii.

**(C2) Bilans kaloryczny dnia (linearyzacja odchylenia):**
$$\sum_{i,s} kcal_i \, x_{i,d,s} - p_d^{+} + p_d^{-} = C \qquad \forall d$$

**(C3) Twardy korytarz kaloryczny (± 8 %):**
$$0{,}92\,C \le \sum_{i,s} kcal_i \, x_{i,d,s} \le 1{,}08\,C \qquad \forall d$$

**(C4) Minimum białka:**
$$\sum_{i,s} b_i \, x_{i,d,s} \ge 0{,}85 \, B^* \qquad \forall d$$

**(C5) Maksimum tłuszczu:**
$$\sum_{i,s} t_i \, x_{i,d,s} \le 1{,}15 \, T^* \qquad \forall d$$

**(C6) Wykluczenie alergenów (ograniczenie twarde, nienegocjowalne):**
$$x_{i,d,s} = 0 \qquad \forall i : A_i \cap A^{-} \ne \emptyset$$
W praktyce realizowane przez **usunięcie takich posiłków z puli przed budową modelu** —
zmniejsza rozmiar problemu.

**(C7) Różnorodność — limit powtórzeń posiłku w tygodniu:**
$$\sum_{d \in D} \sum_{s \in S} x_{i,d,s} \le R_{max} \qquad \forall i \in M, \quad R_{max} = 2$$

**(C8) Brak powtórzenia posiłku w obrębie jednego dnia:**
$$\sum_{s \in S} x_{i,d,s} \le 1 \qquad \forall i,\; d$$

**(C9) Budżet tygodniowy:**
$$\sum_{i,d,s} c_i \, x_{i,d,s} \le Budget$$

### Rozmiar modelu

Dla $m = 300$ posiłków, $|D| = 7$, $|S| = 5$: liczba zmiennych binarnych
$\approx 300 \times 7 \times 5 = 10\,500$, ale po filtrowaniu kategorią realnie
$\approx |M_s| \times 7$ na slot, czyli rzędu **2 000–4 000 zmiennych** i ~400 ograniczeń.
To rozmiar rozwiązywalny przez GLPK w czasie rzędu setek milisekund do kilku sekund.

### Implementacja

Biblioteka: **`glpk.js`** (port GLPK do WebAssembly) — solver MILP branch-and-cut, działa w Node.js
bez dodatkowego środowiska. Alternatywy do omówienia w pracy:
`javascript-lp-solver` (czysty JS, wolniejszy, słabszy na MILP), `highs-js`,
albo osobny mikroserwis w Pythonie z PuLP/OR-Tools (plan B — mocniejszy, ale dokłada język do stosu).

```js
// services/recommendations-service/src/optimizers/milp.js — szkic
const problem = {
  name: 'meal_plan',
  objective: { direction: glpk.GLP_MIN, name: 'obj', vars: objectiveVars },
  subjectTo: constraints,
  binaries: binaryVarNames,
};
const res = await glpk.solve(problem, { msglev: glpk.GLP_MSG_OFF, tmlim: 10 });
```

**Obowiązkowo ustaw limit czasu (`tmlim`)** — bez niego pesymistyczna instancja
może zablokować request na minuty. Po przekroczeniu limitu: fallback na najlepsze
znalezione rozwiązanie lub na algorytm zachłanny.

---

## 4.3. Algorytm genetyczny (GA)

### Reprezentacja chromosomu

Wektor liczb całkowitych długości $|D| \times |S| = 35$:

```
[ id_posiłku_d1s1, id_posiłku_d1s2, ..., id_posiłku_d7s5 ]
   ↑ gen = indeks posiłku w puli danej kategorii
```

Kodowanie **naprawcze przez konstrukcję**: gen na pozycji slotu $s$ losowany jest wyłącznie
z puli $M_s$, więc ograniczenie C1 (właściwa kategoria) jest spełnione **z definicji**
i nigdy nie wymaga naprawy. Alergeny odfiltrowane z puli → C6 również spełnione strukturalnie.

### Funkcja przystosowania

Ograniczenia miękkie realizowane jako **kary** (penalty function):

$$fitness = \frac{1}{1 + Z_{kara}}$$

$$Z_{kara} = \alpha \sum_d \frac{|kcal_d - C|}{C} + \beta \sum_{d,g} \frac{|G_{d,g} - G^*_g|}{G^*_g} + \gamma \frac{\max(0, koszt - Budget)}{Budget} + \delta \cdot powtórzenia + \epsilon \cdot naruszenia$$

gdzie:
- $powtórzenia = \sum_i \max(0, licznik_i - R_{max})$ — kara za brak różnorodności,
- $naruszenia$ — liczba złamanych ograniczeń twardych (korytarz kcal, min. białko).

Wagi startowe: $\alpha = 50$, $\beta = 20$, $\gamma = 15$, $\delta = 10$, $\epsilon = 100$.
Kara za ograniczenia twarde jest o rząd wielkości większa — rozwiązania niedopuszczalne
mają być praktycznie eliminowane z populacji.

### Operatory

| Element | Konfiguracja domyślna | Uzasadnienie |
|---|---|---|
| Rozmiar populacji | 150 | kompromis jakość/czas dla 35 genów |
| Inicjalizacja | losowa + 10 % osobników z heurystyki zachłannej | przyspiesza start (seeding) |
| Selekcja | turniejowa, $k = 3$ | prosta, odporna na skalowanie fitness |
| Krzyżowanie | jednorodne (uniform), $p_c = 0{,}85$ | miesza dni lepiej niż jednopunktowe |
| Mutacja | podmiana genu na losowy posiłek tej samej kategorii, $p_m = 0{,}03$ na gen | zachowuje poprawność strukturalną |
| Mutacja ukierunkowana | 20 % mutacji celuje w dzień o największym odchyleniu kcal | znacząco przyspiesza zbieżność |
| Elityzm | 3 najlepsze osobniki | zabezpiecza przed utratą optimum |
| Warunek stopu | 500 generacji **lub** brak poprawy przez 60 generacji **lub** 5 s | trzy niezależne warunki |

### Strojenie parametrów

Przeprowadź **grid search** po siatce:
$p_c \in \{0{,}7; 0{,}85; 0{,}95\}$, $p_m \in \{0{,}01; 0{,}03; 0{,}05; 0{,}10\}$,
populacja $\in \{50; 100; 150; 300\}$. Dla każdej kombinacji 10 uruchomień, mediana fitness
i mediana czasu. Wyniki → tabela + heatmapa w pracy. To osobny, wartościowy rozdział.

---

## 4.4. Algorytm odniesienia (baseline)

Zaimplementuj też **prosty algorytm zachłanny**: dla każdego slotu wybierz posiłek,
którego kaloryczność najbliższa jest pozostałemu budżetowi kalorycznemu dnia podzielonemu
przez liczbę pozostałych slotów. Bez tego baseline'u nie da się wykazać, że MILP i GA
faktycznie wnoszą wartość — recenzent na obronie zapyta o to niemal na pewno.
Baseline pełni też funkcję **awaryjnego fallbacku** w produkcji.

---

## 4.5. Metodyka badania porównawczego

### Scenariusze testowe

| ID | Cel | kcal | Rozmiar menu | Ograniczenia dodatkowe |
|---|---|---|---|---|
| S1 | Redukcja | 1600 | 100 | brak |
| S2 | Redukcja | 1600 | 300 | brak |
| S3 | Utrzymanie | 2200 | 100 | brak |
| S4 | Utrzymanie | 2200 | 300 | budżet 250 zł/tydz. |
| S5 | Masa | 3200 | 300 | budżet 350 zł/tydz. |
| S6 | Redukcja | 1600 | 300 | 3 alergeny (gluten, laktoza, orzechy) |
| S7 | Masa | 3200 | 300 | dieta wegetariańska + budżet |
| S8 | Redukcja | 1400 | 50 | **scenariusz brzegowy — prawdopodobnie niedopuszczalny** |
| S9 | Utrzymanie | 2200 | 500 | test skalowalności |
| S10 | Masa | 3500 | 300 | wąski korytarz ± 3 % (trudny) |

Każdy scenariusz × każdy algorytm × **30 powtórzeń** (GA jest stochastyczny — potrzebna
statystyka; MILP deterministyczny, ale mierzymy rozrzut czasu).

### Mierzone metryki

| Metryka | Definicja | Kierunek |
|---|---|---|
| `solveTimeMs` | czas od wejścia do zwrócenia planu (bez I/O bazy) | mniej = lepiej |
| `feasible` | czy wszystkie ograniczenia twarde spełnione | wymagane |
| `calorieMape` | $\frac{100}{|D|}\sum_d \frac{\|kcal_d - C\|}{C}$ | mniej = lepiej |
| `macroMape` | średni bezwzględny błąd procentowy dla B/W/T | mniej = lepiej |
| `totalCost` | suma cen posiłków w tygodniu | mniej = lepiej |
| `diversityScore` | $\frac{\text{liczba unikalnych posiłków}}{\text{liczba slotów}}$ oraz entropia Shannona | więcej = lepiej |
| `constraintViolations` | liczba złamanych ograniczeń | 0 |
| `objectiveValue` | wartość funkcji celu (wspólna dla obu — kluczowe dla uczciwości porównania!) | mniej = lepiej |
| `stdDev(objective)` | odchylenie standardowe z 30 uruchomień | mniej = lepiej |

> **Warunek uczciwego porównania:** obie metody muszą być oceniane **tą samą funkcją celu**.
> GA optymalizuje fitness z karami, MILP minimalizuje $Z$ — ale do raportu obie zwracają plan,
> który przeliczamy jednym, wspólnym ewaluatorem `evaluatePlan(plan, profile)`.
> Bez tego porównanie jest bezwartościowe metodologicznie.

### Analiza statystyczna

- Statystyki opisowe: mediana, średnia, odchylenie standardowe, min/max, p95.
- Test istotności różnic: **Wilcoxon signed-rank** (rozkłady zwykle nienormalne)
  lub test t-Studenta po weryfikacji normalności (Shapiro-Wilk).
- Wielkość efektu: Cliff's delta lub Cohen's d.
- Wykresy: boxploty czasu i jakości per scenariusz, krzywa zbieżności GA
  (najlepszy/średni fitness vs. generacja), wykres skalowalności czasu od rozmiaru menu.

### Uruchamianie badania

```bash
npm run benchmark -- --scenarios all --runs 30 --out benchmarks/results.csv
npm run benchmark:report          # generuje wykresy PNG + tabele markdown
```

Wyniki trafiają do tabeli `BenchmarkRun` oraz do `benchmarks/results.csv`
(surowe dane muszą być załącznikiem pracy — to dowód przeprowadzenia badania).

---

## 4.6. Hipotezy badawcze

| # | Hipoteza | Oczekiwany wynik |
|---|---|---|
| H1 | MILP znajduje rozwiązania o niższej wartości funkcji celu niż GA | prawdopodobnie prawdziwa — MILP daje optimum globalne |
| H2 | GA jest szybszy przy dużym menu (≥ 500 posiłków) | do weryfikacji — MILP może rosnąć wykładniczo |
| H3 | GA daje bardziej różnorodne plany | prawdopodobnie prawdziwa — losowość sprzyja różnorodności |
| H4 | MILP jednoznacznie wykrywa brak rozwiązania dopuszczalnego (S8), GA tylko „nie znajduje” | prawdopodobnie prawdziwa — istotna przewaga praktyczna MILP |
| H5 | GA ma istotny rozrzut wyników między uruchomieniami | prawdopodobnie prawdziwa — problem dla UX (ten sam profil → różne plany) |

Uwaga: **hipotezy mogą się nie potwierdzić i to jest w porządku** — negatywny wynik
opisany rzetelnie jest lepszy niż naciągnięty pozytywny.

## 4.7. Kryteria wyboru algorytmu do wdrożenia

Decyzja na podstawie ważonej oceny punktowej:

| Kryterium | Waga |
|---|---|
| Jakość rozwiązania (objectiveValue) | 35 % |
| Czas działania p95 | 25 % |
| Dopuszczalność / zgodność z ograniczeniami twardymi | 20 % |
| Powtarzalność | 10 % |
| Różnorodność diety | 10 % |

Wybrany algorytm zostaje domyślny w `recommendations-service`, drugi pozostaje w kodzie
za flagą (`OPTIMIZER_STRATEGY=milp|genetic|greedy`) — dzięki temu na obronie można
przełączyć algorytm na żywo i pokazać różnicę. Bardzo dobry element demonstracji.

**Rozwiązanie hybrydowe (rozszerzenie):** GA generuje szybkie rozwiązanie startowe,
MILP używa go jako warm start / ograniczenia górnego. Jeśli starczy czasu — świetny punkt
na ocenę wyróżniającą.

---

## 4.8. Content-based filtering (warstwa poprzedzająca optymalizację)

Optymalizator działa na **przefiltrowanej i wstępnie ocenionej** puli posiłków:

1. **Filtrowanie twarde:** usuń posiłki z alergenami użytkownika, niezgodne z typem diety,
   niedostępne, zawierające nielubiane składniki.
2. **Scoring podobieństwa** — wektor cech posiłku:
   `[kcal_norm, białko%, węgle%, tłuszcz%, cena_norm, tagi_diety (one-hot)]`,
   wektor preferencji użytkownika budowany z profilu + historii zamówień (posiłki zamówione
   i nieodrzucone dostają wagę +1).
   Podobieństwo: **cosinus** między wektorami.
3. **Przycięcie puli:** do optymalizatora trafia top-N (np. 60 najlepiej dopasowanych
   posiłków w każdej kategorii). Skraca czas MILP nawet kilkukrotnie i personalizuje wynik.

To ważne: filtrowanie i optymalizacja to **dwa różne etapy** — w pracy opisz je osobno,
bo często są mylone.

## 4.9. Doradca AI (Groq / Llama 3)

Rola AI: **wyjaśnianie i doradztwo, nigdy generowanie planu**. Plan pochodzi z deterministycznego
optymalizatora — LLM nie może wymyślać wartości odżywczych.

- Model: `llama-3.3-70b-versatile` (darmowy tier Groq, bardzo szybka inferencja).
- Prompt systemowy zawiera: cel użytkownika, TDEE, cele makro, alergie, skrót aktualnego planu.
- **Zabezpieczenia:** limit długości wiadomości, rate limit (np. 20 wiadomości/h/użytkownik),
  filtr tematyczny (odmowa odpowiedzi poza dietetyką), obowiązkowa klauzula
  „nie zastępuje porady lekarskiej”, brak przekazywania danych wrażliwych do API,
  timeout 15 s + graceful degradation przy niedostępności Groq.
- Rejestruj `tokensUsed` i `latencyMs` — dane do rozdziału o kosztach i wydajności integracji AI.

---

## 4.10. Optymalizacja tras dostaw

Osobny, mniejszy problem optymalizacyjny (TSP/VRP) w `delivery-service`:

1. Pobierz dostawy na dany dzień → współrzędne (geokodowane przy zapisie adresu).
2. Pobierz **macierz odległości i czasów** z ORS (`/v2/matrix/driving-car`) — z cache.
3. **Nearest neighbor:** start z depotu, zawsze najbliższy nieodwiedzony punkt, powrót do depotu.
4. **Ulepszenie 2-opt** (rozszerzenie): iteracyjnie odwracaj fragmenty trasy, jeśli skraca to długość.
5. Zapisz `Route` + `RouteStop` z sekwencją i ETA.

Metryki do porównania NN vs. NN+2-opt: całkowity dystans, czas przejazdu, czas obliczeń.
Typowa poprawa 2-opt nad NN to 10–20 % — ładny, mierzalny wynik do pracy.

**Limity ORS (darmowy tier):** ~40 zapytań/min, 500/dzień dla Matrix; maks. 50×50 lokalizacji
na zapytanie. Przy większej liczbie punktów: klastrowanie (k-means) przed wyznaczaniem tras.
