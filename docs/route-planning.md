# Planowanie trasy - I-087

`NearestNeighborOptimizer` implementuje wspólny interfejs RouteOptimizer:
`solve(depot, stops, matrix)` zwraca sequence, totalDistance, totalDuration
i computeTimeMs. Wejście zachowuje mapowanie macierzy z I-086: depot ma indeks 0,
a stop i ma indeks i+1. Wszystkie punkty i wagi są walidowane; odwiedzane ID muszą
być różne, macierz mieć poprawny rozmiar i zera na przekątnej.

Algorytm zaczyna w depocie, wybiera najbliższy nieodwiedzony przystanek według
odległości wychodzącej, odwiedza wszystkie dokładnie raz i wraca do depotu.
Równe odległości rozstrzyga kolejność wejścia. Nie zakłada symetrii macierzy;
powrót korzysta z osobnej wartości ostatni przystanek → depot.
Podstawowy wariant ma złożoność O(N²) i działa domyślnie. Administrator może
wybrać multi-start, który wymusza kolejno każdy pierwszy przystanek.
Wszystkie obiegi zaczynają się i kończą w depocie. Wygrywa najkrótszy obieg,
a przy remisie decyduje czas jazdy.

Wariant 2-opt rozpoczyna od podstawowego NN i odwraca fragmenty sekwencji
przystanków. Dla kierunkowej macierzy sprawdza także każdy odwrócony odcinek
wewnątrz fragmentu. Przyjmuje tylko poprawy dystansu, które nie zwiększają
dystansu zapisanego po zaokrągleniu odcinków. Kończy po pełnym przebiegu bez
poprawy lub po wykorzystaniu budżetu 40 ms sprawdzanego między kandydatami.
Badanie porównawcze I-088 wraz z raportem pozostaje osobnym etapem.

## Zapis i ETA

`planNearestNeighborRoute` przyjmuje courierId, date, departureAt, depot, deliveryIds
oraz opcjonalny algorithm. Wybrany wariant zapisuje razem z trasą.
Najpierw pobiera uporządkowaną macierz i rozwiązuje problem, następnie w transakcji
blokuje dzień kuriera i wiersze dostaw w stabilnej kolejności. Ponownie sprawdza
SCHEDULED, VERIFIED, dzień i współrzędne, zanim zapisze Route/RouteStop i ASSIGNED.
Nie można przejąć przystanku równolegle ani utworzyć drugiej trasy kuriera na ten dzień.
Awaria zapisu przystanku wycofuje także trasę i przypisania dostaw.

ETA oznacza przyjazd: wyjazd + przejazdy + 5 minut obsługi każdego wcześniejszego
przystanku. estimatedReturnAt obejmuje też obsługę ostatniego i drogę do depotu.
departureAt jest pełnym czasem ISO; w API tej funkcji data UTC musi odpowiadać date.
Sam NN optymalizuje odległość, a okna dostaw pozostają informacyjne; to nie solver VRPTW.

Wynik solve.totalDuration zawiera tylko jazdę. W Route zapisujemy drivingDurationS,
serviceDurationS = liczba przystanków ×300 i totalDurationS zawierające oba składniki.
Wagi zapisu są zaokrąglane dla każdego odcinka do całych metrów/sekund, a sumy liczone
z tych wartości. returnDistanceM i returnDurationS pozwalają odtworzyć pełny koszt.
Zachowane są także matrixSource (ORS/HAVERSINE/MOCK), matrixKey i czas obliczenia NN.
Migawki macierzy nie udają rzeczywistych dróg, gdy źródłem jest HAVERSINE/MOCK.

Migracja 003 dodaje pola czasu i pochodzenia. Ta warstwa jest funkcją serwisową;
publiczne API planowania, autoryzację kuriera i zdarzenia dodaje I-089,
opisane w [courier-routes.md](courier-routes.md).

## Weryfikacja

Na ręcznej macierzy pięciu punktów NN wybiera 0→1→4→2→3→0 z kosztem 28.
Niezależne wyliczenie wszystkich 24 permutacji daje optimum 26, więc test nie
przypisuje heurystyce gwarancji optymalności. Sto deterministycznych instancji
sprawdza domknięcie obiegu, pojedyncze odwiedzenie i sumę skierowanych odcinków.
Sprawdzono też remisy, błędne wejście, pusty obieg i limit <100 ms dla 30 przystanków.
Na kierunkowej macierzy z trzema przystankami multi-start skraca trasę z 12 do 5.
Test 2-opt porównuje wynik z podstawowym NN na 200 deterministycznych instancjach
i niezależnie przelicza obie wartości dystansu.

Integracja PostgreSQL/Redis z ORS_MOCK sprawdza sekwencję RouteStop, doliczanie
5 minut obsługi do kolejnych ETA, powrót, zgodność sum, rollback, konflikt dat
i równoległe próby przypisania tej samej dostawy dwóm kurierom.
