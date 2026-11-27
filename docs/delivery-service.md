# Dostawy - I-085

Serwis działa na wewnętrznym porcie 3007 i używa własnej bazy PostgreSQL `delivery`.
Gateway ma już mapowanie `/api/v1/delivery`. Implementacja jest w TypeScript,
z klientem `pg`, wersjonowaną migracją SQL i wspólnym protokołem Redis Streams.
Nie wymaga ORS do uruchomienia podstawy dostaw.

## Dane i migracja

Migracja 001 tworzy Delivery, Route, RouteStop, DistanceMatrixCache, ProcessedEvent,
DeliveryOrder i DeliveryPreference. ConsumerFailure korzysta ze wspólnego schematu.
Migracja przy starcie jest chroniona blokadą PostgreSQL i tabelą DeliveryMigration;
dwie instancje nie stosują jej ponownie.

Delivery ma UNIQUE(orderId, deliveryDate), migawkę adresu, okno czasowe, opcjonalne
współrzędne i geocodingStatus. Nowe rekordy mają SCHEDULED, PENDING oraz NULL dla
lat/lng. Współrzędne z migawki nie są traktowane jako zweryfikowane: dopiero I-086
wyznacza lokalizację do tras, bez zmiany historii zamówienia. Route i RouteStop
mają ograniczenia kolejności, przypisania dostawy i nieujemnych metryk.
DistanceMatrixCache przechowuje cacheKey, uporządkowane points, matrix i termin ważności;
rzeczywista integracja i użycie tego cache należą do I-086.

## Zdarzenia zamówień

Grupa `delivery-orders-v1` odbiera order.confirmed i order.cancelled od orders-service.
Koperta musi mieć v1 i pasować do strumienia. Konsument pobiera chroniony snapshot
`GET /internal/orders/:id` z tokenem serwisowym i limitem 4 sekund; sprawdza właściciela,
stan, 7 kolejnych dni, 35 pozycji i komplet pięciu slotów każdego dnia oraz zgodność
deliveryDates potwierdzenia z migawką.

Jedna transakcja pod blokadą orderId zapisuje projekcję DeliveryOrder, siedem
Delivery i ProcessedEvent. Dopiero potem następuje XACK. Równoległe dostarczenia,
ten sam eventId i różne potwierdzenia tego samego zamówienia nie duplikują dostaw.
ON CONFLICT nie nadpisuje już zachowanego adresu, okna ani wyników geokodowania.
Powtórzone eventId nie wymaga ponownego odczytu orders-service.

Anulowanie wymaga stanu CANCELLED w migawce. Zmienia przyszłe (od bieżącego dnia UTC)
niezrealizowane dostawy na CANCELLED i zachowuje DELIVERED. Historyczne wcześniejsze
dni nie są przepisywane. Trwała projekcja CANCELLED zapobiega odtworzeniu dostaw,
gdy anulowanie przyjdzie przed potwierdzeniem albo po nim nadejdzie spóźnione
order.confirmed. Awaria zależności lub transakcji nie potwierdza zdarzenia.

Worker odczytuje własne pending i nowe wpisy, odzyskuje osierocone XAUTOCLAIM po
60 sekundach i używa trwałego retry/DLQ ConsumerFailure. EVENT_CONSUMERS_PAUSED
zatrzymuje przetwarzanie. Narzędzia events:replay i events:redrive uwzględniają grupę
i serwis dostaw. Od I-089 delivery jest także producentem zdarzeń przez lokalny outbox;
szczegóły API i panelu opisuje [courier-routes.md](courier-routes.md).

## Okna dostaw

- `GET /api/v1/delivery/preferences` - własne okno, domyślnie 06:00–10:00.
- `PATCH /api/v1/delivery/preferences` - `{ "timeWindowFrom": "07:00", "timeWindowTo": "09:30" }`.

Obie trasy wymagają JWT; userId pochodzi z tokenu. Walidacja wymaga godzin HH:MM,
początku przed końcem i odrzuca obce pola. Okna nie przechodzą przez północ.
Zmiana dotyczy nowo tworzonych dostaw; nie zmienia istniejącej migawki.
To planowane przedziały, bez obietnicy szczegółowego ETA lub obsługi okien przez
optymalizator tras, którego implementacja jest osobnym zadaniem.

## Weryfikacja

Testy PostgreSQL/Redis obejmują równoległą migrację, dokładnie siedem dostaw,
równoległe duplikaty, niezmienność migawki, brak zaufania do współrzędnych,
anulowanie i odwróconą kolejność, ustawienia użytkownika, błędne dane i awarię
snapshotu oraz rollback całego efektu po awarii ledgeru. Test rzeczywistego
Redis potwierdza, że dostawy i ProcessedEvent istnieją przed ACK.
Obraz `nutriplan-delivery-service` zbudowano i uruchomiono w izolowanej sieci testowej:
migracja 001 zastosowała się, a `/health/ready` potwierdził PostgreSQL i Redis.
