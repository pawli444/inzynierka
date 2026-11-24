# Raport benchmarku — evaluation (wariant final)

Split: evaluation; limit: 10000 ms; pula: full; pomiary: 4500.

Źródła CSV, ich SHA-256, wersja kodu benchmarku i sprzęt: [manifest.json](manifest.json). Definicje statystyk także w manifeście.

## Zakres i ograniczenia

- Statystyki opisują powtórzenia. Niezależne problemy to instancje; nie używać liczby uruchomień jako liczebności próby w testach parowanych.
- Krzywe GA uśredniają najpierw próby instancji, potem instancje. Po zatrzymaniu próby nie uzupełniamy historii; liczebność przy generacji jest w report-data.json.
- Skalowalność pokazuje osobne scenariusze. Ograniczenia/profil także się różnią; wykres nie izoluje wpływu samego rozmiaru menu. S8 (precheck) jest pominięty.
- S8: część prób GA nie ma historii zbieżności (np. precheck lub watchdog).

Brak wartości oznaczamy „—”, nigdy zerem. Odchylenie standardowe jest próbkowe (n−1); dla n<2 nie jest określone. Percentyle: interpolacja liniowa typu 7.

## Tabele

- [Czas](runtime.md) / [LaTeX](runtime.tex)
- [Jakość](quality.md) / [LaTeX](quality.tex)
- [Statusy i odsetek poprawnych planów](statuses.md) / [LaTeX](statuses.tex)

LaTeX: pakiety longtable/booktabs/pdflscape, UTF-8 (LuaLaTeX); pliki zawierają otoczenie landscape. Dane tabel zaokrąglono do 4 miejsc; pełna precyzja w report-data.json.

![01-runtime.png](01-runtime.png)

![02-objective.png](02-objective.png)

![03-convergence.png](03-convergence.png)

![04-scalability.png](04-scalability.png)

![05-diversity.png](05-diversity.png)
