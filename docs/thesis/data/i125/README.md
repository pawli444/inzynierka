# Dane I-125 do rozdziału wydajności

`k6/before` i `k6/after` zawierają oryginalne podsumowania k6 poszczególnych
scenariuszy. Ich nazwy odpowiadają kluczom `phases.<faza>.cases` w [raporcie agregującym](../../../../testing/reports/i125/measurements.json).
Podsumowania zawierają percentyle, liczniki i wyniki progów narzędzia.
Pojedyncze zdarzenia HTTP i próbki profilera mają osobne lokalne archiwum.

Wykresy wydrukowe odtworzono z lokalnego `testing/load-results/i125-20261117`
poleceniem `scripts/report-performance-study.py` z parametrem `--dpi 320`.
Przed zapisem porównano metryki, zakresy pomiarów i dane środowiskowe obu faz
z zapisanym raportem. [Rozdział](../../wydajnosc.md), [wykresy](../../assets/i125).
