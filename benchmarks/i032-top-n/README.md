# I-032 - Wpływ przycięcia puli posiłków

Porównano pełną pulę 300 posiłków z Top-N ograniczonym do 40 posiłków w każdej
z pięciu kategorii. Każdy wariant otrzymał te same dane bazowe i ziarna solvera.
Pomiar objął S2, S5 i S10 na zbiorze `tuning`, po dwie syntetyczne instancje
na scenariusz. Cztery mierzone próby na wariant, instancję i metodę dały
**72 pary i 144 rekordy**. Każdy worker wykonał wcześniej trzy rozgrzewki.

| Metoda | Wykonalne pełna / Top-N | Mediana czasu pełna / Top-N [ms] | Pary z dwoma planami | Mediana różnicy Z |
| ------ | ----------------------- | -------------------------------- | -------------------- | ----------------- |
| MILP   | 16/24 · 24/24           | 2039,391 · 2020,990              | 16                   | −0,003734         |
| GA     | 24/24 · 24/24           | 1582,439 · 1620,949              | 24                   | +0,004057         |
| Greedy | 24/24 · 24/24           | 0,496 · 0,357                    | 24                   | +0,011676         |

Czas `solveTimeMs` obejmuje przygotowanie modelu i pracę solvera w workerze.
Natywny limit wynosił 2 s. Różnica Z to `Z(Top-N) − Z(pełna)` liczona osobno dla
każdej pary dwóch dopuszczalnych planów. Mniejsza wartość Z oznacza lepszy wynik.
Ewaluator C1–C9 potwierdził wszystkie zwrócone plany. Wyniki per scenariusz,
statusy i dane środowiska są w [podsumowaniu JSON](summary.json).

Osiem prób MILP na pełnej puli skończyło się statusem `TIMEOUT` w S10.
W każdej z tych par Top-N znalazł dopuszczalny plan. W S2 i S5 MILP znalazł
plan we wszystkich próbach obu wariantów. GA i Greedy miały pełną wykonalność
w tej próbie oraz dodatnią medianę sparowanej zmiany Z. Mediana czasu GA w S10
wzrosła z 1584 ms do 1777 ms. Wyniki pokazują zachowanie wybranych sześciu
instancji przy limicie 2 s. Powtórzenia tej samej instancji współdzielą menu
i profil.

## Dane i odtworzenie

| Scenariusz | Pełna pula                                                      | Top-N                                                             |
| ---------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| S2         | [CSV](S2-full.csv.gz) · [manifest](S2-full.csv.manifest.json)   | [CSV](S2-top-n.csv.gz) · [manifest](S2-top-n.csv.manifest.json)   |
| S5         | [CSV](S5-full.csv.gz) · [manifest](S5-full.csv.manifest.json)   | [CSV](S5-top-n.csv.gz) · [manifest](S5-top-n.csv.manifest.json)   |
| S10        | [CSV](S10-full.csv.gz) · [manifest](S10-full.csv.manifest.json) | [CSV](S10-top-n.csv.gz) · [manifest](S10-top-n.csv.manifest.json) |

```bash
out_dir=$(mktemp -d /tmp/nutriplan-i032-replay.XXXXXX)
for trial in S2:full S2:top-n S5:top-n S5:full S10:full S10:top-n; do
  scenario=${trial%:*}
  pool=${trial#*:}
  npm run benchmark -- --scenarios "$scenario" --split tuning --purpose pilot \
    --instances 2 --runs 4 --warmups 3 --time-limit-ms 2000 \
    --seed nutriplan-i032-pool-v1 --pool "$pool" --storage csv \
    --out "$out_dir/$scenario-$pool.csv"
done
```

Kluczem parowania są instancja, metoda i indeks próby. Sprawdzono zgodność
ziarna danych, hashu instancji, ziarna solvera i limitu w każdej parze. Wszędzie
zgadzają się commit, hash źródeł i sprzęt. Nieśledzone jeszcze CSV z pierwszej
serii ustawiły `codeDirty` w późniejszych manifestach. Badanie końcowe I-039
używa osobnych danych i limitów. [Protokół I-039](../../docs/thesis/badanie-porownawcze.md).
