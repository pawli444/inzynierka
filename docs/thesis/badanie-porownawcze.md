# Badanie porównawcze algorytmów układania jadłospisu

I-039 zakończono 24 listopada 2026 r. Oba limity mają po 4500 zapisanych prób.
Kontrola potwierdziła zgodność wszystkich 50 instancji i wejść solverów pomiędzy
limitami. [Dane porównawcze](data/i039/comparison-evidence.json).

## Cel i metody

Badanie porównuje programowanie całkowitoliczbowe mieszane (MILP), algorytm
genetyczny (GA) i metodę zachłanną (Greedy). Dla każdej metody oceniamy odsetek
dopuszczalnych jadłospisów, czas obliczeń, koszt, odchylenia żywieniowe i
różnorodność jadłospisów. Niższa wartość funkcji celu $Z$ oznacza lepszy wynik
według zdefiniowanych wag.

Problem kosztu jadłospisu ma klasyczny przykład u Stiglera. Prace nad
ograniczeniem budżetu pokazują znaczenie jawnych celów żywieniowych w modelu.
W prototypie dodano pory posiłków, kalendarz i ograniczenia powtórzeń. MILP
korzysta z GLPK. Metoda GA opiera się na populacji i operatorach dziedzinowych.
[Bibl. 1–3 i 8–9](bibliografia.md).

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

Różnice sparowanych agregatów porównujemy dwustronnym testem Wilcoxona,
który zakłada symetrię różnic. Shapiro–Wilk służy do diagnostyki ich rozkładu.
Sparowaną korelację rangowo-dwuseryjną liczymy jako różnicę sum rang dodatnich
i ujemnych podzieloną przez sumę rang niezerowych. Dodatni efekt oznacza wyższą
wartość po stronie metody zapisanej jako pierwsza. Korekta Holma obejmuje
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

### Hipotezy dla limitu 4 s

- **H1, wartość funkcji celu.** W 42 instancjach z poprawnymi planami obu
  metod mediana $Z$ była niższa dla GA. Trzy pozostałe wykonalne instancje nie
  miały pary jakości. W tym limicie kierunek różnic jest przeciwny do H1.
- **H2, czas w S9.** Mediana z median czasów instancji wyniosła 3007 ms
  dla GA i 4103 ms dla MILP. GA znalazł 150/150 dopuszczalnych planów,
  a MILP 99/150. Mediana sparowanych różnic MILP minus GA wyniosła 1107 ms
  ($n=5$, $r=1$, $p=0{,}0625$, $p$ Holma $=1$).
- **H3, różnorodność.** Mediany wskaźnika różnorodności i entropii były
  wyższe dla MILP we wszystkich 42 dostępnych parach. Ten opisowy wynik
  ma przeciwny kierunek do H3.
- **H4, niewykonalność.** MILP i GA zwracały `INFEASIBLE` w S8 po
  wspólnym dowodzie budżetowym. Greedy zwracał `NO_FEASIBLE_PLAN`.
  Wynik porównuje zachowanie implementacji w tym scenariuszu.
- **H5, zmienność GA.** W każdej z 45 wykonalnych instancji odchylenie
  standardowe $Z$ między próbami GA było dodatnie. Mediana odchyleń to
  0,000569, a zakres to 0,000131–0,001512. To opis rozrzutu wartości funkcji
  celu. Ocena jego odczuwalności przez użytkownika wymaga osobnych danych.

W S10 (±3% kalorii) MILP zwrócił 51/150 poprawnych planów przy 99
przekroczeniach czasu. GA i Greedy osiągnęły po 150/150. Wszystkie 102
wyliczalne testy miały $p$ Holma równe 1. Obserwowane kierunki opisują
próbę, przy tej liczbie niezależnych instancji brak podstaw do wnioskowania
o istotności różnic. [Raport z wykresami 320 dpi](data/i039/4s/report/report.md), [testy parowane](data/i039/4s/analysis/paired-tests.md), [surowe statystyki i Shapiro–Wilk](data/i039/4s/analysis/statistics.json).

## Ukończony pomiar przy 10 s

Przebieg trwał 4 godz. 38 min. Zapisano 4500 prób z kompletem rozgrzewek,
bez błędów `ERROR` i bez zadziałania zewnętrznego watchdoga. W obu sesjach
commity zawierały identyczny odcisk mierzonych źródeł.
[CSV gzip](data/i039/results-10s.csv.gz), [manifest sesji](data/i039/results-10s.csv.manifest.json).

| Metoda | Dopuszczalne plany w 1350 wykonalnych próbach | Pozostałe wyniki tych prób | Wyniki S8              |
| ------ | --------------------------------------------: | -------------------------- | ---------------------- |
| MILP   |                                   1350 (100%) | 0                          | 150 `INFEASIBLE`       |
| GA     |                                   1350 (100%) | 0                          | 150 `INFEASIBLE`       |
| Greedy |                                 1320 (97,78%) | 30 `NO_FEASIBLE_PLAN`      | 150 `NO_FEASIBLE_PLAN` |

### Hipotezy dla limitu 10 s

- **H1, wartość funkcji celu.** Mediana $Z$ była niższa dla GA we wszystkich
  45 wykonalnych instancjach. Kierunek pozostaje przeciwny do hipotezy. MILP
  nie uzyskał statusu `OPTIMAL` w żadnym z dwóch limitów, więc wynik dotyczy
  jakości znalezionych planów w dostępnych budżetach czasu.
- **H2, czas w S9.** Mediana z median czasów instancji wyniosła 1527 ms dla
  GA i 10 058 ms dla MILP. Obie metody znalazły po 150/150 dopuszczalnych
  planów. Mediana sparowanych różnic MILP minus GA to 8532 ms ($n=5$, $r=1$,
  $p=0{,}0625$, $p$ Holma $=1$). Shapiro–Wilk dla tych różnic dał
  $p=0{,}0247$. Mała liczba par ogranicza ocenę symetrii.
- **H3, różnorodność.** Mediany wskaźnika różnorodności i entropii były
  wyższe dla MILP we wszystkich 45 parach. Kierunek pozostaje przeciwny do H3.
- **H4, niewykonalność.** W S8 MILP i GA zgłosiły dowiedzioną niewykonalność
  w 150/150 prób każda. Greedy we wszystkich 150 próbach zgłosił brak planu.
  Użycie wspólnej kontroli budżetu przez MILP i GA wyjaśnia brak przewagi
  MILP w tym scenariuszu.
- **H5, zmienność GA.** W 45/45 wykonalnych instancjach odchylenie standardowe
  $Z$ między powtórzeniami było dodatnie. Mediana to 0,000569, zakres to
  0,000131–0,001575. Powtórna generacja z innym ziarnem może zmienić wynik
  dla tego samego profilu. Ocenę aktualnego planu warto prezentować obok
  jego składu. Badanie nie mierzy oceny tej zmienności przez klientów.

W S10 przy limicie 10 s każda metoda uzyskała 150/150 dopuszczalnych planów.
Wszystkie 110 wyliczalnych porównań miało $p$ Holma równe 1. H2 zyskała
wsparcie opisowe w obu limitach. H1 i H3 miały kierunek odwrotny do
oczekiwanego. H4 nie wykazała przewagi MILP, a H5 pokazała zmienność bez
rozstrzygnięcia jej znaczenia dla UX. [Raport z wykresami 320 dpi](data/i039/10s/report/report.md), [testy parowane](data/i039/10s/analysis/paired-tests.md), [surowe statystyki i Shapiro–Wilk](data/i039/10s/analysis/statistics.json).

## Wnioski dla aplikacji

GA znalazł wszystkie 1350 dopuszczalnych planów dla wykonalnych instancji w
obu budżetach. MILP uzyskał 1199 takich planów przy 4 s i 1350 przy 10 s.
Największe różnice w odsetku planów przy 4 s wystąpiły dla S9 i S10.
Przy 10 s obie metody rozwiązały te dwa scenariusze we wszystkich próbach.
Wybór do aplikacyjnego budżetu 4 s może opierać się na odsetku poprawnych
planów z ustalonego wcześniej protokołu. Wyższa zaobserwowana różnorodność
pozostaje mocną stroną MILP w tych danych. Limit dotyczy solvera. Czasy
workera obejmują też budowę modelu i przetwarzanie wyniku. [Reguła decyzji I-040](../../benchmarks/analysis-protocol.md#ustalenia-przed-evaluation-do-późniejszej-decyzji-i-040).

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

## Przerwanie pierwszego przebiegu 10 s

24 listopada 2026 r. po restarcie środowiska stwierdzono przerwanie sesji 10 s.
Na dysku pozostało 1987 rekordów. Kolejna próba dostała własny identyfikator
i obejmuje od początku pełne 4500 pomiarów. Przerwany plik zachowano lokalnie
jako zapis awarii i wyłączono z analizy. Ukończona sesja 4 s pozostaje bez zmian.

Obie sesje przeznaczone do porównania mają ten sam SHA-256 mierzonych źródeł,
wersję Node, jądro i model procesora. Identyfikatory commitów różnią się
o opublikowaną dokumentację i dane 4 s. Ponowienie uruchomiono w oddzielnym
przedziale czasu po restarcie, co może wpływać na pomiary czasu.
[Metadane przerwania i ponowienia](data/i039/recovery-10s.json).

## Archiwum PostgreSQL

Zrzut zawiera oba przebiegi. Odtworzenie w osobnym PostgreSQL potwierdziło
4500 rekordów bez błędów dla każdego limitu. Lokalny plik ma 20 570 745 bajtów
i SHA-256 `b7c8e98e10eae5313fc7572e17e4240edd826e580d99f85a27b4854a9493fa3d`.
Ścieżka w katalogu roboczym to `benchmarks/analysis/study-i039-v3/benchmark-postgres.dump`.
Dane obu przebiegów można odtworzyć z załączonych plików CSV po rozpakowaniu
i zaimportowaniu poleceniem `npm run benchmark:import -- --csv <plik.csv>`.
