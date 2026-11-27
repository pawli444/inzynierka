# I-034 - Próba GA w scenariuszu S2

Na instancji `S2-evaluation-0-87bd2cf2eef7` GA znalazł **5/5 poprawnych
planów**. Każda próba używała innego ziarna solvera, pełnej puli 300 posiłków
i limitu 4 s. Wszystkie wyniki zakończyły się statusem `FEASIBLE` i przeszły
ewaluację C1–C9.

| Próba | Czas w workerze [ms] |
| ----- | -------------------- |
| 1     | 1168,11              |
| 2     | 1244,60              |
| 3     | 1158,72              |
| 4     | 1038,20              |
| 5     | 1710,20              |

Mediana wyniosła 1168,11 ms. Nieudane próby GA i błędy runnera miały licznik 0.
Pomiary wykonano w Linux x64 na WSL2, Intel Core i5-12450H z 12 procesorami
logicznymi, Node 24.21.0. `solveTimeMs` obejmuje pracę w workerze po rozgrzewce.
[Surowe wyniki wszystkich metod](results.csv.gz) · [Konfiguracja i sprzęt](results.csv.manifest.json).

```bash
out_dir=$(mktemp -d /tmp/nutriplan-i034-replay.XXXXXX)
npm run benchmark -- --scenarios S2 --split evaluation --purpose pilot \
  --instances 1 --runs 5 --warmups 3 --time-limit-ms 4000 \
  --pool full --storage csv --out "$out_dir/results.csv"
```
