# EPIC-08 — notifications-service

**Faza:** 3 (tydzień 11–13) · **Kamień milowy:** M3 · **Estymata:** ~28 h · **Port:** 3006

**Cel epiku:** niezawodna wysyłka powiadomień e-mail sterowana zdarzeniami, z kolejką,
ponawianiem i podglądem w środowisku developerskim (MailHog zamiast SendGrid).

---

### I-075 — Podstawa serwisu i integracja z SendGrid

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-005

**Cel:** działająca wysyłka e-maili z przełącznikiem dev/prod.

**Zadania:**
- [ ] Model `Notification` + `ProcessedEvent` + migracja
- [ ] Interfejs `MailTransport` + implementacje: `SendGridTransport`, `SmtpTransport` (MailHog), `NoopTransport`
- [ ] Wybór transportu przez `EMAIL_TRANSPORT` (`mailhog` | `sendgrid` | `noop`)
- [ ] `POST /internal/notifications` — wysyłka na żądanie innego serwisu
- [ ] Zapis każdej wysyłki z `providerId` i statusem
- [ ] Walidacja adresu odbiorcy

**Kryteria akceptacji:**
- [ ] W środowisku dev e-mail pojawia się w MailHog (`:8025`)
- [ ] Awaria dostawcy → status `FAILED`, serwis nie pada
- [ ] Konfiguracja bez klucza SendGrid nie blokuje startu w trybie `mailhog`

---

### I-076 — Szablony wiadomości

**Etykiety:** `backend` `P1` · **Estymata:** 7 h · **Zależności:** I-075

**Cel:** czytelne, spójne wiadomości transakcyjne.

**Zadania:**
- [ ] Silnik szablonów (Handlebars lub MJML), wersja HTML + tekstowa
- [ ] Szablony: `WELCOME`, `EMAIL_VERIFICATION`, `PASSWORD_RESET`, `PASSWORD_CHANGED`, `ACCOUNT_LOCKED`, `ORDER_CONFIRMATION`, `PAYMENT_SUCCESS`, `PAYMENT_FAILED`, `ORDER_CANCELLED`, `REFUND_PROCESSED`, `DELIVERY_TOMORROW`, `DELIVERY_COMPLETED`, `MEAL_PLAN_READY`
- [ ] Wspólny layout z nagłówkiem i stopką, link do wypisania się z powiadomień marketingowych
- [ ] **Escapowanie zmiennych** — ochrona przed wstrzyknięciem HTML w treść e-maila
- [ ] Podgląd szablonów: `GET /internal/notifications/preview/:template`

**Kryteria akceptacji:**
- [ ] Każdy szablon renderuje się z przykładowymi danymi bez błędu
- [ ] Nazwa użytkownika `<script>alert(1)</script>` jest escapowana w treści
- [ ] Wiadomości czytelne w kliencie tekstowym (wersja plain text)

---

### I-077 — Konsumenci zdarzeń

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-076

**Cel:** powiadomienia wysyłane automatycznie w reakcji na zdarzenia domenowe.

**Zadania:**
- [ ] Subskrypcje: `user.registered`, `order.created`, `payment.succeeded`, `payment.failed`, `order.cancelled`, `payment.refunded`, `delivery.scheduled`, `delivery.completed`, `mealplan.generated`
- [ ] Mapowanie zdarzenie → szablon → odbiorca
- [ ] **Idempotencja** — `ProcessedEvent` po `eventId`, ten sam event nie wysyła dwóch e-maili
- [ ] Pobranie danych odbiorcy z users-service (`/internal`)
- [ ] Obsługa braku danych odbiorcy → log `warn`, brak crashu

**Kryteria akceptacji:**
- [ ] Rejestracja użytkownika → e-mail powitalny w MailHog
- [ ] Powtórzone zdarzenie → **jeden** e-mail (test idempotencji)
- [ ] Nieznany typ zdarzenia → log, brak błędu

---

### I-078 — Kolejka i ponawianie

**Etykiety:** `backend` `P1` · **Estymata:** 5 h · **Zależności:** I-077

**Cel:** chwilowa awaria dostawcy nie powoduje utraty powiadomienia.

**Zadania:**
- [ ] Status `QUEUED` → `SENDING` → `SENT` / `FAILED` / `DEAD_LETTER`
- [ ] Worker przetwarzający kolejkę (interwał 10 s, przetwarzanie wsadowe)
- [ ] Ponawianie wykładnicze: 1 min → 5 min → 15 min, max 3 próby
- [ ] Po wyczerpaniu prób → `DEAD_LETTER` + log `error`
- [ ] Ochrona przed równoległym przetwarzaniem tej samej wiadomości (blokada w Redis)
- [ ] `GET /api/v1/admin/notifications` — podgląd z filtrem po statusie
- [ ] `POST /api/v1/admin/notifications/:id/retry` — ręczne ponowienie

**Kryteria akceptacji:**
- [ ] Symulowana awaria transportu → wiadomość ponawiana zgodnie z harmonogramem
- [ ] Po 3 nieudanych próbach status `DEAD_LETTER`
- [ ] Dwa równolegle działające workery nie wyślą tej samej wiadomości dwukrotnie

---

### I-079 — Preferencje powiadomień i zgody

**Etykiety:** `backend` `P3` · **Estymata:** 2 h · **Zależności:** I-077

**Cel:** użytkownik kontroluje, co dostaje (i zgodność z RODO).

**Zadania:**
- [ ] Model preferencji per typ powiadomienia
- [ ] `GET` / `PATCH /api/v1/users/me/notification-preferences`
- [ ] **Powiadomienia transakcyjne (płatność, dostawa) zawsze włączone** — marketingowe opcjonalne
- [ ] Link wypisania w stopce z tokenem jednorazowym
- [ ] Respektowanie preferencji przy wysyłce

**Kryteria akceptacji:**
- [ ] Wyłączenie powiadomień marketingowych blokuje ich wysyłkę
- [ ] Nie da się wyłączyć powiadomień transakcyjnych
- [ ] Link wypisania działa bez logowania i jest jednorazowy

---

### I-080 — Ograniczanie częstotliwości wysyłki

**Etykiety:** `backend` `security` `P2` · **Estymata:** 2 h · **Zależności:** I-078

**Cel:** ochrona przed zasypaniem skrzynki i nadużyciem limitu SendGrid (100/dzień w darmowym tierze).

**Zadania:**
- [ ] Limit: max 10 e-maili/godz. na odbiorcę (poza krytycznymi: reset hasła, płatność)
- [ ] Globalny licznik dzienny z alertem przy 80 % limitu SendGrid
- [ ] Deduplikacja identycznych wiadomości w oknie 5 min
- [ ] Log przekroczeń

**Kryteria akceptacji:**
- [ ] 11. e-mail w godzinie do tego samego odbiorcy jest pominięty i zalogowany
- [ ] Reset hasła przechodzi mimo limitu
- [ ] Alert przy zbliżaniu się do dziennego limitu dostawcy
