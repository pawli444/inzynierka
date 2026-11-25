# Lokalne webhooki Stripe — I-066

Stripe CLI 1.55.10 jest zainstalowane lokalnie w ~/.local/bin/stripe.
`npm run stripe:setup` pobiera sekret lokalnego listenera i zapisuje go w
ignorowanym .env. Używa istniejącego STRIPE_SECRET_KEY przez zmienną środowiskową;
nie przekazuje klucza w argumentach ani nie wypisuje sekretu do terminala.

```sh
npm run stripe:setup
npm run db:migrate:payments
docker compose up -d --build payments-service api-gateway
npm run stripe:listen
```

Listener musi działać podczas lokalnych płatności. Po restarcie komputera
uruchom go ponownie; Ctrl+C kończy uruchomiony w terminalu proces. Sekret CLI
jest osobny od sekretu endpointu skonfigurowanego w Dashboardzie. Na innym
komputerze najpierw zainstaluj oficjalne Stripe CLI. Nie dodajemy CLI do
zależności runtime aplikacji ani nie wymagamy logowania przez przeglądarkę.

Gateway przepuszcza POST /api/v1/payments/webhook bez access JWT i bez parsowania
body. Payments weryfikuje podpis na surowym Buffer przez constructEvent, odrzuca
tryb live, a brak podpisu lub zmienione bajty daje 400. Brak skonfigurowanego
sekretu daje 503. Pozostałe endpointy nadal wymagają JWT.

Obsługa sesji odczytuje bieżący stan w Stripe. Sprawdza testowy tryb, kwotę,
walutę, właściciela, metadane, expires_at i istniejące powiązanie sesji.
Może uzupełnić brakujące ID po awarii lokalnego zapisu, także po oknie 25 min;
nie tworzy przy tym nowej sesji. Obce zdarzenia bez metadanych tej aplikacji
są pomijane, ponieważ sandbox może obsługiwać inne aplikacje.

Blokada PostgreSQL serializuje zmiany danej płatności. Status Payment,
ProcessedWebhook i OutboxEvent zapisują się w jednej transakcji. Ten sam
event.id lub różne event.id tego samego sukcesu nie publikują drugiego sukcesu.
Odpowiedź 200 następuje po commit; błąd zapisu daje 5xx i pozwala na ponowienie.
Worker Outbox wysyła zdarzenie niezależnie od żądania. Payment.eventSequence
zachowuje kolejność również po retencji opublikowanego outboxu.

Potwierdzona zapłata daje SUCCEEDED i payment.succeeded. Potwierdzone wygaszenie
nieopłaconej sesji daje EXPIRED i payment.expired. Nieudana próba zapisuje
payment.failed i stały kod przyczyny, pozostawiając sesję otwartą. Późniejszy
sukces jest akceptowany; spóźniona porażka lub wygaśnięcie nie cofa SUCCEEDED.
`charge.refunded` rejestruje kwotę obserwowaną na obciążeniu. W I-068
dodano `refund.created`, `refund.updated` i `refund.failed`. Odczyt stanu
konkretnego zwrotu ze Stripe rozstrzyga o jego potwierdzeniu. Po potwierdzeniu
pełnej sumy serwis jednokrotnie zmienia SUCCEEDED na REFUNDED. Listener
`npm run stripe:listen` obejmuje oba rodzaje zdarzeń.

Testy integracyjne sprawdzają podpisy, odzyskanie brakującego ID, duplikaty,
równoległe potwierdzenia, nieudaną próbę i późniejszy sukces, niezgodne kwoty,
pełny zwrot oraz rollback całej transakcji przy awarii outboxu. Test gatewaya
porównuje wszystkie bajty przesłanego body, łącznie z polskimi znakami i spacjami.

11.11.2026: 191 testów unit oraz 22 integracyjne payments przeszły, podobnie
lint i typecheck. Sprawdzono też rzeczywisty transport Stripe CLI → gateway →
payments: wygaszenie testowej sesji bez metadanych aplikacji dotarło z ważnym
podpisem i dostało 200 (celowo bez efektu biznesowego). Żądanie bez podpisu
przez gateway dostało 400. Nie pobrano płatności. Ten test transportu nie
zastępuje scenariusza karty 4242 i potwierdzenia zamówienia.

I-066 domknięto integracją Sagi i rzeczywistymi testami Stripe: poprawna Visa
4242, odrzucona próba i sukces w tej samej sesji oraz wygaśnięcie zamówienia.
Szczegóły i zakres testów: [order-saga.md](order-saga.md). Automatyczne
uzgadnianie jest opisane w [payment-reconciliation.md](payment-reconciliation.md).

Dokumentacja Stripe: [listener CLI](https://docs.stripe.com/cli/listen),
[zmienne API CLI](https://docs.stripe.com/cli/api_keys),
[weryfikacja podpisu](https://docs.stripe.com/events/manage-webhook-endpoints#signature-errors).
