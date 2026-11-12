# Składanie zamówienia — I-055

Serwis działa w Docker Compose na wewnętrznym porcie 3003. Publiczne API jest
dostępne przez gateway na 8080. Migracje: `npm run db:migrate:orders`.

```http
POST /api/v1/orders
Authorization: Bearer <access-token>
Idempotency-Key: <nowy UUID dla nowego checkoutu>
Content-Type: application/json

{"mealPlanId":"<UUID zaakceptowanego planu>","addressId":"<UUID własnego adresu>"}
```

Nowe zamówienie zwraca 201. Ponowienie tego samego klucza i treści zwraca 200,
oryginalne zamówienie i `Idempotency-Replayed: true`. Ten sam klucz z innym
planem lub innym wskazanym adresem daje 409. Przed nowymi wywołaniami zależności odczytywany jest klucz
z lokalnej bazy. Hash obejmuje wyłącznie znormalizowane żądanie klienta.
Powtórka działa także po ORDERED, zmianie oferty i podczas awarii zależności.

Od I-103 opcjonalne `addressId` wybiera konkretny własny adres. Pominięcie zachowuje
zgodność ze starszym API i używa domyślnego adresu. Users obsługuje chronione
`GET /internal/users/:id/address?addressId=<uuid>`, zawsze z ograniczeniem do właściciela.
Orders dodatkowo sprawdza zgodność ID odpowiedzi. Nie trzeba zmieniać domyślnego adresu,
żeby zamówić dostawę na inny zapisany adres.

Nowy checkout wywołuje `validate-order` w recommendations oraz pobiera wybrany
adres z users. Recommendations ponownie pobiera aktualne menu/profil, sprawdza
ceny, dostępność i ograniczenia. Orders sprawdza właściciela, pełne 7 dni × 5
różnych slotów, zgodność sum pozycji i potwierdzonej kwoty oraz termin ≥48 h od
rozpoczęcia żądania. Daty są datami UTC, bez zmiany zakresu podczas checkoutu.
Kwoty są w groszach; klient nie może przesłać ceny, pozycji ani daty.

Zapis zamówienia, 35 pozycji, początkowej historii i outboxu odbywa się w jednej
transakcji PostgreSQL. Migawki zawierają zweryfikowaną ofertę i adres; kolejne
zmiany źródeł nie zmieniają zamówienia. UNIQUE(mealPlanId) chroni przed drugim
zakupem również przed przetworzeniem `order.created`. Numer zamówienia korzysta
z sekwencji PostgreSQL; luki w numeracji po rollbacku są normalne.

Worker co 2 s publikuje zachowaną kopertę zdarzenia przez XADD. Awaria Redis
pozostawia zapisane zamówienie i zdarzenie PENDING z wykładniczym opóźnieniem.
Po odzyskaniu Redis trafia do strumienia to samo eventId. Recommendations
aktualizuje ORDERED niezależnie, jako idempotentną projekcję zdarzenia.

Ponowna kontrola 48 h przed sesją Stripe jest podłączona w I-065, w osobnym
payments-service. Testy HTTP sprawdzają granicę 48 h oraz ponowienie po
nieudanym utworzeniu sesji. Domyka to ostatni punkt I-055.
W I-057 dodano wspólny publisher, DEAD, retencję, DLQ odbiorców i replay;
integracja zdarzeń płatności i grup Sagi jest gotowa. Zob. [order-saga.md](order-saga.md).
Zob. [payments-service.md](payments-service.md) i [outbox.md](outbox.md).
Lista, szczegóły, statusy i historia są opisane poniżej.

Testy integracyjne korzystają z prawdziwego PostgreSQL i Redis oraz prawdziwego
HTTP routera walidacji recommendations. Zewnętrzne odpowiedzi menu/profilu/adresu
są kontrolowanymi danymi testowymi. Sprawdzają wyścigi kluczy, idempotencję po
ORDERED i awarii, integralność migawki, brak zaufania do cen klienta, rollback
całej transakcji i wznowienie publikacji po awarii Redis.

## Historia i statusy — I-056

`GET /api/v1/orders/:id/history` wymaga JWT właściciela lub ADMIN. Zwraca
`data` z historią uporządkowaną po sequence oraz `meta` z numerem, bieżącym
statusem i allowedNextStatuses (dla klienta puste). Nieznany UUID daje 404,
cudze zamówienie 403. Wpisy zawierają from/to/reason/createdAt, a także
actorId administratora lub sourceEventId potwierdzenia systemowego.

`PATCH /api/v1/admin/orders/:id/status` wymaga ADMIN i ścisłego żądania:

```json
{
  "status": "IN_PREPARATION",
  "expectedStatus": "CONFIRMED",
  "reason": "Przekazano do kuchni"
}
```

Dozwolone ręczne kroki to CONFIRMED → IN_PREPARATION → OUT_FOR_DELIVERY.
expectedStatus zapobiega zastosowaniu formularza opartego na starych danych.
Powód jest wymagany, obcinamy białe znaki, limit wynosi 500 znaków. Nielegalna
zmiana zwraca 409 INVALID_STATE_TRANSITION. Conditional UPDATE rozstrzyga
równoległe próby; tylko zwycięska zapisuje historię i zdarzenie.

Maszyna stanów udostępnia także prywatny interfejs do sagi: PAID i CONFIRMED
wymagają koperty payment.succeeded wersji 1 od payments-service, zgodnego
orderId, kwoty i waluty. CANCELLED wymaga payment.expired i nadal nieopłaconego
zamówienia. Pojedyncze payment.failed lub lokalny zegar nie anulują zamówienia.
Późna zapłata może ustawić PAID, ale potwierdzenie terminu w przeszłości jest
blokowane. DELIVERED wymaga OUT_FOR_DELIVERY i zapisanych potwierdzeń dla
wszystkich siedmiu różnych dni zamówienia. Baza wymusza unikalność deliveryId
i pary orderId/deliveryDate. Te argumenty nie są przyjmowane przez publiczne API.

Zmiana statusu, historia i outbox są jedną transakcją. CONFIRMED emituje
order.confirmed z siedmioma deliveryDates, CANCELLED emituje order.cancelled,
pozostałe zmiany order.status.changed. Publisher czeka z kolejnym sequence,
gdy wcześniejsze zdarzenie agregatu nadal oczekuje lub wymaga interwencji.
Konsument i atomowy zapis ProcessedEvent są podłączone w I-058; pełny przepływ
opisuje [order-saga.md](order-saga.md).

Formularz: **http://localhost:5173/admin/orders/status** po `npm run dev:frontend`.
Wymaga konta ADMIN; zwykła rejestracja pozostaje CLIENT. Nowe logowanie wydaje
JWT z bieżącą rolą konta. Formularz pobiera historię po UUID, pokazuje dozwoloną
akcję, wymaga powodu i odświeża stan po zapisie/konflikcie. Nie jest panelem
listy/statystyk I-061.

Weryfikacja obejmuje sześć legalnych przejść MVP, 13 nielegalnych par,
potwierdzenia płatności/dostaw, wyścig HTTP, IDOR, rollback, kolejność outboxu
i testy formularza. Chromium sprawdził realne logowanie administratora,
oba ręczne kroki, historię oraz odrzucenie ręcznego DELIVERED na lokalnym
gatewayu i PostgreSQL. Przy 375 px brak przewijania poziomego i błędów JS.
Syntetyczne konto/zamówienie zostały usunięte. Checkout testuje strumienie
w osobnej testowej bazie Redis nr 2, aby jego projekcja nie odbierała
zdarzeń zestawu recommendations z inną izolowaną bazą PostgreSQL.

## Odczyt zamówień — I-059

`GET /api/v1/orders?page=1&limit=20&status=PENDING_PAYMENT` wymaga JWT.
status jest opcjonalny; page 1–10000, limit 1–100. Nieznane parametry i błędne
wartości dają 400. Lista jest ograniczona do userId z JWT, również dla ADMIN;
nie można podać innego właściciela w query. Zwraca podsumowania cen/statusów/dat
oraz meta.page/limit/total/totalPages. Pusty wynik to 200, data=[] i total=0.
Count i strona są czytane w jednej transakcji RepeatableRead, z deterministycznym
sortowaniem createdAt/id malejąco. Lista nie zawiera adresów ani pozycji.

`GET /api/v1/orders/:id` zwraca zamrożony adres i siedem days: date, totalPln,
items. Posiłki są uporządkowane od śniadania do kolacji. Sumy dni obejmują same
pozycje, czyli składają się na subtotalPln; opłata dostawy i rabat są polami
całego zamówienia. Ceny i nazwy pochodzą z zapisanych pozycji, bez odpytywania
menu/recommendations. Publiczne szczegóły nie zawierają requestHash,
idempotencyKey ani wewnętrznego offerSnapshot. Kwoty nadal są w groszach.

requireOwnership chroni odczyty; cudzy identyfikator klienta daje 403,
nieznany 404, nieprawidłowy UUID 400. ADMIN zachowuje istniejący wyjątek
pozwalający na operacyjny odczyt konkretnego zamówienia i jego historii.
Publiczna lista nadal obejmuje tylko własne zamówienia.

`GET /internal/orders/:id` wymaga X-Service-Token. Zwraca autorytatywny rekord
z płaską listą 35 pozycji i lokalnymi migawkami dla payments/delivery. Sam JWT
użytkownika nie wystarcza. Gateway blokuje udostępnienie /internal.

Parametry checkout=success/cancelled lub status=PAID w odczycie nie zmieniają
stanu. Nie istnieje publiczne POST /orders/:id/cancel; stan płatności zmieni
dopiero obsługa zdarzenia w I-058. Ekran klienta jest osobnym zadaniem I-104.

Weryfikacja obejmuje HTTP z PostgreSQL, trzy zamówienia jednego właściciela
i obce zamówienie, paginację/filtr, IDOR, migawkę 35 pozycji, porządek slotów,
ochronę internal oraz brak skutków redirectu/cancel. Sprawdzono także odczyt
listy przez działający gateway i blokadę publicznej ścieżki internal.
