# 05. Plan wdrożenia

Plan zachowuje siedem mikroserwisów, doradcę AI i porównanie MILP/GA. Podstawą
harmonogramu jest suma estymat zadań, a nie założenie, że całość zmieści się w semestrze.
Estymaty są orientacyjne; po pierwszych kilku zadaniach przelicz je według własnego tempa.

**Wariant roboczy: 44 tygodnie przy 18 h/tydzień**, czyli 792 h dostępnego czasu.
Zakres obowiązkowy to P0 + P1; do jego estymaty dolicz co najmniej 20% na naukę,
integrację i poprawki. Aktualne sumy są w [backlogu](epiki/README.md).
Przy 15 lub 20 h/tydzień przelicz czas jako `(estymata × 1,20) / godziny tygodniowo`.
20 tygodni przy 15–20 h daje tylko 300–400 h: nie deklarujemy pełnego MVP w tym budżecie.
Jeśli termin jest sztywny, zmiana obowiązkowego zakresu wymaga uzgodnienia z promotorem.

## 5.1. Sposób pracy i kolejność

Buduj działającymi fragmentami: API funkcji → odpowiadający ekran → test → demonstracja.
Numer epiku grupuje temat, ale nie oznacza, że musisz skończyć cały epik przed następnym.
Przykład: I-010/I-011 oraz I-095/I-096 tworzą wspólnie pierwsze działające logowanie.
Reset hasła I-016 poczeka na transport e-mail I-075, bez blokowania profilu i menu.

- Wybieraj zadanie dopiero po wykonaniu jego zależności; P0 ma pierwszeństwo przy remisie.
- E10 (frontend), E11 (bezpieczeństwo), E12 (testy) oraz dokumentacja działają przez cały projekt.
- Tygodnie poniżej oznaczają plan pracy, nie obowiązek wykonywania opcjonalnych P2/P3.
- Estymaty E11/E12 obejmują przygotowanie narzędzi, uzupełnianie i końcowy przegląd.
  Testy funkcji powstają przy jej implementacji; nie pisz ich drugi raz w końcowej fazie.
- Zacznij zbieranie danych menu w fazie 0; import i walidację zamknij przed optymalizacją.
- Po każdej fazie system uruchamia się przez Docker Compose i ma działającą demonstrację.

## 5.2. Fazy

### Faza 0 — Fundament (tydzień 1–3)

- I-001…I-006: monorepo TypeScript, Node.js 24 LTS, Docker, wspólne biblioteki i gateway.
- Kontrakty DTO/OpenAPI i routing według dokumentu 02, zamiast niezależnych nazw tras.
- Redis Streams: adapter, grupy, potwierdzenia, odzyskiwanie pending i retry/DLQ.
- Początek I-120: narzędzia testowe i prawdziwy Redis do testowania dostarczenia zdarzeń.
- I-008: podstawowe polecenia operacyjne; seed/benchmark nie są ukończone, dopóki nie mają implementacji.
- Projekt CSV i dokumentowanie źródeł danych, bez czekania na pełny interfejs.

**M0:** gateway + pierwszy serwis + bazy startują, działają endpointy health oraz lokalne polecenia weryfikacji.

### Faza 1 — Konto, profil i katalog (tydzień 4–11)

- I-010/I-011/I-017: logowanie, odświeżanie sesji, podstawowa ochrona logowania.
- I-012…I-015: kalkulator, profil 18+, restrykcje, adresy; MVP ma 5 posiłków dziennie.
- I-020…I-024: modele, CRUD, dane startowe min. 160 posiłków (docelowo 300), walidacja.
- I-095…I-098 i podstawowe I-105: logowanie, kreator profilu, menu, panel CRUD posiłków.
- Początek I-106 i audytów E11: błędy, kontrola dostępu, sesje i walidacja.

**M1:** użytkownik rejestruje się, zapisuje profil i restrykcje, przegląda menu;
administrator zarządza posiłkami. Dane przechodzą walidację i mają reprezentatywne
wykonalne przykłady; znane są także przykłady niewykonalne.

### Faza 2 — Optymalizacja i doradca AI (tydzień 12–23)

1. I-030: niezależny ewaluator, wspólne C1–C9, Z i normalizacja.
2. I-031/I-032: baseline i filtrowanie; brak historii zamówień nie blokuje generacji.
3. I-033/I-034/I-035: MILP, GA i wybór strategii, worker oraz kontrolowane limity czasu.
4. I-045/I-046/I-051 i I-100: generacja, błędy, prezentacja i akceptacja poprawnego planu.
5. I-036: infrastruktura benchmarku i pilotaż; I-038: strojenie tylko na tuning.
6. I-038 kalibruje też wspólne wagi wyłącznie na tuning. I-037 przygotowuje generator raportu; I-039 wykonuje finalne badanie na evaluation
   narzędziem z I-036 przy 10 s oraz osobno 4 s; I-040 wybiera metodę dla budżetu aplikacyjnego.
7. I-048/I-049/I-102: doradca AI z zabezpieczeniami i ograniczeniem przekazywanych danych.

**M2:** użytkownik dostaje poprawny plan albo konkretny błąd, może go zaakceptować
i porozmawiać z AI. Istnieje rzetelny raport porównawczy. Cel typowego p95 generacji
wynosi 3 s; cały request ma limit 8 s i nie akceptuje naruszeń C1–C9.

I-045 można integrować przed końcowym badaniem; I-040 ustawia później zwycięską
strategię domyślną. Zapisuj wyniki negatywne i brak istotnych różnic bez dobierania
scenariuszy pod oczekiwanego zwycięzcę.

### Faza 3 — Zamówienie, płatność i e-mail (tydzień 24–32)

- I-055/I-056/I-057: świeżo zweryfikowany plan, idempotentne zamówienie, podstawowe statusy admina, outbox i replay.
- I-065/I-066/I-067/I-071: jedna sesja Stripe na zamówienie, podpis webhooka, atomowy zapis i uzgadnianie nierozstrzygniętych sesji.
- I-058: obsługa zdarzeń płatności przez Streams, idempotentne przejścia zamówienia.
- I-075…I-078: transport, szablony i trwała kolejka e-mail; lokalnie Mailpit.
- I-016 po I-075: reset hasła. I-069: mock płatności do testów lokalnych i k6.
- I-103/I-104: akceptacja planu, adres, płatność, wynik i podstawowa historia zamówień.
- Testy odbiorcy offline, crash przed XACK, pełnego replay Redis, dwóch zamówień na plan i nieudanej próby płatności zakończonej sukcesem.

**M3:** płatność testowa zmienia zamówienie i tworzy e-mail; awaria odbiorcy nie gubi
informacji o płatności. Minimum jednej rzeczywistej próby SendGrid przed zamknięciem
integracji; nie zakładamy stałego darmowego planu. Kupony, subskrypcje i zwroty po
opłaceniu są rozszerzeniami, nie zależnościami podstawowego checkoutu. Ręczne anulowanie
aktywnej sesji również pozostaje rozszerzeniem; cancel_url jedynie wraca do aplikacji.

### Faza 4 — Dostawy (tydzień 33–35)

- I-085/I-086: dostawy z zamówienia, geokodowanie jego migawki adresu, macierz ORS i cache.
- I-087/I-089: nearest neighbor, API oraz prosty widok kuriera bez mapy.
- Jeden kurier i jedna trasa dziennie; liczba punktów zgodna z limitem konta ORS.
- Co najmniej jedna rzeczywista próba ORS; powtarzalne testy używają mocka.

**M4:** administrator generuje trasę, kurier widzi przystanki i oznacza realizację,
a status zamówienia uwzględnia zakończone dostawy.

### Faza 5 — Domknięcie interfejsu (tydzień 36–37)

- Domknięcie I-106/I-107: błędy, stany puste, klawiatura, wersja mobilna.
- Sprawdzenie całej ścieżki użytkownika i podstawowego panelu administratora.
- Rozbudowane panele, mapa i re-optymalizacja nie są warunkiem tej fazy.

### Faza 6 — Końcowa weryfikacja jakości (tydzień 38–40)

- Domknięcie E11: kontrola dostępu, sesje, rate limiting, walidacja, ZAP i raport poprawek.
- Domknięcie I-121/I-122 i I-124/I-125: pokrycie, integracja, k6 i pomiary przed/po.
- CRUD: cel p95 <500 ms przy 100 VU. Generowanie: osobny pomiar i test 1/2/4 równoległych operacji.
- Mierz CPU/RAM i faktyczną granicę wydajności; 200/500 VU to test przeciążenia, nie obietnica pojemności.

**M5:** raporty bezpieczeństwa i wydajności, brak nierozwiązanych High/Critical,
wszystkie odstępstwa od celów wydajności opisane. Testy nie wywołują płatnych API.

### Faza 7 — Dokumentacja i demonstracja (tydzień 41–44)

- I-130: konfiguracja zbliżona do produkcyjnej z TLS i backupem; można ją sprawdzić lokalnie.
- I-132: analiza kosztów z podaną datą i założeniami, wariant chmurowy może być wyliczeniem.
- I-133…I-136: końcowy przegląd OpenAPI, diagramów, README i materiałów zbieranych przez cały projekt.
- I-137: próbne demo i nagranie zapasowe.
- I-131 (deployment online) tylko jako osobne rozszerzenie P2; nie blokuje pracy ani demo lokalnego.

**M6:** kompletna dokumentacja, wyniki badania, lokalne demo i plan awaryjny.

## 5.3. Harmonogram i kamienie milowe

| Tygodnie | Faza | Kamień milowy |
|---|---|---|
| 1–3 | 0 — Fundament | M0: Docker, gateway, wspólne biblioteki, lokalna weryfikacja |
| 4–11 | 1 — Konto i katalog | M1: profil, restrykcje, menu, sprawdzone dane |
| 12–23 | 2 — Optymalizacja i AI | M2: poprawny plan, akceptacja, AI i raport badawczy |
| 24–32 | 3 — Zamówienia | M3: zamówienie, Stripe, e-mail, odporna komunikacja |
| 33–35 | 4 — Dostawy | M4: ORS, trasa i podstawowa obsługa kuriera |
| 36–37 | 5 — Interfejs | Ukończona podstawowa ścieżka i stany graniczne |
| 38–40 | 6 — Weryfikacja | M5: raporty ZAP i k6, usunięte błędy |
| 41–44 | 7 — Dokumentacja | M6: materiały pracy, instrukcja i próbne demo |

To harmonogram od początku projektu, bez oceny aktualnego stanu kodu. Wykonanych
zadań nie realizujesz ponownie; po ich weryfikacji planujesz tylko pozostały nakład.

## 5.4. Rejestr ryzyk

| Ryzyko | Działanie |
|---|---|
| Niedoszacowanie czasu i nauka nowych narzędzi | Co najmniej 20% rezerwy, podsumowanie faktycznych godzin co 2 tygodnie |
| Niekompletne dane lub brak wykonalnych przykładów | Wczesny CSV, I-023 przed E04, znane poprawne plany i znany przypadek niewykonalny |
| Solver przekracza czas | Worker, całkowity deadline, ograniczona współbieżność, ewaluator wyniku |
| Limity/ceny usług zewnętrznych | Mocki w testach, konfigurowalne limity, źródła i daty, budżet rzeczywistych prób |
| Zagubienie lub duplikacja zdarzenia | Outbox, Streams, grupy, ACK po transakcji, idempotencja, DLQ i testy restartu |
| Za duży zakres | Odkładanie P2/P3; zmiana siedmiu serwisów/AI/badania wyłącznie po uzgodnieniu wymagań |
| Brak różnic w badaniu | Rzetelny wynik i analiza ograniczeń; brak wymuszania potwierdzenia hipotez |
| Utrata danych | Git, kopie bazy, surowe wyniki i odtworzenie środowiska |

## 5.5. Definicja ukończenia

- Kod TypeScript przechodzi sprawdzenie typów, lint i build.
- Logika ma odpowiednie testy; endpoint ma sprawdzoną walidację, dostęp i kontrakt OpenAPI.
- Wynik solvera spełnia C1–C9 albo operacja zwraca udokumentowany błąd.
- Efekty zdarzeń są idempotentne, a krytyczne publikacje korzystają z outboxu.
- Zmienne konfiguracji są opisane w `.env.example`; rzeczywiste sekrety nie trafiają do repo.
- Funkcja startuje w Dockerze i ma obsługę ładowania/błędów w swoim ekranie, jeśli jest potrzebny.
- Kryteria akceptacji są sprawdzone, a nie tylko odhaczone po utworzeniu pliku.

## 5.6. Co odkładać, gdy brakuje czasu

1. P3: subskrypcje, kupony, mapa, rozbudowane statystyki i dodatkowe warianty algorytmów.
2. P2: 2-opt, re-optymalizacja posiłku, panele dodatkowe, pełne E2E i deployment online.
3. Jeżeli P0+P1 nadal nie mieszczą się w terminie, przelicz nakład i uzgodnij zakres pracy.

Nie usuwamy samodzielnie delivery-service, AI, porównania algorytmów, podstawowych
zabezpieczeń ani walidacji poprawności. Powtórnie sprawdź zależności po każdym cięciu.
