# I-125 - wyniki pomiarów

Status: pełne pomiary przed/po; interpretacja w osobnym raporcie.

Przepustowość to HTTP req/s; błędy obejmują także odpowiedzi inne niż oczekiwany kontrakt.
Statystyki endpointów obejmują cały profil, kolumna plateau tylko stałe 100 VU.

| Faza | Przypadek | Żądania | HTTP req/s | Błędy HTTP % | CRUD plateau p95 ms | Generacja p95 ms | SLO |
|---|---|---:|---:|---:|---:|---:|---|
| before | load-100-cold | 205618 | 244.73 | 0.00 | 401.52 | - | PASS |
| before | generate-1-cold | 35 | 0.19 | 0.00 | - | 4271.11 | FAIL |
| before | generate-1-warm | 35 | 0.19 | 0.00 | - | 4217.88 | FAIL |
| before | generate-2-warm | 70 | 0.38 | 0.00 | - | 4358.67 | PASS |
| before | generate-4-warm | 122 | 0.66 | 18.85 | - | 7325.02 | FAIL |
| before | stress-500-cold | 103122 | 245.26 | 0.90 | - | - | FAIL |
| before | spike-1000-cold | 81492 | 661.34 | 77.38 | - | - | FAIL |
| before | smoke-1-cold | 55 | 0.88 | 0.00 | - | 4349.24 | PASS |
| after | load-100-cold | 190211 | 226.31 | 0.00 | 491.14 | - | PASS |
| after | generate-1-cold | 159 | 0.88 | 0.00 | - | 186.29 | PASS |
| after | generate-1-warm | 159 | 0.88 | 0.00 | - | 175.30 | PASS |
| after | generate-2-warm | 304 | 1.68 | 0.00 | - | 292.70 | PASS |
| after | generate-4-warm | 584 | 3.23 | 0.00 | - | 468.22 | PASS |
| after | stress-500-cold | 89390 | 212.38 | 0.00 | - | - | PASS |
| after | spike-1000-cold | 23997 | 193.78 | 3.70 | - | - | FAIL |
| after | smoke-1-cold | 200 | 3.28 | 0.00 | - | 211.22 | PASS |

## Endpointy przed/po

| Przypadek | Endpoint | p95 przed ms | p95 po ms | Zmiana % |
|---|---|---:|---:|---:|
| load-100-cold | address_create | 397.76 | 489.03 | 22.95 |
| load-100-cold | address_delete | 400.29 | 494.65 | 23.57 |
| load-100-cold | me | 378.11 | 459.02 | 21.40 |
| load-100-cold | meals | 338.33 | 406.26 | 20.08 |
| load-100-cold | orders_read | 193.46 | 232.49 | 20.17 |
| load-100-cold | profile_read | 398.33 | 475.96 | 19.49 |
| load-100-cold | profile_write | 434.40 | 527.94 | 21.53 |
| generate-1-cold | generate | 4271.11 | 186.29 | -95.64 |
| generate-1-warm | generate | 4217.88 | 175.30 | -95.84 |
| generate-2-warm | generate | 4358.67 | 292.70 | -93.28 |
| generate-4-warm | generate | 7325.02 | 468.22 | -93.61 |
| stress-500-cold | address_create | 2506.52 | 2501.62 | -0.20 |
| stress-500-cold | address_delete | 2503.39 | 2499.15 | -0.17 |
| stress-500-cold | me | 2538.75 | 2496.13 | -1.68 |
| stress-500-cold | meals | 409.73 | 484.84 | 18.33 |
| stress-500-cold | orders_read | 301.76 | 318.63 | 5.59 |
| stress-500-cold | profile_read | 2484.86 | 2498.38 | 0.54 |
| stress-500-cold | profile_write | 2625.74 | 2543.85 | -3.12 |
| spike-1000-cold | address_create | 3645.59 | 11998.78 | 229.13 |
| spike-1000-cold | address_delete | 3782.42 | 10227.07 | 170.38 |
| spike-1000-cold | me | 3506.01 | 12000.17 | 242.27 |
| spike-1000-cold | meals | 804.67 | 819.52 | 1.85 |
| spike-1000-cold | orders_read | 1286.05 | 482.72 | -62.46 |
| spike-1000-cold | profile_read | 3546.35 | 12000.09 | 238.38 |
| spike-1000-cold | profile_write | 3654.03 | 11914.47 | 226.06 |
| smoke-1-cold | generate | 4349.24 | 211.22 | -95.14 |
| smoke-1-cold | login | 520.36 | 490.39 | -5.76 |
| smoke-1-cold | meals | 75.60 | 24.99 | -66.95 |
| smoke-1-cold | order_create | 259.28 | 86.72 | -66.55 |
| smoke-1-cold | plan_accept | 48.45 | 43.01 | -11.22 |

## Jakość zwróconych planów

Koszt w groszach. Niższe Z i odchylenia są lepsze; wyższa różnorodność jest lepsza.

| Faza | Przypadek | Plany | Z średnie | Kalorie MAPE % | Makro MAPE % | Różnorodność | Koszt średni gr |
|---|---|---:|---:|---:|---:|---:|---:|
| before | generate-1-cold | 35 | 0.092836 | 2.6215 | 4.8803 | 0.8286 | 53170.00 |
| before | generate-1-warm | 35 | 0.092836 | 2.6215 | 4.8803 | 0.8286 | 53170.00 |
| before | generate-2-warm | 70 | 0.098510 | 2.3412 | 6.0151 | 0.7731 | 54816.00 |
| before | generate-4-warm | 99 | 0.105506 | 3.2649 | 6.4984 | 0.7893 | 55413.56 |
| before | smoke-1-cold | 11 | 0.092836 | 2.6215 | 4.8803 | 0.8286 | 53170.00 |
| after | generate-1-cold | 159 | 0.079664 | 0.7735 | 3.0393 | 0.8286 | 56256.00 |
| after | generate-1-warm | 159 | 0.079664 | 0.7735 | 3.0393 | 0.8286 | 56256.00 |
| after | generate-2-warm | 304 | 0.079173 | 0.7008 | 2.6863 | 0.8286 | 57538.00 |
| after | generate-4-warm | 584 | 0.080034 | 0.8851 | 2.6422 | 0.8429 | 57745.50 |
| after | smoke-1-cold | 40 | 0.079664 | 0.7735 | 3.0393 | 0.8286 | 56256.00 |

Pełne zasoby, SQL, pętla zdarzeń, statusy HTTP oraz niezaliczone progi są w `measurements.json`.
