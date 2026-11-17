# I-121 — testy domenowe i pokrycie

Ukończono 2026-11-17. [Pełny przebieg](reports/i121-coverage-baseline.json)
obejmuje 790/790 testów w 80 zestawach, w tym 122 nowe testy. Jest wykonał je
w 124 s, runner z narzutem w 126 s. [Szczegółowe metryki](reports/i121-coverage-summary.json).
Raport nazwany `baseline` jest pierwszym pełnym pomiarem po zmianach I-121,
nie pomiarem stanu przed dodaniem nowych testów.

| Metryka    | Wszystkie moduły | Optymalizatory | Próg globalny / optymalizatorów |
| ---------- | ---------------- | -------------- | ------------------------------- |
| Linie      | 89,85%           | 98,98%         | 70% / 90%                       |
| Instrukcje | 87,52%           | 98,17%         | 70% / 90%                       |
| Funkcje    | 90,08%           | 100%           | 70% / 90%                       |
| Gałęzie    | 81%              | 92,66%         | 60% / 80%                       |

Progi odpowiadają metrykom z §7.7 planu. Jest sprawdza grupę optymalizatorów
osobno, a następnie pozostały kod globalny; pokrycie grupy nie maskuje braków
w reszcie aplikacji. W tabeli „wszystkie moduły” podano zbiorczy wynik raportera.
Kod źródłowy optymalizatorów ma rzeczywistą ścieżkę
`services/recommendations-service/src/optimizers/`.

## Co wykonano

- Kalkulator: wykonano 10 ręcznie policzonych kombinacji płci i aktywności
  oraz regresje celów, dolnych granic, wzoru Harris–Benedict i wieku UTC.
- Ewaluator: wykonano przykłady znanych MAPE kalorii/makro, kosztu, Z,
  różnorodności i entropii oraz naruszeń C1–C9 i niezmienności wejścia.
- MILP: wykonano znane optimum i rzeczywiste GLPK w workerze, infeasible,
  FEASIBLE po limicie oraz timeout. Dodano klasyfikację statusów natywnych,
  walidację modelu i odrzucenie fałszywego OPTIMAL bez poprawnego planu.
- GA: wykonano operatory, determinizm seeda i stałej liczby generacji.
  Dodano granice konfiguracji, stagnację, miękki deadline z zachowaniem
  kandydata oraz naprawę początkowo niedopuszczalnej populacji. Test elit
  sprawdza zachowanie najlepszego dopuszczalnego celu po naprawie.
- Workery: kontrolowane zdarzenia sprawdzają awarie, niepełne odpowiedzi,
  watchdogi, wyjście przed wynikiem i spóźnione zdarzenia. Osobno wykonywany
  jest rzeczywisty moduł wejściowy GA i rzeczywisty rdzeń algorytmu.
- CBF: wykonano filtrowanie alergenów, scoring, deduplikację i warstwowy Top-N.
- Zamówienia: dodano wszystkie 64 pary statusów (6 legalnych i 58 nielegalnych),
  sprawdzając rzeczywiste `transitionInTransaction` z kontrolowaną persystencją.
  Legalne przejścia muszą zapisać historię/outbox; nielegalne nie wykonują zapisów.
  Testy transakcji w prawdziwym PostgreSQL pozostają w pełnym zestawie integracji.
- Trasy: wykonano NN dla znanych macierzy, porównanie trasy 28 z optimum 26,
  kompletność odwiedzin, remisy i walidację wejścia. Nie dodawano opcjonalnego 2-opt.

Nowe testy właściwościowe wykonują po 200 instancji dla każdego z trzech
publicznych optymalizatorów: łącznie 600. Każda instancja zawiera bezpieczne,
wykonalne warianty oraz tańsze pozycje z zakazanymi alergenami i pozycje
niedostępne. Losowane są kategorie, dni, makro, ceny, zakazane alergeny i seed.
Wymagane jest znalezienie planu, poprawne kategorie, brak alergenów,
niezmienność wejścia i niezależne przejście `evaluatePlan`. Brak rozwiązania
nie zalicza przypadku. MILP i GA uruchamiają rzeczywiste workery.

## Uruchomienie i zakres pomiaru

```sh
npm run test:coverage -- --seed=1211
```

Polecenie uruchamia wszystkie jednostkowe i integracyjne testy backendu w
izolowanym Dockerze bez Internetu podczas wykonywania testów. Nie potrzebuje
kluczy dostawców. Raport HTML/lcov i surowe JSON są eksportowane do ignorowanego
katalogu `coverage/`; pomiar obejmuje ręcznie pisane moduły produkcyjne
bibliotek common/contracts i usług. Generowane klienty Prisma, deklaracje,
pomocnicze testy/scaffold oraz pliki startowe lub eksportujące `index.ts`
nie wchodzą do pomiaru. Testy frontendu mają osobny zestaw Vitest.

Szybkie `npm run test:unit` nie zastępuje tej bramki: pomiar globalny wymaga
również integracji API. Celowo uruchomiono sam kalkulator z pokryciem — 14/14
przypadków przeszło, ale Jest zakończył się kodem 1 za niewystarczające pokrycie
całego zakresu. Potwierdza to odrzucenie niepełnego pomiaru.

Konfiguracja jest w `jest.config.ts` i korzysta z natywnego TypeScript w Node 24.
Zgodnie z poleceniem użytkownika workflow GitHub pozostają wyłączone; lokalne
progi działają i błąd pokrycia zwraca niezerowy kod. Nie uruchamiano finalnego
badania ani nie zmieniano statusów I-122 i następnych zadań.
