# EPIC-12 — Testy i wydajność

**Faza:** 6 (tydzień 17–18) · **Kamień milowy:** M5 · **Estymata:** ~54 h

**Cel epiku:** udokumentowana jakość systemu — pokrycie testami, testy obciążeniowe
z analizą wąskich gardeł i raport przed/po optymalizacji.

Podstawa: [../07-testy-i-wydajnosc.md](../07-testy-i-wydajnosc.md)

---

### I-120 — Infrastruktura testowa

**Etykiety:** `testing` `P0` · **Estymata:** 6 h · **Zależności:** I-007

**Zadania:**
- [ ] `docker-compose.test.yml` — izolowane Postgres i Redis na osobnych portach
- [ ] `libs/testing` — fabryki danych testowych (użytkownik, profil, posiłek, plan, zamówienie)
- [ ] Helper resetu bazy: `TRUNCATE ... RESTART IDENTITY CASCADE` między testami
- [ ] Helper uwierzytelniania w testach (generowanie tokenu dla roli)
- [ ] Mocki zewnętrznych API (`nock`): Stripe, SendGrid, Groq, ORS
- [ ] Konfiguracja Jest: projekty per serwis, wspólny `setupFiles`

**Kryteria akceptacji:**
- [ ] `npm test` uruchamia testy wszystkich serwisów jednym poleceniem
- [ ] Testy przechodzą **bez dostępu do internetu**
- [ ] Testy są niezależne — losowa kolejność wykonania nie psuje wyników
- [ ] Pełny przebieg < 5 min

---

### I-121 — Testy jednostkowe logiki domenowej

**Etykiety:** `testing` `P0` · **Estymata:** 12 h · **Zależności:** I-120

**Cel:** wysokie pokrycie modułów, w których błąd jest najkosztowniejszy.

**Zadania:**
- [ ] `nutrition-calculator` — min. 10 przypadków z ręcznie policzonymi wartościami
- [ ] `evaluatePlan` — wszystkie metryki na znanych przykładach
- [ ] `milp-optimizer` — instancja o znanym optimum, infeasible, timeout
- [ ] `genetic-optimizer` — operatory osobno, determinizm z seedem, monotoniczność fitness
- [ ] `content-based-filter` — filtrowanie alergenów, scoring, top-N
- [ ] `order-state-machine` — wszystkie przejścia legalne i nielegalne
- [ ] `route-optimizer` — NN i 2-opt na macierzach o znanym wyniku
- [ ] Testy właściwościowe (`fast-check`) dla solverów: brak alergenów, poprawność kategorii

**Kryteria akceptacji:**
- [ ] Pokrycie globalne ≥ 70 %
- [ ] **Pokrycie `src/services/optimizers/` ≥ 90 %**
- [ ] Testy właściwościowe: min. 200 przebiegów, zero naruszeń
- [ ] Progi pokrycia wymuszone w `jest.config.js` (CI blokuje spadek)

---

### I-122 — Testy integracyjne API

**Etykiety:** `testing` `P0` · **Estymata:** 10 h · **Zależności:** I-120

**Zadania:**
- [ ] Supertest dla wszystkich publicznych endpointów każdego serwisu
- [ ] Scenariusze pozytywne i negatywne (400, 401, 403, 404, 409, 422, 429)
- [ ] Testy przepływu zdarzeń: publikacja → konsumpcja → zmiana stanu
- [ ] Testy idempotencji konsumentów (to samo zdarzenie dwukrotnie)
- [ ] Testy wzorca outbox (zdarzenie zapisane mimo awarii Redis)
- [ ] Weryfikacja formatu odpowiedzi błędu (zgodność z konwencją)

**Kryteria akceptacji:**
- [ ] Każdy endpoint ma min. 1 test pozytywny i 1 negatywny
- [ ] Saga zamówienie→płatność przetestowana end-to-end
- [ ] Testy uruchamiane w CI na każdym PR

---

### I-123 — Testy end-to-end (Playwright)

**Etykiety:** `testing` `P2` · **Estymata:** 8 h · **Zależności:** I-103

**Zadania:**
- [ ] Konfiguracja Playwright + uruchamianie pełnego stosu w Dockerze
- [ ] Ścieżka 1: rejestracja → profil → generowanie planu → widok planu
- [ ] Ścieżka 2: plan → zamówienie → płatność (mock) → potwierdzenie
- [ ] Ścieżka 3: logowanie admina → dodanie posiłku → widoczność w menu
- [ ] Zrzuty ekranu przy niepowodzeniu, nagranie wideo
- [ ] Uruchamianie w CI (nocne, nie na każdym PR — zbyt wolne)

**Kryteria akceptacji:**
- [ ] Wszystkie 3 ścieżki przechodzą na czystym środowisku
- [ ] Testy stabilne (10 kolejnych przebiegów bez losowych niepowodzeń)
- [ ] Nagrania z przebiegów nadają się na demo obrony

---

### I-124 — Scenariusze k6

**Etykiety:** `testing` `P1` · **Estymata:** 8 h · **Zależności:** I-122

**Zadania:**
- [ ] `load-tests/smoke.js` — 1 VU, 1 min (uruchamiany w CI)
- [ ] `load-tests/load.js` — ramp do 100 VU, plateau 10 min
- [ ] `load-tests/stress.js` — ramp do 500 VU stopniami
- [ ] `load-tests/spike.js` — 10 → 1000 VU w 30 s
- [ ] Realistyczny scenariusz użytkownika: logowanie → menu → plan → zamówienie
- [ ] **Osobne tagowanie endpointów tanich i drogich** (progi nie mogą być uśrednione)
- [ ] Progi: `p(95)<500`, `generatePlan p(95)<3000`, `http_req_failed rate<0.01`
- [ ] **Wszystkie zewnętrzne API w trybie mock** (`STRIPE_MOCK`, `GROQ_MOCK`, `ORS_MOCK`)
- [ ] Skrypt przygotowujący dane testowe (pula użytkowników)

**Kryteria akceptacji:**
- [ ] Testy nie wywołują żadnego zewnętrznego API (weryfikacja licznikiem)
- [ ] Smoke test w CI przechodzi
- [ ] Wyniki eksportowane do JSON i wykresów

---

### I-125 — Analiza wydajności i optymalizacja

**Etykiety:** `testing` `P1` · **Estymata:** 6 h · **Zależności:** I-124

**Cel:** zmierzona poprawa wydajności — rozdział pracy z porównaniem przed/po.

**Zadania:**
- [ ] Uruchomienie pełnego zestawu k6 → **raport bazowy (przed)**
- [ ] Zbieranie metryk systemowych równolegle (`docker stats` per kontener)
- [ ] Identyfikacja wąskich gardeł: wolne zapytania (`pg_stat_statements`), N+1, blokowanie event loopa
- [ ] Optymalizacje: brakujące indeksy, cache Redis, `connection_limit` w Prisma, `worker_threads` dla solvera
- [ ] Ponowne uruchomienie k6 → **raport po**
- [ ] Tabela i wykres porównawczy przed/po per endpoint

**Kryteria akceptacji:**
- [ ] p95 < 500 ms przy 200 VU dla endpointów CRUD
- [ ] p95 < 3 s dla generowania planu
- [ ] Udokumentowane min. 3 zidentyfikowane i naprawione wąskie gardła
- [ ] Wykres przed/po gotowy do pracy

---

### I-126 — Obserwowalność

**Etykiety:** `infra` `P3` · **Estymata:** 6 h · **Zależności:** I-005

**Zadania:**
- [ ] `prom-client` w każdym serwisie → `GET /metrics`
- [ ] Metryki: liczba żądań, latencja (histogram), błędy, czas solvera, długość kolejki outbox
- [ ] Prometheus + Grafana w `docker-compose.override.yml`
- [ ] Dashboard: RPS, latencja p50/p95/p99, wskaźnik błędów, czas generowania planu
- [ ] Alerty (opcjonalnie): wskaźnik błędów > 5 %, p95 > 1 s

**Kryteria akceptacji:**
- [ ] Grafana pokazuje dane ze wszystkich serwisów
- [ ] Dashboard eksportowalny do JSON (w repo)
- [ ] Wykres z okresu testów k6 nadaje się do pracy

---

### I-127 — Testy odporności (chaos)

**Etykiety:** `testing` `P3` · **Estymata:** 4 h · **Zależności:** I-122

**Cel:** weryfikacja, że architektura znosi awarie pojedynczych komponentów.

**Zadania:**
- [ ] Wyłączenie menu-service → generowanie planu zwraca 503, reszta działa
- [ ] Wyłączenie Redis → serwisy działają bez cache, zdarzenia w outboxie
- [ ] Wyłączenie recommendations-service → menu i zamówienia dostępne
- [ ] Niedostępność Groq → czat 503, reszta bez zmian
- [ ] Restart bazy → serwisy odzyskują połączenie automatycznie
- [ ] Dokumentacja zachowań w `docs/resilience.md`

**Kryteria akceptacji:**
- [ ] Awaria jednego serwisu nie kaskaduje na cały system
- [ ] Żaden scenariusz nie kończy się utratą danych
- [ ] Po przywróceniu komponentu system wraca do normalnego działania bez ręcznej ingerencji
