# Stripe Checkout — I-065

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
STRIPE_MOCK=true pozostaje niedostępne do I-069. Ten etap nie wymaga SendGrid.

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

ProcessedWebhook jest używane przy atomowym przyjęciu zdarzeń. Model Refund
pozostaje do podłączenia w I-068. Lokalny outbox ma wspólny publisher
co 2 s, chronione metryki i rejestrację w narzędziu replay. Tworzenie sesji nie
jest zdarzeniem payment.succeeded i samo nie zapisuje takiego zdarzenia.

Logi checkoutu zawierają wyłącznie identyfikatory, kwotę, correlationId i stałe
kody przyczyn. Nie logujemy błędów SDK, nagłówków, klucza, URL sesji, adresu
dostawy ani danych karty.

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
