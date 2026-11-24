# ADR-008 — Domyślna strategia optymalizacji planów

Status: przyjęta 24 listopada 2026 r. na podstawie I-039. Zadanie wdrożeniowe I-040.

## Decyzja

Domyślną strategią generowania planu jest `genetic` w serwisie, Compose
i szablonie `.env`. Jawne `OPTIMIZER_STRATEGY=milp` lub `greedy` nadal działa.
Administrator może przesłać `algorithm: "milp"` do `POST /api/v1/meal-plans/generate`
dla pojedynczego planu. Kaskada zachowuje MILP i Greedy jako metody awaryjne
dla GA w pozostałym budżecie. Każdy wynik przechodzi walidację C1–C9.

## Punktacja i źródła decyzji

Stosujemy wcześniej ustaloną kolejność I-040. Pierwszą miarą jest odsetek
poprawnych planów w wariancie aplikacyjnym 4 s. Pomijamy konstrukcyjnie
niewykonalny S8. Każda z 45 pozostałych instancji ma po 30 prób na metodę.
Liczebności instancji i prób są równe, więc podany odsetek odpowiada również
procedurze uśredniania po instancjach i scenariuszach.

| Metoda | Dopuszczalne plany przy 4 s | Odsetek | Miejsce w decyzji |
| ------ | --------------------------: | ------: | ----------------- |
| GA     |                   1350/1350 | 100,00% | 1                 |
| MILP   |                   1199/1350 |  88,81% | 2                 |
| Greedy |                   1320/1350 |  97,78% | Punkt odniesienia |

Przewaga GA nad MILP wyniosła 11,19 p.p. i rozstrzyga wybór na pierwszym
kryterium. Dodatkowe wagi 50% jakości, 30% czasu p95, 10% powtarzalności
i 10% różnorodności służą do rozstrzygania remisów. Przy 10 s obie metody
uzyskały 1350/1350 planów.
MILP miał większą różnorodność w dostępnych parach w obu limitach. Liczba
niezależnych instancji ogranicza wnioskowanie statystyczne. Decyzja dotyczy
przyjętego kryterium aplikacyjnego na tym zbiorze.
[Ustalona reguła](../../benchmarks/analysis-protocol.md#ustalenia-przed-evaluation-do-późniejszej-decyzji-i-040), [raport I-039](../thesis/badanie-porownawcze.md), [kontrola danych 4 s](../thesis/data/i039/checkpoint-4s.json).

## Skutek wdrożenia

Wyniki porównania pochodzą z pełnej puli i pomijają kaskadę. Serwis nadal
korzysta z doboru puli, limitu całego żądania i walidacji aktualności danych.
Zapisane plany przechowują algorytm użyty do ich utworzenia. Starsze plany
i instalacje z jawnym wyborem w `.env` zachowują swoje ustawienia.

Test HTTP z lokalnym PostgreSQL i Redis potwierdził zapis poprawnego planu
zrealizowanego przez GA przy ustawieniu domyślnym i zapis drugiego planu przez
MILP wybrany przez administratora w tym samym procesie serwisu.
[Test generowania i przełączania](../../services/recommendations-service/__tests__/plans.integration.test.ts).
