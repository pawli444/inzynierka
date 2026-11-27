# Saga zamówienia i płatności - I-058

Orders odbiera payment.succeeded, payment.failed, payment.expired oraz
delivery.completed z Redis Streams. Grupa orders-saga-v1 jest osobna od grup
innych serwisów i rozpoczyna od 0-0, również gdy zdarzenie opublikowano przed
startem konsumenta. Worker działa co 2 s, odzyskuje pending przez XAUTOCLAIM
i korzysta ze wspólnego mechanizmu backoff/DLQ z I-057.

Każde zdarzenie musi mieć wersję 1, właściwy typ strumienia i producenta.
Dla płatności Saga pobiera aktualny stan z chronionego internal payments API
i sprawdza paymentId, sessionId, właściciela, zamówienie, kwotę i walutę.
Przerwa w payments pozostawia wiadomość do ponowienia. Po pięciu błędach
wiadomość trafia do ConsumerFailure w PostgreSQL, przed XACK.

Potwierdzony sukces zmienia PENDING_PAYMENT → PAID → CONFIRMED. Historia,
outbox i ProcessedEvent zapisują się w jednej lokalnej transakcji. Blokada
zamówienia serializuje konsumentów, a strażnicy statusu chronią również przed
różnymi eventId opisującymi tę samą zapłatę. XACK następuje po commit.
Jeśli minął termin pierwszej dostawy, zapisujemy PAID z powodem wymagającym
ręcznej weryfikacji; nie publikujemy order.confirmed ani dostaw w przeszłości.

Nieudana próba płatności nie anuluje zamówienia. Wygaśnięcie może zmienić
wyłącznie nadal nieopłacone PENDING_PAYMENT i tylko przy aktualnym EXPIRED
w payments. Spóźnione expired po SUCCEEDED/REFUNDED jest pomijane; nie cofa
opłaconego zamówienia. Nie ma lokalnego timera anulującego po 30 minutach.
Utracony webhook uzgadnia I-071, a zapisany outbox dostarcza wynik do Sagi.
Nie zwalniamy zaakceptowanego planu do kolejnego zakupu. Sprzeczny sukces dla
już anulowanego/zwróconego zamówienia wymaga ręcznej analizy w DLQ.

Potwierdzenie dostawy zawiera deliveryId, orderId, datę i deliveredAt.
Sprawdzane są producent delivery-service, rzeczywista data kalendarzowa,
przynależność do tygodnia zamówienia i brak przyszłego terminu. Powtórka tego
samego deliveryId albo inny deliveryId dla tego samego dnia nie zwiększa
licznika. Ponowne użycie ID dla innego dnia/zamówienia jest odrzucane.
CompletedDelivery i ProcessedEvent są atomowe; DELIVERED następuje dopiero po
siedmiu różnych dniach. Historia końcowej zmiany wskazuje zdarzenie dostawy.
Producent dostaw i planowanie tras pozostają do zbudowania w epiku 09.

EVENT_CONSUMERS_PAUSED=true wstrzymuje odbiorcę. Narzędzie replay odtwarza
strumienie/grupy Sagi i sprawdza rzeczywistą pauzę orders-service.
Retencja ProcessedEvent wynosi 31 dni, outboxu 30 dni; starsze nieznane
zdarzenia są kierowane do ręcznej analizy. Naprawione wpisy DLQ można wznowić:

```sh
npm run events:redrive -- orders '<klucz-ConsumerFailure>'
npm run events:redrive -- orders '<klucz-ConsumerFailure>' --apply
```

Testy używają PostgreSQL, Redis, HTTP obu serwisów i SDK Stripe z kontrolowanym
API. Sprawdzają POST zamówienia → order.created → Checkout → podpisany webhook
→ outbox → Streams → CONFIRMED, odrzuconą próbę i sukces, utracony webhook
rozstrzygnięty przez I-071, duplikaty, wyścigi, rollback, DLQ oraz dostawy.

W I-068 saga odczytuje dowód `payment.refunded` z payments-service przed
zmianą zamówienia na `REFUNDED`. Sprawdza właściciela, identyfikatory, kwotę
i walutę. Potwierdzony pełny zwrot zapobiega późniejszemu wznowieniu zamówienia
przez spóźnione `payment.succeeded`. Szczegóły są w [dokumentacji zwrotów](payments-service.md#zwroty-administracyjne).

11.11.2026 wykonano też rzeczywisty test sandboxa Stripe z oficjalnymi
fixtures CLI: tok_visa (4242) → CONFIRMED; tok_chargeDeclined → nadal
PENDING_PAYMENT, następnie tok_visa w tej samej sesji → CONFIRMED; wygaszenie
nieopłaconej sesji → CANCELLED. CLI przekazywało prawdziwe podpisane webhooki
przez działający gateway, a worker Sagi wykonywał przejścia. Były to trzy
syntetyczne zamówienia z zamrożonymi pozycjami, bez generacji planu i bez UI
klienta. Lokalne dane i ich wpisy Streams posprzątano; zachowano deduplikację
webhooków. Nie używano kart ani płatności produkcyjnych.

Metoda testu: [oficjalna fixture Stripe](https://github.com/stripe/stripe-cli/blob/master/pkg/fixtures/triggers/checkout.session.completed.json),
[testowe metody płatności](https://docs.stripe.com/testing).
