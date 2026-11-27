# Składanie zamówienia - I-055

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

Test I-026 zmienia cenę przez API menu po złożeniu zamówienia. Odczyt klienta
i prywatna migawka dla payments-service nadal zwracają pierwotne sumy i pozycje.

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

## Kody rabatowe - I-060

W podsumowaniu zamówienia klient wpisuje kod i sprawdza cenę przed
potwierdzeniem. `POST /api/v1/orders/validate-discount` przyjmuje `mealPlanId`
i `code` oraz zwraca wartość posiłków, rabat i kwotę do zapłaty w groszach.
Wycena korzysta z aktualnej, zaakceptowanej oferty właściciela i nie rezerwuje
użycia. Checkout przyjmuje kod i potwierdzoną kwotę. Zmiana wyceny zwraca 409
`DISCOUNT_CHANGED`, by klient mógł sprawdzić kod i potwierdzić nową cenę.

Administrator zarządza kodami przez `/api/v1/admin/orders/discounts`.
Kod ma typ procentowy lub kwotowy, daty ważności, minimalną wartość posiłków
i limity globalny oraz na użytkownika. `DELETE` wyłącza kod. Historia
zamówień i licznik użyć pozostają dostępne.

Każde zapisane zamówienie wykorzystuje jedno użycie, w tym zamówienie
oczekujące na płatność. Anulowanie pozostawia wykorzystane użycie w historii.
Checkout blokuje wiersz kodu, sprawdza limity i zapisuje zamówienie oraz
zdarzenie z tą samą ceną w jednej transakcji. Ponowienie z tym samym kluczem
zwraca oryginalny wynik bez kolejnego użycia. Serwer odrzuca rabat, który
pozostawia mniej niż 2 zł do zapłaty, w tym rabat 100%. Przyjęty próg odpowiada
płatności kartą z rozliczeniem w PLN. [Limity Stripe](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts).

Stripe otrzymuje cenę całego tygodniowego planu po rabacie. Migawka zamówienia
przechowuje ceny poszczególnych posiłków sprzed rabatu, kwotę rabatu i cenę końcową.
Próby integracyjne pokryły kod wygasły, 100%, oba limity użyć, równoległe zamówienia,
powtórzenie checkoutu i kwotę wysłaną do zastępczego serwera Stripe.

## Historia i statusy - I-056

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
akcję, wymaga powodu i odświeża stan po zapisie lub konflikcie.

Weryfikacja obejmuje sześć legalnych przejść MVP, 13 nielegalnych par,
potwierdzenia płatności/dostaw, wyścig HTTP, IDOR, rollback, kolejność outboxu
i testy formularza. Chromium sprawdził realne logowanie administratora,
oba ręczne kroki, historię oraz odrzucenie ręcznego DELIVERED na lokalnym
gatewayu i PostgreSQL. Przy 375 px brak przewijania poziomego i błędów JS.
Syntetyczne konto/zamówienie zostały usunięte. Checkout testuje strumienie
w osobnej testowej bazie Redis nr 2, aby jego projekcja nie odbierała
zdarzeń zestawu recommendations z inną izolowaną bazą PostgreSQL.

## Panel i statystyki zamówień - I-061

W `/admin/orders/status` administrator filtruje listę i otwiera zamówienie
bez ręcznego przepisywania UUID. Ręczne wyszukiwanie po UUID pozostaje dostępne.
Po zmianie statusu panel aktualizuje listę, historię i otwarte statystyki.

| Endpoint | Działanie |
| --- | --- |
| `GET /api/v1/admin/orders` | Strona podsumowań bez adresów i migawek. Filtry `status`, `userId`, `from`, `to`; paginacja `page`, `limit`. |
| `GET /api/v1/admin/orders/stats` | Liczba i sumaryczna wartość zamówień w groszach według dnia złożenia i aktualnego statusu. |
| `PATCH /api/v1/admin/orders/:id/status` | Po zapisie zwraca bieżący status i `allowedNextStatuses`. |

Daty `from` i `to` są włącznie według dni utworzenia zamówienia w UTC.
Statystyki domyślnie obejmują 30 dni razem z dzisiejszym dniem i przyjmują
zakres do 90 dni. W zależności od filtra suma może obejmować zamówienia
oczekujące na płatność lub anulowane. Każda operacja wymaga roli ADMIN.

Log zmian korzysta z `OrderStatusHistory`. W transakcji z nowym stanem
zapisuje poprzedni i nowy status, powód, czas i administratora. Testy
integracyjne sprawdzają role, granice dat UTC, paginację i sumy oraz jedyny
wpis po równoległej próbie zmiany stanu. [Dokumentacja API](api-documentation.md).

## Odczyt zamówień - I-059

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

## Wstrzymanie i anulowanie subskrypcji tygodniowej

`POST /api/v1/subscriptions/:id/pause` i `POST /api/v1/subscriptions/:id/cancel`
wymagają JWT właściciela z rolą `CLIENT`. Przyjmują puste żądanie albo `{}`.
Obie operacje zwracają aktualny stan subskrypcji. Anulowanie jest końcowe.
Próba wstrzymania anulowanej subskrypcji kończy się odpowiedzią 409.
Stan i historia złożonego zamówienia pozostają dostępne na jego własnym ekranie.
`GET /api/v1/subscriptions` zwraca wyłącznie subskrypcje zalogowanego klienta,
z paginacją i bez danych metody płatności. Aktywacja następuje po odebraniu
potwierdzenia pierwszej płatności i zgody z serwisu płatności.

Dla aktywnych subskrypcji worker zapisuje przypomnienie i znacznik kolejki
w jednej transakcji od progu 48 godzin przed planowanym odnowieniem.
Konsument sprawdza aktualny harmonogram i status w serwisie zamówień przed
dodaniem wiadomości do kolejki. Wiadomość wygasa w chwili odnowienia.

Worker przygotowuje plan po upływie 48 godzin od zapisania przypomnienia do
outboxa, z co najmniej 48 godzinami do pierwszej dostawy. Powtórzenie używa
tego samego identyfikatora odnowienia. Blokada rekordu subskrypcji przed
zapisem zamówienia pozwala uwzględnić m.in. wstrzymanie w trakcie liczenia
planu. Profil, menu, adres i kwota są ponownie sprawdzane przed złożeniem.
Zamówienie oczekujące na płatność, jego historia, zdarzenie i przesunięcie
harmonogramu zapisują się razem. Po utracie okna dostawy worker przechodzi
do kolejnego tygodnia. Prefiks klucza `renewal:` jest zarezerwowany dla workera.

Po zapisaniu zamówienia osobny krok ponawia uzgodnienie należności przez
serwis płatności. Odmowa lub dodatkowa autoryzacja w banku wstrzymuje
subskrypcję i pozostawia zamówienie oraz historię do obsługi. Wstrzymanie
anuluje kolejne zlecenia, a rozpoczęte uzgodnienie może zakończyć się po
zmianie stanu. Opłacone zamówienie można rozliczyć standardowym zwrotem.

### Wybór subskrypcji w kasie

Po utworzeniu zamówienia kasa odczytuje `GET /api/v1/payments/{orderId}/options`.
Klient może wybrać cotygodniowe odnowienie przy tygodniu od poniedziałku,
jeśli tryb testowy jest aktywny w Orders i Payments. Domyślnie kasa otwiera
płatność jednorazową. Zgoda i limit odnowienia są przekazywane przy tworzeniu
sesji Stripe. Kasa odczytuje zapisany wybór przy ponownym otwarciu sesji.
Pierwszy tydzień może pochodzić z własnego albo automatycznego jadłospisu.
Odnowienie korzysta z bieżącego menu i aktualnego profilu. Wstrzymanie lub
zakończenie zatrzymuje przyszłe odnowienia zgodnie z zasadami opisanymi wyżej.
