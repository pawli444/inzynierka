# EPIC-08 — notifications-service

**Faza:** 3 (tydzień 24–32) · **Kamień milowy:** M3 · **Estymata:** ~28 h · **Port:** 3006

**Cel epiku:** niezawodna wysyłka powiadomień e-mail sterowana zdarzeniami, z kolejką,
ponawianiem i podglądem w środowisku developerskim (lokalny SMTP zamiast SendGrid).

> Aktualizacja I-117: podgląd obsługuje Mailpit zamiast starego obrazu MailHog.
> Nazwa transportu `mailhog`, usługi i zmiennych portów pozostaje dla zgodności
> istniejącego `.env`; historyczne wpisy niżej opisują pierwotną implementację.

---

### I-075 — Podstawa serwisu i integracja z SendGrid

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-005

**Cel:** działająca wysyłka e-maili z przełącznikiem dev/prod.

**Zadania:**
- [x] Model `Notification` + `ProcessedEvent` + migracja
- [x] Interfejs `MailTransport` + implementacje: `SendGridTransport`, `SmtpTransport` (MailHog), `NoopTransport`
- [x] Wybór transportu przez `EMAIL_TRANSPORT` (`mailhog` | `sendgrid` | `noop`)
- [x] `POST /internal/notifications` — wysyłka na żądanie innego serwisu
- [x] Zapis każdej wysyłki z `providerId` i statusem
- [x] Walidacja adresu odbiorcy

**Kryteria akceptacji:**
- [x] W środowisku dev e-mail pojawia się w MailHog (`:8025`)
- [x] Awaria dostawcy → status `FAILED`, serwis nie pada
- [x] Konfiguracja bez klucza SendGrid nie blokuje startu w trybie `mailhog`

**Status:** ukończone I-075. Wersjonowana migracja SQL na istniejącym `pg`, chronione API,
rejestr obejmujący też dotychczasowe wiadomości bezpieczeństwa konta. Test rzeczywistego
SMTP w izolowanym MailHog (port testowy 8026; dev 8025) i odmowy połączenia.
SendGrid odłożony konfiguracyjnie; nie wykonano wysyłki na rzeczywistym koncie.
`noop` zapisuje `SKIPPED`. Kolejka/retry i pełna atomowość odbioru zdarzeń pozostają I-077/I-078.
Opis API, migracji i granic trwałości: `docs/notifications-service.md`.

---

### I-076 — Szablony wiadomości

**Etykiety:** `backend` `P0` · **Estymata:** 7 h · **Zależności:** I-075

**Cel:** czytelne, spójne wiadomości transakcyjne.

**Zadania:**
- [x] Silnik szablonów (Handlebars lub MJML), wersja HTML + tekstowa
- [x] Szablony: `WELCOME`, `EMAIL_VERIFICATION`, `PASSWORD_RESET`, `PASSWORD_CHANGED`, `ACCOUNT_LOCKED`, `ORDER_CONFIRMATION`, `PAYMENT_SUCCESS`, `PAYMENT_FAILED`, `ORDER_CANCELLED`, `REFUND_PROCESSED`, `DELIVERY_TOMORROW`, `DELIVERY_COMPLETED`, `MEAL_PLAN_READY`
- [x] Wspólny layout z nagłówkiem i stopką dla wiadomości transakcyjnych; marketing i link wypisania dopiero z I-079
- [x] **Escapowanie zmiennych** — ochrona przed wstrzyknięciem HTML w treść e-maila
- [x] Podgląd szablonów: `GET /internal/notifications/preview/:template`

**Kryteria akceptacji:**
- [x] Każdy szablon renderuje się z przykładowymi danymi bez błędu
- [x] Nazwa użytkownika `<script>alert(1)</script>` jest escapowana w treści
- [x] Wiadomości czytelne w kliencie tekstowym (wersja plain text)

---

### I-077 — Konsumenci zdarzeń

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-076, I-005

**Cel:** powiadomienia wysyłane automatycznie w reakcji na zdarzenia domenowe.

**Zadania:**
- [x] Subskrypcje: `user.registered`, `order.created`, `payment.succeeded`, `payment.failed`, `payment.expired`, `order.cancelled`, `delivery.scheduled`, `delivery.completed`, `mealplan.generated`; payment.refunded dopiero z I-068
- [x] Mapowanie zdarzenie → szablon → odbiorca
- [x] Komunikat payment.failed dotyczy próby i możliwości ponowienia, nie twierdzi, że zamówienie anulowano; wygaśnięcie/cancelled to osobny komunikat
- [x] **Idempotencja** — zapis Notification i ProcessedEvent w jednej transakcji przed XACK; duplikat nie tworzy drugiego zadania wysyłki
- [x] Pobranie danych odbiorcy z users-service (`/internal`)
- [x] Obsługa braku danych odbiorcy → log `warn`, brak crashu

**Kryteria akceptacji:**
- [x] Rejestracja użytkownika → e-mail powitalny w MailHog
- [x] Powtórzone zdarzenie → **jeden** e-mail (test idempotencji)
- [x] Nieznany typ zdarzenia → log, brak błędu

---

### I-078 — Kolejka i ponawianie

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-077

**Cel:** chwilowa awaria dostawcy nie powoduje utraty powiadomienia.

**Zadania:**
- [x] Status `QUEUED` → `SENDING` → `SENT` / `FAILED` / `DEAD_LETTER`
- [x] Worker przetwarzający kolejkę (interwał 10 s, przetwarzanie wsadowe)
- [x] Ponawianie z rosnącym opóźnieniem: 1 min → 5 min, max 3 próby łącznie (pierwsza od razu)
- [x] Po wyczerpaniu prób → `DEAD_LETTER` + log `error`
- [x] Ochrona przed równoległym przetwarzaniem tej samej wiadomości (blokada w Redis)
- [x] `GET /api/v1/admin/notifications` — podgląd z filtrem po statusie
- [x] `POST /api/v1/admin/notifications/:id/retry` — ręczne ponowienie

**Kryteria akceptacji:**
- [x] Symulowana awaria transportu → wiadomość ponawiana zgodnie z harmonogramem
- [x] Po 3 nieudanych próbach status `DEAD_LETTER`
- [x] Dwa równoległe workery nie pobierają naraz tego samego zadania; awaria między akceptacją przez dostawcę a zapisem SENT ma udokumentowane ryzyko ponownej wysyłki (brak obietnicy exactly-once e-mail)

---

### I-079 — Preferencje powiadomień i zgody

**Etykiety:** `backend` `P3` · **Estymata:** 2 h · **Zależności:** I-077

**Cel:** użytkownik kontroluje, co dostaje (i zgodność z RODO).

**Zadania:**
- [x] Model preferencji per typ powiadomienia
- [x] `GET` / `PATCH /api/v1/users/me/notification-preferences`
- [x] Płatności i dostawy zawsze włączone, wiadomości o nowościach po zgodzie
- [x] Link wypisania w stopce z tokenem jednorazowym
- [x] Respektowanie preferencji przy wysyłce

**Kryteria akceptacji:**
- [x] Wyłączenie powiadomień marketingowych blokuje ich wysyłkę
- [x] Nie da się wyłączyć powiadomień transakcyjnych
- [x] Link wypisania działa bez logowania i jest jednorazowy

Ukończono 2026-11-25. Testy sprawdzają ustawienia konta, rezygnację przed
wysłaniem wiadomości z kolejki, równoległe użycie tego samego linku i
potwierdzenie na ekranie bez logowania.
[Preferencje powiadomień](../../docs/notifications-service.md#preferencje-powiadomień).

---

### I-080 — Ograniczanie częstotliwości wysyłki

**Etykiety:** `backend` `security` `P2` · **Estymata:** 2 h · **Zależności:** I-078

**Cel:** ochrona przed zasypaniem skrzynki i przekroczeniem limitu konta SendGrid.
Lokalnie działa Mailpit. Przy aktywnym SendGrid limit dzienny określa
`SENDGRID_DAILY_LIMIT`, zgodnie z wybranym kontem.

**Zadania:**
- [x] Maksymalnie 10 prób wysyłki na godzinę na odbiorcę, z wyjątkiem resetu hasła i płatności
- [x] Globalny licznik dzienny z alertem przy 80% skonfigurowanego limitu SendGrid
- [x] Deduplikacja identycznych wiadomości w oknie 5 min
- [x] Log przekroczeń

**Kryteria akceptacji:**
- [x] 11. e-mail w godzinie do tego samego odbiorcy jest pominięty i zalogowany
- [x] Reset hasła przechodzi mimo limitu
- [x] Alert przy zbliżaniu się do dziennego limitu dostawcy

Ukończono 2026-11-25. Testy z Redisem sprawdziły współbieżne wysyłki,
ponowienia, deduplikację i alert na lokalnym zastępniku SendGrid.
[Limity wysyłki](../../docs/notifications-service.md#limity-wysyłki).
