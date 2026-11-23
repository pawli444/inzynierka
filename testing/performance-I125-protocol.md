# I-125 — protokół pomiaru wydajności

Status: zakończono osiem profili przed i osiem po zmianach.
[Raport i ograniczenia wyników](performance-I125.md).

Zestaw: pełny load (100 VU, 2 + 10 + 2 min), generacja 1 VU cold i warm
(po 3 min), generacja warm 2/4 VU (po 3 min), stress do 500 VU (7 min),
spike do 1000 VU (2 min), smoke z pełną ścieżką (1 min). Przypadki wykonują
się kolejno w oddzielnych, świeżych środowiskach. Cała faza wymaga ponad
36 minut plus inicjalizacja i sprzątanie. CI pozostaje wyłączone.

```bash
npm run performance:study -- --phase before --study testing/load-results/I125-STUDY
# Po analizie wyników i wdrożeniu/zweryfikowaniu poprawki oraz przebudowie obrazów:
npm run performance:study -- --phase after --study testing/load-results/I125-STUDY
# Jednorazowo, jeśli nie masz środowiska do wykresów:
npm run benchmark:report:setup
.venv-benchmark/bin/python scripts/report-performance-study.py \
  testing/load-results/I125-STUDY --output testing/reports/i125
```

Każdy przypadek ma własny log, `summary.json`, `metadata.json`, `runtime.json`,
`runner.json` oraz pomiary CPU/RAM kontenerów, PostgreSQL i pętli zdarzeń Node.
Manifest zapisuje hash protokołu, rewizję kodu i status każdego zakończonego
przypadku. Powtórzenie polecenia pomija zapisane pomiary; nie nadpisuje
niekompletnych katalogów po awarii. Kompletny przebieg z `runner.json`, który
nie trafił jeszcze do manifestu, jest ponownie walidowany bez ponawiania k6.
Niekompletne katalogi należy zachować osobno
przed wznowieniem. Zmiana narzędzi pomiarowych wymaga nowego zestawu before/after.

Przekroczony próg k6 (kod 99) stanowi wynik pomiaru, a nie powód jego
odrzucenia. Pojedynczy błąd odczytu `docker stats` zostaje jako ostrzeżenie:
wymagamy co najmniej 70% nominalnych próbek co 7 s oraz braku luk ponad 30 s.
Zasadę stosujemy do obu faz; surowe błędy pozostają w metadanych. Pierwszy
przebieg 4 VU miał jeden EOF oraz 25 próbek i nie wymaga ponowienia.
Pozostałe błędy infrastruktury, brak obserwatorów lub zewnętrzne
wywołania zatrzymują serię. Nie ma automatycznych powtórek poprawiających wynik.

Przed każdym nowym przypadkiem runner sprawdza zajętość CPU hosta (średnia
poniżej 30%). W WSL sprawdza Windows, zamiast polegać wyłącznie na licznikach
maszyny wirtualnej. Błąd odczytu nie jest uznawany za bezczynność. Próbek
przed startem nie było w pierwotnej serii bazowej; nie zakładamy ich wstecznie.
Wyniki serii przerwanej przy równoległym obciążeniu grą zachowano w osobnym
katalogu `after-host-contention`, z opisem warunków w raporcie I-125.

Warunki kontrolowane: pin k6, limity kontenerów, dataset i deterministyczne
identyfikatory użytkowników/posiłków, profil żywieniowy, wersje menu, standardowe
reguły i wagi optymalizatora. Cold/warm dotyczy Redis; bufory DB i systemu
operacyjnego nie są opróżniane. Generator i aplikacja współdzielą komputer,
co trzeba uwzględnić przy interpretacji granic wydajności. Brak połączeń
z zewnętrznymi API; własny Stripe, mock ORS, email noop, Groq nie uczestniczy.

CPU, liczba procesorów logicznych i kernel muszą być identyczne. Raport
zachowuje surową ilość RAM oraz każdą różnicę; dopuszcza najwyżej 1 MiB różnicy
odczytu pamięci hosta. WSL między próbami zwrócił wartości różniące się o jedną
stronę (4096 B) przy około 15,48 GiB. Nie jest to zmiana limitu pamięci
kontenerów. Większa różnica RAM zatrzymuje porównanie.

`docker stats` zbiera próbkę około co 7 sekund (5 sekund przerwy i czas samej
komendy). Raport zasobów odrzuca próbki spoza okna k6. PostgreSQL rejestruje
znormalizowane zapytania od końca zasiewu i rozgrzewki do odczytu statystyk
po zatrzymaniu próbkowania (do kilku sekund po k6). Zestaw top 50 obejmuje
całą pracę usług w tym oknie, w tym
workery i healthchecki. Event loop: pełne pięciosekundowe okna mieszczące się
w okresie uruchomienia k6; proces launchera tsx jest wyłączony z analizy.
Monitor ma rozdzielczość 20 ms — jego odczyty nie są latencją HTTP.

Statystyki etapów k6: stałe 100 VU w load, narastanie do 200/500 i plateau
500 w stress, plateau 1000 w spike. Etap przypisujemy według czasu rozpoczęcia
żądania. Sąsiednie etapy mogą obejmować niewielki efekt żądań na granicy okna.

Cele: CRUD p95 < 500 ms / p99 < 1000 ms, generacja 1 VU p95 < 3000 ms,
błędy HTTP < 1%, poprawność biznesowa > 99%. Dla 2/4 generacji oraz stress/spike
raportujemy rzeczywistą przepustowość, błędy i timeouty; nie obiecujemy tych
samych czasów pod przeciążeniem.

Ochrona jakości: każda zwrócona dieta musi przejść niezmienione, niezależne
C1–C9; k6 sprawdza `feasible` i strukturę 7 × 5. Przed/po porównujemy również
funkcję celu, odchylenia kalorii i makro, różnorodność, koszt (w groszach),
czas solvera i liczbę poprawnych planów. Zmiana samego limitu czasu solvera
nie będzie przedstawiana jako bezkosztowa optymalizacja: ewentualny spadek
jakości i zmiana odsetka sukcesów muszą być jawne. Zamrożona konfiguracja
badania algorytmów pozostaje bez zmian. Wnioski dotyczą tego środowiska
i tego profilu, nie stanowią estymacji populacyjnej ani pełnego badania I-039.
Limit ściennego czasu MILP oznacza, że ten sam seed puli i ten sam model
nie gwarantują identycznego incumbenta: liczba odwiedzonych węzłów zależy
od planowania CPU. Porównanie jakości jest opisowe, bez deklaracji
statystycznej równoważności. 100% CPU w `docker stats` oznacza jeden rdzeń,
a nie wszystkie rdzenie komputera; raport podaje średnią i maksimum próbek,
nie ukrywa współdzielenia sprzętu z generatorem.

Runner usuwa własne kontenery, sieci, wolumeny i cache budowania. Obraz k6
jest współdzielony w obrębie fazy i usuwany po niej, jeżeli runner go pobrał.
Raporty zawierają agregaty; brak eksportu każdego żądania do wielkich plików.
Pozostaje fizyczna ochrona wolnego miejsca opisana w I-124.
