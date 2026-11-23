# I-125 — wybór tygodniowego planu z jadłospisów dziennych

W ścieżce HTTP generator rozpoczyna strategię MILP od próby `SAMPLED_DAY_MENUS_V1`. Używa puli posiłków przefiltrowanej zgodnie z dostępnością, alergenami, dietą i wykluczonymi składnikami użytkownika. Z ziarnem zapisanym dla tej puli losuje 8192 jadłospisy dzienne, po jednym posiłku z każdej kategorii. Zachowuje jadłospisy spełniające dzienne ograniczenia kalorii, białka i tłuszczu (C3–C5). Usuwa duplikaty i przekazuje do GLPK maksymalnie 256 jadłospisów o najniższym wkładzie do funkcji celu.

Każda zmienna binarna oznacza wybór jednego kompletnego jadłospisu na jeden dzień. Solver wybiera dokładnie siedem różnych jadłospisów. Pojedynczy posiłek może pojawić się w kilku z nich, a ograniczenie C7 kontroluje sumę jego wystąpień w tygodniu. C9 ogranicza łączną cenę siedmiu dni. Współczynniki funkcji celu uwzględniają dzienne odchylenia kalorii i makroskładników oraz cenę całego dnia. Ich suma dla wybranego tygodnia daje tę samą wartość Z i wykorzystuje te same wagi co model przydziału posiłków.

Generator odtwarza siedem dni i niezależnie sprawdza reguły C1–C9 przez `evaluatePlan`. Poprawny wynik otrzymuje status `FEASIBLE`, również gdy GLPK udowodni optymalność w obrębie próbki. Wybór różnych jadłospisów i ograniczona próbka mogą pominąć dopuszczalny tydzień. Gdy próba kończy się bez zaakceptowanego planu, kaskada przechodzi w pozostałym czasie do dotychczasowego MILP przydziału posiłków. Próba na próbce nie stanowi podstawy do odpowiedzi o niewykonalności całej puli. Wariant dotyczy generatora HTTP. Badanie I-039 zachowuje swój model, parametry i sposób uruchomienia.

## Odczyt wyników

Zapisany plan zawiera ziarno w `inputSnapshot.poolSeed`, parametry próbkowania w `inputSnapshot.generationPolicy.dayMenuMilp` oraz kolejność, pulę, status i czas prób w `inputSnapshot.optimizationAttempts`. Pole `modelVariant` pozwala odróżnić próbę `SAMPLED_DAY_MENUS_V1` od modelu przydziału `ASSIGNMENT`.

Dla zaakceptowanego planu `solveTimeMs` w wariancie dziennym mierzy czas ścienny całej próby, od rozpoczęcia próbkowania do oceny wyniku. W wariancie `ASSIGNMENT` pole to mierzy natywny czas GLPK. Porównanie wydajności obu wersji usługi wykorzystuje p95 pełnych żądań HTTP przy tym samym obciążeniu oraz udział błędów. Porównanie samych prób wymaga jednakowego pomiaru czasu ściennego w obu wariantach.
