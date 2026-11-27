# I-125 - wyniki pomiarów

Status: częściowe pomiary; I-125 nieukończone.

Przepustowość to HTTP req/s; błędy obejmują także odpowiedzi inne niż oczekiwany kontrakt.
Statystyki endpointów obejmują cały profil, kolumna plateau tylko stałe 100 VU.

| Faza   | Przypadek       | Żądania | HTTP req/s | Błędy HTTP % | CRUD plateau p95 ms | Generacja p95 ms | SLO  |
| ------ | --------------- | ------: | ---------: | -----------: | ------------------: | ---------------: | ---- |
| before | load-100-cold   |  205618 |     244.73 |         0.00 |              401.52 |                - | PASS |
| before | generate-1-cold |      35 |       0.19 |         0.00 |                   - |          4271.11 | FAIL |
| before | generate-1-warm |      35 |       0.19 |         0.00 |                   - |          4217.88 | FAIL |
| before | generate-2-warm |      70 |       0.38 |         0.00 |                   - |          4358.67 | PASS |
| before | generate-4-warm |     122 |       0.66 |        18.85 |                   - |          7325.02 | FAIL |
| before | stress-500-cold |  103122 |     245.26 |         0.90 |                   - |                - | FAIL |
| before | spike-1000-cold |   81492 |     661.34 |        77.38 |                   - |                - | FAIL |
| before | smoke-1-cold    |      55 |       0.88 |         0.00 |                   - |          4349.24 | PASS |

## Endpointy przed/po

| Przypadek | Endpoint | p95 przed ms | p95 po ms | Zmiana % |
| --------- | -------- | -----------: | --------: | -------: |

## Jakość zwróconych planów

Koszt w groszach. Niższe Z i odchylenia są lepsze; wyższa różnorodność jest lepsza.

| Faza   | Przypadek       | Plany | Z średnie | Kalorie MAPE % | Makro MAPE % | Różnorodność | Koszt średni gr |
| ------ | --------------- | ----: | --------: | -------------: | -----------: | -----------: | --------------: |
| before | generate-1-cold |    35 |  0.092836 |         2.6215 |       4.8803 |       0.8286 |        53170.00 |
| before | generate-1-warm |    35 |  0.092836 |         2.6215 |       4.8803 |       0.8286 |        53170.00 |
| before | generate-2-warm |    70 |  0.098510 |         2.3412 |       6.0151 |       0.7731 |        54816.00 |
| before | generate-4-warm |    99 |  0.105506 |         3.2649 |       6.4984 |       0.7893 |        55413.56 |
| before | smoke-1-cold    |    11 |  0.092836 |         2.6215 |       4.8803 |       0.8286 |        53170.00 |

Pełne zasoby, SQL, pętla zdarzeń, statusy HTTP oraz niezaliczone progi są w `measurements.json`.
