# I-125 — analiza i porównanie wydajności przed/po

Zakończono po osiem profili przed zmianami (2026-11-17) i po zmianach
(2026-11-18). Faza po zmianach trwała 52 minuty łącznie z przygotowaniem
i sprzątaniem. I-125 jest ukończone jako analiza z udokumentowanymi wynikami
i odstępstwami; nie oznacza spełnienia wszystkich progów przeciążeniowych.
Wdrożono ograniczenie
równoległości generatora, aplikacyjny model MILP dziennych jadłospisów,
ponowne użycie klucza JWT i poprawkę limitów Nginx. Pełny test jednostkowy
i integracyjny zakończył się 844 zaliczonymi przypadkami w 86 zestawach
oraz bramką 64/64 endpointów (przypadki pozytywne i negatywne).

Wcześniejszą próbę po zmianach przerwano z powodu obciążenia Windows
równoległą grą, jej klientem oraz procesami antycheat. Wyniki zachowano osobno;
nie włączono ich do poniższego porównania. CI pozostaje wyłączone.

## Wyniki końcowe

| Pomiar | Przed | Po | Interpretacja |
|---|---:|---:|---|
| CRUD 100 VU, plateau p95 | 401,52 ms | 491,14 ms | +22,3%; cel 500 ms zaliczony zbiorczo |
| Generacja 1 VU cold, p95 | 4271,11 ms | 186,29 ms | −95,6%; cel 3 s zaliczony |
| Generacja 1 VU warm, p95 | 4217,88 ms | 175,30 ms | −95,8%; cel 3 s zaliczony |
| Generacja 2 VU warm, p95 | 4358,67 ms | 292,70 ms | brak błędów w obu fazach |
| Generacja 4 VU warm, p95 | 7325,02 ms | 468,22 ms | błędy 23/122 → 0/584 |
| Stress 500 VU, plateau p95 | 2638 ms | 2575 ms | błędy 930/103122 → 0/89390 |
| Spike 1000 VU, błędy HTTP | 77,38% | 3,70% | nadal FAIL: 888 timeoutów |

W CRUD przepustowość spadła z 244,73 do 226,31 HTTP req/s. Wszystkie siedem
endpointów miało gorsze p95; zapis profilu osiągnął 527,94 ms, przekraczając
500 ms. Zbiorczy PASS k6 nie oznacza spełnienia celu przez każdy endpoint.
Cache klucza JWT przyspieszył izolowany prymityw biblioteki, ale nie wykazano
przyspieszenia całego CRUD. Zajętość event loopa users-service pozostała
około 92%, a CPU średnio około 95% jednego rdzenia. Nie ma podstaw do
przypisania pogorszenia konkretnej poprawce na podstawie pojedynczej pary prób.

Generator zwrócił odpowiednio 159/159/304/584 poprawne plany w profilach
1 cold / 1 warm / 2 warm / 4 warm, bez błędów HTTP. Średni CPU usługi w 1 VU
warm zmalał z 98,38% do 23,62% jednego rdzenia; w 4 VU z 194,09% do 70,72%,
przy tych samych limitach zasobów. Smoke całej ścieżki wygenerował 40 planów
i wykonał 200 żądań bez błędów; generacja miała p95 211,22 ms.

Przy przeciążeniu trzeba czytać latencję razem z błędami. Spike miał po
zmianach 23109 odpowiedzi bez błędu HTTP zamiast 18437, ale p95 na plateau
1000 VU osiągnęło 12000 ms. Łączna liczba żądań spadła z 81492 do 23997,
przy mniejszym udziale błędów i dłuższym oczekiwaniu na odpowiedzi. Nie jest to
zaliczony profil ani dowód gotowości na 1000 jednoczesnych użytkowników.
Próbki proxy podczas stress i spike nie wykazały błędów, restartów ani OOM;
ich ograniczony zakres nie wyklucza problemów poza próbkowanymi oknami.

## Jakość planów i granice wnioskowania

Dla 1 VU średnie Z zmalało z 0,092836 do 0,079664, odchylenie kalorii
z 2,6215% do 0,7735%, makro z 4,8803% do 3,0393%, a różnorodność pozostała
0,8286. Koszt wzrósł z 531,70 zł do 562,56 zł przy budżecie 900 zł.
W 2/4 VU również zmalały Z oraz oba odchylenia, a średni koszt wzrósł.
Tabele zachowują wszystkie wartości. Nie obniżono wag ani ograniczeń C1–C9.

To jeden profil żywieniowy i jeden przebieg na scenariusz. Powtarzane
żądania z tym samym ziarnem nie są niezależnymi próbami jakości algorytmu;
1 VU zwracał identyczne metryki planów. Jakość opisuje wyłącznie zwrócone
plany, z jawną różnicą liczebności i błędów. Brak pomiarów CPU Windows
podczas fazy bazowej oraz współdzielenie hosta z k6 ograniczają wnioskowanie
przyczynowe. Kontrola CPU przed każdym przypadkiem after nie dowodzi
bezczynności Windows przez cały test. To analiza aplikacji dla stałej
instancji; nie zastępuje badania I-039 ani porównania modeli na wielu profilach.

- [Tabele endpointów i jakości](reports/i125/measurements.md),
  [pełne agregaty z CPU/RAM, SQL i event loop](reports/i125/measurements.json).
- Wykres wydajności: [PNG](reports/i125/before-after.png),
  [SVG](reports/i125/before-after.svg).
- Endpointy CRUD: [PNG](reports/i125/endpoints-before-after.png),
  [SVG](reports/i125/endpoints-before-after.svg).
- Jakość planów: [PNG](reports/i125/quality-before-after.png),
  [SVG](reports/i125/quality-before-after.svg).

Kod aplikacji i narzędzi z chwili zakończenia I-125 zachowano jako
[patch źródeł](reports/i125/optimized-source.patch), przed instrumentacją I-126.
[Manifest snapshotu](reports/i125/source-snapshot.json) podaje bazowy commit,
SHA-256 i polecenie `git apply --unidiff-zero`. Patch należy zastosować
w oddzielnym checkoucie wskazanego commita. Sprawdzono jego zastosowanie
w izolowanym indeksie Git oraz zgodność wynikowych plików ze stanem I-125.
Pliki danych i zamrożona konfiguracja badania pozostają w bazowym commicie.

Narzędzia:

- `npm run performance:study -- --phase before|after --study testing/load-results/NAZWA`:
  sekwencyjna seria, manifest, zachowanie niezaliczonych progów i sprzątanie.
- `npm run test:load -- --trace`: CPU/RAM kontenerów, `pg_stat_statements`
  oraz pomiary pętli zdarzeń Node.
- `scripts/report-performance-study.py`: tabele, JSON i trzy wykresy
  porównawcze w PNG/SVG. Wymaga środowiska z `matplotlib` opisanego w protokole.
- `scripts/collect-proxy-diagnostics.py`: ograniczona próbka błędów własnego
  proxy i odczyt liczby restartów/OOM, bez odczytu sekretów kontenera.
- `scripts/performance-host.ts`: przed nowym przypadkiem wymaga średniego
  obciążenia CPU hosta poniżej 30%. W WSL odpytuje Windows, aby nie pominąć
  obciążenia poza Linuksem. Surowe próbki trafiają do `host-load.jsonl`.

[Protokół](performance-I125-protocol.md) opisuje długości scenariuszy, warunki
kontrolowane, interpretację metryk i zasady zachowania błędów.
[Tabele bazowe](reports/i125-before.md) i [pełne agregaty](reports/i125-before.json)
zawierają również niezaliczone progi oraz ostrzeżenia diagnostyczne.

## Diagnoza wersji bazowej

- CRUD 100 VU: 205 618 żądań, 0% błędów, p95 podczas plateau 401,52 ms.
  Pętla zdarzeń users-service była zajęta średnio w około 92%; CPU usługi
  często dochodziło do limitu jednego rdzenia. Najdroższy sumarycznie odczyt
  menu miał średni czas wykonania SQL około 0,46 ms. Statystyki nie obejmują
  wszystkich kosztów planowania SQL, więc nie dowodzą braku kosztów po stronie DB.
- Generacja 1 VU: 35 poprawnych planów w cold i 35 w warm, bez błędów;
  p95 odpowiednio 4,27 i 4,22 s. Warm miał 35 trafień i zero chybień.
  Obie próby nie spełniają celu 3 s. W wersji bazowej MILP miał budżet pojedynczej próby
  do 4 s, co dominuje czas odpowiedzi tego profilu.
- Generacja 2 VU: 70 poprawnych planów, bez błędów, p95 4,36 s.
- Generacja 4 VU: 122 żądania, 99 poprawnych planów, 23 odpowiedzi 504
  (18,85%), p95 7,33 s. Brak ograniczenia liczby aktywnych solverów powoduje
  współzawodnictwo czterech workerów o limit 2 CPU. Pojedynczy EOF z odczytu
  docker stats pozostaje jako ostrzeżenie; zachowano 25 próbek, największa
  luka między próbkami wynosiła około 7,49 s. Testu nie powtórzono.
- Stress do 500 VU: 103 122 żądania, 930 bez odpowiedzi HTTP (0,90%),
  p95 na plateau 500 VU 2,64 s. Próg zerowych błędów biznesowych nie przeszedł.
  Proxy zgłaszało `1024 worker_connections are not enough` bez restartów/OOM.
- Spike 1000 VU: 81 492 żądania, 63 055 błędów (77,38%). To pomiar
  przeciążenia; nie opisuje zachowania pojedynczego użytkownika.

Liczba zapytań pobierających relacje menu jest ograniczona liczbą typów
relacji; nie stwierdzono w tym odczycie pętli po 20 osobnych zapytaniach.
Duża łączna liczba zapytań sama w sobie nie dowodzi N+1. Pełne zestawienie SQL
oraz statystyki usług znajdują się w raportach.

## Wdrożone poprawki i krótkie sprawdzenia

- Strategia HTTP MILP rozpoczyna się od `SAMPLED_DAY_MENUS_V1`: losowanie
  8192 zestawów dziennych i wybór maksymalnie 256 kolumn dla małego modelu
  tygodnia. Wynik przechodzi te same C1–C9 i otrzymuje wyłącznie `FEASIBLE`.
  Niepowodzenie uruchamia oryginalny model. Parametry, wariant i próby są
  zapisane w `inputSnapshot`. Oryginalny model i konfiguracja I-039 pozostają
  niezmienione. [Opis i zakres czasów](../docs/performance/i125-day-menus.md).
- Generator dopuszcza najwyżej dwa aktywne algorytmy na proces i osiem
  oczekujących żądań. Kolejka FIFO czeka maksymalnie 3 s; jej przepełnienie
  lub przekroczenie czasu oczekiwania daje kontrolowane 503. Przy większym
  obciążeniu odrzucenie nadmiaru pracy jest zamierzone, nie oznacza gwarancji
  skuteczności dla wszystkich profili i obciążeń. W pomiarze po zmianach
  cztery równoległe VU otrzymały 584 poprawne plany bez błędów HTTP.
- Czas oczekiwania zużywa pierwotny limit żądania 8 s. Budżet solvera jest
  liczony ponownie po uzyskaniu miejsca; pozostaje 750 ms rezerwy na zapis
  i końcowe sprawdzenia. Test z kontrolowanym zegarem sprawdza zmniejszenie
  budżetu po oczekiwaniu i odpowiedź 504 po zużyciu rezerwy.
- HTTP przekazuje oryginalnemu MILP limit 2 s **na próbę**, po ewentualnym
  niepowodzeniu pierwszego, małego modelu. Rozszerzenie puli i fallback
  nadal mogą wydłużyć całe żądanie. Bezpośrednie wywołanie solvera i domyślna
  kaskada poza HTTP zachowują poprzednie limity. Wagi, C1–C9 i zamrożona
  konfiguracja badania nie zostały zmienione. Krótszy czas może pogorszyć
  jakość incumbenta; powyższe porównanie dotyczy wyłącznie mierzonej instancji.
- Każdy plan HTTP zapisuje `generationPolicy` w swoim `inputSnapshot`,
  aby dało się odtworzyć zastosowane limity bez zmiany schematu bazy.
- Nginx ma 4096 połączeń roboczych i jawny limit nofile 8192/8192.
  Potwierdzono obie wartości w działającym kontenerze, bez zmiany limitu CPU/RAM.
- Aktualny test HTTP czterech generacji korzysta z rzeczywistego MILP
  i sprawdza zapis czterech poprawnych planów oraz wariantu modelu.
  Pełny [raport 844 testów](reports/nutriplan-tests-6cdff444.json) zawiera
  seed 740530298 i wynik bramki API. Późniejszą korektę rozróżnienia natywnego
  `UNDEF`/`NOFEAS` oraz kontrolę hosta sprawdzono osobnymi testami.
- Wcześniejsza kontrola k6 `--verify`, przed dodaniem modelu dziennego:
  dziewięć żądań, 13/13 sprawdzeń,
  dwa poprawne plany MILP, zero błędów i prób zewnętrznych API. Czasy generacji
  wyniosły 3,08 i 5,18 s. To kontrola funkcjonalna przy zimnym cache, nie
  pomiar p95 dla 1 VU i nie dowód osiągnięcia celu 3 s. Dane jakości zapisano
  w [raporcie](reports/i125-fixes-check.json).

Limit 8 s jest budżetem aplikacyjnym, a nie gwarancją czasu odpowiedzi na
przewodzie. Przegląd Astra wskazał dwa istniejące także w wersji bazowej
ograniczenia: oczekiwanie Prisma na rozpoczęcie transakcji ma osobny
`maxWait`, a błąd transportu podczas końcowego odczytu wersji może zostać
zwrócony jako 503 również po wyczerpaniu globalnego budżetu. Kontrole w
callbacku transakcji blokują zapis po zauważonym przekroczeniu terminu;
sam commit i przesłanie odpowiedzi wymagają dodatkowego czasu. Ta seria
mierzy rzeczywiste odpowiedzi wraz z błędami, bez założenia bezwzględnego
dotrzymania 8 s. Nie zmieniano tych ścieżek w trakcie pomiaru.

Klucz JWT jest parsowany raz dla ostatniego używanego sekretu. Cache nie
przechowuje tokenów ani wyników uwierzytelnienia: każde żądanie nadal sprawdza
podpis, HS256 i wszystkie claims. Testy obejmują zmianę klucza, wygaśnięcie
tokena i próbę użycia publicznego PEM jako klucza HMAC. Izolowany pomiar
`jwt.verify` dał średnio 51,67 ms / 1000 weryfikacji dla stringa i 15,72 ms
dla sparsowanego klucza (3,29×). Nie jest to pomiar poprawy całego API.
[Dane pomiaru biblioteki](reports/i125-jwt-microbenchmark.json).

## Przerwany pomiar na obciążonym hoście

CRUD 100 VU po zmianach wykonał 58 681 żądań bez błędów HTTP, z p95 plateau
2192,40 ms. W tym czasie Windows raportował 100% CPU i równoległe obciążenie
grą. Mediana CPU niezmienionego, niewykorzystywanego przez CRUD kontenera
fixture-stripe w porównywanym oknie wzrosła z 4,1% do 29,9%.
Nie rejestrowano obciążenia Windows podczas pierwotnej serii bazowej, więc
nie można z tych danych wyizolować wpływu kodu. To ograniczenie pomiaru,
a nie dowód konkretnego związku przyczynowego.

Surowe pliki znajdują się w `testing/load-results/i125-20261117/after-host-contention`,
a [podsumowanie](reports/i125-host-contention.json) zachowuje również niezaliczony
próg k6. Formalną fazę `after` wykonano oddzielnie 2026-11-18.
Kontrola przed startem pobrała później próbki 47/60/61% (średnio 56%) i zwróciła
`quiet: false`; nowego obciążenia wtedy nie uruchomiono.
[Odczyt kontroli](reports/i125-host-preflight.json).

Lokalne obrazy do sprawdzenia kodu odświeżono warstwami źródeł na poprzednich
obrazach runtime. Lock zależności i schematy nie zmieniły się. Weryfikacja SHA-256
potwierdziła zgodność 376 plików ręcznie pisanych źródeł we wszystkich ośmiu
obrazach. Po finalnej korekcie statusu diagnostycznego odświeżono obraz
recommendations i 2026-11-18 ponownie potwierdzono zgodność źródeł przed
wznowieniem fazy `after`. Ostatnie 43 testy w sześciu zestawach, TypeScript
i lint przeszły. [Zestawienie weryfikacji](reports/i125-validation.json).

Wszystkie warunki wejściowe i sprzętowe porównania przeszły walidację;
hash protokołu obu faz jest identyczny. Pierwotny EOF docker stats w 4 VU
before i pojedynczy EOF w stress after pozostają jawne. W tym drugim
przypadku zachowano 55 próbek z luką maksymalnie 8079 ms, zgodnie z kryterium
ustalonym przed after. Żadnej próby nie powtórzono z powodu niezaliczonego SLO.
Runner usunął własne środowiska i pobrany obraz k6. Raporty nie zawierają haseł
ani JWT; prywatne pliki kont są usuwane przez runner.
