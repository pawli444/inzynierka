# Demonstracja NutriPlan na obronę

- [Scenariusz na 9 minut](scenariusz.md) z przygotowaniem danych i wersją awaryjną.
- [Slajdy PDF](slajdy.pdf) i [generator](../../scripts/render-defense-slides.py).
- [Pytania komisji i odpowiedzi](pytania.md).
- [Nagranie zapasowe MP4](demo-offline.mp4) zawiera slajdy i pełną ścieżkę techniczną
  w 1 min 38 s. Film korzysta z lokalnych symulacji Stripe, Groq i ORS oraz
  skrzynki Mailpit. Skrócona forma służy do pokazu awaryjnego offline.
- [Decyzja o domyślnym GA](../adr/ADR-008-default-optimizer.md) i [wyniki badania](../thesis/badanie-porownawcze.md).

Dwie próby techniczne przeszły łącznie **6/6 testów** w Chromium. W każdej
świeży stos potwierdził domyślne GA, wybór MILP przez administratora, odpowiedź
doradcy, płatność, e-mail oraz trasę dla tego samego zamówienia. Próba
dostarcza współrzędne wyłącznie fikcyjnego adresu klienta. Aplikacja wyznacza
trasę i zapisuje przystanek z ETA. [Raport pełnej próby](../../testing/reports/i137-full-rehearsal.json).

Do odbioru I-137 pozostaje dwukrotny pomiar limitu 8–10 minut w próbie
prowadzonej na żywo. Dane startowe trzech ról opisuje
[raport wstępnych prób](../../testing/reports/i137-rehearsal.json). Z tej serii
pochodzi [krótki fragment zamówienia](fragment-demo.mp4).

Slajdy są przeznaczone do wyświetlania offline. Można je odtworzyć z repozytorium
po przygotowaniu środowiska wykresów zgodnie z [I-037](../../benchmarks/reporting.md).

```bash
.venv-benchmark/bin/python scripts/render-defense-slides.py docs/defense/slajdy.pdf
```
