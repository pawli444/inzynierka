# EPIC-07 — payments-service

**Faza:** 3 (tydzień 11–13) · **Kamień milowy:** M3 · **Estymata:** ~38 h · **Port:** 3005

**Cel epiku:** integracja ze Stripe w trybie testowym — bezpieczna, idempotentna obsługa płatności
i webhooków. **W projekcie używane są wyłącznie klucze testowe (`sk_test_`).**

---

### I-065 — Stripe Checkout Session

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-055

**Cel:** użytkownik płaci za zamówienie przez hostowaną stronę Stripe.

**Zadania:**
- [ ] Modele `Payment`, `Refund`, `ProcessedWebhook` + migracja
- [ ] `POST /api/v1/payments/checkout` — pobranie zamówienia z orders-service (`/internal`), utworzenie sesji Stripe
- [ ] **Kwota pobierana z orders-service, nigdy z żądania klienta**
- [ ] `client_reference_id` = `orderId`, metadane z `userId`
- [ ] `success_url` / `cancel_url` z konfiguracji
- [ ] Zapis `Payment` w statusie `CREATED` z `stripeSessionId`
- [ ] Idempotency key Stripe = `orderId` (ochrona przed podwójną sesją przy podwójnym kliknięciu)
- [ ] Waluta PLN, kwoty w groszach

**Kryteria akceptacji:**
- [ ] Sesja tworzy się z poprawną kwotą i pozycjami
- [ ] Podwójne wywołanie dla tego samego zamówienia → ta sama sesja, nie dwie
- [ ] Kwota w body żądania jest ignorowana (test bezpieczeństwa)
- [ ] Zamówienie w statusie innym niż `PENDING_PAYMENT` → 409

---

### I-066 — Webhook Stripe z weryfikacją podpisu

**Etykiety:** `backend` `security` `P0` · **Estymata:** 8 h · **Zależności:** I-065

> Najbardziej wrażliwy endpoint w systemie. Brak weryfikacji podpisu = możliwość
> potwierdzenia dowolnego zamówienia przez atakującego bez płacenia.

**Cel:** bezpieczne, idempotentne przyjmowanie zdarzeń od Stripe.

**Zadania:**
- [ ] `POST /api/v1/payments/webhook` z `express.raw({ type: 'application/json' })` — **surowe body wymagane do weryfikacji podpisu**
- [ ] `stripe.webhooks.constructEvent(rawBody, signature, webhookSecret)` — odrzucenie przy błędzie
- [ ] **Idempotencja:** zapis `event.id` w `ProcessedWebhook`, powtórka → 200 bez efektu
- [ ] Obsługa `checkout.session.completed` → `Payment.SUCCEEDED` + zdarzenie `payment.succeeded`
- [ ] Obsługa `checkout.session.expired` i `payment_intent.payment_failed` → `payment.failed`
- [ ] Obsługa `charge.refunded` → aktualizacja statusu
- [ ] Zwrot 200 **przed** ciężkim przetwarzaniem (Stripe wymaga szybkiej odpowiedzi)
- [ ] Konfiguracja `stripe listen --forward-to` dla developmentu

**Kryteria akceptacji:**
- [ ] Żądanie bez nagłówka `stripe-signature` → 400, **brak zmiany stanu zamówienia**
- [ ] Żądanie ze sfałszowanym podpisem → 400
- [ ] Ten sam `event.id` dwa razy → jedna zmiana stanu (test idempotencji)
- [ ] Pełna ścieżka z kartą testową `4242 4242 4242 4242` kończy się statusem `CONFIRMED`
- [ ] Karta odrzucana `4000 0000 0000 0002` → `payment.failed` → zamówienie `CANCELLED`

---

### I-067 — API statusu płatności

**Etykiety:** `backend` `P1` · **Estymata:** 4 h · **Zależności:** I-066

**Cel:** klient i inne serwisy sprawdzają stan płatności.

**Zadania:**
- [ ] `GET /api/v1/payments/:orderId` — status płatności zamówienia
- [ ] `GET /api/v1/payments` — historia płatności użytkownika
- [ ] `requireOwnership`
- [ ] `GET /internal/payments/:orderId` — dla orders-service
- [ ] **Brak zwracania pełnych danych karty** — wyłącznie 4 ostatnie cyfry i marka z metadanych Stripe

**Kryteria akceptacji:**
- [ ] Odpowiedź nie zawiera żadnych wrażliwych danych karty
- [ ] Cudza płatność → 403
- [ ] Nieistniejąca płatność → 404

---

### I-068 — Zwroty (refunds)

**Etykiety:** `backend` `P2` · **Estymata:** 6 h · **Zależności:** I-066

**Cel:** obsługa anulowania opłaconego zamówienia.

**Zadania:**
- [ ] `POST /api/v1/admin/payments/:id/refund` — pełny lub częściowy
- [ ] Konsument `order.cancelled` dla zamówień opłaconych → automatyczny zwrot (kompensacja sagi)
- [ ] Zapis `Refund` z `stripeRefundId`
- [ ] Walidacja: suma zwrotów ≤ kwota płatności
- [ ] Publikacja `payment.refunded`
- [ ] E-mail potwierdzający zwrot

**Kryteria akceptacji:**
- [ ] Zwrot większy niż kwota płatności → 400
- [ ] Dwa częściowe zwroty sumujące się do pełnej kwoty działają poprawnie
- [ ] Zamówienie po zwrocie ma status `REFUNDED`

---

### I-069 — Tryb mock Stripe (dla testów i k6)

**Etykiety:** `backend` `testing` `P1` · **Estymata:** 5 h · **Zależności:** I-065

> Bez tego testy obciążeniowe będą mierzyć rate limiter Stripe, a nie wydajność systemu.

**Cel:** testowanie ścieżki płatniczej bez wywołań zewnętrznych.

**Zadania:**
- [ ] Interfejs `PaymentProvider` + implementacje `StripeProvider` i `MockProvider`
- [ ] Wybór przez `STRIPE_MOCK=true`
- [ ] Mock symuluje: sukces, odrzucenie, timeout, wygaśnięcie sesji
- [ ] Endpoint `POST /api/v1/payments/mock/complete/:sessionId` (tylko przy `STRIPE_MOCK=true`)
- [ ] **Twarda blokada:** mock niedostępny przy `NODE_ENV=production`

**Kryteria akceptacji:**
- [ ] Testy integracyjne przechodzą bez połączenia z internetem
- [ ] Przy `NODE_ENV=production` i `STRIPE_MOCK=true` serwis **nie startuje** (fail-fast)
- [ ] k6 może przejść pełną ścieżkę zakupową bez dotykania Stripe

---

### I-070 — Reguły bezpieczeństwa i limity płatności

**Etykiety:** `backend` `security` `P2` · **Estymata:** 4 h · **Zależności:** I-066

**Cel:** ochrona przed nadużyciami i błędami operacyjnymi.

**Zadania:**
- [ ] Rate limit tworzenia sesji: 10/godz. na użytkownika
- [ ] Limit maksymalnej kwoty pojedynczego zamówienia (np. 5000 zł) — ochrona przed błędem wyceny
- [ ] Log audytowy wszystkich operacji płatniczych (bez danych karty)
- [ ] Alert (log `error`) przy nietypowych zdarzeniach: zwrot > 1000 zł, > 5 nieudanych płatności użytkownika
- [ ] Wykrywanie rozbieżności: kwota w Stripe ≠ kwota zamówienia → `error` + brak potwierdzenia

**Kryteria akceptacji:**
- [ ] Rozbieżność kwot blokuje potwierdzenie zamówienia i generuje log `error`
- [ ] Logi płatnicze nie zawierają numerów kart ani kluczy API
- [ ] Przekroczenie limitu kwoty → 400

---

### I-071 — Rekoncyliacja płatności

**Etykiety:** `backend` `P3` · **Estymata:** 3 h · **Zależności:** I-066

**Cel:** wykrycie płatności, których webhook nie dotarł (Redis Pub/Sub nie gwarantuje dostarczenia).

**Zadania:**
- [ ] Zadanie cykliczne (co 15 min): dla `Payment` w statusie `CREATED` starszych niż 10 min — odpytanie Stripe API o rzeczywisty status
- [ ] Aktualizacja stanu i publikacja brakującego zdarzenia
- [ ] Raport rozbieżności w logach
- [ ] `GET /api/v1/admin/payments/reconciliation` — lista rozbieżności

**Kryteria akceptacji:**
- [ ] Symulacja utraconego webhooka → rekoncyliacja naprawia stan w ciągu 15 min
- [ ] Zadanie nie generuje duplikatów zdarzeń (idempotencja)
