# Demonstracja NutriPlan na obronę

- [Scenariusz na 9 minut](scenariusz.md) z przygotowaniem danych i wersją awaryjną.
- [Slajdy PDF](slajdy.pdf) i [generator](../../scripts/render-defense-slides.py).
- [Pytania komisji i odpowiedzi](pytania.md).
- [Fragment zapasowy MP4](fragment-demo.mp4) pokazuje rejestrację, profil, plan,
  zamówienie i potwierdzenie po symulowanej płatności. Trwa 29 sekund po spowolnieniu.
- [Decyzja o domyślnym GA](../adr/ADR-008-default-optimizer.md) i [wyniki badania](../thesis/badanie-porownawcze.md).

Dwie próby techniczne z aktualnych źródeł przeszły łącznie **6/6 testów** w
Chromium. Obie użyły świeżych baz i zakończyły się potwierdzeniem płatności z
lokalnej symulacji Stripe. Test integracyjny potwierdził domyślne GA i wybór MILP
w jednym żądaniu administratora do tego samego procesu. Osobno sprawdzono seed
menu i trzech kont z rolami klienta, administratora i kuriera.
[Raport z prób](../../testing/reports/i137-rehearsal.json).

Do odbioru I-137 pozostają dwie pełne próby z pomiarem czasu oraz kompletne nagranie
od slajdów do trasy. Próby automatyczne opisane w raporcie obejmują ścieżkę od konta
do płatności oraz edycję menu. Czat, wiadomość w Mailpit i trasa są ujęte w scenariuszu.

Slajdy są przeznaczone do wyświetlania offline. Można je odtworzyć z repozytorium
po przygotowaniu środowiska wykresów zgodnie z [I-037](../../benchmarks/reporting.md).

```bash
.venv-benchmark/bin/python scripts/render-defense-slides.py docs/defense/slajdy.pdf
```
