# 04. Optymalizacja jadłospisu - analiza i badanie porównawcze

To rdzeń naukowy pracy. Dokument definiuje zadanie optymalizacji, dwa podejścia do jego
rozwiązania, metodykę porównania i sposób wyboru algorytmu do wdrożenia.

---

## 4.1. Sformułowanie problemu

**Dane wejściowe:**

- $M = \{1, \dots, m\}$ - zbiór dostępnych posiłków w menu,
- $D = \{1, \dots, 7\}$ - dni horyzontu planowania (tydzień),
- $S = \{1, \dots, s\}$ - sloty posiłkowe w ciągu dnia (śniadanie, II śniadanie, obiad, przekąska, kolacja),
- dla każdego posiłku $i$: $kcal_i$, $b_i$ (białko), $w_i$ (węglowodany), $t_i$ (tłuszcz), $c_i$ (cena), $kat_i$ (kategoria), $A_i$ (zbiór alergenów),
- profil użytkownika: cel kaloryczny $C$, cele makro $B^*, W^*, T^*$, zbiór zakazanych alergenów $A^-$, budżet $Budget$.

**Zakres MVP:** zawsze 7 dni i 5 slotów dziennie, czyli 35 posiłków. Inna liczba slotów
jest rozszerzeniem. Ceny i budżet przechowujemy w groszach. Gdy użytkownik nie poda budżetu,
stosujemy jawnie pokazany limit domyślny 700 zł/tydzień; zapisujemy go w migawce wejścia.
W badaniu każdy scenariusz określa budżet, tolerancje i wersję danych wprost.

**Jedno źródło reguł:** C1–C9, wagi i normalizacja poniżej obowiązują MILP, GA,
baseline i `evaluatePlan`. Ograniczenia twarde decydują o dopuszczalności, a funkcja celu
porównuje jakość rozwiązań dopuszczalnych. Parametrów nie zmieniamy w trakcie badania.

**Szukane:** przypisanie posiłku do każdej pary (dzień, slot), które minimalizuje odchylenie
od celów żywieniowych i koszt, przy zachowaniu ograniczeń twardych.

**Klasyfikacja problemu:** wariant *diet problem* (Stigler, 1945) rozszerzony o wymiar czasowy,
przypisanie kategorii i ograniczenie różnorodności. W wersji z decyzjami binarnymi jest to
problem **NP-trudny** (uogólnienie problemu plecakowego z wieloma wyborami) - co uzasadnia
zestawienie metody dokładnej z metaheurystyką.

---

## 4.2. Model matematyczny (MILP)

### Zmienne decyzyjne

$$x_{i,d,s} \in \{0,1\} \quad - \text{posiłek } i \text{ przypisany do dnia } d, \text{slotu } s$$

$$p_d^{+}, p_d^{-} \ge 0 \quad - \text{dodatnie i ujemne odchylenie kaloryczne w dniu } d$$

### Funkcja celu

$$\min \; Z = \frac{w_1}{|D|} \sum_{d \in D} \frac{p_d^{+} + p_d^{-}}{C} + w_2 \frac{\sum_{i,d,s} c_i x_{i,d,s}}{Budget} + \frac{w_3}{3|D|} \sum_{d,g} \frac{q_{d,g}^{+} + q_{d,g}^{-}}{G_g^*}$$

gdzie $g \in \{\text{białko}, \text{węglowodany}, \text{tłuszcz}\}$, a $q$ to zmienne odchylenia makro
(analogiczne do $p$). Wagi startowe do pilota: $w_1 = 0{,}5$, $w_2 = 0{,}2$, $w_3 = 0{,}3$.
Odchylenia są średnimi względnymi, koszt jest częścią budżetu. Cele i budżet muszą być
dodatnie. Koszt uwzględniamy także poniżej limitu budżetu - również w GA.
Przy idealnym trafieniu w kcal i makro pozostaje dodatni składnik kosztu; `Z` nie musi być zerem.
Każdy cel makro ma równanie bilansowe z $q^+,q^-$ analogiczne do C2.

### Kalibracja wag przed końcowym badaniem

W pilocie I-036 i strojeniu I-038 porównaj na danych `tuning` co najmniej wariant
startowy oraz $(w_1,w_2,w_3)=(0{,}45,0{,}10,0{,}45)$. Użyj kilku profili: redukcja,
masa, niski budżet i wykluczenia. Raportuj rzeczywiste odchylenia, koszt i wykonalność;
**wartości Z przy różnych wagach nie są bezpośrednio porównywalnymi ocenami jakości**.
Suma ważona nadal dopuszcza kompromis koszt–odchylenia; koszt nie jest wyłącznie
rozstrzyganiem remisów. Nie wprowadzamy optymalizacji leksykograficznej do MVP.

Niedopuszczalne odchylenia ograniczaj C3–C5, np. przez jawne parametry minimum białka
i maksimum tłuszczu, a nie samymi wagami. Ewentualne zmiany granic ustal przed badaniem
i zapisz w scenariuszach. Przed `evaluation` zamroź jedną konfigurację reguł i wag,
wspólną dla MILP, GA, baseline oraz ewaluatora. Z nie opisuje pełnej wartości zdrowotnej
diety; mierzy tylko jawnie zdefiniowane kryteria tego modelu.

> Wartość bezwzględna $|x|$ nie jest liniowa - dlatego stosujemy standardową linearyzację
> przez parę zmiennych nieujemnych $p^+ , p^-$ i równanie bilansowe. To jeden z ciekawszych
> punktów do opisania w pracy.

### Ograniczenia

**(C1) Dokładnie jeden posiłek na slot:**
$$\sum_{i \in M_s} x_{i,d,s} = 1 \qquad \forall d \in D,\; s \in S$$
gdzie $M_s = \{i : kat_i = s\}$ - tylko posiłki właściwej kategorii.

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
W praktyce realizowane przez **usunięcie takich posiłków z puli przed budową modelu** -
zmniejsza rozmiar problemu.

**(C7) Różnorodność - limit powtórzeń posiłku w tygodniu:**
$$\sum_{d \in D} \sum_{s \in S} x_{i,d,s} \le R_{max} \qquad \forall i \in M, \quad R_{max} = 2$$

**(C8) Brak powtórzenia posiłku w obrębie jednego dnia:**
$$\sum_{s \in S} x_{i,d,s} \le 1 \qquad \forall i,\; d$$

**(C9) Budżet tygodniowy:**
$$\sum_{i,d,s} c_i \, x_{i,d,s} \le Budget$$

### Rozmiar modelu

Dla $m = 300$ posiłków, $|D| = 7$, $|S| = 5$: liczba zmiennych binarnych
$\approx 300 \times 7 \times 5 = 10\,500$, ale po filtrowaniu kategorią realnie
$\approx |M_s| \times 7$ na slot, czyli rzędu **2 000–4 000 zmiennych** i ~400 ograniczeń.
Czas wykonania jest hipotezą do pomiaru na opisanym sprzęcie, a nie gwarancją.

### Implementacja

Biblioteka: **`glpk.js`** (port GLPK do WebAssembly) - solver MILP branch-and-cut, działa w Node.js
bez dodatkowego środowiska. Alternatywy do omówienia w pracy:
`javascript-lp-solver` (czysty JS, wolniejszy, słabszy na MILP), `highs-js`,
albo osobny mikroserwis w Pythonie z PuLP/OR-Tools (plan B - mocniejszy, ale dokłada język do stosu).

```ts
// services/recommendations-service/src/optimizers/milp.ts - szkic
const problem = {
  name: 'meal_plan',
  objective: { direction: glpk.GLP_MIN, name: 'obj', vars: objectiveVars },
  subjectTo: constraints,
  binaries: binaryVarNames,
};
const res = await glpk.solve(problem, { msglev: glpk.GLP_MSG_OFF, tmlim: 10 });
```

**Limit badawczy:** 10 s na każdą metodę, bez fallbacku; odnotuj status i najlepszy
dopuszczalny wynik znaleziony przed limitem. `OPTIMAL` oznacza dowiedzione optimum,
`FEASIBLE` - znaleziony plan bez dowodu optymalności, `INFEASIBLE` - dowiedziony brak
rozwiązania w podanym modelu, `TIMEOUT` - brak rozstrzygnięcia w limicie.

`GLP_INFEAS` oznacza niepoprawny kandydat, a nie dowód braku rozwiązań; taki dowód
mapujemy wyłącznie z właściwego statusu, np. `GLP_NOFEAS`, dla pełnego modelu.

**Limit aplikacji:** 8 s łącznie na generowanie, pobranie danych i ewentualny fallback.
Metoda główna dostaje do 4 s, o ile pozwala na to pozostały czas całej operacji.
GLPK kończy przez natywne `tmlim` i zwraca najlepszy kandydat z `GLP_FEAS`/`GLP_OPT`.
Zwykła wiadomość lub flaga JS nie przerywa synchronicznego MIP w WASM; callback glpk.js
dotyczy LP. Autorski GA sprawdza deadline między generacjami. Pozostaw margines na
odebranie wyniku, jego ewaluację i fallback; po przekroczeniu 8 s watchdog awaryjnie
kończy workera, nawet jeśli nie udało się odzyskać kandydata. Gateway ma 12 s timeoutu.
Nigdy nie wydłużamy pracy solvera do limitu gatewaya. Zwracany kandydat zawsze przechodzi
niezależny ewaluator, także przy FEASIBLE i greedy. [API glpk.js](https://raw.githubusercontent.com/jvail/glpk.js/master/src/types.d.ts).
Potwierdzonego `INFEASIBLE` **pełnej puli po filtrach twardych** nie naprawi inna metoda
na tym samym modelu - zwróć 422. Pula przycięta może wymagać rozszerzenia.
Timeout bez poprawnego wyniku daje 504 `OPTIMIZER_TIMEOUT`, a nie dowód niewykonalności.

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

GA korzysta z **tej samej funkcji celu $Z$ co MILP**. Dodatkowe kary pomagają
przeszukiwać także niepoprawne osobniki, ale nie zmieniają reguł akceptowania wyniku:

$$fitness = \frac{1}{1 + Z_{kara}}$$

$$Z_{kara} = Z + \lambda V$$

gdzie $V$ jest sumą znormalizowanych naruszeń C3–C5 i C7–C9, a $\lambda$ jest
ustalone w strojeniu. C1 i C6 zapewnia konstrukcja oraz filtrowanie puli.
W selekcji poprawny osobnik zawsze wygrywa z niepoprawnym; wśród poprawnych wygrywa
niższe $Z$, a wśród niepoprawnych najpierw mniejsze $V$, następnie mniejsze $Z$.
Wysoka kara sama w sobie nie daje gwarancji poprawności. Zwracamy najlepszy osobnik
z `feasible = true`; jeśli go nie znaleziono, raportujemy brak znalezionego planu,
bez twierdzenia, że rozwiązanie nie istnieje. Fitness służy diagnostyce, selekcja turniejowa
i elityzm korzystają z powyższego porządku dopuszczalności.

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
| Warunek stopu | 500 generacji **lub** brak poprawy przez 60 generacji **lub** przydzielony limit czasu | w badaniu do 10 s, w aplikacji do 4 s dla metody głównej |

### Strojenie parametrów

Przeprowadź **grid search** po siatce:
$p_c \in \{0{,}7; 0{,}85; 0{,}95\}$, $p_m \in \{0{,}01; 0{,}03; 0{,}05; 0{,}10\}$,
populacja $\in \{50; 100; 150; 300\}$. Dla każdej kombinacji 10 uruchomień, mediana fitness
i mediana czasu. Najpierw porównuj odsetek poprawnych wyników, potem ich $Z$.
Strojenie wykonaj na osobnych instancjach i ziarnach (`split=tuning`). Dopiero po
zamrożeniu parametrów wykonaj końcowe badanie na `split=evaluation`; nie dostrajaj
parametrów do jego wyników. Wyniki → tabela + heatmapa w pracy.

Przy testach determinizmu użyj tego samego seeda i stałej liczby generacji, bez stopu
według zegara. Przy stopie czasowym liczba wykonanych generacji może się różnić;
zapisuj ją razem z seedem i czasem, zamiast obiecywać identyczny wynik każdego pomiaru.

---

## 4.4. Algorytm odniesienia (baseline)

Zaimplementuj też **prosty algorytm zachłanny**: dla każdego slotu wybierz posiłek,
którego kaloryczność najbliższa jest pozostałemu budżetowi kalorycznemu dnia podzielonemu
przez liczbę pozostałych slotów. Bez tego baseline'u nie da się wykazać, że MILP i GA
faktycznie wnoszą wartość - recenzent na obronie zapyta o to niemal na pewno.
Baseline pełni też funkcję **awaryjnego fallbacku** w aplikacji, wyłącznie gdy niezależny
ewaluator potwierdzi C1–C9. Brak poprawnego wyniku jest dozwolonym rezultatem heurystyki.

---

## 4.5. Metodyka badania porównawczego

### Scenariusze testowe

| ID | Cel | kcal | Rozmiar menu | Ograniczenia dodatkowe |
|---|---|---|---|---|
| S1 | Redukcja | 1600 | 100 | brak |
| S2 | Redukcja | 1600 | 300 | brak |
| S3 | Utrzymanie | 2200 | 100 | brak |
| S4 | Utrzymanie | 2200 | 300 | budżet 350 zł/tydz.; znany poprawny plan w danych |
| S5 | Masa | 3200 | 300 | budżet 700 zł/tydz. |
| S6 | Redukcja | 1600 | 300 | 3 wykluczenia: GLUTEN, MILK, NUTS |
| S7 | Masa | 3200 | 300 | dieta wegetariańska + budżet 700 zł/tydz. |
| S8 | Utrzymanie | 2200 | 50 | **dowiedziony brak rozwiązania:** budżet 250 zł, każdy posiłek kosztuje ≥ 8 zł |
| S9 | Utrzymanie | 2200 | 500 | test skalowalności |
| S10 | Masa | 3500 | 300 | wąski korytarz ± 3 % (trudny) |

Domyślny budżet pozostałych scenariuszy: 700 zł; domyślny korytarz: ±8%, w S10: ±3%.
S8 jest niewykonalny, ponieważ 35 × 8 zł = 280 zł > 250 zł. Liczebność menu sama
w sobie nie dowodzi niewykonalności. Dla S1–S7, S9 i S10 generator dołącza plan
świadczący o wykonalności; walidator go sprawdza, ale algorytmy badane go nie otrzymują.

Każdy scenariusz obejmuje minimum 5 niezależnych instancji menu/profilu.
Każda instancja × każdy algorytm × **30 powtórzeń**: różne ziarna GA, ta sama pula
wejściowa dla trzech metod. Nie traktuj 30 uruchomień na jednym menu jak 30 niezależnych
problemów. Do testów parowanych użyj zagregowanych wyników na tych samych instancjach.
Wyniki deterministycznych metod mogą mieć różny czas, ale przy braku przerwania limitem
powinny mieć tę samą wartość celu.

W finalnym porównaniu: ten sam sprzęt, jedna metoda naraz, limit 10 s, te same C1–C9,
wagi i dane. Wyłącz rankingowe przycinanie puli dla podstawowego testu skalowalności;
wpływ top-N badaj osobno. Wyłącz kaskadę fallbacku - wynik GA nie może być zapisany
jako wynik MILP. Zapisuj wersję kodu, dane/ich hash, seed, status, limit czasu,
liczbę generacji i specyfikację CPU/RAM. Statystyki jakości licz tylko dla poprawnych
wyników, obok zawsze raportuj odsetek znalezionych planów i timeoutów.

Dodatkowo wykonaj porównanie MILP/GA/baseline z limitem 4 s na tych samych instancjach
evaluation, również bez fallbacku. To wariant odpowiadający budżetowi aplikacji i podstawa
wyboru strategii domyślnej w I-040; limit 10 s służy szerszej analizie jakości i skalowania.
Nie mieszaj wyników obu limitów w jednej grupie statystycznej.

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
| `objectiveValue` | wartość funkcji celu (wspólna dla obu - kluczowe dla uczciwości porównania!) | mniej = lepiej |
| `stdDev(objective)` | odchylenie standardowe z 30 uruchomień | mniej = lepiej |

> **Warunek uczciwego porównania:** obie metody muszą być oceniane **tą samą funkcją celu**.
> Obie optymalizują $Z$ przy tych samych ograniczeniach; GA dodaje mechanizm obsługi
> niepoprawnych kandydatów. Każdy wynik przeliczamy niezależnie przez
> `evaluatePlan(plan, profile, rules)`. Porównanie obejmuje również przypadki, gdy metoda
> nie zwróciła planu. Wynik bez istotnej różnicy też jest prawidłowym wynikiem badania.

### Analiza statystyczna

- Statystyki opisowe: mediana, średnia, odchylenie standardowe, min/max, p95.
- Test istotności różnic: **Wilcoxon signed-rank** (rozkłady zwykle nienormalne)
  lub test t-Studenta po weryfikacji normalności (Shapiro-Wilk).
- Wielkość efektu dobrana do testu i parowania instancji; definicja i założenia podane w raporcie.
- Wykresy: boxploty czasu i jakości per scenariusz, krzywa zbieżności GA
  (najlepszy/średni fitness vs. generacja), wykres skalowalności czasu od rozmiaru menu.

### Uruchamianie badania

```bash
npm run benchmark -- --scenarios all --runs 30 --out benchmarks/results.csv
npm run benchmark:report          # generuje wykresy PNG + tabele markdown
```

Wyniki trafiają do tabeli `BenchmarkRun` oraz do `benchmarks/results.csv`
(surowe dane muszą być załącznikiem pracy - to dowód przeprowadzenia badania).

---

## 4.6. Hipotezy badawcze

| # | Hipoteza | Oczekiwany wynik |
|---|---|---|
| H1 | MILP znajduje rozwiązania o niższej wartości funkcji celu niż GA | do weryfikacji; tylko status OPTIMAL oznacza dowiedzione optimum |
| H2 | GA jest szybszy przy dużym menu (≥ 500 posiłków) | do weryfikacji - MILP może rosnąć wykładniczo |
| H3 | GA daje bardziej różnorodne plany | prawdopodobnie prawdziwa - losowość sprzyja różnorodności |
| H4 | MILP jednoznacznie wykrywa brak rozwiązania dopuszczalnego (S8), GA tylko „nie znajduje” | prawdopodobnie prawdziwa - istotna przewaga praktyczna MILP |
| H5 | GA ma istotny rozrzut wyników między uruchomieniami | prawdopodobnie prawdziwa - problem dla UX (ten sam profil → różne plany) |

Uwaga: **hipotezy mogą się nie potwierdzić i to jest w porządku** - negatywny wynik
opisany rzetelnie jest lepszy niż naciągnięty pozytywny.

## 4.7. Kryteria wyboru algorytmu do wdrożenia

Najpierw sprawdź poprawność: **do zamówienia trafia wyłącznie plan z `feasible = true`**.
Naruszeń twardych nie można zrównoważyć czasem ani ceną. Dla każdej metody osobno
raportuj odsetek poprawnych wyników, timeouty i przypadki bez znalezionego planu.
Wybierz metodę z najwyższym odsetkiem znalezionych poprawnych planów na wykonalnych
instancjach wariantu 4 s; w razie remisu porównaj wyniki punktowo według poniższych wag.
Normalizację punktów ustal przed końcowym badaniem i opisz brakujące wyniki.

| Kryterium | Waga |
|---|---|
| Jakość poprawnych rozwiązań (objectiveValue) | 50 % |
| Czas działania p95 | 30 % |
| Powtarzalność jakości | 10 % |
| Różnorodność diety | 10 % |

Wybrany algorytm zostaje domyślny w `recommendations-service`, drugi pozostaje w kodzie
za flagą (`OPTIMIZER_STRATEGY=milp|genetic|greedy`) - dzięki temu na obronie można
przełączyć algorytm na żywo i pokazać różnicę. Bardzo dobry element demonstracji.

**Rozwiązanie hybrydowe (rozszerzenie):** GA generuje szybkie rozwiązanie startowe,
MILP używa go jako warm start / ograniczenia górnego. Jeśli starczy czasu - świetny punkt
na ocenę wyróżniającą.

---

## 4.8. Content-based filtering (warstwa poprzedzająca optymalizację)

Optymalizator działa na **przefiltrowanej i wstępnie ocenionej** puli posiłków:

1. **Filtrowanie twarde:** usuń posiłki z alergenami użytkownika, niezgodne z typem diety,
   niedostępne, zawierające nielubiane składniki.
2. **Scoring podobieństwa** - wektor cech posiłku:
   `[kcal_norm, białko%, węgle%, tłuszcz%, cena_norm, tagi_diety (one-hot)]`,
   wektor preferencji użytkownika budowany z profilu + historii zamówień (posiłki zamówione
   i nieodrzucone dostają wagę +1).
   Podobieństwo: **cosinus** między wektorami.
3. **Zróżnicowana pula w aplikacji:** maksymalnie 40 na kategorię, zawsze spośród
   posiłków po filtrach twardych. Wariant startowy: 20 najlepszych CBF, 5 najtańszych,
   5 o najwyższym białko/kcal, 5 reprezentujących różne przedziały kcal (od niskich po
   wysokie), 5 losowanych z pozostałych. Deduplikuj po mealId; uzupełniaj wolne miejsca
   z pozostałych kandydatów w stabilnym rankingu, do min(40, dostępna liczba).
   Remisy rozstrzygaj po ID, losowanie używa zapisanego seeda i wersji konfiguracji.
   Takie same wejścia dają taką samą pulę niezależnie od wybranego solvera.
   `poolSeed` jest osobny od seeda GA; pula instancji nie zmienia się między jej
   30 powtórzeniami, gdy mierzymy zmienność samego GA.
4. **Rozszerzanie:** gdy przycięta pula nie daje poprawnego wyniku, rozszerz ją do pełnej
   puli w pozostałym limicie czasu. Niewykonalność przyciętej puli nie dowodzi
   niewykonalności pełnego menu. Dobór różnorodny nie gwarantuje wykonalności ani
   przyspieszenia - porównaj go z samym top-CBF i pełną pulą w osobnym eksperymencie.

Podstawowe badanie solverów nadal korzysta z pełnej puli po filtrach twardych.
W dodatkowych pomiarach przycięcia wszystkie metody otrzymują identyczną, wcześniej
zapisaną pulę i seed. Zmiana sposobu doboru nie może być ukryta pod nazwą algorytmu.

Przy 7 dniach i limicie dwóch użyć posiłku potrzeba co najmniej `ceil(7/2) = 4` posiłków
na kategorię. To warunek konieczny, ale niewystarczający - pozostają kcal, makro i budżet.
Na początku bez historii zamówień wektor preferencji wynika wyłącznie z profilu;
historia jest opcjonalnym wzbogaceniem, nie zależnością blokującą pierwszą generację.

To ważne: filtrowanie i optymalizacja to **dwa różne etapy** - w pracy opisz je osobno,
bo często są mylone.

## 4.9. Doradca AI (Groq, model konfigurowalny)

Rola AI: **wyjaśnianie i doradztwo, nigdy generowanie planu**. Plan pochodzi z algorytmu
optymalizacji - LLM nie może wymyślać wartości odżywczych.

- Model wybierany przez `GROQ_MODEL`; dostępność i limity konta sprawdź przy integracji,
  a nazwę i datę pomiaru zapisz w raporcie. Plan nie zakłada stałego darmowego limitu.
- Prompt systemowy zawiera: cel użytkownika, TDEE, cele makro, alergie, skrót aktualnego planu.
- **Zabezpieczenia:** limit długości wiadomości, rate limit (np. 20 wiadomości/h/użytkownik),
  filtr tematyczny (odmowa odpowiedzi poza dietetyką), obowiązkowa klauzula
  „nie zastępuje porady lekarskiej”, minimalizacja kontekstu i usunięcie identyfikatorów.
  Dane żywieniowe i tekst rozmowy nadal mogą być wrażliwe - nie nazywaj ich automatycznie
  anonimowymi. Całe żądanie, łącznie z maksymalnie jednym ponowieniem, ma limit 15 s;
  gateway ma 20 s timeoutu tej trasy. Niedostępność czatu nie blokuje planów ani zamówień.
- Rejestruj `tokensUsed` i `latencyMs` - dane do rozdziału o kosztach i wydajności integracji AI.

---

## 4.10. Optymalizacja tras dostaw

Osobny, mniejszy problem optymalizacyjny (TSP/VRP) w `delivery-service`:

1. Pobierz dostawy na dany dzień → współrzędne (geokodowane przy zapisie adresu).
2. Pobierz **macierz odległości i czasów** z ORS (`/v2/matrix/driving-car`) - z cache.
3. **Nearest neighbor:** start z depotu, zawsze najbliższy nieodwiedzony punkt, powrót do depotu.
4. **Ulepszenie 2-opt** (rozszerzenie): iteracyjnie odwracaj fragmenty trasy, jeśli skraca to długość.
5. Zapisz `Route` + `RouteStop` z sekwencją i ETA.

Metryki do porównania NN vs. NN+2-opt: całkowity dystans, czas przejazdu, czas obliczeń.
Nie zakładaj z góry poprawy; jej wielkość i koszt obliczeń wynikają z pomiarów.

**Limity ORS:** zależą od endpointu i planu konta. Sprawdź je przy integracji i zapisz
datę oraz źródło w konfiguracji/raporcie; obsłuż 429 i limit lokalizacji. Cache jest
obowiązkowy. Dla większych zestawów MVP zwraca czytelny limit, a klastrowanie jest rozszerzeniem.
