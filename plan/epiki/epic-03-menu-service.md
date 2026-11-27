# EPIC-03 - menu-service

**Faza:** 1 (tydzień 4–11) · **Kamień milowy:** M1 · **Estymata:** ~46 h · **Port:** 3002

**Cel epiku:** katalog posiłków z pełną informacją odżywczą i alergenową - **paliwo dla
optymalizatora**. Jakość tych danych bezpośrednio determinuje wartość badania z epiku E04.

---

### I-020 - Model danych menu i migracje

**Etykiety:** `backend` `data` `P0` · **Estymata:** 5 h · **Zależności:** I-005

**Cel:** schemat bazy zdolny obsłużyć optymalizację bez zapytań N+1.

**Zadania:**
- [x] Modele Prisma: `Meal`, `Ingredient`, `MealIngredient`, `Allergen`, `MealAllergen`
- [x] **Denormalizacja makro na `Meal`** (calories, protein, carbs, fat) - solver pobiera pulę jednym zapytaniem
- [x] Indeksy: `(category, isAvailable)`, `(calories)`, GIN na `dietTags`
- [x] Ceny jako `Int` w groszach, makro jako `Decimal(6,2)`
- [x] Migracja + słownik 14 kategorii alergenów UE jako dane startowe
- [x] Hook przeliczający makro `Meal` przy zmianie składu
- [x] Monotoniczna wersja katalogu i wersja posiłku; każdy zapis wpływający na ofertę (skład, makro, alergeny, cena, dostępność) zwiększa je w tej samej transakcji, także import

**Kryteria akceptacji:**
- [x] `npx prisma migrate deploy` przechodzi na czystej bazie
- [x] Pobranie 300 posiłków z alergenami = **1 zapytanie** (weryfikacja logiem Prisma)
- [x] Zmiana gramatury składnika aktualizuje makro posiłku

---

### I-021 - CRUD posiłków (API administratora)

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-020

**Cel:** administrator zarządza katalogiem przez API.

**Zadania:**
- [x] `POST`, `PATCH`, `DELETE /api/v1/admin/meals` z `requireRole('ADMIN')`
- [x] Walidacja: kalorie 50–1500, makro ≥ 0, cena > 0, kategoria ze słownika
- [x] **Walidacja spójności odżywczej:** `|4·B + 4·W + 9·T − kcal| ≤ 10 % kcal` → inaczej 400
- [x] Soft delete (`isAvailable = false`) zamiast fizycznego usunięcia - zamówienia historyczne muszą pozostać czytelne
- [x] Przypisywanie alergenów i składników
- [x] `POST /api/v1/admin/meals/import` - import CSV

**Kryteria akceptacji:**
- [x] Posiłek o 200 kcal z 40 g białka i 30 g tłuszczu → 400 (niespójne makro)
- [x] Usunięty posiłek nie pojawia się w publicznym menu, ale nadal jest w istniejących zamówieniach
- [x] Import 150 wierszy CSV kończy się sukcesem i raportem błędnych wierszy

---

### I-022 - ⚠️ Seed danych: 160+ posiłków ze zróżnicowaną kalorycznością

**Etykiety:** `data` `P0` · **Estymata:** 18 h · **Zależności:** I-020, I-008

> **NAJWAŻNIEJSZE ZADANIE PIERWSZEGO ETAPU.** Blokuje cały epik E04. Bez zróżnicowanych
> danych nie da się rzetelnie ocenić metod. Brak istotnych różnic między metodami jest
> jednak poprawnym wynikiem. **Przygotuj projekt CSV już w fazie 0; import i walidację
> zakończ w fazie 1, przed wejściem w E04.**

**Cel:** realistyczny zbiór danych umożliwiający sensowną optymalizację.

**Zadania:**
- [x] `data/meals.csv` - min. 160 pozycji (docelowo 300), realne przepisy i wartości odżywcze
- [x] Rozkład: BREAKFAST 25+, SECOND_BREAKFAST 25+, LUNCH 40+, SNACK 30+, DINNER 40+
- [x] **Rozrzut kaloryczny w każdej kategorii** (np. LUNCH 400–950 kcal, nie 600±30)
- [x] Zróżnicowane profile makro: posiłki wysokobiałkowe, wysokowęglowodanowe, wysokotłuszczowe
- [x] Przypisane alergeny (min. 40 % posiłków ma ≥ 1 alergen - inaczej ograniczenie jest trywialne)
- [x] Tagi diet: min. 30 pozycji wegetariańskich, 15 wegańskich, 40 bezglutenowych
- [x] Pokrycie wszystkich 5 kategorii dla obsługiwanych diet; globalna liczba tagów nie dowodzi wykonalności tygodnia
- [x] Zróżnicowane ceny (8–35 zł) - inaczej ograniczenie budżetowe nic nie zmienia
- [x] `data/ingredients.csv` - ~200 składników z wartościami na 100 g
- [x] Skrypt `prisma/seed.ts` importujący oba pliki, idempotentny (`upsert`)
- [x] Źródło danych udokumentowane (USDA FoodData Central / tabele IŻŻ)

**Kryteria akceptacji:**
- [x] `make seed` ładuje dane w < 30 s, ponowne uruchomienie nie duplikuje rekordów
- [x] Odchylenie standardowe kalorii w każdej kategorii **≥ 100 kcal**
- [x] Istnieje ≥ 20 posiłków dla diety wegetariańskiej w kategorii LUNCH (test wykonalności planu wegetariańskiego)
- [x] Kategorie i wartości odżywcze mają jawne źródła; pełna walidacja wykonalności jest następnym zadaniem I-023 (bez zależności kołowej)

---

### I-023 - Skrypt walidacji jakości danych menu

**Etykiety:** `data` `testing` `P0` · **Estymata:** 4 h · **Zależności:** I-022

**Cel:** automatyczne wykrycie danych, które zepsują optymalizację.

**Zadania:**
- [x] `scripts/validate-menu.ts` - raport per kategoria: liczba, min/max/średnia/odchylenie kalorii
- [x] Kontrola spójności makro vs. kalorie (tolerancja 10 %)
- [x] Kontrola słownika alergenów i tagów diet
- [x] **Test wykonalności:** dla 5 reprezentatywnych profili sprawdź dostarczony poprawny plan (świadka), bez zależności od przyszłego solvera z E04
- [x] Walidacja znanych poprawnych jadłospisów testowych zgodnie z C1–C9; dowód dolnej granicy kosztu 35 × najniższa cena dla przypadku niewykonalnego
- [x] Ostrzeżenie przy odchyleniu std. kalorii < 100 w kategorii

> Walidację lokalną uruchamiają `make seed`, `npm run validate:menu` oraz `make test`.
> Wymóg uruchamiania w GitHub Actions usunięto z zakresu.
> Sprawdzenie lokalne objęło 180 posiłków, 226 składników i 5 planów-świadków.
> Walidator nie zgłosił błędów ani ostrzeżeń.

**Kryteria akceptacji:**
- [x] Skrypt kończy się kodem ≠ 0 przy wykryciu problemu
- [x] Raport w formie tabeli markdown (do wklejenia do pracy)
- [x] Sztucznie zepsuty rekord (200 kcal / 40 g białka / 30 g tłuszczu) jest wykrywany

---

### I-024 - Publiczne API menu z filtrowaniem

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-020

**Cel:** frontend przegląda menu, optymalizator pobiera pulę posiłków.

**Zadania:**
- [x] `GET /api/v1/meals` - paginacja, filtry: `category`, `maxCalories`, `minProtein`, `dietTags`, `excludeAllergens`, `maxPrice`
- [x] `GET /api/v1/meals/:id` - szczegóły ze składnikami i alergenami
- [x] `GET /api/v1/meals/categories` i `/allergens` - słowniki
- [x] `GET /internal/meals?available=true` - **pełna pula dla optymalizatora**, bez paginacji, zoptymalizowana
- [x] Spójna migawka `{menuVersion, meals}` z wersjami posiłków; `GET /internal/meals/version` odczytuje bieżącą wersję z PostgreSQL bez starego cache
- [x] Endpointy wewnętrzne udostępniają aktualne ceny, skład, alergeny i dostępność do walidacji zamówienia, nie tylko historyczne makro
- [x] Cache Redis dla `/internal/meals` (TTL 5 min, unieważniany przy zmianie posiłku)
- [x] Sortowanie: cena, kalorie, nazwa

**Kryteria akceptacji:**
- [x] `?excludeAllergens=GLUTEN,MILK` nie zwraca żadnego posiłku z tymi kategoriami alergenów (test)
- [x] `/internal/meals` dla 300 posiłków odpowiada w < 100 ms (z cache < 10 ms)
- [x] Nieprawidłowa wartość filtra → 400, nie 500

---

### I-025 - Wyszukiwanie pełnotekstowe posiłków

**Etykiety:** `backend` `P2` · **Estymata:** 4 h · **Zależności:** I-024

**Cel:** użytkownik znajduje posiłek po nazwie lub składniku.

**Zadania:**
- [x] PostgreSQL `tsvector` + indeks GIN na nazwie i opisie (konfiguracja `simple` - polski stemming opcjonalnie)
- [x] `GET /api/v1/meals/search?q=...` z rankingiem trafności
- [x] Wyszukiwanie po nazwie składnika
- [x] Debounce po stronie frontendu, limit długości zapytania

> Ukończono 2026-11-25. Ekran menu czeka 300 ms przed wysłaniem zapytania
> o długości 2–100 znaków.
> Test TSX sprawdza zachowanie filtrów, pojedynczy znak, opóźnienie i URL
> z zapytaniem przekraczającym limit.

**Kryteria akceptacji:**
- [x] Zapytanie „kurczak” zwraca posiłki z kurczakiem w nazwie, opisie lub składnikach
- [x] Zapytanie zwracające 0 wyników → pusta lista, nie błąd
- [x] Wstrzyknięcie znaków specjalnych nie powoduje błędu SQL

---

### I-026 - Zarządzanie dostępnością i cenami

**Etykiety:** `backend` `P2` · **Estymata:** 4 h · **Zależności:** I-021

**Cel:** admin steruje ofertą bez usuwania danych historycznych.

**Zadania:**
- [x] `PATCH /api/v1/admin/meals/:id/availability`
- [x] Masowa zmiana dostępności (lista ID)
- [x] Historia zmian cen (tabela `MealPriceHistory`)
- [x] Unieważnienie cache `/internal/meals` po każdej zmianie
- [x] Publikacja zdarzenia `menu.updated`

**Kryteria akceptacji:**
- [x] Wyłączenie posiłku natychmiast usuwa go z puli optymalizatora (cache unieważniony)
- [x] Zmiana ceny nie wpływa na ceny w już złożonych zamówieniach (snapshot)
- [x] Historia cen zawiera poprzednią i nową wartość z datą

> Ukończono 2026-11-25. Test z PostgreSQL zmienia cenę posiłku przez API menu
> po złożeniu zamówienia. Potwierdza pierwotne ceny pozycji i sumę w odczycie
> klienta i w prywatnej migawce dla serwisu płatności.
