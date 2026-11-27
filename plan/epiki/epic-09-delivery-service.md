# EPIC-09 - delivery-service

**Faza:** 4 (tydzień 33–35) · **Kamień milowy:** M4 · **Estymata:** ~50 h · **Port:** 3007

**Cel epiku:** planowanie dostaw i optymalizacja tras kuriera z użyciem OpenRouteService.
Drugi (mniejszy) problem optymalizacyjny w projekcie - TSP z depotem.

---

### I-085 - Model dostaw i generowanie z zamówień

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-058, I-015

**Cel:** potwierdzone zamówienie automatycznie tworzy dostawy na poszczególne dni.

**Zadania:**
- [x] Modele `Delivery`, `Route`, `RouteStop`, `DistanceMatrixCache` + migracja
- [x] UNIQUE(orderId, deliveryDate), opcjonalne lat/lng, geocodingStatus PENDING/VERIFIED/FAILED oraz DeliveryStatus.CANCELLED
- [x] Konsument `order.confirmed` → utworzenie `Delivery` dla każdego dnia dostawy
- [x] Pobranie migawki adresu z zamówienia; współrzędne do niej wyznacza I-086, bez zmieniania historii zamówienia
- [x] Domyślne okno czasowe dostawy (06:00–10:00), konfigurowalne per użytkownik
- [x] Konsument `order.cancelled` → anulowanie niezrealizowanych dostaw
- [x] Idempotencja konsumentów

**Kryteria akceptacji:**
- [x] Zamówienie na 7 dni tworzy dokładnie 7 rekordów `Delivery`
- [x] Powtórzone zdarzenie nie duplikuje dostaw
- [x] Anulowanie zamówienia anuluje przyszłe dostawy, zostawia zrealizowane

---

### I-086 - Integracja z OpenRouteService

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-085

**Cel:** rzeczywiste odległości i czasy przejazdu zamiast odległości w linii prostej.

**Zadania:**
- [x] Macierz: ORS_BASE_URL + `/v2/matrix/driving-car`; geokodowanie: ORS_GEOCODING_BASE_URL + `/search` (nowe adresy HeiGIT w dokumencie 08)
- [x] Geokodowanie migawki adresu dostawy; adres bez poprawnych współrzędnych → stan do weryfikacji, nie zmyślona lokalizacja
- [x] Cache macierzy: hash uporządkowanej listy [lon,lat] (depot pierwszy), profilu jazdy i metryk; zapis tej samej kolejności points, TTL 7 dni
- [x] Wiersz/kolumna i mapowanie do Delivery odpowiadają kolejności wejścia; nie sortuj samych współrzędnych bez przemapowania macierzy
- [x] Limity endpointów odczytane z aktualnego planu konta; data i źródło zapisane, wartości konfigurowalne
- [x] Rate limiter po stronie klienta (kolejkowanie żądań)
- [x] **Fallback na odległość haversine** przy niedostępności ORS lub przekroczeniu limitu
- [x] Tryb `ORS_MOCK=true` - deterministyczna macierz syntetyczna dla testów i k6
- [x] Retry z backoffem przy błędach 429/5xx

**Kryteria akceptacji:**
- [x] Druga identyczna macierz pobierana jest z cache (0 wywołań ORS - zweryfikowane licznikiem)
- [x] Te same punkty w innej kolejności nie dostają macierzy z błędnie przypisanymi wierszami; adres FAILED/PENDING nie trafia do trasy
- [x] Przekroczenie limitu ORS → fallback haversine, system działa dalej
- [x] Testy przechodzą bez dostępu do internetu (`ORS_MOCK=true`)
- [x] Przekroczenie limitu lokalizacji konta → czytelny błąd; klastrowanie dopiero w I-090

---

### I-087 - Algorytm nearest neighbor

**Etykiety:** `backend` `research` `P0` · **Estymata:** 6 h · **Zależności:** I-086

**Cel:** zachłanne wyznaczenie trasy kuriera.

**Zadania:**
- [x] Wspólny interfejs `RouteOptimizer`: `solve(depot, stops, matrix) → { sequence, totalDistance, totalDuration, computeTimeMs }`
- [x] Implementacja NN: start z depotu, zawsze najbliższy nieodwiedzony punkt, powrót do depotu
- [x] Opcjonalny multi-start, który sprawdza każdy pierwszy przystanek i wybiera najkrótszą trasę
- [x] Wyliczenie ETA dla każdego przystanku (czas przejazdu + 5 min na obsługę)
- [x] Zapis `Route` i `RouteStop` z sekwencją
- [x] Pomiar czasu obliczeń

**Kryteria akceptacji:**
- [x] Na macierzy o znanym optimum (5 punktów) NN daje przewidywalny, zweryfikowany ręcznie wynik
- [x] Trasa zaczyna się i kończy w depocie
- [x] Każdy przystanek odwiedzony dokładnie raz (test właściwościowy)
- [x] 30 przystanków → obliczenie w < 100 ms

Multi-start jest dostępny w panelu administratora i zapisywany z trasą.
Testy potwierdziły poprawę na kierunkowej macierzy, zapis wariantu przez API
i czas poniżej 100 ms dla 30 przystanków. [Planowanie tras](../../docs/route-planning.md).

---

### I-088 - Ulepszenie 2-opt i porównanie

**Etykiety:** `backend` `research` `P2` · **Estymata:** 8 h · **Zależności:** I-087

**Cel:** druga metoda optymalizacji tras + mierzalne porównanie (materiał do pracy).

**Zadania:**
- [x] Implementacja 2-opt: iteracyjne odwracanie fragmentów trasy, jeśli skraca długość
- [x] Warunek stopu: brak poprawy w pełnym przebiegu lub limit czasu
- [x] Benchmark: NN vs. NN+2-opt na 5, 10, 20, 30, 50 przystankach × 20 losowych instancji
- [x] Metryki: dystans całkowity, czas przejazdu, czas obliczeń, procent poprawy
- [x] Wykres i tabela do pracy

**Kryteria akceptacji:**
- [x] 2-opt **nigdy nie pogarsza** trasy względem NN (test właściwościowy, 200 instancji)
- [x] Zmierzona i udokumentowana poprawa lub jej brak, bez założonego z góry procentu
- [x] Raport `benchmarks/routing-report.md` z wykresem

NN z 2-opt można wybrać w panelu administratora. W badaniu dystans spadł
w 95 ze 100 instancji, a mediana skrócenia wyniosła 8,27%. W czterech
instancjach wzrósł czas przejazdu, bo solver optymalizuje dystans. Wyniki
dotyczą syntetycznej sieci. Opcjonalny Or-opt to propozycja na osobne badanie.
[Raport i wykres](../../benchmarks/routing-report.md).

---

### I-089 - API tras i panel kuriera

**Etykiety:** `backend` `P0` · **Estymata:** 10 h · **Zależności:** I-087

**Cel:** kurier dostaje uporządkowaną listę przystanków na swój dzień.

**Zadania:**
- [x] `POST /api/v1/admin/routes/generate` - wygenerowanie trasy na dzień (parametry: data, kurier)
- [x] `GET /api/v1/routes/today` - trasa zalogowanego kuriera (rola `COURIER`)
- [x] `GET /api/v1/routes/:id` - szczegóły z sekwencją, ETA i adresami
- [x] `PATCH /api/v1/routes/:id/stops/:stopId/complete` - oznaczenie dostawy jako zrealizowanej
- [x] Prosty widok kuriera w React/TSX: lista przystanków i przycisk zakończenia; mapa pozostaje I-092
- [x] Start trasy zmienia jej dostawy ASSIGNED → IN_TRANSIT, zakończenie przystanku → DELIVERED; podstawowy postęp zamówienia obsługuje P0 I-056
- [x] Publikacja `delivery.completed` i `delivery.scheduled`
- [x] `delivery.completed` zawiera deliveryId, orderId, deliveryDate i deliveredAt; zmiana Delivery i outbox atomowo
- [x] Przeliczenie ETA pozostałych przystanków po opóźnieniu

**Kryteria akceptacji:**
- [x] Kurier widzi wyłącznie swoją trasę (test autoryzacji)
- [x] Oznaczenie przystanku aktualizuje status dostawy i zamówienia
- [x] CLIENT próbujący pobrać trasę → 403

---

### I-090 - Przydział kurierów i klastrowanie

**Etykiety:** `backend` `P3` · **Estymata:** 6 h · **Zależności:** I-087

**Cel:** obsługa wielu kurierów - przejście od TSP do uproszczonego VRP.

**Zadania:**
- [x] Model `Courier` (pojemność, godziny pracy, przypisany obszar)
- [x] Klastrowanie dostaw metodą k-means po współrzędnych (k = liczba kurierów)
- [x] Optymalizacja trasy osobno w każdym klastrze
- [x] Ograniczenie pojemności (max liczba pudełek na kuriera)
- [x] Porównanie: jeden kurier vs. k kurierów - łączny dystans i czas

**Kryteria akceptacji:**
- [x] 60 dostaw / 3 kurierów → 3 rozłączne trasy, każda dostawa przypisana raz
- [x] Żaden kurier nie przekracza pojemności
- [x] Porównanie udokumentowane w raporcie

Ukończono 2026-11-25. Test integracyjny zapisuje trzy trasy po 20 dostaw
w jednej transakcji, sprawdza limit pudełek i obszar każdego kuriera oraz
wycofanie zapisu przy konflikcie. [Wynik porównania](../../docs/courier-routes.md#porównanie-60-dostaw).

---

### I-091 - Śledzenie dostawy przez klienta

**Etykiety:** `backend` `P3` · **Estymata:** 3 h · **Zależności:** I-089

**Cel:** klient widzi status i szacowany czas dostawy.

**Zadania:**
- [x] `GET /api/v1/deliveries` - dostawy zalogowanego użytkownika
- [x] `GET /api/v1/deliveries/:id` - status i ETA
- [x] Powiadomienie e-mail dzień przed dostawą (`delivery.reminder`, szablon `DELIVERY_REMINDER`)
- [x] Odczyt ograniczony do dostaw właściciela przez warunek w zapytaniu SQL

**Kryteria akceptacji:**
- [x] Klient widzi wyłącznie swoje dostawy
- [x] ETA aktualizuje się po wygenerowaniu trasy
- [x] Jedno przypomnienie dla dostawy także przy ponownych przebiegach workera

Ukończono 2026-11-25. Testy z PostgreSQL i Redisem potwierdziły izolację
dostaw klientów, ETA po wygenerowaniu trasy oraz jedno zdarzenie i jedną
wiadomość po powtórzeniach workera przy lokalnym transporcie.
[Moje dostawy](../../docs/courier-routes.md#moje-dostawy).

---

### I-092 - Wizualizacja trasy na mapie

**Etykiety:** `frontend` `P3` · **Estymata:** 3 h · **Zależności:** I-089

**Cel:** graficzna prezentacja trasy - bardzo dobrze wygląda na obronie.

**Zadania:**
- [x] Leaflet + kafelki OpenStreetMap (bez klucza API)
- [x] Znaczniki przystanków z numerem sekwencji, wyróżniony depot
- [x] Linia trasy z geometrii ORS (`/v2/directions`)
- [x] Popup z adresem, ETA i statusem
- [x] Widok porównawczy: trasa NN vs. NN+2-opt na jednej mapie (dwie linie)

**Kryteria akceptacji:**
- [x] Mapa renderuje 30 przystanków bez zauważalnych opóźnień
- [x] Kolejność znaczników zgodna z sekwencją trasy
- [x] Widok porównawczy wizualnie pokazuje różnicę między algorytmami

Ukończono 2026-11-25. Test na 30 przystankach w Chromium potwierdził oba widoki
i kolejność znaczników. Testy integracyjne PostgreSQL/Redis sprawdziły uprawnienia,
kontrakt Directions z zastępczym dostawcą, cache i geometrię awaryjną.
[Mapa trasy](../../docs/courier-routes.md#mapa-trasy).
