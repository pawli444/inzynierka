# Stripe Checkout - I-065

Payments działa na wewnętrznym porcie 3005; publiczne wywołania przechodzą przez
gateway na 8080. Każda płatność ma lokalny PostgreSQL, niezależny od orders.

```sh
npm run db:generate --workspace=@nutriplan/payments-service
npm run db:migrate:payments
docker compose up -d --build payments-service
```

W `.env` potrzebne są `STRIPE_SECRET_KEY=sk_test_…`, `STRIPE_SUCCESS_URL` i
`STRIPE_CANCEL_URL`. Compose przekazuje też wspólne JWT_SECRET, SERVICE_TOKEN,
adresy baz i orders-service. Klucz `sk_live_` jest odrzucany przy starcie,
również przy NODE_ENV=production. Klucz nigdy nie trafia do frontendu.
Konfiguracja lokalna może też korzystać z trybu opisanego poniżej.

## Lokalne testy płatności

Ustaw `STRIPE_MOCK=true` oraz `NODE_ENV=development` lub `test`.
Serwis uruchomi się bez klucza i sekretu webhooka Stripe. Sesje przechowuje
w pamięci pojedynczej instancji i usuwa je przy restarcie. Używaj testowej bazy
oraz nowych zamówień. Aplikacja z `NODE_ENV=production` odrzuca tę konfigurację
przed uruchomieniem.

Wywołaj zwykły checkout i przekaż zwrócone `sessionId` w żądaniu z tokenem
właściciela zamówienia. URL w domenie `checkout.mock.invalid` jest
identyfikatorem sesji dla testów API.

```http
POST /api/v1/payments/mock/complete/<sessionId>
Authorization: Bearer <access-token>
Content-Type: application/json

{"outcome":"success"}
```

Wybierz `success` dla opłacenia, `declined` dla odrzuconej próby,
`timeout` dla HTTP 503 bez zmiany płatności lub `expired` dla wygaśnięcia.
Po sukcesie worker publikuje zdarzenie, a saga potwierdza zamówienie.
`npm run test:load -- --scenario smoke --build` sprawdza całą ścieżkę
przez gateway na odizolowanym stosie bez klucza Stripe.

## Utworzenie sesji

```http
POST /api/v1/payments/checkout
Authorization: Bearer <access-token>
Content-Type: application/json

{"orderId":"<UUID zamówienia>"}
```

API przyjmuje wyłącznie orderId. Kwota, waluta, userId, pozycje i adresy
powrotu podane przez klienta dają 400. Serwis pobiera migawkę przez chroniony
`GET /internal/orders/:id`, sprawdza właściciela (także dla ADMIN), stan
PENDING_PAYMENT, siedem pełnych dni, sumę 35 pozycji oraz ewentualną opłatę za
dostawę. Kwoty są całkowitymi groszami, waluta PLN. MVP nie obsługuje rabatów;
nieobsługiwana lub niespójna migawka jest odrzucana. Przed każdym wywołaniem
tworzącym/odzyskującym sesję musi pozostać co najmniej 48 h do pierwszej
dostawy. Odczyt już otwartej sesji nie rozpoczyna nowego checkoutu.

Odpowiedź zawiera `data` z paymentId, orderId, sessionId, url, amountPln,
currency i sessionExpiresAt. Frontend przekieruje przeglądarkę na `url` w I-103.
Pierwsze utworzenie daje 201, odtworzenie istniejącego zamiaru/sesji 200 z
`Idempotency-Replayed: true`. Odpowiedź ma Cache-Control: no-store.
Wywołania są ograniczone przez Redis do 10 na godzinę na użytkownika, także
pomiędzy instancjami. Awaria limitera zwraca 503; nie omija ograniczenia.

## Limity i audyt

Nowe zamówienie może kosztować najwyżej **5000 zł**. Orders sprawdza sumę
zweryfikowanych pozycji przed zapisem. Payments stosuje ten sam limit przed
zapisem nowego zamiaru płatności. Wyższa kwota zwraca HTTP 400. Odtworzenie
wcześniej zapisanego zamiaru korzysta z jego zamrożonej kwoty.

Log audytowy zapisuje szablon trasy, status HTTP, identyfikator korelacji
i identyfikator użytkownika, jeśli jest uwierzytelniony. Rejestr zaakceptowanych
obserwacji dostawcy zapisuje też lokalne identyfikatory płatności i zamówienia.
Rozbieżność kwot generuje log `error` i blokuje zdarzenie potwierdzające
płatność. Wykrycie szóstego odrzucenia płatności tego użytkownika w ruchomym
oknie 24 godzin oraz odnotowanie łącznego zwrotu większego niż 1000 zł dla
płatności generują alert `error`. Zliczane są zapisane zdarzenia, a ponowne
dostarczenie tego samego zdarzenia nie podbija licznika.

## Trwały zamiar i ponawianie

Przed pierwszym żądaniem do Stripe zapisujemy Payment w stanie CREATED:
stały klucz orderId, pełne parametry tworzenia, hash niezależny od kolejności
kluczy JSONB, wersję API, creationStartedAt, creationRetryUntil = +25 min oraz
sessionExpiresAt = +60 min (z dokładnością Stripe do sekundy). UNIQUE(orderId)
rozstrzyga równoległe kliknięcia: każde żądanie odczytuje zwycięski zamiar.
Zmiana konfiguracji URL po restarcie nie zmienia parametrów ponowienia.

Stripe otrzymuje jednorazową płatność kartą, 35 pozycji z zamrożonymi cenami,
client_reference_id=orderId i metadane userId/orderId/paymentId. Sukces/cancel
pochodzą z konfiguracji, z dołączonym orderId; success ma także placeholder
CHECKOUT_SESSION_ID. Nie wysyłamy migawki adresu ani danych karty.
SDK jest przypięte do 23.1.0, API do 2026-10-28.endive. Ta wersja używa
allowed_payment_method_types=['card']. Wersja API jest utrwalana z zamiarem.

Jeśli Stripe utworzy sesję, a zapis stripeSessionId zawiedzie, żądanie kończy
się błędem. Ponowienie w dozwolonym oknie wysyła oryginalne parametry i ten sam
klucz; Stripe zwraca tę samą sesję. Po zapisaniu ID wykonujemy już GET sesji,
bez kolejnego create. Sprawdzamy jej testowy tryb, powiązania, kwotę, walutę
i expires_at. Niezgodność blokuje zwrot adresu i oznacza requiresReview.

Od creationRetryUntil brak ID daje 409 PAYMENT_REQUIRES_REVIEW i trwały kod
przyczyny. Nie generujemy nowego klucza ani nowego expires_at. Nie zakładamy,
że idempotencja Stripe jest bezterminowa. Błędy dostawcy zwracają 503,
pozostawiają zamówienie do ponowienia i nie publikują fikcyjnego wygaśnięcia.
Timeouty orders i Stripe wynoszą po 4 s; automatyczne ponowienia SDK są
wyłączone, żeby zmieścić się w limicie gatewaya.

## Powrót i potwierdzenie płatności

Powrót przez cancel_url jedynie opuszcza hostowaną stronę. Ponowne POST
odzyskuje tę samą otwartą sesję. Data wygaśnięcia w lokalnym zegarze, strona
success/cancel ani dane od przeglądarki nie zmieniają statusu zamówienia.
Zamknięta sesja daje 409 PAYMENT_SESSION_NOT_OPEN, bez tworzenia następnej.

**I-065 tworzy sesję; status zamówienia aktualizuje saga I-058.** Podpisany
webhook i transakcja Payment + ProcessedWebhook + OutboxEvent są opisane w
[stripe-webhooks.md](stripe-webhooks.md), w ramach ukończonego I-066;
uzgadnianie zaległości działa w [I-071](payment-reconciliation.md), a aktualizacja
zamówienia działa w [I-058](order-saga.md). Status i historia płatności są dostępne przez
[API I-067](payment-status-api.md).
STRIPE_WEBHOOK_SECRET jest potrzebny dopiero przy podłączeniu webhooka;
lokalnie uzyskuje się go z `stripe listen`, osobno od klucza API.
Potwierdzony sukces ustawia CONFIRMED przez Sagę, o ile termin realizacji nie minął.

ProcessedWebhook jest używane przy atomowym przyjęciu zdarzeń. Lokalny outbox ma wspólny publisher
co 2 s, chronione metryki i rejestrację w narzędziu replay. Tworzenie sesji nie
jest zdarzeniem payment.succeeded i samo nie zapisuje takiego zdarzenia.

Logi checkoutu zawierają wyłącznie identyfikatory, kwotę, correlationId i stałe
kody przyczyn. Nie logujemy błędów SDK, nagłówków, klucza, URL sesji, adresu
dostawy ani danych karty.

## Zwroty administracyjne

`POST /api/v1/admin/payments/:id/refund` wymaga JWT roli ADMIN i nagłówka
`Idempotency-Key` z UUID. Pole `amountPln` podaje kwotę w groszach, np.
`{"amountPln":15000}` oznacza 150 zł. `{"full":true}` zleca zwrot całego
dostępnego salda. Puste żądanie jest odrzucane.
Ponowienie po timeout wymaga tego samego klucza i tej samej treści. Zmiana
klucza tworzy odrębną operację. 202 oznacza oczekiwanie na potwierdzenie, 400
niepoprawną kwotę, a 409 konflikt klucza, nieopłaconą płatność albo konieczność
uzgodnienia stanu. Końcowy status jest w `data.status`.

Rezerwację zapisujemy przed żądaniem do Stripe. Po nieznanym wyniku worker
ponawia je z zapisanym kluczem maksymalnie w ciągu 23 godzin. Potem zachowuje
rezerwację do uzgodnienia. Znany zwrot oczekujący odczytuje po jego ID.
Webhook `refund.*` oraz uzgadnianie zapisują wyniki potwierdzone przez Stripe.
Jeśli `charge.refunded` wskazuje większą kwotę niż zapisane zwroty, API wstrzymuje
nowe rezerwacje do uzgodnienia.

Po potwierdzeniu pełnej sumy publikujemy `payment.refunded`. Saga ustawia
zamówienie na `REFUNDED`, kolejka wysyła jeden e-mail, a delivery zatrzymuje
niewykonane dostawy od bieżącego dnia. Zwrot częściowy nie zamyka zamówienia.
Zakres anulowania opisuje [I-068](payment-cancellation-protocol.md).

## Weryfikacja

Testy używają prawdziwych PostgreSQL, Redis, HTTP orders-service oraz SDK Stripe
połączonego z lokalnym kontrolowanym serwerem HTTP. Nie wywołują zewnętrznego
Stripe. Obejmują cenę serwera, 35 pozycji, JWT/IDOR, status i 48 h, wyścig,
restart po awarii zapisu ID, niezmienne parametry, granicę 25 min, kwarantannę
rozbieżności, awarie zależności, cancel bez skutków oraz limit per użytkownik.

11.11.2026 sprawdzono również rzeczywisty testowy Stripe przez działający
gateway: 201 przy tworzeniu, 200 i to samo ID przy ponowieniu, 35 pozycji,
35000 groszy PLN, wyłącznie karta. Sesję następnie wygaszono w Stripe;
kolejne POST dało 409, a zamówienie pozostało PENDING_PAYMENT. Nie pobrano
płatności; syntetyczne dane lokalne usunięto. Pełne `make test`: 190 testów
unit, 15 frontend i 124 integracyjne; lint i typecheck również przeszły.

Źródła kontraktu: [tworzenie sesji](https://docs.stripe.com/api/checkout/sessions/create),
[idempotencja Stripe](https://docs.stripe.com/api/idempotent_requests) i
[oficjalny SDK Node](https://github.com/stripe/stripe-node).

## Zgoda na metodę płatności do odnowień

W testowym Checkout wersja zgody i tygodniowy limit w groszach zapisują się
wraz z żądaniem przed wywołaniem operatora. Identyfikatory `PaymentMethod` i `Customer`
pozostają w bazie płatności. Potwierdzenie metody wymaga opłaconej sesji i
danych pobranych z operatora, zgodnych z zamówieniem, użytkownikiem, kwotą i
przeznaczeniem `off_session`. Powtórzenie Checkout wymaga identycznej zgody.
Włącznik `STRIPE_SUBSCRIPTION_CONSENT_TEST` jest domyślnie wyłączony. Dotyczy
lokalnego serwisu zamówień i płatności w środowisku deweloperskim lub testowym
z testowym Stripe. Klient API może do `POST /api/v1/payments/checkout` dołączyć
`recurringConsent` z `accepted: true`, `termsVersion: "weekly-v1"` i uzgodnioną
kwotą `maxTotalPln` w groszach. Zgoda dotyczy tygodniowych odnowień do podanego
limitu i kończy się po wstrzymaniu lub anulowaniu. Interfejs React wybiera
domyślnie płatność jednorazową i pokazuje odnowienia przy dostępnym tygodniu
od poniedziałku. Przy wznowieniu odczytuje zgodę przez
`GET /api/v1/payments/{orderId}/options`.

Po utworzeniu zamówienia odnowienia serwis płatności najpierw zapisuje
identyfikator `PaymentIntent`, następnie ponownie sprawdza uprawnienie i
potwierdza obciążenie zapisanej metody. Każda operacja ma własny klucz
idempotencji. Wynik banku uzgadniany jest tym samym `PaymentIntent`, także przy
utracie odpowiedzi lub po podpisanym webhooku. Status `requires_action`
wstrzymuje subskrypcję i uruchamia powiadomienie o nieudanej płatności.
Regresje integracyjne korzystają z lokalnego emulatora odpowiedzi Stripe.
Sprawdzono aktywację po zweryfikowaniu zgody, pojedyncze rozliczenie pomimo
utraconej odpowiedzi, zwrot oraz wstrzymanie po żądaniu dodatkowej autoryzacji.
[Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create) · [Stripe PaymentIntent](https://docs.stripe.com/api/payment_intents/create)
