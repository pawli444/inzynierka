# API i panel kuriera - I-089

W `/admin/routes` administrator wybiera dzień, aktywne konto kuriera,
godzinę wyjazdu i algorytm. Backend pobiera dostawy SCHEDULED ze
zweryfikowaną lokalizacją, wyznacza trasę i zapisuje ją atomowo z przypisaniem
dostaw oraz zdarzeniami delivery.scheduled. Nierozpoznane adresy pozostają na
liście do weryfikacji, zamiast trafiać do losowego punktu na mapie.

## Endpointy

| Metoda i ścieżka                                | Dostęp i działanie                                    |
| ----------------------------------------------- | ----------------------------------------------------- |
| GET /api/v1/admin/deliveries?date=YYYY-MM-DD    | ADMIN: lista dostaw i stan geokodowania               |
| POST /api/v1/admin/routes/generate              | ADMIN: `{ date, courierId, departureTime?: "06:00" }` |
| GET /api/v1/admin/routes/couriers/:id            | ADMIN: zapisane ustawienia aktywnego kuriera albo null |
| PUT /api/v1/admin/routes/couriers/:id            | ADMIN: pojemność, obszar i godziny pracy kuriera       |
| POST /api/v1/admin/routes/allocate              | ADMIN: atomowy przydział tras dla wielu kurierów       |
| GET /api/v1/routes/today                        | COURIER: własna dzisiejsza trasa albo null            |
| GET /api/v1/routes/:id                          | Właściciel COURIER lub ADMIN                          |
| GET /api/v1/routes/:id/map                      | Właściciel COURIER lub ADMIN: mapa zapisanej trasy     |
| GET /api/v1/admin/routes/compare?date=YYYY-MM-DD | ADMIN: porównanie NN i NN+2-opt bez przypisywania     |
| POST /api/v1/routes/:id/start                   | Właściciel COURIER: rozpoczęcie dzisiejszej trasy     |
| PATCH /api/v1/routes/:id/stops/:stopId/complete | Właściciel COURIER: zakończenie następnego przystanku |

Akcje start/complete nie przyjmują pól. Czas potwierdzenia pochodzi z serwera.
Daty i godziny są w UTC, co jest zaznaczone także w interfejsie. DEPOT_LAT/LNG
konfiguruje punkt startu i powrotu (domyślnie centrum Warszawy). Jeden kurier
ma jedną trasę na dzień. Przydział wielu kurierów ma osobny endpoint.
Liczba lokalizacji podlega limitowi macierzy ORS z I-086.

POST generowania przyjmuje opcjonalne `algorithm`. Domyślnie jest to
`NEAREST_NEIGHBOR`. Dostępne są też `NEAREST_NEIGHBOR_MULTI_START`
i `NEAREST_NEIGHBOR_2OPT`. [Planowanie tras](route-planning.md).

API sprawdza aktywną rolę kuriera w prywatnym users-service przy generowaniu.
Przed startem oraz nowym potwierdzeniem dostawy sprawdza aktualny stan zamówienia
w prywatnym orders-service. W I-056 administrator ustawia CONFIRMED →
IN_PREPARATION → OUT_FOR_DELIVERY. Brak właściwego stanu daje 409, awaria
zależności 503. Żądanie nie zmienia wtedy dostawy. DTO kuriera zawiera adres
przystanku i identyfikatory, bez dodatkowych danych z migawki klienta.

## Przydział wielu kurierów

Panel `/admin/routes` ma tryb jednej trasy oraz tryb przydziału wielu tras.
Okno ustawień wczytuje zapisany profil wybranego kuriera. Wynik przydziału
podaje trasy i wskazuje wybranych kurierów, którzy nie otrzymali dostaw.

Administrator zapisuje profil aktywnego kuriera w
`PUT /api/v1/admin/routes/couriers/:id`. Przykładowe dane to
`{"capacityBoxes":100,"workFrom":"06:00","workTo":"12:00","area":null}`.
Godziny dotyczą jednego dnia w UTC. Obszar może być prostokątem w formacie
`[zachód, południe, wschód, północ]` w WGS 84. Wartość `null` oznacza dowolny
obszar. Jedna dostawa zawiera pięć pudełek zgodnie z modelem zamówienia.

`POST /api/v1/admin/routes/allocate` przyjmuje datę, listę od 2 do 5 różnych
identyfikatorów `courierIds` i opcjonalny `algorithm`. Przydziela zweryfikowane
dostawy metodą k-means z ograniczeniami pojemności i obszaru. Każda grupa ma
osobną macierz i trasę od bazy z powrotem do bazy. Serwis może zostawić
kuriera bez dostaw, gdy przydział tego dnia go nie wymaga. Sprawdza szacowany
powrót przed końcem zmiany. Dla grup, których użyty przydział przekracza
godziny pracy, zwraca 400. Godziny są oceniane dla wyznaczonych tras.
Jedna transakcja zapisuje trasy, przystanki, statusy i zdarzenia. Konflikt
istniejącej trasy lub zmienionego profilu kuriera cofa cały przydział.

### Porównanie 60 dostaw

Scenariusz integracyjny wykorzystuje 60 syntetycznych punktów, trzy obszary
rozłączne dla tych punktów, po 100 pudełek u każdego kuriera i NN.
Każdy kurier otrzymał 20 dostaw. Wszystkie warianty liczą 5 minut obsługi
przystanku i wspólną bazę.

| Wariant | Łączny dystans | Suma czasu wszystkich tras | Ostatni powrót od wyjazdu |
| --- | ---: | ---: | ---: |
| Jeden kurier, hipotetyczna pojemność 300 pudełek | 21 360 m | 21 086 s | 21 086 s |
| Trzech kurierów wyjeżdżających równolegle | 37 380 m | 23 393 s | 9 079 s |

W tym przypadku równoległe wyjazdy skróciły czas do ostatniego powrotu
o około 57%, a suma dystansów wzrosła o 75%. Dystans i czas pochodzą z
syntetycznej macierzy MOCK. Hipotetyczny wariant jednej trasy używa w teście
macierzy 61×61, większej od domyślnego limitu hostowanego ORS.
Test `courier.integration.test.ts` wypisuje metryki przy `--silent=false`.

## Przebieg dostawy

Start: Route PLANNED → IN_PROGRESS oraz Delivery ASSIGNED → IN_TRANSIT w jednej
transakcji. Rzeczywisty start przesuwa ETA pozostałych przystanków. Kurier widzi
listę w `/courier/route`, z przyciskiem zakończenia tylko przy następnym przystanku.
Backend niezależnie wymusza tę kolejność i własność trasy. Polling co 15 sekund
oraz odświeżenie po akcji synchronizują postęp. Odczyt trasy i przystanków używa
jednej migawki PostgreSQL.

Zakończenie zapisuje RouteStop.completedAt, Delivery DELIVERED/deliveredAt oraz
OutboxEvent delivery.completed w jednej transakcji. Powtórzenie jest bezpieczne,
także po zmianie dnia lub awarii orders-service, jeżeli efekt już zapisano.
Nie można po zmianie dnia potwierdzić wcześniejszej, niezakończonej dostawy.
Ostatnia dostawa kończy trasę; nie jest to potwierdzenie fizycznego powrotu do depotu.

Po opóźnieniu ETA pozostałych przystanków jest przeliczane z zachowanych czasów
odcinków i 5 minut obsługi. estimatedReturnAt, totalDurationS i delaySeconds
uwzględniają nowy przebieg. ETA to szacunek, okna dostaw są informacyjne, a wynik
HAVERSINE/MOCK jest wyraźnie oznaczony.

## Mapa trasy

W lokalnej aplikacji administrator otwiera **Administracja → Trasy dostaw**
(`/admin/routes`). Po wybraniu dnia i kuriera może zapisać trasę, wybierając
najbliższego sąsiada, najbliższego sąsiada z wieloma startami albo wariant z
poprawą 2-opt. Do zapisu potrzebny jest aktywny kurier z punktem startowym
oraz zaplanowane dostawy ze współrzędnymi. Porównanie wymaga daty z dostawami
oraz punktu odniesienia skonfigurowanego w serwisie dostaw. Kurier widzi swoją
przypisaną trasę dzienną po wybraniu **Moja trasa** (`/courier/route`).

Kurier otwiera **Pokaż mapę trasy** pod szczegółami trasy. Znacznik B oznacza
bazę, a numery odpowiadają kolejności z listy. Kliknięcie przystanku pokazuje
adres, szacowany przyjazd w UTC i stan dostawy. Po potwierdzeniu przystanku
widok aktualizuje jego stan. Mapę można otworzyć po zalogowaniu na konto
właściciela trasy lub administratora.

Administrator wybiera dzień i klika **Porównaj NN i 2-opt**. Oba algorytmy
dostają wspólną macierz i te same zweryfikowane dostawy. Mapa pokazuje dwie
linie, dystans i czas jazdy. Numery znaczników opisują wariant NN. ETA jest
dostępne po zapisaniu trasy dla kuriera. Porównanie nie zmienia dostaw.
[Benchmark na 100 syntetycznych zestawach dostaw](../benchmarks/routing-report.md)

Przeglądarka pobiera kafelki dopiero po otwarciu mapy. Backend może zwrócić
geometrię ORS, linię prostą łączącą punkty lub linię z trybu testowego.
Legenda wskazuje źródło każdej linii. [Zasady kafelków OpenStreetMap](https://operations.osmfoundation.org/policies/tiles/).

Test Chromium na szerokości 390 px wyrenderował bazę i 30 przystanków w 132 ms
w panelu kuriera i 135 ms w panelu administratora. Obie próby używały lokalnych
odpowiedzi API i kafelków. Sprawdzono kolejność, dymek przystanku, jedną linię
kuriera, dwie różne linie porównania oraz podpis OpenStreetMap. Polecenie
`node --import tsx scripts/verify-route-map.ts http://127.0.0.1:4173` uruchamia
próbę na lokalnym podglądzie buildu frontendu.

## Moje dostawy

Klient otwiera **Moje dostawy** ze strony konta. Widzi stan swoich dostaw,
okno godzinowe i przewidywany przyjazd, gdy dostawa ma przypisany przystanek.
Lista odświeża się co 15 sekund. API udostępnia `GET /api/v1/deliveries`
z opcjonalnym filtrem `orderId` i `GET /api/v1/deliveries/:id`.
Odczyt szczegółów obcej dostawy zwraca 404.

Klient może zmienić termin pojedynczej dostawy przez
`PATCH /api/v1/deliveries/:id/date` z polem `date` w formacie `YYYY-MM-DD`.
Zmiana wymaga statusu SCHEDULED i co najmniej 48 godzin przed początkiem dnia w UTC.
Nowa data mieści się między pierwotną datą a 30 dni po niej. W ramach zamówienia
każda dostawa musi mieć osobny termin. Serwer zwraca deadline i wyświetlaną datę,
a panel pokazuje również pierwotny termin po zmianie.

`Delivery.deliveryDate` identyfikuje kupiony dzień. `scheduledDate` jest
rzeczywistym terminem używanym przez planowanie tras, kuriera i przypomnienia.
Potwierdzenie przez kuriera rozlicza pierwotny dzień w Sadze, a w powiadomieniu
pokazuje rzeczywisty termin. Cena zamówienia pozostaje bez zmian.

Worker od 08:00 UTC sprawdza dostawy na następny dzień. Zapisuje jedno
zdarzenie przypomnienia na dostawę. Wpis do outboxa i znacznik przypomnienia
powstają w jednej transakcji, więc ponowna próba lub zmiana ETA nie tworzy
drugiego zdarzenia. Kolejka e-mail wygasza przypomnienie z początkiem dnia dostawy.

## Zdarzenia i zamówienie

Migracja 004 dodaje stan trasy, potwierdzenie dostawy, licznik sekwencji i outbox.
Każda dostawa ma własny aggregateId i rosnącą sequence. Publikacja co 2 sekundy
korzysta ze wspólnego publishOutbox: retry, zachowanie kolejności, DEAD i retencja.
OUTBOX_PAUSED zatrzymuje publikację. Narzędzie events:replay uwzględnia producenta
delivery, a powtórne konsumpcje chroni trwała idempotencja odbiorców.

Oba zdarzenia mają kopertę v1 z producer=delivery-service. Payload zawiera
userId, deliveryId, orderId, deliveryDate i routeId; scheduled dodaje estimatedAt,
a completed - deliveredAt. Zdarzenie completed odbiera istniejąca Saga zamówień.
Siedem różnych dat z planu kończy tygodniowe zamówienie jako DELIVERED. Pojedyncza
dostawa aktualizuje rejestr postępu; zamówienie pozostaje OUT_FOR_DELIVERY do końca
tygodnia. Powtórzona publikacja nie nalicza daty drugi raz.

## Weryfikacja

Testy integracyjne na izolowanych PostgreSQL i Redis z ORS_MOCK obejmują role,
własność, sekwencję, niewłaściwy dzień, kontrolę zamówienia, awarię prywatnego API,
przesunięcie ETA, ponowienie akcji, rollback po awarii outboxa i retry po awarii Redis.
Test siedmiu dni publikuje rzeczywiste zdarzenia przez wspólny outbox do Redis,
przetwarza je rzeczywistym konsumentem Sagi i sprawdza jednorazowe zamknięcie
zamówienia w PostgreSQL. Testy TSX sprawdzają start, kolejność, zmianę postępu,
błędy, pusty dzień i formularz planowania; test gatewaya sprawdza routing nowych API.
Integracja nie wykonuje połączeń z publicznym ORS.

Chromium sprawdzono na szerokościach 375 i 1365 px: administrator generuje trasę,
a kurier ją rozpoczyna i potwierdza pierwszy przystanek. Brak błędów JavaScript
i poziomego przewijania. Ta kontrola interfejsu korzysta z kontrolowanych odpowiedzi
API; przepływ PostgreSQL/Redis/Saga jest sprawdzany osobno przez test integracyjny.

Pełny zestaw: 217 testów jednostkowych, 59 frontendu i 204 integracyjne. Po pierwszym
przebiegu poprawiono oczekiwanie starszego testu kontraktu prywatnego kontaktu
użytkownika (nowe pola role/isActive); ponowiono tę całą serię 11 testów z sukcesem.
Lint, TypeScript i build produkcyjny przechodzą.
