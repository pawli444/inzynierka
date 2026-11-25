# EPIC-07 — payments-service

**Faza:** 3 (tydzień 24–32) · **Kamień milowy:** M3 · **Estymata:** ~46 h · **Port:** 3005

**Cel epiku:** integracja ze Stripe w trybie testowym — bezpieczna, idempotentna obsługa płatności
i webhooków. **W projekcie używane są wyłącznie klucze testowe (`sk_test_`).**

---

### I-065 — Stripe Checkout Session

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-055

**Cel:** użytkownik płaci za zamówienie przez hostowaną stronę Stripe.

**Zadania:**
- [x] Modele `Payment`, `Refund`, `ProcessedWebhook`, lokalny `OutboxEvent` + migracja
- [x] `POST /api/v1/payments/checkout` — pobranie zamówienia z orders-service (`/internal`), utworzenie sesji Stripe
- [x] **Kwota pobierana z orders-service, nigdy z żądania klienta**
- [x] `client_reference_id` = `orderId`, metadane z `userId`
- [x] `success_url` / `cancel_url` z konfiguracji
- [x] Zapis `Payment` w statusie `CREATED` z `stripeSessionId`
- [x] Idempotency key Stripe = `orderId` (ochrona przed podwójną sesją przy podwójnym kliknięciu)
- [x] Przed zewnętrznym wywołaniem trwały Payment z kluczem, hash/payloadem i stałym expires_at; konkurencyjne żądania odczytują ten sam zamiar, nie przeliczają parametrów
- [x] Awaria po sukcesie Stripe przed zapisem stripeSessionId → ponowne create z identycznym kluczem/payloadem odzyskuje odpowiedź; automatyczne ponowienia tylko do creationRetryUntil (25 min)
- [x] Po tym oknie brak ID trafia do requiresReview i uzgodnienia z webhookiem/operatorem; bez nowego klucza i nowego expires_at, które mogłyby utworzyć drugą sesję
- [x] Waluta PLN, kwoty w groszach
- [x] MVP: płatności kartą, jedna sesja na zamówienie; expires_at ustawione na 60 min i zapisane jako sessionExpiresAt
- [x] Przed utworzeniem sesji ponowna kontrola właściciela, statusu i terminu pierwszej dostawy ≥48 h; błąd utworzenia pozostawia zamówienie do ponowienia, bez fikcyjnego anulowania
- [x] Rate limit checkoutu i podstawowe logi/zgodność kwoty obowiązują w P0; rozszerzone alerty pozostają I-070
- [x] Powrót przez cancel_url jedynie opuszcza Checkout. Nie zamyka sesji i nie anuluje zamówienia; ponowne wejście odzyskuje tę samą otwartą sesję

**Kryteria akceptacji:**
- [x] Sesja tworzy się z poprawną kwotą i pozycjami
- [x] Podwójne wywołanie dla tego samego zamówienia → ta sama sesja, nie dwie
- [x] Restart między utworzeniem sesji w Stripe i lokalnym zapisem ID odzyskuje tę samą sesję; retry zachowuje identyczne parametry
- [x] Pole kwoty spoza kontraktu → 400; kwota sesji pochodzi wyłącznie z zamówienia
- [x] Zamówienie w statusie innym niż `PENDING_PAYMENT` → 409

> I-065 ukończone: lokalny payments-service, migracja i API działają przez
> gateway. Testy PostgreSQL/Redis + HTTP orders + SDK Stripe sprawdzają wyścig,
> awarię zapisu ID, stały payload/wersję API, okno 25 min, 48 h, IDOR i limity.
> Rzeczywisty Stripe testowy potwierdził 35 pozycji, 35000 groszy PLN,
> płatność kartą i odzyskanie tej samej sesji; sesję wygaszono i posprzątano
> dane testowe bez obciążenia karty. Webhook, potwierdzenie zamówienia i ekrany
> klienta nadal należą do I-066/I-058/I-103. Szczegóły: docs/payments-service.md.

---

### I-066 — Webhook Stripe z weryfikacją podpisu

**Etykiety:** `backend` `security` `P0` · **Estymata:** 14 h · **Zależności:** I-065, I-005

> Najbardziej wrażliwy endpoint w systemie. Brak weryfikacji podpisu = możliwość
> potwierdzenia dowolnego zamówienia przez atakującego bez płacenia.

**Cel:** bezpieczne, idempotentne przyjmowanie zdarzeń od Stripe.

**Zadania:**
- [x] `POST /api/v1/payments/webhook` z `express.raw({ type: 'application/json' })` — **surowe body wymagane do weryfikacji podpisu**
- [x] `stripe.webhooks.constructEvent(rawBody, signature, webhookSecret)` — odrzucenie przy błędzie
- [x] Gateway przepuszcza trasę bez access JWT i bez zmiany bajtów body; weryfikacja podpisu w payments-service
- [x] **Idempotencja:** `event.id` w `ProcessedWebhook`, zmiana Payment i outbox w jednej transakcji; powtórka → 200 bez efektu
- [x] `checkout.session.completed` z payment_status=paid i zgodną kwotą/walutą → SUCCEEDED + payment.succeeded
- [x] `checkout.session.expired` → EXPIRED + payment.expired, o ile płatność nie jest już potwierdzona
- [x] `payment_intent.payment_failed` → zapis nieudanej próby i payment.failed, bez zamykania sesji, bez anulowania zamówienia i bez cofania SUCCEEDED
- [x] Wspólna idempotentna funkcja uzgodnienia stanu dla webhooka i I-071: blokada/warunkowa aktualizacja Payment, pojedynczy efekt i outbox nawet dla różnych event.id tego samego sukcesu
- [x] Obsługa zdarzeń refundacji. Od I-068 `charge.refunded` dostarcza kwotę obserwowaną, a `refund.*` potwierdza status zwrotu
- [x] Zwrot 200 dopiero po poprawnej weryfikacji i trwałym zapisie transakcji; wysyłka do Streams oraz dalsze efekty poza requestem
- [x] Brak możliwości zapisu → 5xx, żeby Stripe mógł ponowić; restart po odpowiedzi nie gubi zdarzenia
- [x] Konfiguracja `stripe listen --forward-to` dla developmentu

**Kryteria akceptacji:**
- [x] Żądanie bez nagłówka `stripe-signature` → 400, **brak zmiany stanu zamówienia**
- [x] Żądanie ze sfałszowanym podpisem → 400
- [x] Ten sam `event.id` dwa razy → jedna zmiana stanu (test idempotencji)
- [x] Pełna ścieżka z kartą testową `4242 4242 4242 4242` kończy się statusem `CONFIRMED`
- [x] Karta odrzucana, następnie poprawna karta w tej samej sesji → zamówienie CONFIRMED bez wcześniejszego anulowania
- [x] Wygaśnięcie potwierdzone przez Stripe anuluje nieopłacone zamówienie; opóźnione/nieuporządkowane zdarzenia nie cofają SUCCEEDED

> I-066 ukończone po integracji Sagi I-058. Rzeczywiste fixtures Stripe CLI:
> tok_visa (4242) → CONFIRMED; tok_chargeDeclined, następnie tok_visa w tej
> samej sesji → CONFIRMED bez CANCELLED; expired → CANCELLED. Podpisane
> webhooki przeszły przez gateway, Outbox i Redis Streams. Zob. docs/order-saga.md.
---

### I-067 — API statusu płatności

**Etykiety:** `backend` `P0` · **Estymata:** 4 h · **Zależności:** I-066

**Cel:** klient i inne serwisy sprawdzają stan płatności.

**Zadania:**
- [x] `GET /api/v1/payments/:orderId` — status płatności zamówienia
- [x] `GET /api/v1/payments` — historia płatności użytkownika
- [x] `requireOwnership`
- [x] `GET /internal/payments/:orderId` — dla orders-service
- [x] **Brak zwracania pełnych danych karty** — wyłącznie 4 ostatnie cyfry i marka z metadanych Stripe

**Kryteria akceptacji:**
- [x] Odpowiedź nie zawiera żadnych wrażliwych danych karty
- [x] Cudza płatność → 403
- [x] Nieistniejąca płatność → 404

> I-067 ukończone: odczyt statusu i historii z paginacją/filtrem, ścisła
> własność także dla ADMIN oraz token serwisowy dla internal. Jawne DTO,
> lokalna marka/last4 i testy braku danych wrażliwych. Odczyt działa bez Stripe.
> Zob. docs/payment-status-api.md.

---

### I-068 — Anulowanie i zwroty (rozszerzenie)

**Etykiety:** `backend` `P2` · **Estymata:** 8 h · **Zależności:** I-066

**Cel:** obsługa anulowania opłaconego zamówienia.

[Protokół anulowania i zwrotów](../../docs/payment-cancellation-protocol.md)
opisuje decyzje przed wdrożeniem, w tym przypadek utraty odpowiedzi Stripe.

**Zadania:**
- [ ] Przed dodaniem ręcznego cancel: protokół zamknięcia otwartej sesji Stripe i rozstrzygnięcia wyścigu z zapłatą; zapłacona sesja wymaga jawnej kompensacji
- [x] `POST /api/v1/admin/payments/:id/refund` — pełny lub częściowy
- [ ] Konsument `order.cancelled` dla zamówień opłaconych → automatyczny zwrot (kompensacja sagi)
- [x] Zapis `Refund` z `stripeRefundId`
- [x] Walidacja: suma zwrotów ≤ kwota płatności
- [x] Publikacja `payment.refunded` po potwierdzeniu pełnej sumy
- [x] E-mail potwierdzający pełny zwrot

**Kryteria akceptacji:**
- [x] Zwrot większy niż kwota płatności → 400
- [x] Dwa częściowe zwroty sumujące się do pełnej kwoty działają poprawnie
- [x] Zamówienie po pełnym zwrocie ma status `REFUNDED`

> Stan częściowy. Zewnętrzne żądania Stripe w testach kierowano do lokalnej
> symulacji. Rezerwacja zabezpiecza równoległe żądania, a ponowienie po niepewnym
> wyniku używa pierwotnego klucza. Potwierdzony pełny zwrot przechodzi przez
> outbox, Streams i sagę zamówienia. Pozostają zamykanie aktywnego Checkout
> na żądanie i automatyczny zwrot po `order.cancelled`.

---

### I-069 — Tryb mock Stripe (dla testów i k6)

**Etykiety:** `backend` `testing` `P1` · **Estymata:** 5 h · **Zależności:** I-065

> Bez tego testy obciążeniowe będą mierzyć rate limiter Stripe, a nie wydajność systemu.

**Cel:** testowanie ścieżki płatniczej bez wywołań zewnętrznych.

**Zadania:**
- [x] Interfejs `PaymentProvider` + implementacje `StripeProvider` i `MockProvider`
- [x] Wybór przez `STRIPE_MOCK=true`
- [x] Mock symuluje: sukces, odrzucenie, timeout, wygaśnięcie sesji
- [x] Endpoint `POST /api/v1/payments/mock/complete/:sessionId` (tylko przy `STRIPE_MOCK=true`)
- [x] **Twarda blokada:** mock niedostępny przy `NODE_ENV=production`

**Kryteria akceptacji:**
- [x] Testy integracyjne przechodzą bez połączenia z internetem
- [x] Przy `NODE_ENV=production` i `STRIPE_MOCK=true` serwis **nie startuje** (fail-fast)
- [x] k6 może przejść pełną ścieżkę zakupową bez dotykania Stripe

Ukończono 2026-11-24. Przeszło 35 testów integracyjnych płatności z blokadą
zewnętrznych połączeń, a start procesu z mockiem w produkcji zakończył się
kodem 1. W k6 wszystkie 10 płatności przeszło do `SUCCEEDED`, a saga potwierdziła
10 zamówień bez prób połączenia ze Stripe. [Raport próby](../../testing/reports/i069-offline-purchase.json).

---

### I-070 — Reguły bezpieczeństwa i limity płatności

**Etykiety:** `backend` `security` `P2` · **Estymata:** 4 h · **Zależności:** I-066

**Cel:** ochrona przed nadużyciami i błędami operacyjnymi.

**Zadania:**
- [x] Rate limit tworzenia sesji: 10/godz. na użytkownika
- [x] Limit maksymalnej kwoty pojedynczego zamówienia: 5000 zł
- [x] Log audytowy operacji płatniczych bez danych karty
- [x] Alert `error` przy łącznym zwrocie > 1000 zł oraz przy szóstym odrzuceniu płatności użytkownika w ciągu 24 godz.
- [x] Wykrywanie rozbieżności: kwota w Stripe ≠ kwota zamówienia → `error` + brak potwierdzenia

**Kryteria akceptacji:**
- [x] Rozbieżność kwot blokuje potwierdzenie zamówienia i generuje log `error`
- [x] Logi płatnicze nie zawierają numerów kart ani kluczy API
- [x] Przekroczenie limitu kwoty → 400

Ukończono 2026-11-25. Przeszło 48 testów integracyjnych zamówień i płatności
z lokalnym PostgreSQL i Redis. Sprawdzono odpowiedź HTTP 400 powyżej 5000 zł,
granicę kwoty, limit 10 prób checkoutu na godzinę, alert przy równoległych
odrzuceniach i jego deduplikację, alert zwrotu oraz ochronę logów.
[Limity i audyt](../../docs/payments-service.md#limity-i-audyt).

---

### I-071 — Minimalne uzgadnianie stanu płatności

**Etykiety:** `backend` `P0` · **Estymata:** 3 h · **Zależności:** I-066

**Cel:** wykrycie płatności, których webhook Stripe nie dotarł lub nie został poprawnie obsłużony; mechanizm uzupełnia Streams i outbox.

**Zadania:**
- [x] Co 15 min: nierozstrzygnięte CREATED/PROCESSING po sessionExpiresAt lub z podejrzanie długim oczekiwaniem → odczyt sesji Stripe
- [x] Wspólna funkcja z I-066 potwierdza paid albo expired i atomowo zapisuje outbox; przejściowy błąd API pozostawia stan nierozstrzygnięty
- [x] Dla brakującego stripeSessionId odzyskanie create z utrwalonego zamiaru w dozwolonym oknie; poza nim requiresReview zamiast tworzenia nowej sesji
- [x] Podpisany webhook odnajduje Payment po client_reference_id/orderId i może uzupełnić brakujące ID sesji po awarii zapisu
- [x] Raport rozbieżności w logach
- [x] Bez panelu administracyjnego w MVP; potrzebne są rozstrzygnięcie zaległej sesji, logi i ponowienia, nie rozbudowany dashboard

**Kryteria akceptacji:**
- [x] Przy dostępnym Stripe symulacja utraconego webhooka → rekoncyliacja rozstrzyga stan w ciągu 15 min
- [x] Zadanie nie generuje duplikatów zdarzeń (idempotencja)

> I-071 ukończone: przebieg przy starcie i co 15 min, wspólna transakcja
> z webhookiem, ponowienia, odzyskanie ID w stałym oknie i requiresReview
> poza nim. Testy zegarowe, awarii i wyścigu potwierdzają pojedynczy efekt;
> webhook odtwarza ID również przez client_reference_id/orderId.
> Zob. docs/payment-reconciliation.md. Nie zamyka to integracji sagi I-058.
