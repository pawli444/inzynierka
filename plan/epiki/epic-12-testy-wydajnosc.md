# EPIC-12 - Testy i wydajność

**Faza:** 0–6 (praca ciągła, przegląd w tyg. 38–40) · **Kamień milowy:** M5 · **Estymata:** ~60 h

**Cel epiku:** udokumentowana jakość systemu - pokrycie testami, testy obciążeniowe
z analizą wąskich gardeł i raport przed/po optymalizacji.

Podstawa: [../07-testy-i-wydajnosc.md](../07-testy-i-wydajnosc.md)

I-120 zaczyna się w fazie 0. I-121/I-122 rozwijaj przy każdej funkcji; końcowa faza
obejmuje przegląd, uzupełnienia i pomiary, nie odkładanie wszystkich testów na koniec.

---

### I-120 - Infrastruktura testowa

**Etykiety:** `testing` `P0` · **Estymata:** 6 h · **Zależności:** I-001, I-002

**Zadania:**
- [x] `docker-compose.test.yml` - izolowane Postgres i Redis na osobnych portach
- [x] `libs/testing` - fabryki danych testowych (użytkownik, profil, posiłek, plan, zamówienie)
- [x] Helper resetu bazy: `TRUNCATE ... RESTART IDENTITY CASCADE` między testami
- [x] Helper uwierzytelniania w testach (generowanie tokenu dla roli)
- [x] Mocki zewnętrznych integracji: `nock` dla HTTP Stripe/Groq/ORS; klient SMTP Nodemailer dla SendGrid oraz lokalny Mailpit
- [x] Konfiguracja Jest: projekty per serwis, wspólny `setupFiles`

**Kryteria akceptacji:**
- [x] `npm test` uruchamia testy wszystkich serwisów jednym poleceniem
- [x] Testy przechodzą **bez dostępu do internetu**
- [x] Testy są niezależne - losowa kolejność wykonania nie psuje wyników
- [x] Pełny przebieg < 5 min

> Ukończono 2026-11-16. Dodano `libs/testing`, projekty Jest per serwis i wspólny
> setup, automatyczne świeże środowisko Docker bez publikowanych portów i bez
> Internetu podczas wykonywania testów. Usunięto zależności przypadków auth,
> profilu, SMTP, audytu haseł i płatności od wcześniejszych testów.
> Dwa pełne przebiegi z seedami 1201 i 1202: 75 zestawów, 668/668 testów każdy,
> 143 s i 139 s czasu Jest; oba posprzątały własne środowisko.
> Pierwsza budowa zależności jest przygotowaniem wymagającym sieci; osobno
> zapisano jej czas. Przebieg z gotowym cache wraz z przygotowaniem trwał ok. 193 s
> przed sprzątaniem. Przeszły także 82 testy frontendu i jego build, lint oraz TS.
> [Instrukcja i zakres](../../testing/README.md),
> [wyniki weryfikacji](../../testing/verification-2026-11-16.md).
> I-121 i dalsze zadania zachowują oddzielne statusy; workflow pozostają wyłączone.

---

### I-121 - Testy jednostkowe logiki domenowej

**Etykiety:** `testing` `P0` · **Estymata:** 12 h · **Zależności:** I-120

**Cel:** wysokie pokrycie modułów, w których błąd jest najkosztowniejszy.

**Zadania:**
- [x] `nutrition-calculator` - min. 10 przypadków z ręcznie policzonymi wartościami
- [x] `evaluatePlan` - wszystkie metryki na znanych przykładach
- [x] `milp-optimizer` - instancja o znanym optimum, infeasible, timeout
- [x] `genetic-optimizer` - operatory, seed ze stałym budżetem generacji, elityzm według porządku dopuszczalności i Z
- [x] `content-based-filter` - filtrowanie alergenów, scoring, top-N
- [x] `order-state-machine` - wszystkie przejścia legalne i nielegalne
- [x] `route-optimizer` - NN na znanych macierzach; testy 2-opt dopiero z opcjonalnym I-088
- [x] Testy właściwościowe (`fast-check`) dla solverów: brak alergenów, poprawność kategorii

**Kryteria akceptacji:**
- [x] Pokrycie globalne ≥ 70 %
- [x] **Pokrycie `services/recommendations-service/src/optimizers/` ≥ 90 %**
- [x] Testy właściwościowe: min. 200 przebiegów, zero naruszeń
- [x] Progi pokrycia wymuszone w `jest.config.ts` przez lokalne `npm run test:coverage`; CI wyłączone na polecenie użytkownika

> Ukończono 2026-11-17. Dodano 122 testy: kompletną macierz 64 przejść stanów,
> walidację i przypadki brzegowe optymalizatorów, protokoły workerów oraz
> 600 losowanych, znanych jako dopuszczalne instancji Greedy/MILP/GA (fast-check).
> Wykonano istniejące regresje kalkulatora, metryk, CBF, optimum MILP, GA i NN.
> Pełny izolowany przebieg: 790/790 testów, 80 zestawów, 124 s czasu Jest.
> Pokrycie linii: globalnie 89,85%, optymalizatory 98,98%; progi przechodzą.
> Przypadkowo niepełny zestaw jest odrzucany mimo poprawnych 14/14 testów.
> CI nie włączono zgodnie z wcześniejszą decyzją użytkownika.
> [Zakres, metryki i dowody](../../testing/coverage-I121.md).

---

### I-122 - Testy integracyjne API

**Etykiety:** `testing` `P0` · **Estymata:** 10 h · **Zależności:** I-120

**Zadania:**
- [x] Supertest dla wszystkich zrealizowanych publicznych endpointów w wybranym zakresie
- [x] Scenariusze pozytywne i negatywne (400, 401, 403, 404, 409, 422, 429)
- [x] Testy przepływu zdarzeń: publikacja → konsumpcja → zmiana stanu
- [x] Testy idempotencji konsumentów (to samo zdarzenie dwukrotnie)
- [x] Testy wzorca outbox (zdarzenie zapisane mimo awarii Redis)
- [x] Test Streams: odbiorca offline, crash po transakcji przed XACK, odzyskanie pending i brak podwójnego efektu
- [x] Weryfikacja formatu odpowiedzi błędu (zgodność z konwencją)

**Kryteria akceptacji:**
- [x] Każdy endpoint ma min. 1 test pozytywny i 1 negatywny
- [x] Saga zamówienie→płatność przetestowana end-to-end
- [x] Testy i bramka API uruchamiane lokalnie przez `npm test` / `npm run test:integration`; CI wyłączone na polecenie użytkownika

> Ukończono 2026-11-17. Rzeczywiste wywołania Supertest potwierdzają 64/64
> operacje `/api/v1`: każda ma odpowiedź 2xx i negatywną 4xx. Raport odrzuca
> odpowiedzi atrapy upstreamu/gatewaya oraz brakujące pola wspólnego błędu.
> Dodano dziewięć scenariuszy API, pozytywny odczyt własnej rozmowy AI oraz
> test obserwatora i prywatności raportu. Rozszerzono test crash-before-XACK
> o rzeczywiste XAUTOCLAIM po 60 s bez czekania, zmianę właściciela PEL i brak
> powielenia efektu biznesowego. Pełny przebieg: 803/803 testy, wszystkie progi
> I-121 przechodzą. CI pozostaje wyłączone zgodnie z decyzją użytkownika.
> [Metoda, zakres i dowody](../../testing/api-I122.md).

---

### I-123 - Testy end-to-end (Playwright)

**Etykiety:** `testing` `P2` · **Estymata:** 8 h · **Zależności:** I-103

**Zadania:**
- [x] Konfiguracja Playwright + uruchamianie pełnego stosu w Dockerze
- [x] Ścieżka 1: rejestracja → profil → generowanie planu → widok planu
- [x] Ścieżka 2: plan → zamówienie → płatność (mock) → potwierdzenie
- [x] Ścieżka 3: logowanie admina → dodanie posiłku → widoczność w menu
- [x] Zrzuty ekranu przy niepowodzeniu, nagranie wideo
- [x] Pełna seria uruchamiana lokalnie; nocne CI wyłączone zgodnie z decyzją użytkownika

**Kryteria akceptacji:**
- [x] Wszystkie 3 ścieżki przechodzą na czystym środowisku
- [x] Testy stabilne (10 kolejnych przebiegów bez losowych niepowodzeń)
- [x] Nagrania z przebiegów nadają się na demo obrony

> Ukończono 2026-11-17. Dziesięć nowych środowisk Docker: 30/30 testów,
> zero ponowień, pominięć i niestabilnych wyników. Każda runda uruchamia osiem
> prawdziwych usług, migracje i workery. Stripe zastępuje lokalne HTTPS wraz
> z podpisanym webhookiem; odpowiedzi API aplikacji nie są podmieniane.
> Zweryfikowano 30 nagrań 1440×900 oraz artefakty błędu z przebiegu diagnostycznego.
> Seria trwała 11,63 min bez przygotowania; samo Playwright 213,67 s łącznie.
> Przed użyciem obrazów potwierdzono SHA-256 371 plików źródłowych.
> Po serii nie pozostały kontenery testowe, obraz przeglądarki ani cache budowania.
> Dodano kontrolę fizycznego wolnego miejsca na C: i pojedynczą budowę na serię.
> CI pozostaje wyłączone. [Instrukcja i zakres](../../testing/e2e-I123.md),
> [raport](../../testing/reports/i123-e2e-final.json).

---

### I-124 - Scenariusze k6

**Etykiety:** `testing` `P0` · **Estymata:** 8 h · **Zależności:** I-122

**Zadania:**
- [x] `load-tests/smoke.ts` - 1 VU, 1 min (lokalnie; CI wyłączone na polecenie użytkownika)
- [x] `load-tests/load.ts` - CRUD do 100 VU, plateau 10 min; osobne `generate.ts` dla 1, potem 2/4 równoległych generacji
- [x] `load-tests/stress.ts` - ramp do 500 VU stopniami
- [x] `load-tests/spike.ts` - 10 → 1000 VU w 30 s
- [x] Realistyczny scenariusz użytkownika: logowanie → menu → plan → zamówienie
- [x] **Osobne tagowanie endpointów tanich i drogich** (progi nie mogą być uśrednione)
- [x] Progi oddzielne: CRUD p95<500 ms przy 100 VU; generacja cel p95<3 s przy 1 VU, bez ogólnego progu CRUD na solver
- [x] Izolacja integracji: lokalny Stripe HTTPS dla SDK, `ORS_MOCK`, e-mail `noop`, Groq wyłączony; obie sieci Docker internal i liczniki prób HTTP
- [x] Skrypt przygotowujący dane testowe (pula użytkowników)
- [x] Sprzęt, limity kontenerów, cache cold/warm, RPS, liczba workerów i izolowany profil limitów opisane w raporcie

**Kryteria akceptacji:**
- [x] Testy nie wywołują żadnego zewnętrznego API (weryfikacja licznikiem)
- [x] Lokalny smoke przechodzi; CI pozostaje wyłączone zgodnie z decyzją użytkownika
- [x] Wyniki eksportowane do JSON i wykresów

> Ukończono 2026-11-17. K6 2.4.0, pięć profili i warianty generacji 1/2/4,
> osobne tagi i progi CRUD/solver/auth. Pełny minutowy smoke: 11 iteracji,
> 55 żądań, 77/77 sprawdzeń, 0% błędów i zero prób zewnętrznych API.
> Sprawdzono zasiew 1000 kont oraz kontrakty CRUD i dwóch generacji na trzech VU;
> nie jest to wykonanie spike 1000 VU. Warm cache ma dwa rzeczywiste trafienia,
> zero chybień po opróżnieniu kolejek unieważniania. Dane mają deterministyczne
> identyfikatory i taki sam hash w niezależnych środowiskach. Przeszło 235 testów
> dwóch usług, TS i lint; prawdziwe obrazy odrzucają profil load w produkcji.
> Zapisano JSON, wykres i limity zasobów; środowiska oraz cache posprzątane.
> Generacja w smoke ma p95 4,38 s, więc cel 3 s nie jest zaliczony. Pełne pomiary
> i porównanie przed/po są w I-125, którego statusu nie zmieniono.
> [Instrukcja](../../load-tests/README.md), [wyniki](../../testing/load-I124.md).

---

### I-125 - Analiza wydajności i optymalizacja

**Etykiety:** `testing` `P0` · **Estymata:** 6 h · **Zależności:** I-124

**Cel:** zmierzona poprawa wydajności - rozdział pracy z porównaniem przed/po.

**Zadania:**
- [x] Uruchomienie pełnego zestawu k6 → **raport bazowy (przed)**
- [x] Zbieranie metryk systemowych równolegle (`docker stats` per kontener)
- [x] Identyfikacja wąskich gardeł: wolne zapytania (`pg_stat_statements`), N+1, blokowanie event loopa
- [x] Optymalizacje wynikające z diagnozy: model MILP HTTP, kolejka solverów, cache klucza JWT i limity proxy; ocena indeksów, cache Redis, limitów Prisma i workerów
- [x] Ponowne uruchomienie k6 → **raport po**
- [x] Tabela i wykres porównawczy przed/po per endpoint

**Kryteria akceptacji:**
- [x] Zmierzone p95 przy 100 VU CRUD oraz osobno generacji 1 VU; cele i ewentualne odstępstwa opisane
- [x] Testy 2/4 generacji i stress 200/500 VU pokazują granicę wydajności, bez ukrywania timeoutów
- [x] Zidentyfikowane wąskie gardła i sensowne poprawki udokumentowane, bez wymuszania konkretnej liczby usterek
- [x] Wykres przed/po gotowy do pracy

> Ukończono 2026-11-18: osiem profili przed i osiem po, przy identycznym
> protokole, danych i limitach zasobów. Generacja 1 VU: p95 186/175 ms
> zamiast 4271/4218 ms; 4 VU: 584 poprawne plany bez błędów zamiast 23/122
> timeoutów. Z i odchylenia kalorii/makro zmalały w mierzonej instancji,
> koszt wzrósł. CRUD: p95 plateau 491 ms zamiast 402 ms, zapis profilu
> 528 ms; regresję opisano, nie deklaruje się przyspieszenia CRUD.
> Stress 500 VU: zero błędów, p95 2,57 s. Spike 1000 VU nadal FAIL:
> 888 timeoutów (3,70%). Model dziennych jadłospisów ma niezależne C1–C9,
> status FEASIBLE i powrót do pierwotnego MILP; I-039 bez zmian.
> 844 testy / 86 zestawów / 64 endpointy oraz 43 późniejsze testy, TS i lint
> przeszły. Próbę z równoległą grą zachowano osobno, pojedyncze EOF
> docker stats pozostają jawne. Nie dodawano indeksów ani nie zmieniano
> limitów Prisma bez uzasadnienia; cache Redis i workery już istniały.
> Trzy wykresy PNG/SVG i tabela per endpoint są gotowe. CI pozostaje wyłączone.
> [Raport i ograniczenia](../../testing/performance-I125.md),
> [tabele przed/po](../../testing/reports/i125/measurements.md).

---

### I-126 - Obserwowalność

**Etykiety:** `infra` `P3` · **Estymata:** 6 h · **Zależności:** I-005

**Zadania:**
- [x] Klient Prometheus (`@prometheus-io/client`, oficjalny następca wycofanego `prom-client`) w każdym serwisie → `GET /metrics`
- [x] Metryki: liczba żądań, latencja (histogram), błędy, czas solvera, długość kolejki outbox
- [x] Prometheus + Grafana w `docker-compose.override.yml`
- [x] Dashboard: RPS, latencja p50/p95/p99, wskaźnik błędów, czas generowania planu
- [x] Alerty w Prometheusie: udział odpowiedzi HTTP 5xx > 5 %, p95 > 1 s

**Kryteria akceptacji:**
- [x] Grafana pokazuje dane ze wszystkich serwisów
- [x] Dashboard eksportowalny do JSON (w repo)
- [x] Wykres z okresu testów k6 nadaje się do pracy

> Ukończono 2026-11-18: chronione `/metrics` w ośmiu aplikacjach, osobne
> rejestry i etykiety bez danych użytkowników. Outbox mierzą rzeczywiści
> producenci; awaria bazy daje NaN i wskaźnik błędu odczytu. Solver raportuje
> czas ścienny każdej próby. Opcjonalny profil Compose ma limity zasobów,
> retencję 24 h / 128 MB i lokalne sekrety; nie wymaga nowych kluczy API.
> Dashboard ma dziewięć paneli. Smoke: 200 żądań, 40 planów, 320 sprawdzeń,
> bez błędów; 8/8 targetów i osiem ramek danych z API Grafany.
> Pełny run: 858 testów / 88 zestawów / 64 endpointy, TS i lint zaliczone.
> Wykres PNG/SVG z okresu k6 zapisany. Środowiska usunięte, dane deweloperskie
> zachowane. Alerty lokalne sprawdzono w `promtool` na ruchu prawidłowym,
> braku ruchu, wysokim udziale HTTP 5xx i opóźnionych odpowiedziach.
> [Instrukcja i wyniki](../../testing/observability-I126.md).

---

### I-127 - Testy odporności (chaos)

**Etykiety:** `testing` `P3` · **Estymata:** 4 h · **Zależności:** I-122

**Cel:** weryfikacja, że architektura znosi awarie pojedynczych komponentów.

**Zadania:**
- [x] Wyłączenie menu-service → generowanie planu zwraca 503, reszta działa
- [x] Wyłączenie Redis → pominięcie cache, zdarzenia w outboxie, operacje wymagające ochrony limitami zwracają 503 zgodnie z §2.8; po powrocie konsumenci wznawiają obsługę
- [x] Wyłączenie recommendations-service → menu i zamówienia dostępne
- [x] Niedostępność Groq → czat 503, reszta bez zmian
- [x] Restart bazy → serwisy odzyskują połączenie automatycznie
- [x] Dokumentacja zachowań w `docs/resilience.md`

**Kryteria akceptacji:**
- [x] Awaria jednego serwisu nie kaskaduje na cały system
- [x] Żaden scenariusz nie kończy się utratą danych
- [x] Po przywróceniu komponentu system wraca do normalnego działania bez ręcznej ingerencji

> Ukończono 2026-11-18: pięć kontrolowanych awarii na osobnym stosie,
> z rzeczywistymi klientami HTTPS i produkcyjnymi limitami. Potwierdzono
> lokalny fallback AI/generatora oraz 503 dla logowania/Checkout bez Redis,
> PENDING → PUBLISHED, jedno potwierdzenie zamówienia i siedem dostaw.
> Restart PostgreSQL zachował dane kontrolne siedmiu baz i procesy aplikacji.
> Poprawiono timeout Redis w users oraz obsługę błędów idle pg.Pool w
> notifications/delivery. 66 testów celowanych, TS i lint przeszły.
> Dwie niezaliczone próby zachowano z opisem; końcowy run zaliczony.
> [Zakres i ograniczenia](../../docs/resilience.md),
> [raport końcowy](../../testing/reports/resilience-I127-281a1ffb.json).
