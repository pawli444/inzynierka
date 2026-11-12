# EPIC-09 — delivery-service

**Faza:** 4 (tydzień 33–35) · **Kamień milowy:** M4 · **Estymata:** ~50 h · **Port:** 3007

**Cel epiku:** planowanie dostaw i optymalizacja tras kuriera z użyciem OpenRouteService.
Drugi (mniejszy) problem optymalizacyjny w projekcie — TSP z depotem.

---

### I-085 — Model dostaw i generowanie z zamówień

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

### I-086 — Integracja z OpenRouteService

**Etykiety:** `backend` `P0` · **Estymata:** 8 h · **Zależności:** I-085

**Cel:** rzeczywiste odległości i czasy przejazdu zamiast odległości w linii prostej.

**Zadania:**
- [ ] Macierz: ORS_BASE_URL + `/v2/matrix/driving-car`; geokodowanie: ORS_GEOCODING_BASE_URL + `/search` (nowe adresy HeiGIT w dokumencie 08)
- [ ] Geokodowanie migawki adresu dostawy; adres bez poprawnych współrzędnych → stan do weryfikacji, nie zmyślona lokalizacja
- [ ] Cache macierzy: hash uporządkowanej listy [lon,lat] (depot pierwszy), profilu jazdy i metryk; zapis tej samej kolejności points, TTL 7 dni
- [ ] Wiersz/kolumna i mapowanie do Delivery odpowiadają kolejności wejścia; nie sortuj samych współrzędnych bez przemapowania macierzy
- [ ] Limity endpointów odczytane z aktualnego planu konta; data i źródło zapisane, wartości konfigurowalne
- [ ] Rate limiter po stronie klienta (kolejkowanie żądań)
- [ ] **Fallback na odległość haversine** przy niedostępności ORS lub przekroczeniu limitu
- [ ] Tryb `ORS_MOCK=true` — deterministyczna macierz syntetyczna dla testów i k6
- [ ] Retry z backoffem przy błędach 429/5xx

**Kryteria akceptacji:**
- [ ] Druga identyczna macierz pobierana jest z cache (0 wywołań ORS — zweryfikowane licznikiem)
- [ ] Te same punkty w innej kolejności nie dostają macierzy z błędnie przypisanymi wierszami; adres FAILED/PENDING nie trafia do trasy
- [ ] Przekroczenie limitu ORS → fallback haversine, system działa dalej
- [ ] Testy przechodzą bez dostępu do internetu (`ORS_MOCK=true`)
- [ ] Przekroczenie limitu lokalizacji konta → czytelny błąd; klastrowanie dopiero w I-090

---

### I-087 — Algorytm nearest neighbor

**Etykiety:** `backend` `research` `P0` · **Estymata:** 6 h · **Zależności:** I-086

**Cel:** zachłanne wyznaczenie trasy kuriera.

**Zadania:**
- [ ] Wspólny interfejs `RouteOptimizer`: `solve(depot, stops, matrix) → { sequence, totalDistance, totalDuration, computeTimeMs }`
- [ ] Implementacja NN: start z depotu, zawsze najbliższy nieodwiedzony punkt, powrót do depotu
- [ ] Wariant multi-start (NN z każdego punktu startowego, wybór najlepszego) — opcjonalny
- [ ] Wyliczenie ETA dla każdego przystanku (czas przejazdu + 5 min na obsługę)
- [ ] Zapis `Route` i `RouteStop` z sekwencją
- [ ] Pomiar czasu obliczeń

**Kryteria akceptacji:**
- [ ] Na macierzy o znanym optimum (5 punktów) NN daje przewidywalny, zweryfikowany ręcznie wynik
- [ ] Trasa zaczyna się i kończy w depocie
- [ ] Każdy przystanek odwiedzony dokładnie raz (test właściwościowy)
- [ ] 30 przystanków → obliczenie w < 100 ms

---

### I-088 — Ulepszenie 2-opt i porównanie

**Etykiety:** `backend` `research` `P2` · **Estymata:** 8 h · **Zależności:** I-087

**Cel:** druga metoda optymalizacji tras + mierzalne porównanie (materiał do pracy).

**Zadania:**
- [ ] Implementacja 2-opt: iteracyjne odwracanie fragmentów trasy, jeśli skraca długość
- [ ] Warunek stopu: brak poprawy w pełnym przebiegu lub limit czasu
- [ ] Opcjonalnie Or-opt (przenoszenie 1–3 kolejnych przystanków)
- [ ] Benchmark: NN vs. NN+2-opt na 5, 10, 20, 30, 50 przystankach × 20 losowych instancji
- [ ] Metryki: dystans całkowity, czas przejazdu, czas obliczeń, procent poprawy
- [ ] Wykres i tabela do pracy

**Kryteria akceptacji:**
- [ ] 2-opt **nigdy nie pogarsza** trasy względem NN (test właściwościowy, 200 instancji)
- [ ] Zmierzona i udokumentowana poprawa lub jej brak, bez założonego z góry procentu
- [ ] Raport `benchmarks/routing-report.md` z wykresem

---

### I-089 — API tras i panel kuriera

**Etykiety:** `backend` `P0` · **Estymata:** 10 h · **Zależności:** I-087

**Cel:** kurier dostaje uporządkowaną listę przystanków na swój dzień.

**Zadania:**
- [ ] `POST /api/v1/admin/routes/generate` — wygenerowanie trasy na dzień (parametry: data, kurier)
- [ ] `GET /api/v1/routes/today` — trasa zalogowanego kuriera (rola `COURIER`)
- [ ] `GET /api/v1/routes/:id` — szczegóły z sekwencją, ETA i adresami
- [ ] `PATCH /api/v1/routes/:id/stops/:stopId/complete` — oznaczenie dostawy jako zrealizowanej
- [ ] Prosty widok kuriera w React/TSX: lista przystanków i przycisk zakończenia; mapa pozostaje I-092
- [ ] Start trasy zmienia jej dostawy ASSIGNED → IN_TRANSIT, zakończenie przystanku → DELIVERED; podstawowy postęp zamówienia obsługuje P0 I-056
- [ ] Publikacja `delivery.completed` i `delivery.scheduled`
- [ ] `delivery.completed` zawiera deliveryId, orderId, deliveryDate i deliveredAt; zmiana Delivery i outbox atomowo
- [ ] Przeliczenie ETA pozostałych przystanków po opóźnieniu

**Kryteria akceptacji:**
- [ ] Kurier widzi wyłącznie swoją trasę (test autoryzacji)
- [ ] Oznaczenie przystanku aktualizuje status dostawy i zamówienia
- [ ] CLIENT próbujący pobrać trasę → 403

---

### I-090 — Przydział kurierów i klastrowanie

**Etykiety:** `backend` `P3` · **Estymata:** 6 h · **Zależności:** I-087

**Cel:** obsługa wielu kurierów — przejście od TSP do uproszczonego VRP.

**Zadania:**
- [ ] Model `Courier` (pojemność, godziny pracy, przypisany obszar)
- [ ] Klastrowanie dostaw metodą k-means po współrzędnych (k = liczba kurierów)
- [ ] Optymalizacja trasy osobno w każdym klastrze
- [ ] Ograniczenie pojemności (max liczba pudełek na kuriera)
- [ ] Porównanie: jeden kurier vs. k kurierów — łączny dystans i czas

**Kryteria akceptacji:**
- [ ] 60 dostaw / 3 kurierów → 3 rozłączne trasy, każda dostawa przypisana raz
- [ ] Żaden kurier nie przekracza pojemności
- [ ] Porównanie udokumentowane w raporcie

---

### I-091 — Śledzenie dostawy przez klienta

**Etykiety:** `backend` `P3` · **Estymata:** 3 h · **Zależności:** I-089

**Cel:** klient widzi status i szacowany czas dostawy.

**Zadania:**
- [ ] `GET /api/v1/deliveries` — dostawy zalogowanego użytkownika
- [ ] `GET /api/v1/deliveries/:id` — status i ETA
- [ ] Powiadomienie e-mail dzień przed dostawą (`DELIVERY_TOMORROW`)
- [ ] `requireOwnership`

**Kryteria akceptacji:**
- [ ] Klient widzi wyłącznie swoje dostawy
- [ ] ETA aktualizuje się po wygenerowaniu trasy
- [ ] Powiadomienie wysyłane raz, nie przy każdym przeliczeniu trasy

---

### I-092 — Wizualizacja trasy na mapie

**Etykiety:** `frontend` `P3` · **Estymata:** 3 h · **Zależności:** I-089

**Cel:** graficzna prezentacja trasy — bardzo dobrze wygląda na obronie.

**Zadania:**
- [ ] Leaflet + kafelki OpenStreetMap (bez klucza API)
- [ ] Znaczniki przystanków z numerem sekwencji, wyróżniony depot
- [ ] Linia trasy z geometrii ORS (`/v2/directions`)
- [ ] Popup z adresem, ETA i statusem
- [ ] Widok porównawczy: trasa NN vs. NN+2-opt na jednej mapie (dwie linie)

**Kryteria akceptacji:**
- [ ] Mapa renderuje 30 przystanków bez zauważalnych opóźnień
- [ ] Kolejność znaczników zgodna z sekwencją trasy
- [ ] Widok porównawczy wizualnie pokazuje różnicę między algorytmami
