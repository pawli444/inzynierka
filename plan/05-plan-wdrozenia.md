# 05. Plan wdrożenia

Harmonogram zakłada **20 tygodni** pracy w wymiarze ok. 15–20 h/tydzień (typowy semestr
z pracą inżynierską). Skaluj proporcjonalnie do własnych realiów.

---

## 5.1. Zasada nadrzędna: pionowy plaster (vertical slice)

Najczęstszy błąd w projektach mikroserwisowych: budowanie siedmiu pustych serwisów naraz,
z których żaden nie działa end-to-end. **Rób odwrotnie:**

```
Faza 1  →  Rejestracja + profil + jeden posiłek w bazie + wyświetlenie w UI  ← DZIAŁA
Faza 2  →  ...rozszerz o generowanie planu                                    ← DZIAŁA
Faza 3  →  ...rozszerz o zamówienie i płatność                                ← DZIAŁA
```

Po każdej fazie system musi się uruchamiać jednym `docker compose up` i dawać się zademonstrować.

---

## 5.2. Fazy

### Faza 0 — Fundament (tydzień 1–2)

**Cel:** działający szkielet, na którym da się dokładać funkcje bez tarcia.

- Monorepo z npm workspaces, ESLint + Prettier, konwencja commitów
- `docker-compose.yml`: PostgreSQL, Redis, Adminer, MailHog
- `libs/common`: logger (pino), obsługa błędów, middleware `requestId`, klient Redis, event bus
- Szablon mikroserwisu + skrypt generujący nowy serwis z szablonu
- api-gateway z routingiem i health checkami
- CI (GitHub Actions): lint + testy na każdy push
- `.env.example` ze wszystkimi zmiennymi (bez wartości!)

**Kamień milowy M0:** `docker compose up` podnosi gateway + 1 serwis, `/health` zwraca 200.

---

### Faza 1 — Tożsamość i katalog (tydzień 3–5)

**Cel:** użytkownik może się zarejestrować, uzupełnić profil i zobaczyć menu.

- users-service: rejestracja, logowanie, bcrypt, JWT + rotowany refresh token
- Kalkulator BMR/TDEE/makro (Mifflin-St Jeor) — **z testami jednostkowymi na przykładach z literatury**
- Profil żywieniowy, alergie, preferencje, adresy
- menu-service: CRUD posiłków, kategorie, alergeny, filtrowanie, paginacja
- **Seed 150+ posiłków ze zróżnicowaną kalorycznością** (bez tego optymalizacja nie ma sensu)
- Frontend: layout, routing, formularze rejestracji/logowania, kreator profilu, lista menu

**Kamień milowy M1:** rejestracja → profil → wyliczone TDEE widoczne w UI → przeglądanie menu.

---

### Faza 2 — Rekomendacje i optymalizacja (tydzień 6–10) ⭐ **NAJWAŻNIEJSZA**

**Cel:** silnik generujący jadłospis + badanie porównawcze.

Kolejność wewnątrz fazy jest istotna:

1. **Ewaluator planu** (`evaluatePlan`) — wspólna funkcja oceny. **Pisz ją pierwszą**,
   przed jakimkolwiek solverem. Bez wspólnej miary nie da się porównać algorytmów.
2. **Baseline zachłanny** — najprostsza działająca generacja planu, punkt odniesienia i fallback.
3. **Content-based filtering** — przygotowanie puli posiłków.
4. **MILP** (`glpk.js`) — model, linearyzacja, limit czasu, obsługa braku rozwiązania.
5. **GA** — reprezentacja, fitness, operatory, warunki stopu.
6. **Harness benchmarkowy** — 10 scenariuszy × 30 powtórzeń × 3 algorytmy, zapis do CSV i bazy.
7. **Strojenie GA** — grid search parametrów.
8. **Analiza i raport** — tabele, wykresy, testy statystyczne, wybór algorytmu.
9. **Wdrożenie zwycięzcy** za flagą `OPTIMIZER_STRATEGY`.
10. **Doradca AI (Groq)** — czat z kontekstem profilu i planu, rate limit, filtr tematyczny.

**Kamień milowy M2:** użytkownik klika „Generuj plan” i po < 3 s widzi tygodniowy jadłospis
zgodny z celem; istnieje raport porównawczy z liczbami.

> To jest faza, której **nie wolno kompresować**. Jeśli harmonogram się sypie,
> tnij zakres w fazach 3–4, nigdy tutaj — bo to jest treść pracy dyplomowej.

---

### Faza 3 — Zamówienia, płatności, powiadomienia (tydzień 11–13)

- orders-service: zamówienie z planu, pozycje per dzień, maszyna stanów, outbox
- payments-service: Stripe Checkout Session, webhook z weryfikacją podpisu, idempotencja
- notifications-service: szablony e-mail, kolejka, retry, SendGrid (dev: MailHog)
- Saga: `order.created` → płatność → `payment.succeeded` → `order.confirmed` → e-mail
- Obsługa ścieżki negatywnej: `payment.failed` → anulowanie zamówienia + e-mail
- Frontend: koszyk/podsumowanie, przekierowanie do Stripe, strony sukcesu/anulowania, historia zamówień

**Kamień milowy M3:** pełna ścieżka zakupowa z testową kartą Stripe `4242 4242 4242 4242`
kończy się e-mailem potwierdzającym.

---

### Faza 4 — Dostawy (tydzień 14)

- Geokodowanie adresów przez ORS przy zapisie
- Generowanie dostaw z potwierdzonego zamówienia
- Macierz odległości ORS + cache (obowiązkowo — limity API!)
- Nearest neighbor, opcjonalnie 2-opt + porównanie
- Widok trasy dla kuriera (lista przystanków, opcjonalnie mapa Leaflet)

**Kamień milowy M4:** dla dnia z ≥ 10 dostawami system generuje trasę z sekwencją i ETA.

---

### Faza 5 — Dopracowanie frontendu i UX (tydzień 15–16)

- Panel administratora (CRUD menu, podgląd zamówień, podgląd benchmarków)
- Podmiana pojedynczego posiłku w planie (re-optymalizacja z blokadą pozostałych)
- Stany ładowania, obsługa błędów, komunikaty, walidacja formularzy
- Responsywność (mobile-first), podstawowa dostępność (a11y): kontrast, focus, aria-label
- Ekran „dlaczego taki plan?” — wyjaśnienie doboru posiłków (bardzo dobrze wygląda na obronie)

---

### Faza 6 — Bezpieczeństwo i wydajność (tydzień 17–18)

- Audyt OWASP Top 10 (ręczna checklista) + skan OWASP ZAP baseline i full
- Naprawa znalezionych podatności + **raport przed/po** (to gotowy rozdział pracy)
- Testy k6: smoke → load (100 VU) → stress (500 VU) → spike (1000 VU)
- Optymalizacja wąskich gardeł: indeksy, cache Redis, connection pooling
- Uzupełnienie pokrycia testami do ≥ 70 % logiki domenowej

**Kamień milowy M5:** brak podatności High/Critical, p95 < 500 ms przy 200 VU.

---

### Faza 7 — Wdrożenie i praca dyplomowa (tydzień 19–20)

- Konfiguracja deploymentu (Railway.app lub AWS ECS) — przynajmniej jedno środowisko online
- Porównanie kosztów i możliwości: lokalnie vs. chmura (rozdział pracy)
- README, dokumentacja API (OpenAPI), diagramy (C4: kontekst, kontenery, komponenty)
- Kompletowanie pracy: wyniki badania, wykresy, wnioski, kierunki rozwoju
- Przygotowanie demo na obronę + scenariusz awaryjny (nagranie wideo, gdyby padł internet)

---

## 5.3. Harmonogram zbiorczy

| Tydzień | Faza | Główny rezultat |
|---|---|---|
| 1–2 | 0 — Fundament | Szkielet, Docker, CI |
| 3–5 | 1 — Tożsamość i katalog | Auth + profil + menu + seed |
| 6–10 | 2 — **Optymalizacja** | Solvery, benchmark, raport, AI |
| 11–13 | 3 — Zamówienia | Orders + Stripe + e-maile |
| 14 | 4 — Dostawy | Trasy ORS |
| 15–16 | 5 — Frontend | Panel admina, UX, podmiana posiłku |
| 17–18 | 6 — Bezpieczeństwo | ZAP, k6, poprawki |
| 19–20 | 7 — Wdrożenie | Chmura, dokumentacja, praca |

## 5.4. Kamienie milowe

| ID | Termin | Definicja ukończenia |
|---|---|---|
| **M0** | koniec tyg. 2 | `docker compose up` → gateway + serwis + `/health` = 200 |
| **M1** | koniec tyg. 5 | Rejestracja → profil → TDEE → menu w UI |
| **M2** | koniec tyg. 10 | Generowanie planu < 3 s + raport porównawczy algorytmów |
| **M3** | koniec tyg. 13 | Zamówienie + płatność testowa + e-mail |
| **M4** | koniec tyg. 14 | Zoptymalizowana trasa dostaw |
| **M5** | koniec tyg. 18 | Raport ZAP bez High/Critical + raport k6 |
| **M6** | koniec tyg. 20 | Wdrożenie w chmurze + kompletna dokumentacja |

## 5.5. Rejestr ryzyk

| # | Ryzyko | P | Wpływ | Mitygacja |
|---|---|---|---|---|
| R1 | **Za mało lub zbyt jednorodne dane menu** → optymalizacja bez sensu, brak różnic między algorytmami | Wysokie | Krytyczny | Seed 300 posiłków z rozrzutem kalorycznym; walidacja rozkładu przed fazą 2 |
| R2 | MILP nie skaluje się / zawiesza request | Średnie | Wysoki | Twardy `tmlim`, przycięcie puli przez CBF, fallback zachłanny |
| R3 | Wyczerpanie limitów darmowych API (ORS, Groq, SendGrid) podczas testów obciążeniowych | Wysokie | Średni | Cache + mocki w testach; k6 nie dotyka zewnętrznych API |
| R4 | Rozrost zakresu — 7 serwisów to dużo dla jednej osoby | Wysokie | Wysoki | Rygorystyczny podział MVP/rozszerzenia; delivery i admin to pierwsze kandydatury do cięcia |
| R5 | Złożoność Dockera i sieci pochłania czas | Średnie | Średni | Faza 0 zamknięta w 2 tyg.; przy problemach — tryb lokalny bez konteneryzacji jako plan B |
| R6 | Niespójność danych między serwisami (brak transakcji rozproszonych) | Średnie | Średni | Outbox + idempotencja + snapshoty danych w zamówieniu |
| R7 | Zmiany w API Stripe/Groq w trakcie projektu | Niskie | Średni | Przypięte wersje SDK, warstwa adaptera |
| R8 | Wyniki badania „nudne” (brak istotnych różnic) | Średnie | Średni | Dodanie trudnych scenariuszy (S8, S9, S10) i baseline'u — różnice ujawnią się na brzegach |
| R9 | Utrata danych / uszkodzenie repo | Niskie | Krytyczny | GitHub + regularne push, tagowanie po każdym kamieniu milowym |

## 5.6. Definicja ukończenia (Definition of Done)

Zadanie uznaje się za ukończone, gdy:

- [ ] kod przechodzi lint i buduje się bez ostrzeżeń,
- [ ] logika domenowa ma testy jednostkowe, endpoint ma test integracyjny (Supertest),
- [ ] dane wejściowe są walidowane (express-validator), błędy zwracane w standardowym formacie,
- [ ] endpoint jest udokumentowany w OpenAPI,
- [ ] brak sekretów w kodzie — wyłącznie `process.env` + wpis w `.env.example`,
- [ ] serwis startuje w Dockerze i przechodzi health check,
- [ ] zmiany opisane w commicie zgodnie z konwencją (`feat(users): ...`).

## 5.7. Kolejność, gdy brakuje czasu (priorytety cięć)

Tnij w tej kolejności — od góry:

1. Panel kuriera z mapą, eksport PDF, subskrypcje cykliczne
2. 2-opt (zostaw sam nearest neighbor)
3. Rozbudowany panel administratora (wystarczy CRUD posiłków)
4. Deployment do chmury (opisz konfigurację teoretycznie, uruchom lokalnie)
5. delivery-service jako osobny serwis (może stać się modułem orders)

**Nigdy nie tnij:** fazy 2 (optymalizacja + badanie), bezpieczeństwa, testów.
To są elementy, z których obroni się praca.
