# Materiały do pracy dyplomowej — NutriPlan

Pakiet I-136 łączy tekst rozdziałów z dowodami z repozytorium. Każdy raport
należy cytować razem z wersją i zakresem pomiaru podanymi w jego manifeście.
Wartości z lokalnego benchmarku, prób funkcjonalnych i symulacji kosztu
opisują różne pytania badawcze.

## Rozdziały i materiały

- [Pełny przegląd aplikacji, API i dostępności funkcji w interfejsie](przeglad-aplikacji-nutriplan.md).

- [Badanie porównawcze algorytmów](badanie-porownawcze.md) oraz [decyzja o solverze](../adr/ADR-008-default-optimizer.md).
- [Bezpieczeństwo](bezpieczenstwo.md), [wydajność](wydajnosc.md) i [porównanie wdrożeń](chmura-vs-lokalnie.md).
- [Wnioski i kierunki rozwoju](wnioski.md), [bibliografia](bibliografia.md) i [rejestr ADR](../adr/README.md).
- [Diagramy C4, ERD i przepływów](../diagrams/README.md), [kontrakt API i kolekcja Postman](../api-documentation.md).

## Zestawienie raportów z §7.8

| Raport                        | Dowód i wykorzystanie w pracy                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Porównanie MILP, GA i Greedy  | [CSV 4 s](data/i039/results-4s.csv.gz), [CSV 10 s](data/i039/results-10s.csv.gz), [kontrola wejść i sesji](data/i039/comparison-evidence.json), [wykresy i tabele 4 s](data/i039/4s/report/report.md), [wykresy i tabele 10 s](data/i039/10s/report/report.md). Obie sesje opisuje rozdział badawczy.                                 |
| Strojenie GA                  | [Raport i wykresy](../../benchmarks/tuning/report.md), [pomiary JSONL gzip](../../benchmarks/tuning/evidence.jsonl.gz), [zamrożone parametry](../../benchmarks/tuning/frozen.json). Dane tuning są odrębne od evaluation.                                                                                                             |
| Algorytm tras NN              | [Opis i ograniczenia](../route-planning.md), [test ze znanym optimum](../../services/delivery-service/__tests__/nearest-neighbor.unit.test.ts). To kontrola algorytmu na macierzy i weryfikacja granicy czasu. Porównanie z wariantem 2-opt pozostaje opcjonalnym badaniem I-088.                                                     |
| Pokrycie testami              | [Raport I-121](../../testing/coverage-I121.md), [metryki JSON](../../testing/reports/i121-coverage-summary.json), [wynik przebiegu](../../testing/reports/i121-coverage-baseline.json). Wynik historyczny z określonego zakresu backendu.                                                                                             |
| k6 przed i po zmianach        | [Rozdział wydajności](wydajnosc.md), [oryginalne podsumowania k6](data/i125/k6), [metryki i środowisko](../../testing/reports/i125/measurements.json). Dotyczy pakietu optymalizacji I-125 sprzed I-040.                                                                                                                              |
| ZAP i próby logiki biznesowej | [Porównanie alertów](../../security/zap/active-comparison.json), [raport i HTML poszczególnych ról](../../security/zap/active-scan.md#artefakty), [wyniki ręczne JSON](../../security/manual-2026-11-16T14-37-45.243Z.json). Wykonano na izolowanej aplikacji.                                                                        |
| Integracja AI                 | [Opis próby dostawcy i telemetrii](../ai-advisor.md), [model danych](../../services/recommendations-service/prisma/schema.prisma). `AiMessage` przechowuje metryki odpowiedzi. Dostępny opis pojedynczej próby nie stanowi zestawu typowego czasu i kosztu; bez porównywalnych danych rozliczeniowych nie podajemy wyniku kosztowego. |

## Załączniki

- Dane zadania żywieniowego i założenia CSV są w [katalogu danych](../../data/README.md).
- [Eksporty kalkulatora chmurowego i obliczenia](data/i132/costs.md) są załącznikiem scenariuszowym. Nie ma rachunku z wdrożenia.
- [Zrzuty ekranu interfejsu](../screenshots/manifest.json) pokazują publiczne ekrany. [Raport E2E](../../testing/e2e-I123.md) opisuje odrębne próby zachowania aplikacji.
- Do druku użyj [wykresów optymalizacji 4 s](data/i039/4s/report/report.md), [10 s](data/i039/10s/report/report.md), [strojenia GA](../../benchmarks/tuning/report.md) i [wydajności I-125](wydajnosc.md#rysunki-do-druku). Rysunki są przygotowane w 320 dpi. Architektura jest dostępna wektorowo.

Archiwa wyników można rozpakować poleceniem `gzip -dc <plik.csv.gz>` do osobnego
katalogu roboczego. [Protokół analizy](../../benchmarks/analysis-protocol.md)
podaje polecenia regeneracji raportów. Aktualne pokrycie można odtworzyć lokalnie
według [instrukcji I-121](../../testing/coverage-I121.md).
