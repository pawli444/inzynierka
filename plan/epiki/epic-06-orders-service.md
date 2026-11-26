# EPIC-06 — orders-service

**Faza:** 3 (tydzień 24–32) · **Kamień milowy:** M3 · **Estymata:** ~65 h · **Port:** 3003

**Cel epiku:** przekształcenie zaakceptowanego planu w zamówienie, obsługa cyklu życia
zamówienia i koordynacja sagi płatniczej.

---

### I-055 — Model zamówienia i składanie zamówienia

**Etykiety:** `backend` `P0` · **Estymata:** 12 h · **Zależności:** I-051, I-015

**Cel:** użytkownik zamawia wygenerowany plan na wybrany okres.

**Zadania:**
- [x] Modele `Order`, `OrderItem`, `OrderStatusHistory`, `OutboxEvent` + migracja
- [x] `POST /api/v1/orders` — pobranie planu (recommendations) i adresu (users), rozwinięcie na pozycje per dzień
- [x] **Wycena po stronie serwera** — cena z menu-service, **nigdy z żądania klienta**
- [x] Snapshot adresu i nazw posiłków w zamówieniu (dane historyczne odporne na zmiany)
- [x] Generowanie czytelnego numeru zamówienia (`NP-2026-000123`)
- [x] Walidacja właściciela i ACCEPTED oraz `validate-order` z recommendations: aktualne wersje profilu/menu, ceny, dostępność i C1–C9; nieaktualny plan → 409 `PLAN_STALE`, awaria walidacji → 503
- [x] Pierwsza dostawa co najmniej 48 h od rozpoczęcia checkoutu; wymaganie sprawdzane przy składaniu i przed otwarciem płatności
- [x] Publikacja `order.created` przez outbox
- [x] `Idempotency-Key` wymagany: UNIQUE(userId, key) + hash znormalizowanego żądania; powtórka tego samego → istniejące zamówienie, inna treść → 409
- [x] Po uwierzytelnieniu i walidacji kształtu żądania najpierw odczyt istniejącego klucza/hash, dopiero dla nowego zamówienia świeża walidacja planu/menu/terminów; hash nie zależy od świeżych danych innych serwisów
- [x] UNIQUE(mealPlanId): dokładnie jedno zamówienie na plan w całym cyklu; inny klucz dla wykorzystanego planu → 409
- [x] Zapis Order, pozycji, historii i outboxu atomowo; migawka zweryfikowanej oferty zamraża dane. ORDERED w recommendations jest projekcją zdarzenia, bez transakcji między bazami
- [x] Zamówienie obejmuje całe 35 pozycji i daty zaakceptowanego planu; bez częściowego tygodnia lub przesuwania dat przy checkout

**Kryteria akceptacji:**
- [x] Próba podania kwoty/cen spoza kontraktu → 400; serwer liczy cenę ze zweryfikowanej oferty
- [x] Zamówienie cudzego planu → 403
- [x] Zmiana ceny posiłku po złożeniu zamówienia nie zmienia kwoty zamówienia
- [x] Zamówienie z datą w przeszłości → 400
- [x] Dwa równoległe żądania nie tworzą dwóch zamówień; retry po utracie odpowiedzi odzyskuje istniejący wynik
- [x] To samo żądanie odzyskuje oryginalną migawkę również po przejściu planu do ORDERED, zmianie oferty lub niedostępności menu
- [x] Opóźnione `order.created` nie umożliwia drugiego zamówienia i nie zmienia zamrożonej zawartości

> I-055 ukończone po podłączeniu I-065: kontrola ≥48 h działa przy składaniu
> i bezpośrednio przed tworzeniem/odzyskiwaniem sesji Stripe. Testy HTTP
> pokrywają dokładną granicę i retry po nieudanym wywołaniu. Pozostałe
> wymagania zamówienia nadal przechodzą pełną serię integracyjną, w tym
> walidację recommendations, zamrożenie cen, wyścigi i rollback. W tym zestawie
> domknięto kontrolę przed płatnością; podstawowy outbox nie zamyka I-057.

---

### I-056 — Maszyna stanów zamówienia

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-055, I-096

**Cel:** kontrolowany, audytowalny cykl życia zamówienia.

**Zadania:**
- [x] Definicja dozwolonych przejść wg [03-model-danych.md §3.4](../03-model-danych.md)
- [x] Funkcja `transition(order, to, reason)` walidująca przejście
- [x] Zapis każdej zmiany w `OrderStatusHistory` (from, to, reason, timestamp)
- [x] Nielegalne przejście → 409 z kodem `INVALID_STATE_TRANSITION`
- [x] Publikacja zdarzeń przy zmianach statusu
- [x] `GET /api/v1/orders/:id/history`
- [x] Podstawowy `PATCH /api/v1/admin/orders/:id/status` i prosty formularz administracyjny do CONFIRMED → IN_PREPARATION → OUT_FOR_DELIVERY w P0, bez dashboardu z I-061
- [x] CANCELLED wyłącznie po potwierdzeniu payment.expired; DELIVERED wyłącznie po wszystkich różnych deliveryId/dniach, nie po ręcznym ustawieniu statusu

**Kryteria akceptacji:**
- [x] Test pokrywający **wszystkie** legalne przejścia
- [x] Test odrzucający min. 5 nielegalnych przejść (np. `DELIVERED` → `PENDING_PAYMENT`)
- [x] Historia zawiera pełen ślad audytowy zamówienia

> I-056: maszyna stanów i strażnicy wszystkich sześciu przejść MVP są gotowi.
> Historia, status i outbox zapisują się atomowo; kolejność wyznaczają sequence,
> a aktualizacja warunkowa chroni przed wyścigami. Formularz TSX na
> /admin/orders/status pokazuje wyłącznie dozwolony następny etap.
> Sprawdzono HTTP, uprawnienia, konflikty, rollback i Chromium desktop/mobile.
> Konsument Sagi i atomowe potwierdzenia dostaw zostały podłączone w I-058.
> REFUNDED i anulowanie opłaconego zamówienia pozostają rozszerzeniem I-068.

---

### I-057 — Wzorzec transactional outbox

**Etykiety:** `backend` `P0` · **Estymata:** 14 h · **Zależności:** I-055

**Cel:** zapis domenowy jest atomowy ze zdarzeniem, a odbiorca po restarcie może wznowić obsługę przez Redis Streams.

**Zadania:**
- [x] Zapis zdarzenia w `OutboxEvent` **w tej samej transakcji** co zmiana stanu zamówienia
- [x] Worker (interwał 2 s) dopisujący zdarzenia do Streams przez wspólny `EventBus`; oznaczenie po sukcesie `XADD`
- [x] Ponawianie wykładnicze przy błędzie publikacji, licznik prób
- [x] Po 5 nieudanych próbach → oznaczenie jako `DEAD` + log `error`
- [x] Retencja opublikowanych zdarzeń 30 dni, ProcessedEvent co najmniej 31 dni; PENDING/DEAD bez automatycznego usuwania
- [x] Metryka: liczba zdarzeń oczekujących
- [x] Ten sam mechanizm outbox w każdym producencie, w szczególności payments; wspólne narzędzia w I-005, osobne tabele w bazach
- [x] Grupy per serwis, `XACK` po transakcji efekt + `ProcessedEvent`, odzyskiwanie pending i trwała DLQ zgodnie z dokumentem 02
- [x] Skrypt replay po utracie wolumenu Redis: pauza, odbudowa strumieni/grup od 0-0, publikacja zachowanego okna z oryginalnymi eventId i kolejnością, wznowienie
- [x] PUBLISHED nie potwierdza obsługi odbiorców; powtarzamy zachowane okno, a nie zgadujemy brakujące doręczenia. Ograniczenia retencji/backupów w ADR-002

**Kryteria akceptacji:**
- [x] Wyłączenie Redis podczas składania zamówienia → zamówienie zapisane, zdarzenie w outboxie
- [x] Po przywróceniu Redis zdarzenie zostaje opublikowane automatycznie
- [x] Rollback transakcji nie zostawia osieroconego zdarzenia w outboxie
- [x] Zatrzymany odbiorca przy działającym Redis → po restarcie odbiera zaległe zdarzenie
- [x] Awaria po zapisie efektu, przed `XACK` → ponowne dostarczenie nie duplikuje efektu
- [x] Pełna utrata danych Redis przy zachowanym PostgreSQL → replay odtwarza brakujące efekty, nie powiela istniejących; brak nowego eventId

> I-057 ukończone: wspólny publisher wszystkich pięciu producentów,
> atomowe zdarzenia payments oraz konsument Sagi są podłączone. Replay
> odtwarza grupy Sagi i weryfikuje pauzę orders; redrive obsługuje orders.
> Sprawdzono cały przepływ przez PostgreSQL/Redis/HTTP, duplikaty i trwałą DLQ.
> Nie zamykamy całego I-005. Szczegóły: docs/outbox.md i docs/order-saga.md.
---

### I-058 — Saga zamówienie–płatność

**Etykiety:** `backend` `P0` · **Estymata:** 12 h · **Zależności:** I-056, I-057, I-066, I-071

**Cel:** spójność między serwisami bez transakcji rozproszonych.

**Zadania:**
- [x] Konsument `payment.succeeded` → `PENDING_PAYMENT` → `PAID` → `CONFIRMED`
- [x] `payment.failed` opisuje próbę; nie anuluje zamówienia. Konsument `payment.expired` anuluje wyłącznie nadal nieopłacone zamówienie
- [x] Późno dostarczony sukces potwierdza faktycznie opłaconą sesję; brak anulowania po lokalnych 30 min i brak cofania sukcesu późniejszym błędem
- [x] Jeśli opóźnienie przekroczyło termin realizacji, płatność pozostaje PAID do ręcznej weryfikacji z powodem w historii; nie tworzymy dostaw w przeszłości ani fałszywego CANCELLED
- [x] `delivery.completed` z deliveryId i datą zapisuje CompletedDelivery + ProcessedEvent atomowo; DELIVERED po wszystkich różnych dniach zamówienia
- [x] **Idempotencja konsumentów** — tabela `ProcessedEvent` z `eventId`
- [x] Termin płatności pochodzi z Checkout Session; upływ terminu oznacza uzgodnienie w I-071, nie samodzielne anulowanie przez orders
- [x] MVP nie ma ręcznego anulowania aktywnego zamówienia/checkoutu; protokół anulowania i kompensacji dopiero z I-068
- [x] Plan nie jest zwalniany po wygaśnięciu zamówienia; nowy zakup wymaga nowego planu i walidacji
- [x] Publikacja `order.confirmed` i `order.cancelled`

**Kryteria akceptacji:**
- [x] To samo `payment.succeeded` dostarczone dwukrotnie → jedna zmiana stanu (test idempotencji)
- [x] Nieudana próba, potem sukces w tej samej sesji → CONFIRMED, bez przejściowego CANCELLED
- [x] Opóźniony webhook sukcesu nie przegrywa z lokalnym zegarem; utracony webhook rozstrzyga I-071
- [x] Powtórka delivery.completed lub inny eventId tego samego deliveryId/dnia nie zwiększa licznika dostaw
- [x] Pełna ścieżka: `order.created` → płatność → `CONFIRMED` działa end-to-end

> I-058 ukończone: atomowe statusy/historia/outbox/ProcessedEvent, walidacja
> aktualnego stanu payments, retry/DLQ i deduplikacja dostaw. Testy pokrywają
> utracony webhook z I-071, wyścigi, rollback i zaległy termin PAID.
> Rzeczywisty sandbox Stripe: Visa 4242 i odrzucona próba → ponowny sukces
> dały CONFIRMED; wygaszenie sesji dało CANCELLED. Zob. docs/order-saga.md.

---

### I-059 — API zarządzania zamówieniami (klient)

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-056

**Cel:** klient widzi i zarządza swoimi zamówieniami.

**Zadania:**
- [x] `GET /api/v1/orders` — lista z paginacją i filtrem po statusie
- [x] `GET /api/v1/orders/:id` — szczegóły z pozycjami pogrupowanymi po dniach dostawy
- [x] Brak ręcznej trasy cancel w MVP; tylko wygaśnięcie potwierdzone przez payments. Rozszerzenie I-068 definiuje anulowanie wraz z zamykaniem sesji/zwrotem
- [x] `requireOwnership` na wszystkich trasach
- [x] `GET /internal/orders/:id` — dla payments-service i delivery-service

**Kryteria akceptacji:**
- [x] Lista zwraca wyłącznie zamówienia zalogowanego użytkownika
- [x] Sam powrót ze Stripe nie zmienia statusu zamówienia; publiczna trasa anulowania pozostaje niedostępna w MVP
- [x] Próba dostępu do cudzego zamówienia → 403 (test IDOR)

> I-059 gotowe: lista filtruje userId z JWT także dla kont ADMIN; szczegóły
> i historia używają requireOwnership (z istniejącym wyjątkiem ADMIN).
> Dni i sloty mają porządek dostawy, dane pochodzą z zamrożonego zamówienia.
> Endpoint internal wymaga X-Service-Token i nie jest publikowany przez gateway.
> Testy obejmują paginację, filtr, IDOR, niepoprawne query, puste wyniki,
> brak ręcznego cancel oraz brak zmiany statusu przez parametry redirectu.
> To API; ekran listy/szczegółów klienta pozostaje w I-104.

---

### I-060 — Kody rabatowe

**Etykiety:** `backend` `P3` · **Estymata:** 5 h · **Zależności:** I-055

**Cel:** rabaty procentowe i kwotowe przy składaniu zamówienia.

**Zadania:**
- [x] Model `DiscountCode` (kod, typ, wartość, ważność, limit użyć, minimalna kwota)
- [x] `POST /api/v1/orders/validate-discount` — sprawdzenie przed złożeniem
- [x] **Naliczanie rabatu po stronie serwera** przy tworzeniu zamówienia
- [x] Zliczanie użyć, limit na użytkownika
- [x] CRUD kodów dla administratora

**Kryteria akceptacji:**
- [x] Wygasły kod → 400
- [x] Przekroczony limit użyć → 400
- [x] Rabat 100 % nie daje kwoty ujemnej ani zamówienia za 0 zł bez płatności

Ukończono 2026-11-25. Integracja potwierdziła obliczenia, limity przy
równoległych zamówieniach, zgodność kwoty w zdarzeniu i płatności oraz
idempotentne ponowienie. [Kody rabatowe](../../docs/orders-service.md#kody-rabatowe--i-060).

---

### I-061 — API administratora: zarządzanie zamówieniami

**Etykiety:** `backend` `P2` · **Estymata:** 5 h · **Zależności:** I-056

**Cel:** rozbudowany podgląd operacyjny; podstawowe przejścia statusów i prosty formularz istnieją już w P0 I-056.

**Zadania:**
- [x] `GET /api/v1/admin/orders` — lista z filtrami (status, data, użytkownik)
- [x] Rozbudowa interfejsu bazowego endpointu statusów z I-056, bez omijania zasad potwierdzenia płatności/dostaw i bez ręcznego cancel przed I-068
- [x] `GET /api/v1/admin/orders/stats` — liczba i wartość zamówień per dzień/status
- [x] Log audytowy operacji administracyjnych

**Kryteria akceptacji:**
- [x] Ręczna zmiana statusu respektuje maszynę stanów
- [x] Powód zmiany jest wymagany i zapisany w historii
- [x] CLIENT → 403

Ukończono 2026-11-25. Panel otwiera zamówienie z filtrowanej listy, pokazuje
statystyki i odświeża je po zmianie statusu. Test z PostgreSQL potwierdził
granice UTC, sumy, uprawnienia i wpis audytowy widoczny w historii.
[Panel zamówień](../../docs/orders-service.md#panel-i-statystyki-zamówień--i-061).

---

### I-062 — Zamówienia cykliczne (subskrypcje)

**Etykiety:** `backend` `P3` · **Estymata:** 4 h · **Zależności:** I-058

**Cel:** automatyczne odnawianie zamówienia co tydzień.

**Stan częściowy.** Serwis rekomendacji udostępnia wewnętrzne przygotowanie
planu odnowienia z limitem kwoty i trwałym kluczem powtórzenia. Serwis
zamówień przechowuje harmonogram i obsługuje decyzje właściciela o wstrzymaniu
lub anulowaniu. Przypomnienie poprzedza utworzenie zamówienia z 35 pozycjami i
limitem kwoty. W osobno włączanym trybie testowym Checkout zapisuje zakres
zgody i sprawdza powiązanie zapisanej metody z opłaconym zamówieniem. Do
aktywacji przez użytkownika pozostaje rozliczenie płatności za odnowienie
i przejście całej ścieżki od zgody do opłacenia kolejnego zamówienia.

**Zadania:**
- [x] Model `Subscription` (użytkownik, częstotliwość, aktywna, następne odnowienie)
- [x] Zadanie cykliczne generujące nowy plan i zamówienie
- [ ] Integracja ze Stripe Subscriptions lub ponowne obciążenie zapisanej metody płatności
- [x] `POST /api/v1/subscriptions/:id/pause` i `/cancel`
- [x] Powiadomienie e-mail 48 h przed odnowieniem

**Kryteria akceptacji:**
- [x] Aktywna subskrypcja generuje zamówienie w wyznaczonym terminie
- [x] Wstrzymana subskrypcja nie generuje zamówień
- [x] Anulowanie nie usuwa historii zamówień
