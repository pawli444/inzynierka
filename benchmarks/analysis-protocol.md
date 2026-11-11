# I-039 — protokół końcowej analizy

Stan: narzędzie analizy przygotowane; końcowe pomiary i wnioski nie są jeszcze wykonane.
Konfiguracja zamrożona w I-038: `i038-4e1e081836dd`.

## Dwa odrębne przebiegi

Każdy obejmuje S1–S10 × 5 niezależnych instancji × 3 metody × 30 prób = 4500
pomiarów, dodatkowo trzy odrzucone rozgrzewki per instancja/metoda. Limity 4 s
i 10 s analizujemy osobno. Dane `evaluation`, pełna pula, bez fallbacku. Ten sam
master seed zachowuje te same instancje między limitami. Zadania wykonujemy
sekwencyjnie na tym samym komputerze. Plików wynikowych nie nadpisujemy.

```sh
npm run db:migrate:recommendations
npm run benchmark -- --purpose final --split evaluation --scenarios all --instances 5 --runs 30 --time-limit-ms 4000 --out benchmarks/results-final-4s.csv
npm run benchmark -- --purpose final --split evaluation --scenarios all --instances 5 --runs 30 --time-limit-ms 10000 --out benchmarks/results-final-10s.csv
python3 -m pip --python .venv-benchmark/bin/python install -r benchmarks/requirements-analysis.txt
npm run benchmark:report -- --csv benchmarks/results-final-4s.csv --out benchmarks/report/final-4s
npm run benchmark:report -- --csv benchmarks/results-final-10s.csv --out benchmarks/report/final-10s
npm run benchmark:analyze -- --csv benchmarks/results-final-4s.csv --out benchmarks/analysis/final-4s
npm run benchmark:analyze -- --csv benchmarks/results-final-10s.csv --out benchmarks/analysis/final-10s
```

Przebieg może trwać kilka godzin: samo 1650 uruchomień MILP z rozgrzewkami i
limitem 10 s może zająć około 4,6 h. Należy kontrolować manifest sesji i błędy,
nie traktować przerwanego CSV jako pełnego badania. Surowe wyniki CSV oraz bazę
zachować jako załącznik; wygenerowane pliki są lokalnymi artefaktami badania.

## Jednostka niezależna, testy, brakujące wyniki

Najpierw agregujemy 30 prób instancji/metody: mediana czasu workera, mediana Z
i różnorodności wśród poprawnych planów, odsetek poprawnych planów oraz odchylenie
standardowe Z. Dla każdej pary metod i scenariusza porównujemy sparowane
agregaty tych samych instancji. Liczebność testu wynosi pięć, a nie 150.

Z góry wybieramy dwustronny test rang podpisanych Wilcoxona. Shapiro–Wilk na
różnicach jest diagnostyką, nie regułą zmieniającą test po obejrzeniu danych.
Wilcoxon wymaga symetrii rozkładu różnic; przy pięciu instancjach ocena tego
założenia jest słaba. Do 20 niezerowych par enumerujemy wszystkie przypisania
znaków rang, z remisami obsłużonymi średnią rangą. Różnice zaokrąglamy do
12 miejsc przed rankingiem. Zera pomijamy; same zera dają p=1 i efekt=0.
Przy mniej niż pięciu parach nie wyliczamy p. Przy pięciu parach minimalne
dwustronne dokładne p bez remisów to 0,0625. Brak istotności nie dowodzi remisu.

Efekt: sparowana korelacja rangowo-dwuseryjna
`(suma rang dodatnich − suma rang ujemnych) / suma rang niezerowych`.
Dodatni znak oznacza wyższą wartość metody po lewej. Dla Z i czasu niższa
wartość jest korzystna, dla różnorodności i wykonalności wyższa.
Korekta Holma obejmuje wszystkie wyliczalne porównania w jednym limicie czasu.

Brak planu nie oznacza Z=0. Jakość opisuje tylko poprawne plany; instancje bez
poprawnych wyników jednej z metod są wyłączane z par jakości i jawnie liczone.
Obok zawsze odczytujemy wykonalność i statusy. Czas awaryjnego watchdog nie
jest czasem solvera i nie wchodzi do median czasu; pozostaje w statusach.
Narzędzie odrzuca pilota, tuning, niepełne sesje, różne konfiguracje oraz
ponowione indeksy prób tych samych instancji w wielu sesjach.

## Hipotezy do rozpatrzenia po zebraniu wyników

- H1: porównać Z MILP/GA na parach z planami; podać OPTIMAL/FEASIBLE i braki.
- H2: porównać czasy w S9 oraz odsetki planów i timeoutów.
- H3: porównać różnorodność oraz entropię wśród poprawnych planów.
- H4: sprawdzić S8. Wspólny precheck dowodzi niewykonalności także dla GA/greedy,
  więc nie wolno przypisać jego wyniku wyłącznie zdolności solvera MILP.
- H5: rozrzut Z między próbami GA raportować per niezależna instancja, wraz
  z odsetkiem niepowodzeń. Sama niezerowa wariancja nie dowodzi istotności.

To przygotowanie I-039, nie wybór zwycięzcy I-040. Ograniczenia obejmują
syntetyczne menu ze świadkami wykonalności, małą liczbę niezależnych instancji,
warunkową ocenę jakości i wpływ procesów działających na komputerze.

Dokumentacja metod: [SciPy Wilcoxon](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.wilcoxon.html),
[SciPy Shapiro](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.shapiro.html).
