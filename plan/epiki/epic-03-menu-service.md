# EPIC-03 — menu-service

**Faza:** 1 (tydzień 4–11) · **Kamień milowy:** M1 · **Estymata:** ~46 h · **Port:** 3002

**Cel epiku:** katalog posiłków z pełną informacją odżywczą i alergenową — **paliwo dla
optymalizatora**. Jakość tych danych bezpośrednio determinuje wartość badania z epiku E04.

---

### I-020 — Model danych menu i migracje

**Etykiety:** `backend` `data` `P0` · **Estymata:** 5 h · **Zależności:** I-005

**Cel:** schemat bazy zdolny obsłużyć optymalizację bez zapytań N+1.

**Zadania:**
- [ ] Modele Prisma: `Meal`, `Ingredient`, `MealIngredient`, `Allergen`, `MealAllergen`
- [ ] **Denormalizacja makro na `Meal`** (calories, protein, carbs, fat) — solver pobiera pulę jednym zapytaniem
- [ ] Indeksy: `(category, isAvailable)`, `(calories)`, GIN na `dietTags`
- [ ] Ceny jako `Int` w groszach, makro jako `Decimal(6,2)`
- [ ] Migracja + słownik 14 kategorii alergenów UE jako dane startowe
- [ ] Hook przeliczający makro `Meal` przy zmianie składu
- [ ] Monotoniczna wersja katalogu i wersja posiłku; każdy zapis wpływający na ofertę (skład, makro, alergeny, cena, dostępność) zwiększa je w tej samej transakcji, także import

**Kryteria akceptacji:**
- [ ] `npx prisma migrate deploy` przechodzi na czystej bazie
- [ ] Pobranie 300 posiłków z alergenami = **1 zapytanie** (weryfikacja logiem Prisma)
- [ ] Zmiana gramatury składnika aktualizuje makro posiłku

---

### I-021 — CRUD posiłków (API administratora)

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-020

**Cel:** administrator zarządza katalogiem przez API.

**Zadania:**
- [ ] `POST`, `PATCH`, `DELETE /api/v1/admin/meals` z `requireRole('ADMIN')`
- [ ] Walidacja: kalorie 50–1500, makro ≥ 0, cena > 0, kategoria ze słownika
- [ ] **Walidacja spójności odżywczej:** `|4·B + 4·W + 9·T − kcal| ≤ 10 % kcal` → inaczej 400
- [ ] Soft delete (`isAvailable = false`) zamiast fizycznego usunięcia — zamówienia historyczne muszą pozostać czytelne
- [ ] Przypisywanie alergenów i składników
- [ ] `POST /api/v1/admin/meals/import` — import CSV

**Kryteria akceptacji:**
- [ ] Posiłek o 200 kcal z 40 g białka i 30 g tłuszczu → 400 (niespójne makro)
- [ ] Usunięty posiłek nie pojawia się w publicznym menu, ale nadal jest w istniejących zamówieniach
- [ ] Import 150 wierszy CSV kończy się sukcesem i raportem błędnych wierszy

---

### I-022 — ⚠️ Seed danych: 160+ posiłków ze zróżnicowaną kalorycznością

**Etykiety:** `data` `P0` · **Estymata:** 18 h · **Zależności:** I-020, I-008

> **NAJWAŻNIEJSZE ZADANIE PIERWSZEGO ETAPU.** Blokuje cały epik E04. Bez zróżnicowanych
> danych nie da się rzetelnie ocenić metod. Brak istotnych różnic między metodami jest
> jednak poprawnym wynikiem. **Przygotuj projekt CSV już w fazie 0; import i walidację
> zakończ w fazie 1, przed wejściem w E04.**

**Cel:** realistyczny zbiór danych umożliwiający sensowną optymalizację.

**Zadania:**
- [ ] `data/meals.csv` — min. 160 pozycji (docelowo 300), realne przepisy i wartości odżywcze
- [ ] Rozkład: BREAKFAST 25+, SECOND_BREAKFAST 25+, LUNCH 40+, SNACK 30+, DINNER 40+
- [ ] **Rozrzut kaloryczny w każdej kategorii** (np. LUNCH 400–950 kcal, nie 600±30)
- [ ] Zróżnicowane profile makro: posiłki wysokobiałkowe, wysokowęglowodanowe, wysokotłuszczowe
- [ ] Przypisane alergeny (min. 40 % posiłków ma ≥ 1 alergen — inaczej ograniczenie jest trywialne)
- [ ] Tagi diet: min. 30 pozycji wegetariańskich, 15 wegańskich, 40 bezglutenowych
- [ ] Pokrycie wszystkich 5 kategorii dla obsługiwanych diet; globalna liczba tagów nie dowodzi wykonalności tygodnia
- [ ] Zróżnicowane ceny (8–35 zł) — inaczej ograniczenie budżetowe nic nie zmienia
- [ ] `data/ingredients.csv` — ~200 składników z wartościami na 100 g
- [ ] Skrypt `prisma/seed.ts` importujący oba pliki, idempotentny (`upsert`)
- [ ] Źródło danych udokumentowane (USDA FoodData Central / tabele IŻŻ)

**Kryteria akceptacji:**
- [ ] `make seed` ładuje dane w < 30 s, ponowne uruchomienie nie duplikuje rekordów
- [ ] Odchylenie standardowe kalorii w każdej kategorii **≥ 100 kcal**
- [ ] Istnieje ≥ 20 posiłków dla diety wegetariańskiej w kategorii LUNCH (test wykonalności planu wegetariańskiego)
- [ ] Kategorie i wartości odżywcze mają jawne źródła; pełna walidacja wykonalności jest następnym zadaniem I-023 (bez zależności kołowej)

---

### I-023 — Skrypt walidacji jakości danych menu

**Etykiety:** `data` `testing` `P0` · **Estymata:** 4 h · **Zależności:** I-022

**Cel:** automatyczne wykrycie danych, które zepsują optymalizację.

**Zadania:**
- [ ] `scripts/validate-menu.ts` — raport per kategoria: liczba, min/max/średnia/odchylenie kalorii
- [ ] Kontrola spójności makro vs. kalorie (tolerancja 10 %)
- [ ] Kontrola słownika alergenów i tagów diet
- [ ] **Test wykonalności:** dla 5 reprezentatywnych profili sprawdź dostarczony poprawny plan (świadka), bez zależności od przyszłego solvera z E04
- [ ] Walidacja znanych poprawnych jadłospisów testowych zgodnie z C1–C9; dowód dolnej granicy kosztu 35 × najniższa cena dla przypadku niewykonalnego
- [ ] Ostrzeżenie przy odchyleniu std. kalorii < 100 w kategorii
- [ ] Uruchamianie w CI po każdej zmianie `data/*.csv`

**Kryteria akceptacji:**
- [ ] Skrypt kończy się kodem ≠ 0 przy wykryciu problemu
- [ ] Raport w formie tabeli markdown (do wklejenia do pracy)
- [ ] Sztucznie zepsuty rekord (200 kcal / 40 g białka / 30 g tłuszczu) jest wykrywany

---

### I-024 — Publiczne API menu z filtrowaniem

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-020

**Cel:** frontend przegląda menu, optymalizator pobiera pulę posiłków.

**Zadania:**
- [ ] `GET /api/v1/meals` — paginacja, filtry: `category`, `maxCalories`, `minProtein`, `dietTags`, `excludeAllergens`, `maxPrice`
- [ ] `GET /api/v1/meals/:id` — szczegóły ze składnikami i alergenami
- [ ] `GET /api/v1/meals/categories` i `/allergens` — słowniki
- [ ] `GET /internal/meals?available=true` — **pełna pula dla optymalizatora**, bez paginacji, zoptymalizowana
- [ ] Spójna migawka `{menuVersion, meals}` z wersjami posiłków; `GET /internal/meals/version` odczytuje bieżącą wersję z PostgreSQL bez starego cache
- [ ] Endpointy wewnętrzne udostępniają aktualne ceny, skład, alergeny i dostępność do walidacji zamówienia, nie tylko historyczne makro
- [ ] Cache Redis dla `/internal/meals` (TTL 5 min, unieważniany przy zmianie posiłku)
- [ ] Sortowanie: cena, kalorie, nazwa

**Kryteria akceptacji:**
- [ ] `?excludeAllergens=GLUTEN,MILK` nie zwraca żadnego posiłku z tymi kategoriami alergenów (test)
- [ ] `/internal/meals` dla 300 posiłków odpowiada w < 100 ms (z cache < 10 ms)
- [ ] Nieprawidłowa wartość filtra → 400, nie 500

---

### I-025 — Wyszukiwanie pełnotekstowe posiłków

**Etykiety:** `backend` `P2` · **Estymata:** 4 h · **Zależności:** I-024

**Cel:** użytkownik znajduje posiłek po nazwie lub składniku.

**Zadania:**
- [ ] PostgreSQL `tsvector` + indeks GIN na nazwie i opisie (konfiguracja `simple` — polski stemming opcjonalnie)
- [ ] `GET /api/v1/meals/search?q=...` z rankingiem trafności
- [ ] Wyszukiwanie po nazwie składnika
- [ ] Debounce po stronie frontendu, limit długości zapytania

**Kryteria akceptacji:**
- [ ] Zapytanie „kurczak” zwraca posiłki z kurczakiem w nazwie, opisie lub składnikach
- [ ] Zapytanie zwracające 0 wyników → pusta lista, nie błąd
- [ ] Wstrzyknięcie znaków specjalnych nie powoduje błędu SQL

---

### I-026 — Zarządzanie dostępnością i cenami

**Etykiety:** `backend` `P2` · **Estymata:** 4 h · **Zależności:** I-021

**Cel:** admin steruje ofertą bez usuwania danych historycznych.

**Zadania:**
- [ ] `PATCH /api/v1/admin/meals/:id/availability`
- [ ] Masowa zmiana dostępności (lista ID)
- [ ] Historia zmian cen (tabela `MealPriceHistory`)
- [ ] Unieważnienie cache `/internal/meals` po każdej zmianie
- [ ] Publikacja zdarzenia `menu.updated`

**Kryteria akceptacji:**
- [ ] Wyłączenie posiłku natychmiast usuwa go z puli optymalizatora (cache unieważniony)
- [ ] Zmiana ceny nie wpływa na ceny w już złożonych zamówieniach (snapshot)
- [ ] Historia cen zawiera poprzednią i nową wartość z datą
