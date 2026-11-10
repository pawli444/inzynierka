# Raporty benchmarku — I-037

Generator tworzy pięć wykresów PNG o nominalnym DPI 320 oraz trzy tabele w dwóch
formatach: Markdown i LaTeX. Strojenie i testy istotności należą do I-038/I-039.

## Instalacja i uruchomienie na Linuxie

Wymagane: zależności npm projektu, Python 3.12+ i systemowy pip obsługujący `--python`.
Matplotlib działa bez okien, z backendem Agg. Wersje zależności Python są przypięte.

```sh
npm run benchmark:report:setup
npm run benchmark:report -- --csv benchmarks/results.csv
```

Setup instaluje pakiety w lokalnym `.venv-benchmark`, bez modyfikacji pakietów
systemowych. Jeżeli pip nie jest dostępny, zainstaluj pakiet `python3-pip` swojej
dystrybucji. Można też wskazać własne środowisko z Matplotlib:

```sh
npm run benchmark:report -- --csv benchmarks/pilot/i037-report.csv --out benchmarks/report/pilot --python /path/to/venv/bin/python
```

Domyślny CSV: `benchmarks/results.csv`; katalog wyjściowy: `benchmarks/report`.
Katalog musi być nowy. Program nie nadpisuje także niedokończonych raportów.
Po błędzie renderera manifest ma stan `failed`; do ponowienia podaj inny katalog.
Wielokrotne `--csv` łączy zgodne sesje bez duplikatów pomiarów.

## Pliki wynikowe

| Plik                          | Zawartość                                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `report.md`                   | Konfiguracja, ograniczenia, odnośniki do tabel i osadzone wykresy                                    |
| `01-runtime.png`              | Boxplot czasu per metoda i scenariusz                                                                |
| `02-objective.png`            | Boxplot Z poprawnych planów                                                                          |
| `03-convergence.png`          | Najlepszy i średni fitness GA względem generacji                                                     |
| `04-scalability.png`          | Mediana czasu a rozmiar menu, osobne punkty scenariuszy i panele metod                               |
| `05-diversity.png`            | Boxplot unikalne posiłki / sloty poprawnych planów                                                   |
| `runtime.md`, `runtime.tex`   | Czas: n, mediana, średnia, s, min, max, p95                                                          |
| `quality.md`, `quality.tex`   | Statystyki Z, MAPE kcal/makro, kosztu, różnorodności i obu entropii                                  |
| `statuses.md`, `statuses.tex` | Statusy, próby, niezależne instancje, odsetek poprawnych planów i liczba czasów zewnętrznych         |
| `report-data.json`            | Agregaty i szeregi wykresów z pełną precyzją oraz liczebności historii GA                            |
| `manifest.json`               | Stan, CSV i ich SHA-256, parametry, sprzęt, wersja kodu benchmarku i hashe źródeł generatora raportu |
| `renderer.json`               | Wersje Python/Matplotlib, rzeczywiste rozmiary i DPI wszystkich PNG                                  |

Raporty i środowisko Python są ignorowane przez Git. LaTeX ma gotowe otoczenia
`longtable` i `landscape`. W preambule dokumentu dodaj
`\usepackage{booktabs,longtable,pdflscape}` i użyj obsługi UTF-8, np. LuaLaTeX.
Nagłówki powtarzają się na kolejnych stronach tabeli; znaki `%`, `_` itd. są escapowane.

## Zasady obliczeń

- Grupowanie: scenariusz × metoda. Statystyki opisują powtórzenia; ich liczba nie
  zastępuje liczby niezależnych instancji w przyszłych testach parowanych.
- Kwantyle: interpolacja liniowa w pozycji `(n−1) × p` (typ 7). Odchylenie standardowe
  jest próbkowe, z mianownikiem `n−1`; dla n<2 jest puste. Braki to `null`/„—”, nie zera.
- Jakość i różnorodność obejmują tylko `feasible=true` z zerem naruszeń. Koszt
  przeliczamy z groszy na PLN. Osobna tabela pokazuje statusy i odsetek sukcesów.
- Czas obejmuje wszystkie statusy z `timingKind=worker-wall`. Pomiary awaryjne
  `watchdog-elapsed` pozostają w statusach i mianowniku odsetka sukcesów, ale nie
  trafiają do rozkładu czasu solvera. Eksperymenty `purpose=watchdog-check` są odrzucane.
- Rozgrzewki muszą być zakończone. Program odrzuca mieszanie limitów, splitów,
  purpose, full/top-N, konfiguracji GA, generatorów, master seedów, kodu i sprzętu.
  Różne wejścia metod dla jednego instanceId i duplikaty są błędem. Niepełne sesje
  względem konfiguracji są jawnie oznaczane.
- Wąsy boxplotów: do 1,5 IQR; obserwacje odstające: punkty. Liczebności są przy
  etykietach grup, a puste grupy mają opis braku danych.
- Skalowalność pokazuje osobne scenariusze, bez łączenia wszystkich przypadków
  300 posiłków w jedną średnią. S8 pomijamy z uwagi na kosztowy precheck. Zmieniają
  się także profile/ograniczenia, więc wykres nie izoluje wpływu samego rozmiaru menu.

Od I-037 GA zapisuje rzeczywisty `bestFitness`: maksimum fitnessu populacji, obok
dotychczasowych `averageFitness` i Z. Fitness uwzględnia kary; nie odtwarzamy go
z samego Z. Najpierw uśredniamy próby jednej instancji, potem instancje z historią
przy danej generacji. Nie przedłużamy historii zatrzymanych prób. Liczebności są
w JSON, a na wykresie widnieją początkowa i końcowa liczba prób oraz instancji.

Starsze CSV nadal można raportować. Przy braku `bestFitness` rysujemy dostępną
średnią i jawny opis brakującej najlepszej wartości, bez wymyślonej krzywej.

## Sprawdzenie I-037

```sh
npm run benchmark -- --scenarios all --instances 1 --runs 2 --time-limit-ms 1000 --storage csv --out benchmarks/pilot/i037-report.csv
npm run benchmark:report -- --csv benchmarks/pilot/i037-report.csv
```

Sesja `61753937-7e0d-47e7-a0bd-8c4f3e593b5b` zapisała 60 pomiarów bez błędów.
Generator utworzył pięć PNG i trzy tabele w obu formatach. Sprawdzono zawartość
wykresów, odczyt DPI z PNG i obsługę starszego pilota bez bestFitness. To weryfikacja
narzędzia I-037; tuning i końcowe badanie pozostają kolejnymi zadaniami.
