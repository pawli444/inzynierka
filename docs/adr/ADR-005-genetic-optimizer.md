# ADR-005 — Implementacja GA z operatorami dziedzinowymi

Autorski rdzeń GA używa dziedzinowej reprezentacji jadłospisu, seeda,
naprawy i walidacji zgodnej z innymi metodami. Pozwala rejestrować rozrzut
funkcji celu i ustalać parametry na osobnym zbiorze tuning.

Biblioteka ogólnego GA skróciłaby implementację podstawowych operatorów.
Własny kod ułatwia kontrolę mnożników, ograniczeń i przebiegu pracy workera.
Wymaga testowania poprawności operatorów oraz zachowania w limicie czasu.
[Kod GA](../../services/recommendations-service/src/optimizers/genetic-core.ts), [raport parametrów](../../benchmarks/tuning/report.md), [bibl. 3](../thesis/bibliografia.md#publikacje).
