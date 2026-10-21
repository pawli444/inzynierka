# EPIC-06 — orders-service

**Faza:** 3 (tydzień 11–13) · **Kamień milowy:** M3 · **Estymata:** ~48 h · **Port:** 3003

**Cel epiku:** przekształcenie zaakceptowanego planu w zamówienie, obsługa cyklu życia
zamówienia i koordynacja sagi płatniczej.

---

### I-055 — Model zamówienia i składanie zamówienia

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-045

**Cel:** użytkownik zamawia wygenerowany plan na wybrany okres.

**Zadania:**
- [ ] Modele `Order`, `OrderItem`, `OrderStatusHistory`, `OutboxEvent` + migracja
- [ ] `POST /api/v1/orders` — pobranie planu (recommendations) i adresu (users), rozwinięcie na pozycje per dzień
- [ ] **Wycena po stronie serwera** — cena z menu-service, **nigdy z żądania klienta**
- [ ] Snapshot adresu i nazw posiłków w zamówieniu (dane historyczne odporne na zmiany)
- [ ] Generowanie czytelnego numeru zamówienia (`NP-2026-000123`)
- [ ] Walidacja: plan należy do użytkownika, ma status `ACCEPTED`, daty w przyszłości
- [ ] Publikacja `order.created` przez outbox
- [ ] Oznaczenie planu jako `ORDERED`

**Kryteria akceptacji:**
- [ ] Kwota w żądaniu jest ignorowana — serwer liczy cenę sam (test bezpieczeństwa)
- [ ] Zamówienie cudzego planu → 403
- [ ] Zmiana ceny posiłku po złożeniu zamówienia nie zmienia kwoty zamówienia
- [ ] Zamówienie z datą w przeszłości → 400

---

### I-056 — Maszyna stanów zamówienia

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-055

**Cel:** kontrolowany, audytowalny cykl życia zamówienia.

**Zadania:**
- [ ] Definicja dozwolonych przejść wg [03-model-danych.md §3.4](../03-model-danych.md)
- [ ] Funkcja `transition(order, to, reason)` walidująca przejście
- [ ] Zapis każdej zmiany w `OrderStatusHistory` (from, to, reason, timestamp)
- [ ] Nielegalne przejście → 409 z kodem `INVALID_STATE_TRANSITION`
- [ ] Publikacja zdarzeń przy zmianach statusu
- [ ] `GET /api/v1/orders/:id/history`

**Kryteria akceptacji:**
- [ ] Test pokrywający **wszystkie** legalne przejścia
- [ ] Test odrzucający min. 5 nielegalnych przejść (np. `DELIVERED` → `PENDING_PAYMENT`)
- [ ] Historia zawiera pełen ślad audytowy zamówienia

---

### I-057 — Wzorzec transactional outbox

**Etykiety:** `backend` `P1` · **Estymata:** 7 h · **Zależności:** I-055

**Cel:** zdarzenia krytyczne nie giną mimo braku gwarancji dostarczenia w Redis Pub/Sub.

**Zadania:**
- [ ] Zapis zdarzenia w `OutboxEvent` **w tej samej transakcji** co zmiana stanu zamówienia
- [ ] Worker (interwał 2 s) publikujący nieopublikowane zdarzenia i oznaczający je jako wysłane
- [ ] Ponawianie wykładnicze przy błędzie publikacji, licznik prób
- [ ] Po 5 nieudanych próbach → oznaczenie jako `DEAD` + log `error`
- [ ] Czyszczenie opublikowanych zdarzeń starszych niż 7 dni
- [ ] Metryka: liczba zdarzeń oczekujących

**Kryteria akceptacji:**
- [ ] Wyłączenie Redis podczas składania zamówienia → zamówienie zapisane, zdarzenie w outboxie
- [ ] Po przywróceniu Redis zdarzenie zostaje opublikowane automatycznie
- [ ] Rollback transakcji nie zostawia osieroconego zdarzenia w outboxie

---

### I-058 — Saga zamówienie–płatność

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-057, I-065

**Cel:** spójność między serwisami bez transakcji rozproszonych.

**Zadania:**
- [ ] Konsument `payment.succeeded` → `PENDING_PAYMENT` → `PAID` → `CONFIRMED`
- [ ] Konsument `payment.failed` → `CANCELLED` + zwolnienie planu
- [ ] Konsument `delivery.completed` → `DELIVERED` (gdy wszystkie dostawy zrealizowane)
- [ ] **Idempotencja konsumentów** — tabela `ProcessedEvent` z `eventId`
- [ ] Timeout płatności: zamówienie `PENDING_PAYMENT` starsze niż 30 min → automatyczne `CANCELLED`
- [ ] Kompensacja przy anulowaniu po opłaceniu → żądanie zwrotu do payments-service
- [ ] Publikacja `order.confirmed` i `order.cancelled`

**Kryteria akceptacji:**
- [ ] To samo `payment.succeeded` dostarczone dwukrotnie → jedna zmiana stanu (test idempotencji)
- [ ] Nieopłacone zamówienie po 30 min jest anulowane (test z przyspieszonym zegarem)
- [ ] Pełna ścieżka: `order.created` → płatność → `CONFIRMED` działa end-to-end

---

### I-059 — API zarządzania zamówieniami (klient)

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-056

**Cel:** klient widzi i zarządza swoimi zamówieniami.

**Zadania:**
- [ ] `GET /api/v1/orders` — lista z paginacją i filtrem po statusie
- [ ] `GET /api/v1/orders/:id` — szczegóły z pozycjami pogrupowanymi po dniach dostawy
- [ ] `POST /api/v1/orders/:id/cancel` — anulowanie (dozwolone do 48 h przed pierwszą dostawą)
- [ ] `requireOwnership` na wszystkich trasach
- [ ] `GET /internal/orders/:id` — dla payments-service i delivery-service

**Kryteria akceptacji:**
- [ ] Lista zwraca wyłącznie zamówienia zalogowanego użytkownika
- [ ] Anulowanie 24 h przed dostawą → 409 z komunikatem o terminie
- [ ] Próba dostępu do cudzego zamówienia → 403 (test IDOR)

---

### I-060 — Kody rabatowe

**Etykiety:** `backend` `P3` · **Estymata:** 5 h · **Zależności:** I-055

**Cel:** rabaty procentowe i kwotowe przy składaniu zamówienia.

**Zadania:**
- [ ] Model `DiscountCode` (kod, typ, wartość, ważność, limit użyć, minimalna kwota)
- [ ] `POST /api/v1/orders/validate-discount` — sprawdzenie przed złożeniem
- [ ] **Naliczanie rabatu po stronie serwera** przy tworzeniu zamówienia
- [ ] Zliczanie użyć, limit na użytkownika
- [ ] CRUD kodów dla administratora

**Kryteria akceptacji:**
- [ ] Wygasły kod → 400
- [ ] Przekroczony limit użyć → 400
- [ ] Rabat 100 % nie daje kwoty ujemnej ani zamówienia za 0 zł bez płatności

---

### I-061 — API administratora: zarządzanie zamówieniami

**Etykiety:** `backend` `P2` · **Estymata:** 5 h · **Zależności:** I-056

**Cel:** obsługa operacyjna zamówień.

**Zadania:**
- [ ] `GET /api/v1/admin/orders` — lista z filtrami (status, data, użytkownik)
- [ ] `PATCH /api/v1/admin/orders/:id/status` — ręczna zmiana statusu z podaniem powodu
- [ ] `GET /api/v1/admin/orders/stats` — liczba i wartość zamówień per dzień/status
- [ ] Log audytowy operacji administracyjnych

**Kryteria akceptacji:**
- [ ] Ręczna zmiana statusu respektuje maszynę stanów
- [ ] Powód zmiany jest wymagany i zapisany w historii
- [ ] CLIENT → 403

---

### I-062 — Zamówienia cykliczne (subskrypcje)

**Etykiety:** `backend` `P3` · **Estymata:** 4 h · **Zależności:** I-058

**Cel:** automatyczne odnawianie zamówienia co tydzień.

**Zadania:**
- [ ] Model `Subscription` (użytkownik, częstotliwość, aktywna, następne odnowienie)
- [ ] Zadanie cykliczne generujące nowy plan i zamówienie
- [ ] Integracja ze Stripe Subscriptions lub ponowne obciążenie zapisanej metody płatności
- [ ] `POST /api/v1/subscriptions/:id/pause` i `/cancel`
- [ ] Powiadomienie e-mail 48 h przed odnowieniem

**Kryteria akceptacji:**
- [ ] Aktywna subskrypcja generuje zamówienie w wyznaczonym terminie
- [ ] Wstrzymana subskrypcja nie generuje zamówień
- [ ] Anulowanie nie usuwa historii zamówień
