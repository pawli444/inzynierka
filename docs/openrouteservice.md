# OpenRouteService / HeiGIT - I-086

Klucz `ORS_API_KEY` działa wyłącznie na backendzie. Nie trafia do URL zapytania,
frontendu, cache ani logów. Prawidłowe bazowe adresy:

- `ORS_BASE_URL=https://api.heigit.org/openrouteservice` - POST `/v2/matrix/driving-car`.
- `ORS_GEOCODING_BASE_URL=https://api.heigit.org/pelias/v1` - GET `/search`.

Zaktualizowano też `.env.example`; nie trzeba dopisywać tych zmiennych do istniejącego
.env, jeśli mają zostać użyte domyślne wartości. Stary host został zdeprecjonowany;
opis migracji: [komunikat operatora](https://ask.openrouteservice.org/t/deprecating-api-openrouteservice-org-in-favour-of-api-heigit-org/7912).

## Limity i kolejka

Weryfikacja 12.11.2026: [publiczna tabela planów HeiGIT](https://account.heigit.org/info/plans)
podaje dla Standard macierz 500/dzień i 40/min oraz geokodowanie 3000/dzień i 100/min.
Rzeczywiste odpowiedzi klucza tego projektu miały x-ratelimit-limit odpowiednio
500 i 3000, zgodne z dziennymi limitami Standard. Ustawienia można dostosować:

| Zmienna                                                | Domyślnie  |
| ------------------------------------------------------ | ---------- |
| ORS_MATRIX_DAILY_LIMIT / ORS_MATRIX_MINUTE_LIMIT       | 500 / 40   |
| ORS_GEOCODING_DAILY_LIMIT / ORS_GEOCODING_MINUTE_LIMIT | 3000 / 100 |
| ORS_MATRIX_MAX_PAIRS                                   | 3500       |
| ORS_TIMEOUT_MS                                         | 5000       |
| ORS_MAX_QUEUE_WAIT_MS                                  | 5000       |
| ORS_FALLBACK_SPEED_KMH                                 | 25         |

Kolejka klienta serializuje żądania danego endpointu i rozsuwa ich początki zgodnie
z limitem minutowym. Atomowe liczniki Redis obejmują wszystkie instancje korzystające
z danego klucza (w nazwie Redis jest tylko jego skrót), osobno dla endpointu,
minuty i dnia UTC. To limit użycia aplikacji; wywołania tego klucza z innych programów
nadal podlegają limitowi dostawcy. Przekroczony limit/Redis niedostępny nie powoduje
niekontrolowanej wysyłki. 429/5xx i błędy transportu mają do trzech prób z backoffem;
ponowienia również zużywają lokalny licznik. Odpowiedzi trwałe 4xx nie są ponawiane.

[Ograniczenia hostowanego API](https://giscience.github.io/openrouteservice/hosted-api-restrictions)
podają 3500 par źródło–cel dla zwykłej macierzy. Aplikacja żąda pełnej macierzy N×N,
więc wyliczony limit to floor(sqrt(3500)) = 59 punktów, **razem z depotem**.
Przekroczenie kończy się czytelnym błędem przed żądaniem. Klastrowanie jest I-090.
Nie wysyłamy dodatkowych dynamicznych opcji zmieniających limit endpointu.

## Macierz i cache

`getMatrix` otrzymuje uporządkowane punkty `[lon,lat]`, depot pierwszy.
`deliveryMatrix` mapuje jawnie wybraną kolejność deliveryIds na punkty, niezależnie
od kolejności wierszy zwróconych przez PostgreSQL. Dopuszcza tylko SCHEDULED
z geocodingStatus VERIFIED i obiema współrzędnymi. PENDING/FAILED/CANCELLED,
brakujące rekordy i powtórzone ID nie trafiają do wejścia solvera tras.

Klucz SHA-256 obejmuje kolejność punktów, profil driving-car i obie metryki,
adres dostawcy, wersję formatu oraz tryb mock/parametr przybliżenia. Odległości są
w metrach, czasy w sekundach. JSON zapisuje tę samą listę points. Odczyt sprawdza
punkty i rozmiar macierzy, żeby nie przypisać wyniku do błędnych przystanków.
Macierz może być asymetryczna. Cache ma TTL 7 dni; blokada PostgreSQL klucza
serializuje równoległe chybienia i zapobiega powieleniu wywołania dostawcy.

Przy awarii, przekroczeniu limitu lub nieprawidłowej odpowiedzi używana jest macierz
haversine i szacowane czasy przy 25 km/h. Wynik ma `source: HAVERSINE`, jawnie
odróżniony od ORS. To przybliżenie linii prostej, bez obietnicy rzeczywistej drogi
czy ETA. Taki wynik jest cachowany tylko 60 sekund, aby szybko wrócić do ORS.
Odpowiedź ORS ma source ORS. Zasady indeksów/metrów/sekund opisuje
[dokumentacja endpointu](https://giscience.github.io/openrouteservice/api-reference/endpoints/matrix/).

`ORS_MOCK=true` daje deterministyczną macierz syntetyczną (haversine ×1,3 i stała
prędkość), bez internetu i klucza. Source MOCK i klucz cache odróżniają ją od
rzeczywistego wyniku. Mock nie geokoduje wymyślonych adresów; testy dostarczają
osobno jawne, zweryfikowane współrzędne fixture.

## Geometria trasy

Mapa pobiera geometrię przez backendowy POST
`/v2/directions/driving-car/geojson`. Domyślne limity aplikacji wynoszą
100 żądań na dzień i 10 na minutę, a wejście przyjmuje do 50 punktów,
łącznie z początkiem i powrotem do bazy. Do zmiany służą
`ORS_DIRECTIONS_DAILY_LIMIT`, `ORS_DIRECTIONS_MINUTE_LIMIT` oraz
`ORS_DIRECTIONS_MAX_POINTS`. Poprawna geometria jest cachowana w Redisie
przez 24 godziny. Przy błędzie, braku klucza lub przekroczeniu limitu mapa
rysuje odcinki łączące punkty i oznacza źródło jako `DIRECT`.
W trybie `ORS_MOCK=true` używa źródła `MOCK`.
[Kontrakt Directions](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/requests-and-return-types), [limity hostowanej usługi](https://giscience.github.io/openrouteservice/hosted-api-restrictions).

## Geokodowanie

Migracja 002 dodaje termin kolejnej próby i kod problemu do Delivery.
Niezależny worker co 10 sekund przegląda do 10 zaplanowanych PENDING; SKIP LOCKED
zapobiega równoległej pracy nad tą samą dostawą. Wysyła wyłącznie migawkę ulicy,
miejscowości i kodu, z ograniczeniem do Polski i warstwy address.
VERIFIED wymaga prawidłowych współrzędnych Point, country_a=POL, confidence≥0,8
i zgodnego kodu pocztowego. Wynik zapisuje lat/lng Delivery; nie zmienia adresu
Delivery ani historycznego Order. Brak/niepewność dopasowania daje FAILED
i ADDRESS_REQUIRES_REVIEW, bez zmyślonej lokalizacji. Awaria dostawcy pozostawia
PENDING/PROVIDER_UNAVAILABLE z ponowieniem najwcześniej za 5 minut.
EVENT_CONSUMERS_PAUSED obejmuje także ten worker.

## Weryfikacja

Testy offline z prawdziwym PostgreSQL/Redis obejmują cache i współbieżność,
kolejność punktów, blokadę niezgeokodowanych dostaw, limit rozmiaru, retry,
wyczerpanie limitu, fallback, tryb mock oraz poprawne i niepewne geokodowanie.
Znane odległości łuku równika i antypodów sprawdzają obliczenia haversine.

Sprawdzono również rzeczywisty klucz: macierz 2×2 dla publicznych punktów Warszawy
zwróciła ORS, drugi identyczny odczyt nie wywołał API, a publiczny adres biurowy
przeszedł ścisłą walidację geokodowania. Test używał prywatnego, usuniętego schematu
testowego. Nie wysyłano prywatnych adresów użytkowników ani sekretów do frontendu.
