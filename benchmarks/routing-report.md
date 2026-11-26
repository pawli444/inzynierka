# Porównanie NN z NN + 2-opt (I-088)

Badanie obejmuje **100 instancji** i **1800 pomiarów**. Obie metody dostały tę samą kierunkową macierz na każdej instancji.

| Przystanki | Dystans NN [km] | Dystans 2-opt [km] | Skrócenie dystansu [%] | Przejazd NN [min] | Przejazd 2-opt [min] | Skrócenie przejazdu [%] | Obliczenia NN [ms] | Obliczenia 2-opt [ms] | Trasy krótsze |
| --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| 5 | 9.52 | 8.57 | 7.07 | 16.77 | 14.86 | 7.29 | 0.008 | 0.021 | 19/20 |
| 10 | 13.67 | 12.40 | 8.51 | 23.85 | 21.88 | 8.26 | 0.012 | 0.054 | 18/20 |
| 20 | 18.56 | 16.94 | 7.64 | 32.79 | 29.43 | 8.20 | 0.022 | 0.210 | 19/20 |
| 30 | 22.40 | 20.18 | 12.89 | 39.26 | 35.84 | 11.98 | 0.039 | 0.923 | 19/20 |
| 50 | 29.93 | 27.17 | 4.33 | 52.27 | 48.29 | 4.73 | 0.091 | 2.888 | 20/20 |

2-opt skrócił dystans w **95/100** instancji. Mediana skrócenia wyniosła **8.27%**, a największe skrócenie **37.32%**. Żadna z porównanych tras nie zwiększyła dystansu. W 4 instancjach mediana czasu przejazdu wzrosła. Solver wybiera trasę według dystansu, więc krótsza trasa może jechać wolniej.

![Rozkład skrócenia dystansu i czasu przejazdu oraz mediana czasu obliczeń](routing-results.svg)

## Metoda

- Użyto implementacji NN i 2-opt z delivery-service. Domyślny limit 2-opt wynosił 40 ms i obejmował start NN. Czas obliczeń pochodzi z wnętrza solvera, bez budowy macierzy.
- Sieć to syntetyczna siatka 11 × 11 węzłów. Pionowe ulice w środku są jednokierunkowe, poziome i skrajne pionowe są dwukierunkowe. Odcinki mają długość 265–320 m i prędkość 25–45 km/h. Macierz przechowuje najkrótsze odległości i czas przejazdu po odpowiadającej ścieżce. Każda instancja ma wspólne centralne depot oraz unikalne przystanki losowane bez zwracania.
- Użyto ziarna `i088-grid-v1`, po 20 instancji dla 5, 10, 20, 30 i 50 przystanków. Po sześciu rundach rozgrzewki każdą parę uruchomiono dziewięć razy, naprzemiennie zmieniając kolejność metod.
- Najpierw wyliczono mediany z powtórzeń dla instancji, potem mediany między instancjami. Skrócenie to procentowa różnica względem NN w tej samej instancji.
- Środowisko pomiaru: Node v24.21.0, linux/x64, 12th Gen Intel(R) Core(TM) i5-12450H.

Wyniki opisują tę sieć syntetyczną. Nie są pomiarem ruchu drogowego ani wywołań OpenRouteService. Czasy obliczeń zależą od sprzętu i obciążenia. Or-opt pozostaje oddzielnym opcjonalnym rozszerzeniem.

## Powtórzenie pomiaru

```bash
npm run benchmark:routing -- /tmp/nutriplan-routing
.venv-benchmark/bin/python scripts/report-routing.py /tmp/nutriplan-routing /tmp/routing-report.md /tmp/routing-results.svg
```

Środowisko Python z Matplotlib przygotowuje `npm run benchmark:report:setup`. Dane źródłowe są w [measurements.csv](routing-data/measurements.csv) i [environment.json](routing-data/environment.json).
