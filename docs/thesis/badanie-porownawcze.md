# Badanie porównawcze algorytmów układania jadłospisu

Stan I-039: pomiary 4 s są zakończone i zarchiwizowane. Przebieg 10 s trwa.
Interpretacja H1–H5 wymaga obu zestawów wyników.

## Cel i metody

Badanie porównuje programowanie całkowitoliczbowe mieszane (MILP), algorytm
genetyczny (GA) i metodę zachłanną (Greedy). Dla każdej metody oceniamy odsetek
dopuszczalnych jadłospisów, czas obliczeń, koszt, odchylenia żywieniowe i
różnorodność jadłospisów. Niższa wartość funkcji celu $Z$ oznacza lepszy wynik
według zdefiniowanych wag.

Algorytmy otrzymują ten sam profil, ograniczenia i pełną pulę po filtrach
twardych. Badanie omija aplikacyjne przycinanie puli i kaskadę awaryjną.
Niezależny ewaluator sprawdza plany według C1–C9. `OPTIMAL` oznacza dowiedzione
optimum, a `FEASIBLE` dopuszczalny plan. Oba statusy liczymy jako sukces po
sprawdzeniu planu. Zapisujemy także statusy niewykonalności, przekroczenia
czasu i próby bez planu. [Hipotezy i kryteria porównania](../../plan/04-optymalizacja-badanie.md#46-hipotezy-badawcze).

## Projekt pomiarów

Scenariusze S1–S10 obejmują różne cele energetyczne, rozmiary menu, budżety,
alergeny i wymagania dietetyczne. Poza S8 generator weryfikuje istnienie
dopuszczalnego jadłospisu. S8 ma konstrukcyjnie niewystarczający budżet. S9
obejmuje 500 posiłków, a S10 ogranicza dzienne odchylenie kalorii do ±3%.

Każdy scenariusz obejmuje pięć niezależnie wygenerowanych instancji
`evaluation`, wspólnych dla metod i limitów. Dla każdej pary instancja–metoda
wykonujemy trzy rozgrzewki i 30 mierzonych prób. Daje to 4500 pomiarów na
limit i 9000 łącznie. Limity solvera 4 s i 10 s analizujemy oddzielnie.
Zewnętrzny watchdog działa odpowiednio po 5 s i 11 s.

Konfigurację `i038-4e1e081836dd` ustalono na rozłącznym zbiorze `tuning`.
Wagi kalorii, kosztu i makroskładników wynoszą 0,45, 0,10 i 0,45. Liczebność
populacji GA to 300, prawdopodobieństwo krzyżowania to 0,70, a mutacji 0,03.
[Protokół końcowy](../../benchmarks/analysis-protocol.md), [raport strojenia](../../benchmarks/tuning/report.md).

## Analiza statystyczna

Jednostką porównania jest instancja. Dla każdej metody obliczamy osobno mediany
czasu, $Z$ i różnorodności oraz odsetek poprawnych planów. Próbkowe odchylenie
standardowe $Z$ opisuje powtarzalność. Miary jakości dotyczą poprawnych
planów. Pary z brakującą miarą jakości wypadają z danego porównania, a ich
liczbę podajemy obok odsetka sukcesów. Mediany czasu workera pomijają wyniki
watchdoga, które pozostają w zestawieniu statusów.

Różnice sparowanych agregatów porównujemy dwustronnym testem Wilcoxona.
Shapiro–Wilk służy do oceny rozkładu różnic. Sparowana korelacja
rangowo-dwuseryjna opisuje kierunek i wielkość efektu. Korekta Holma obejmuje
wyliczalne porównania danego limitu. Dla pięciu pełnych par minimalna
dwustronna wartość p w dokładnym teście bez remisów to 0,0625. Podajemy także
surowe różnice, efekty i liczby wykluczonych par.

## Ukończony pomiar przy 4 s

Archiwum zawiera 4500 rekordów z commita `e095c15`. Kontrola potwierdziła
50 różnych instancji, ten sam wariant danych wejściowych dla trzech metod oraz
30 unikatowych powtórzeń na parę instancja–metoda. Wszystkie rekordy mają
komplet rozgrzewek. Wykonalne plany mają zero naruszeń ograniczeń twardych.
Pomiar trwał 2 godz. 34 min i zakończył się bez statusu `ERROR`.
[CSV gzip](data/i039/results-4s.csv.gz), [manifest sesji](data/i039/results-4s.csv.manifest.json), [kontrola danych](data/i039/checkpoint-4s.json).

| Metoda | Dopuszczalne plany w 1350 wykonalnych próbach | Pozostałe wyniki tych prób | Wyniki S8              |
| ------ | --------------------------------------------: | -------------------------- | ---------------------- |
| MILP   |                                 1199 (88,81%) | 151 `TIMEOUT`              | 150 `INFEASIBLE`       |
| GA     |                                   1350 (100%) | 0                          | 150 `INFEASIBLE`       |
| Greedy |                                 1320 (97,78%) | 30 `NO_FEASIBLE_PLAN`      | 150 `NO_FEASIBLE_PLAN` |

W tym przebiegu zewnętrzny watchdog nie zadziałał. W S8 MILP i GA zgłosiły
stwierdzoną niewykonalność. Greedy zgłosił brak znalezionego planu. Dla H4
wspólna kontrola budżetu w MILP i GA ogranicza wniosek o samych solverach.
[Kontrola MILP](../../services/recommendations-service/src/optimizers/milp.ts), [kontrola GA](../../services/recommendations-service/src/optimizers/genetic.ts), [Greedy](../../services/recommendations-service/src/optimizers/greedy.ts).

## Ograniczenia

- Syntetyczne menu ze świadkami wykonalności ogranicza przenoszenie wyników na
  rzeczywiste zamówienia.
- Porównania opierają się na pięciu niezależnych instancjach scenariusza.
  Powtórzenia opisują zmienność w obrębie instancji.
- Stała kolejność metod i limitów oraz obciążenie, temperatura procesora i
  harmonogram WSL mogą wpływać na czas.
- Warunkowa ocena jakości może obejmować łatwiejszy podzbiór instancji.
  Wyniki jakości odczytujemy razem z wykonalnością i liczbą pominiętych par.
- Pełna pula testowa i brak kaskady ograniczają porównanie z czasem całego
  żądania użytkownika.
