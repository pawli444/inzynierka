# Status i historia płatności - I-067

`GET /api/v1/payments/:orderId` zwraca lokalny status płatności zamówienia.
Wymaga JWT właściciela; cudza płatność daje 403, także dla ADMIN. Nieznane
zamówienie bez Payment daje 404, nieprawidłowy UUID 400. UUID jest normalizowany
do małych liter. Odczyt nie odpytuje Stripe i działa podczas jego awarii.

`GET /api/v1/payments?page=1&limit=20&status=SUCCEEDED` zwraca historię wyłącznie
zalogowanego użytkownika. Parametry są opcjonalne, page ma zakres 1–10000,
limit 1–100; nieznane parametry lub status dają 400. Nie można podać userId.
Kolejność to createdAt malejąco, następnie id malejąco. Licznik i strona
korzystają ze wspólnej migawki RepeatableRead. Odpowiedź zawiera data i meta:
page, limit, total, totalPages. ADMIN również dostaje własną historię.

Pojedynczy wynik zawiera id, orderId, status, amountPln (grosze), currency,
requiresReview, sessionExpiresAt, createdAt, updatedAt oraz card. Card ma
wartość null, gdy danych jeszcze nie ma, lub `{brand: "visa", last4: "4242"}`.
To jawna lista pól; nie zwracamy parametrów tworzenia sesji, hashy,
kluczy idempotencji, URL Checkout ani wewnętrznych powodów weryfikacji.
Odpowiedzi mają Cache-Control: no-store.

`GET /api/v1/admin/payments/orders/:orderId` służy panelowi obsługi
zamówień. Wymaga roli ADMIN i odczytuje saldo do zwrotu oraz do dziesięciu
ostatnich zwrotów z ich statusami. Saldo uwzględnia potwierdzone zwroty
i rezerwacje kwot w toku. Odpowiedź pomija dane karty, identyfikatory Stripe
i klucze żądań. Panel odświeża stan zwrotu z serwera i zachowuje klucz
żądania przy ponowieniu po błędzie połączenia.

`GET /internal/payments/:orderId` wymaga X-Service-Token, a sam JWT nie daje
dostępu. Odpowiedź dodaje userId i stripeSessionId do powyższych danych,
potrzebnych do uzgodnienia płatności. Gateway nie udostępnia tras internal.

Webhook pobiera potwierdzoną sesję z rozwiniętym payment_intent.latest_charge.
Zapisuje z danych Stripe wyłącznie markę i cztery ostatnie cyfry. Nie zapisuje
obiektu karty, fingerprint, CVC, daty ważności ani danych właściciela karty.
Migracja ogranicza format obu pól; zapis danych karty jest atomowy ze zmianą
Payment i outboxem. Odczyt statusu sam nie potwierdza płatności ani zamówienia.

Testy PostgreSQL/HTTP sprawdzają JWT, IDOR, ADMIN, paginację i filtrowanie,
nieznane parametry, odczyt wewnętrzny, brak danych wrażliwych oraz działanie
podczas awarii Stripe. Test karty dostarcza nadmiarowe dane dostawcy i sprawdza,
że ani lokalna płatność, ani odpowiedzi API ich nie zawierają.
