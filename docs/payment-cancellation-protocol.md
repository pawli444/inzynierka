# I-068 — protokół anulowania i zwrotów

Zwroty administracyjne działają przez API. Automatyczna kompensacja
oraz procedura anulowania aktywnego Checkout pozostają w planie.
Zamówienie i płatność mają osobne bazy. Decyzję
o zamknięciu płatności podejmuje payments-service na podstawie potwierdzonego
stanu Stripe. Orders-service stosuje ją po odczytaniu i zweryfikowaniu dowodu.

## Anulowanie podczas Checkout

1. Payments-service zapisuje żądanie anulowania identyfikowane przez
   `orderId` i blokuje otwieranie nowych sesji dla tego zamówienia. Zapis musi
   używać tej samej blokady per zamówienie co zapisywanie zamiaru utworzenia
   sesji w Checkout. Blokada obejmuje tylko transakcję w PostgreSQL.
2. Gdy zamiar utworzenia sesji już istnieje, ale sesja nie ma znanego ID,
   procedura uzgadnia go z dostawcą według zapisanego klucza, parametrów i
   limitu czasu ponawiania. Timeout albo brak ID po upływie limitu prowadzi
   do ręcznej weryfikacji. Sam brak ID lub upływ lokalnej daty nie dowodzi,
   że sesja jest nieopłacona.
3. Otwartą sesję zamyka `Checkout Sessions.expire`. Po błędzie lub utracie
   odpowiedzi payments-service odczytuje aktualny stan tej samej sesji.
   Porównuje identyfikatory, tryb testowy, kwotę i walutę z zapisanym
   zamiarem. Stan `expired/unpaid` daje dowód do istniejącego
   `payment.expired`. Jeśli sesji nie było nawet w postaci zamiaru,
   potwierdzenie pochodzi z trwałego wpisu, który blokuje późniejszy Checkout.
4. Stan `complete/paid` rozstrzyga wyścig na korzyść płatności. Zlecenie
   anulowania może dalej wykonać kompensację wyłącznie w stanie zamówienia
   dopuszczającym anulowanie. Zdarzenie o zapłacie nie może przywrócić
   realizacji po zaakceptowanym anulowaniu. Wymaga to zapisania decyzji
   razem ze stanem i outboxem zamówienia. Stan niejednoznaczny albo
   niedostępność Stripe zachowują dotychczasowy stan płatności i zamówienia.

Stripe opisuje stan sesji i warunki jej zamknięcia w dokumentacji
[Checkout Session expiration](https://docs.stripe.com/api/checkout/sessions/expire).

## Zwroty i powtórzenia

- Ręczny zwrot i kompensacja rezerwują kwotę pod blokadą płatności.
  Dostępna kwota to zapłacona kwota w groszach pomniejszona o zwroty
  potwierdzone oraz rezerwacje nierozstrzygnięte. Wartość powyżej dostępnej
  kwoty daje 400 przed wywołaniem dostawcy.
- Każda operacja zapisuje własne ID, kwotę i trwały klucz idempotencji
  przed wywołaniem Stripe. Powtórzenie używa tych samych parametrów i klucza.
  Timeout nie zwalnia rezerwacji. Po wygaśnięciu bezpiecznego okna retry
  wymagane jest uzgodnienie ze Stripe zamiast ponownego tworzenia zwrotu.
- Webhooki i uzgadnianie sprawdzają identyfikator PaymentIntent, kwotę,
  walutę, środowisko Stripe i identyfikator zwrotu. Import zwrotu wykonanego
  bezpośrednio w Stripe też wpływa na saldo. Potwierdzenie zwrotu, aktualizacja
  salda i publikacja z outboxa muszą być idempotentne.
- Zwrot częściowy zapisuje kwotę i potwierdzenie. `REFUNDED` i zdarzenie o
  zwrocie całej płatności pojawiają się, gdy suma **potwierdzonych** zwrotów
  dorówna kwocie płatności. Do czasu rozstrzygnięcia pending nie wysyłamy
  e-maila o wykonanym zwrocie.

Dokumentacja Stripe opisuje [tworzenie zwrotu](https://docs.stripe.com/api/refunds/create),
[stany zwrotu](https://docs.stripe.com/refunds) i reguły
[idempotencji żądań](https://docs.stripe.com/api/idempotent_requests).

Testy odbioru obejmują jednoczesne anulowanie i zapłatę, utworzenie sesji mimo
utraty odpowiedzi, awarię dostawcy po rezerwacji zwrotu, dwa zwroty częściowe,
zwrot przekraczający saldo i wielokrotną dostawę webhooka lub zdarzenia Redis.
