# API i panel kuriera — I-089

Administrator planuje trasę w `/admin/routes`: wybiera dzień i aktywne konto
COURIER oraz godzinę wyjazdu. Backend pobiera wyłącznie dostawy SCHEDULED ze
zweryfikowaną lokalizacją, wyznacza trasę NN i zapisuje ją atomowo z przypisaniem
dostaw oraz zdarzeniami delivery.scheduled. Nierozpoznane adresy pozostają na
liście do weryfikacji, zamiast trafiać do losowego punktu na mapie.

## Endpointy

| Metoda i ścieżka                                | Dostęp i działanie                                    |
| ----------------------------------------------- | ----------------------------------------------------- |
| GET /api/v1/admin/deliveries?date=YYYY-MM-DD    | ADMIN: lista dostaw i stan geokodowania               |
| POST /api/v1/admin/routes/generate              | ADMIN: `{ date, courierId, departureTime?: "06:00" }` |
| GET /api/v1/routes/today                        | COURIER: własna dzisiejsza trasa albo null            |
| GET /api/v1/routes/:id                          | Właściciel COURIER lub ADMIN                          |
| POST /api/v1/routes/:id/start                   | Właściciel COURIER: rozpoczęcie dzisiejszej trasy     |
| PATCH /api/v1/routes/:id/stops/:stopId/complete | Właściciel COURIER: zakończenie następnego przystanku |

Akcje start/complete nie przyjmują pól. Czas potwierdzenia pochodzi z serwera.
Daty i godziny są w UTC, co jest zaznaczone także w interfejsie. DEPOT_LAT/LNG
konfiguruje punkt startu i powrotu (domyślnie centrum Warszawy). Jeden kurier
ma jedną trasę na dzień; klastrowanie i planowanie kilku tur nie należą do MVP.
Liczba lokalizacji podlega limitowi macierzy ORS z I-086.

API sprawdza aktywną rolę kuriera w prywatnym users-service przy generowaniu.
Przed startem oraz nowym potwierdzeniem dostawy sprawdza aktualny stan zamówienia
w prywatnym orders-service. W I-056 administrator ustawia CONFIRMED →
IN_PREPARATION → OUT_FOR_DELIVERY. Brak właściwego stanu daje 409, awaria
zależności 503. Żądanie nie zmienia wtedy dostawy. DTO kuriera zawiera adres
przystanku i identyfikatory, bez dodatkowych danych z migawki klienta.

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
HAVERSINE/MOCK jest wyraźnie oznaczony. MVP nie ma GPS ani nawigacji z geometrią.

## Zdarzenia i zamówienie

Migracja 004 dodaje stan trasy, potwierdzenie dostawy, licznik sekwencji i outbox.
Każda dostawa ma własny aggregateId i rosnącą sequence. Publikacja co 2 sekundy
korzysta ze wspólnego publishOutbox: retry, zachowanie kolejności, DEAD i retencja.
OUTBOX_PAUSED zatrzymuje publikację. Narzędzie events:replay uwzględnia producenta
delivery, a powtórne konsumpcje chroni trwała idempotencja odbiorców.

Oba zdarzenia mają kopertę v1 z producer=delivery-service. Payload zawiera
userId, deliveryId, orderId, deliveryDate i routeId; scheduled dodaje estimatedAt,
a completed — deliveredAt. Zdarzenie completed odbiera istniejąca Saga zamówień.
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
