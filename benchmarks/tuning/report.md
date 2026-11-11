# I-038 — strojenie i zamrożenie konfiguracji

Badanie wykonano wyłącznie na split=tuning, bez użycia wyników evaluation. Limit natywny: 4000 ms. Pula pełna po filtrach twardych, bez fallbacku. Pomiarów: 1920.

## Protokół ustalony przed pomiarami

Kalibracja: cztery warianty wag/granic, scenariusze S2, S4, S5, S6, 5 niezależnych instancji i 2 próby na instancję, MILP/GA/greedy. Siatka: 48 kombinacji × 3 scenariusze × 5 instancji × 2 próby GA. Wagi i ograniczenia są ustalone przed siatką.

Praca sekwencyjna. Jeden stały worker na konfigurację/metodę, trzy odrzucone rozgrzewki przed pierwszym pomiarem; worker pozostaje rozgrzany między instancjami. Nowy worker po awarii wymaga nowych rozgrzewek. To protokół tuningu, osobny od końcowego benchmarku z rozgrzewką per instancja/metoda.

Konfiguracje wykonano w deterministycznie przemieszanej kolejności. Wszystkie warianty mają te same instancje oraz sparowane seedy prób (oddzielne od rozgrzewek). Każdy plan oceniono niezależnie; zapisane ID posiłków odtworzono i oceniono ponownie przed publikacją raportu.

Wybór kalibracji: Highest feasible rate, then lowest balanced mean of calorie/macro MAPE; ties by variant ID. Never compare Z across weights; cost is reported, not a tie-breaker.

Wybór GA: Highest feasible rate, then lowest balanced mean of per-instance median Z; ties by median solver time, then configuration ID. All weights/constraints fixed before grid.

## Wagi i granice C3–C5

start: 0.50/0.20/0.30; nutrition: 0.45/0.10/0.45 (kcal/koszt/makro). standard: ±8% kcal, minimum białka 85%, maksimum tłuszczu 115%. strict: ±6%, 90%, 110%.

| Wariant            | Próby | Instancje | Poprawne [%] | MAPE kcal [%] | MAPE makro [%] | Koszt [PLN] | Czas mediana [ms] |
| ------------------ | ----- | --------- | ------------ | ------------- | -------------- | ----------- | ----------------- |
| start-standard     | 120   | 20        | 100.0000     | 0.6453        | 2.5487         | 273.5363    | 988.1106          |
| start-strict       | 120   | 20        | 87.5000      | 0.5669        | 2.3298         | 272.3875    | 1045.5972         |
| nutrition-standard | 120   | 20        | 100.0000     | 0.6660        | 2.3432         | 282.2344    | 874.5664          |
| nutrition-strict   | 120   | 20        | 84.1667      | 0.6083        | 2.1943         | 283.4166    | 1038.9009         |

Wybrano **nutrition-standard**: 100.0000% poprawnych wyników, zbilansowana średnia MAPE kalorii i makro 1.5046%. Porównano rzeczywiste błędy i koszt, bez porównywania Z liczonych przy innych wagach. Koszt nie jest tie-breakerem; pozostaje składnikiem ważonego Z i ograniczeniem budżetu.

Dla porównania wariant start-standard: MAPE kcal 0.6453%, MAPE makro 2.5487%, koszt 273.54 PLN, poprawne 100.0000%. Wybrany wariant: odpowiednio 0.6660%, 2.3432%, 282.23 PLN i 100.0000%. Tabela ujawnia także pogorszenie pojedynczego błędu lub wzrost kosztu, jeżeli towarzyszy poprawie przyjętego kryterium.

![Pilot wag i granic](calibration.png)

## Pełna tabela siatki

| Konfiguracja | Populacja | pc   | pm   | Próby | Instancje | Poprawne [%] | Mediana Z | Średnia median Z | Czas mediana [ms] | Generacje mediana | Ostatnia poprawa* | Stagnacja [próby] |
| ------------ | --------- | ---- | ---- | ----- | --------- | ------------ | --------- | ---------------- | ----------------- | ----------------- | ----------------- | ----------------- |
| p50-c70-m1   | 50        | 0.7  | 0.01 | 30    | 15        | 100.0000     | 0.042106  | 0.042176         | 265.6191          | 245.5             | 185.5             | 30                |
| p50-c70-m3   | 50        | 0.7  | 0.03 | 30    | 15        | 100.0000     | 0.041455  | 0.041965         | 306.5222          | 284.0             | 217.0             | 29                |
| p50-c70-m5   | 50        | 0.7  | 0.05 | 30    | 15        | 100.0000     | 0.042614  | 0.043435         | 328.4305          | 286.0             | 226.0             | 30                |
| p50-c70-m10  | 50        | 0.7  | 0.1  | 30    | 15        | 100.0000     | 0.050730  | 0.051279         | 177.3790          | 155.0             | 95.0              | 30                |
| p50-c85-m1   | 50        | 0.85 | 0.01 | 30    | 15        | 100.0000     | 0.042180  | 0.042311         | 263.4017          | 239.0             | 179.0             | 29                |
| p50-c85-m3   | 50        | 0.85 | 0.03 | 30    | 15        | 100.0000     | 0.042070  | 0.042259         | 246.9726          | 230.5             | 170.0             | 29                |
| p50-c85-m5   | 50        | 0.85 | 0.05 | 30    | 15        | 100.0000     | 0.042638  | 0.043359         | 333.2381          | 316.5             | 237.0             | 28                |
| p50-c85-m10  | 50        | 0.85 | 0.1  | 30    | 15        | 100.0000     | 0.052608  | 0.052391         | 126.6623          | 106.5             | 46.5              | 30                |
| p50-c95-m1   | 50        | 0.95 | 0.01 | 30    | 15        | 100.0000     | 0.042372  | 0.042400         | 246.3244          | 242.0             | 181.5             | 28                |
| p50-c95-m3   | 50        | 0.95 | 0.03 | 30    | 15        | 100.0000     | 0.041887  | 0.042109         | 292.4753          | 292.5             | 230.0             | 29                |
| p50-c95-m5   | 50        | 0.95 | 0.05 | 30    | 15        | 100.0000     | 0.042915  | 0.043241         | 313.2515          | 296.5             | 232.0             | 28                |
| p50-c95-m10  | 50        | 0.95 | 0.1  | 30    | 15        | 100.0000     | 0.051684  | 0.053948         | 97.1588           | 84.5              | 24.5              | 30                |
| p100-c70-m1  | 100       | 0.7  | 0.01 | 30    | 15        | 100.0000     | 0.041701  | 0.041861         | 445.9679          | 205.5             | 145.5             | 30                |
| p100-c70-m3  | 100       | 0.7  | 0.03 | 30    | 15        | 100.0000     | 0.041238  | 0.041365         | 602.6235          | 248.5             | 187.0             | 29                |
| p100-c70-m5  | 100       | 0.7  | 0.05 | 30    | 15        | 100.0000     | 0.042440  | 0.042937         | 691.4203          | 319.5             | 256.0             | 28                |
| p100-c70-m10 | 100       | 0.7  | 0.1  | 30    | 15        | 100.0000     | 0.053315  | 0.053749         | 236.4386          | 90.0              | 30.0              | 30                |
| p100-c85-m1  | 100       | 0.85 | 0.01 | 30    | 15        | 100.0000     | 0.041146  | 0.041615         | 544.8126          | 252.5             | 192.5             | 30                |
| p100-c85-m3  | 100       | 0.85 | 0.03 | 30    | 15        | 100.0000     | 0.041071  | 0.041357         | 638.3182          | 254.5             | 194.5             | 30                |
| p100-c85-m5  | 100       | 0.85 | 0.05 | 30    | 15        | 100.0000     | 0.042714  | 0.042714         | 706.6982          | 319.0             | 248.5             | 28                |
| p100-c85-m10 | 100       | 0.85 | 0.1  | 30    | 15        | 100.0000     | 0.054029  | 0.053919         | 208.7506          | 90.0              | 30.0              | 30                |
| p100-c95-m1  | 100       | 0.95 | 0.01 | 30    | 15        | 100.0000     | 0.041757  | 0.041709         | 525.1191          | 231.5             | 171.5             | 30                |
| p100-c95-m3  | 100       | 0.95 | 0.03 | 30    | 15        | 100.0000     | 0.041055  | 0.041782         | 573.2682          | 254.5             | 194.5             | 30                |
| p100-c95-m5  | 100       | 0.95 | 0.05 | 30    | 15        | 100.0000     | 0.042348  | 0.042886         | 616.0853          | 279.5             | 213.5             | 28                |
| p100-c95-m10 | 100       | 0.95 | 0.1  | 30    | 15        | 100.0000     | 0.055121  | 0.055192         | 159.2722          | 60.0              | 0.0               | 30                |
| p150-c70-m1  | 150       | 0.7  | 0.01 | 30    | 15        | 100.0000     | 0.041433  | 0.041636         | 715.8377          | 202.5             | 142.5             | 30                |
| p150-c70-m3  | 150       | 0.7  | 0.03 | 30    | 15        | 100.0000     | 0.040853  | 0.041079         | 778.0502          | 238.0             | 178.0             | 30                |
| p150-c70-m5  | 150       | 0.7  | 0.05 | 30    | 15        | 100.0000     | 0.042399  | 0.042741         | 1270.2605         | 343.5             | 257.5             | 26                |
| p150-c70-m10 | 150       | 0.7  | 0.1  | 30    | 15        | 100.0000     | 0.052039  | 0.052284         | 462.2370          | 127.0             | 67.0              | 30                |
| p150-c85-m1  | 150       | 0.85 | 0.01 | 30    | 15        | 100.0000     | 0.040771  | 0.041373         | 613.7311          | 209.0             | 149.0             | 30                |
| p150-c85-m3  | 150       | 0.85 | 0.03 | 30    | 15        | 100.0000     | 0.041033  | 0.041360         | 733.8603          | 229.5             | 169.5             | 30                |
| p150-c85-m5  | 150       | 0.85 | 0.05 | 30    | 15        | 100.0000     | 0.042713  | 0.042813         | 1110.2737         | 295.0             | 235.0             | 30                |
| p150-c85-m10 | 150       | 0.85 | 0.1  | 30    | 15        | 100.0000     | 0.055048  | 0.054702         | 306.1852          | 76.0              | 16.0              | 30                |
| p150-c95-m1  | 150       | 0.95 | 0.01 | 30    | 15        | 100.0000     | 0.040953  | 0.041393         | 659.0147          | 198.0             | 138.0             | 30                |
| p150-c95-m3  | 150       | 0.95 | 0.03 | 30    | 15        | 100.0000     | 0.040949  | 0.041035         | 923.5772          | 244.5             | 184.0             | 29                |
| p150-c95-m5  | 150       | 0.95 | 0.05 | 30    | 15        | 100.0000     | 0.043166  | 0.043726         | 976.8519          | 280.5             | 220.5             | 30                |
| p150-c95-m10 | 150       | 0.95 | 0.1  | 30    | 15        | 100.0000     | 0.055561  | 0.055563         | 238.2152          | 60.0              | 0.0               | 30                |
| p300-c70-m1  | 300       | 0.7  | 0.01 | 30    | 15        | 100.0000     | 0.040460  | 0.041146         | 1191.4206         | 172.5             | 112.5             | 30                |
| p300-c70-m3  | 300       | 0.7  | 0.03 | 30    | 15        | 100.0000     | 0.040396  | 0.040657         | 1732.3601         | 247.5             | 187.5             | 30                |
| p300-c70-m5  | 300       | 0.7  | 0.05 | 30    | 15        | 100.0000     | 0.042607  | 0.042951         | 2279.2633         | 295.0             | 228.0             | 25                |
| p300-c70-m10 | 300       | 0.7  | 0.1  | 30    | 15        | 100.0000     | 0.054674  | 0.054275         | 822.0669          | 103.5             | 43.5              | 30                |
| p300-c85-m1  | 300       | 0.85 | 0.01 | 30    | 15        | 100.0000     | 0.040739  | 0.040953         | 1326.6315         | 177.0             | 117.0             | 30                |
| p300-c85-m3  | 300       | 0.85 | 0.03 | 30    | 15        | 100.0000     | 0.040221  | 0.040822         | 1808.7395         | 252.5             | 192.5             | 30                |
| p300-c85-m5  | 300       | 0.85 | 0.05 | 30    | 15        | 100.0000     | 0.042734  | 0.042902         | 3033.5313         | 302.5             | 232.0             | 22                |
| p300-c85-m10 | 300       | 0.85 | 0.1  | 30    | 15        | 100.0000     | 0.055121  | 0.055686         | 555.4107          | 60.0              | 0.0               | 30                |
| p300-c95-m1  | 300       | 0.95 | 0.01 | 30    | 15        | 100.0000     | 0.040699  | 0.040981         | 1179.4869         | 162.5             | 102.5             | 30                |
| p300-c95-m3  | 300       | 0.95 | 0.03 | 30    | 15        | 100.0000     | 0.040305  | 0.040747         | 2047.1958         | 249.0             | 169.5             | 26                |
| p300-c95-m5  | 300       | 0.95 | 0.05 | 30    | 15        | 100.0000     | 0.044222  | 0.045374         | 2028.0654         | 290.0             | 221.5             | 28                |
| p300-c95-m10 | 300       | 0.95 | 0.1  | 30    | 15        | 100.0000     | 0.055561  | 0.055928         | 496.5310          | 60.0              | 0.0               | 30                |

*Ostatnią poprawę obliczono dla stopReason=STAGNATION, odejmując limit stagnacji od numeru ostatniego pokolenia.

Mediana Z obejmuje wszystkie poprawne próby danej konfiguracji. W rankingu i na wykresach używamy średniej median Z obliczonych dla poszczególnych instancji, z równą wagą scenariuszy. Mediana czasu obejmuje pomiary worker-wall. Przerwania przez watchdog uwzględniono w statusach.

![Heatmapa](heatmap.png)

## Kompromis jakość/czas

| Populacja | Najlepszy wariant | Poprawne [%] | Z        | Mediana czasu [ms] |
| --------- | ----------------- | ------------ | -------- | ------------------ |
| 50        | p50-c70-m3        | 100.0000     | 0.041965 | 306.5222           |
| 100       | p100-c85-m3       | 100.0000     | 0.041357 | 638.3182           |
| 150       | p150-c95-m3       | 100.0000     | 0.041035 | 923.5772           |
| 300       | p300-c70-m3       | 100.0000     | 0.040657 | 1732.3601          |

Wybrano **p300-c70-m3**: populacja 300, pc=0.7, pm=0.03. Poprawne wyniki: 100.0000%; zbilansowane Z=0.040657; mediana czasu 1732.3601 ms. Pierwszeństwo ma wykonalność, potem jakość w stałym budżecie 4 s; czas rozstrzyga wyłącznie remisy Z. Punkty pozostałych konfiguracji pokazują koszt wyższej populacji bez ukrywania mniej skutecznych wariantów.

![Populacja, jakość i czas](population-tradeoff.png)

## Zamrożenie i pochodzenie

Konfiguracja: i038-4e1e081836dd. Źródłowy protokół, sprzęt, wersja kodu i agregaty: [summary.json](summary.json). Parametry: [frozen.json](frozen.json). Pełne pomiary z ID posiłków: [evidence.jsonl.gz](evidence.jsonl.gz); SHA-256 rozpakowanego JSONL: 4e1e081836dd073bbc42d6c17c961d4f992a6b78d0ad58fd80ee5dcf4eadab9c.

Wspólne parametry obowiązują wszystkie metody i ewaluator; S10 zachowuje zaplanowany wyjątek ±3% kcal. Strojenie nie zmienia domyślnej strategii milp — wybór metody należy do I-040 po I-039.

To dobór konfiguracji, nie końcowy dowód przewagi metody. Próby tej samej instancji nie są niezależnymi problemami. Nie kontrolowano wszystkich zewnętrznych procesów na komputerze; zegarowy stop i obciążenie mogą zmieniać liczbę pokoleń. Ocena końcowa musi użyć nieprzeglądanych instancji i ziaren evaluation oraz osobnych przebiegów 4 s / 10 s.
