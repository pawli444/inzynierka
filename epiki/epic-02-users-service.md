# EPIC-02 — users-service

**Faza:** 1 (tydzień 3–5) · **Kamień milowy:** M1 · **Estymata:** ~52 h · **Port:** 3001

**Cel epiku:** pełne zarządzanie tożsamością i profilem żywieniowym — od rejestracji
po wyliczone cele kaloryczne i makroskładnikowe, które są wejściem dla optymalizatora.

---

### I-010 — Rejestracja i logowanie

**Etykiety:** `backend` `security` `P0` · **Estymata:** 8 h · **Zależności:** I-005

**Cel:** użytkownik zakłada konto i otrzymuje parę tokenów.

**Zadania:**
- [ ] Model Prisma `User` + migracja
- [ ] `POST /api/v1/auth/register` — walidacja (express-validator), bcrypt (rounds z ENV, min. 12), 201
- [ ] `POST /api/v1/auth/login` — porównanie hasha, wydanie access JWT (15 min) i refresh tokenu
- [ ] Refresh token: losowe 256 bit, do bazy trafia **wyłącznie hash SHA-256**, do klienta cookie `httpOnly` + `Secure` + `SameSite=Strict`
- [ ] `POST /api/v1/auth/logout` — unieważnienie tokenu i wyczyszczenie cookie
- [ ] `GET /api/v1/users/me`
- [ ] Publikacja zdarzenia `user.registered`

**Kryteria akceptacji:**
- [ ] Hash w bazie zaczyna się od `$2b$12$`
- [ ] Rejestracja na istniejący e-mail → 409, komunikat nie ujawnia istnienia konta w sposób umożliwiający enumerację
- [ ] Błędny e-mail i błędne hasło zwracają **identyczny** komunikat i zbliżony czas odpowiedzi
- [ ] Refresh token nie jest dostępny z JavaScriptu (`document.cookie` go nie widzi)
- [ ] Testy integracyjne: rejestracja, duplikat, logowanie poprawne/błędne, `/me` bez tokenu

---

### I-011 — Rotacja refresh tokenów z wykrywaniem reuse

**Etykiety:** `backend` `security` `P1` · **Estymata:** 6 h · **Zależności:** I-010

**Cel:** kradzież refresh tokenu jest wykrywana i unieważnia całą sesję.

**Zadania:**
- [ ] Model `RefreshToken` z `familyId`, `revokedAt`, `expiresAt`, `userAgent`, `ipAddress`
- [ ] `POST /api/v1/auth/refresh` — jednorazowość tokenu, wydanie następcy w tej samej rodzinie
- [ ] Wykrycie użycia unieważnionego tokenu → **unieważnienie całej rodziny** + log bezpieczeństwa
- [ ] Zadanie czyszczące wygasłe tokeny (cron w serwisie lub `node-cron`)
- [ ] Limit aktywnych sesji na użytkownika (np. 5) — najstarsze unieważniane

**Kryteria akceptacji:**
- [ ] Test: dwukrotne użycie tego samego refresh tokenu → 401 + wszystkie tokeny rodziny unieważnione
- [ ] Wygasły token → 401
- [ ] Zdarzenie reuse pojawia się w logach z poziomem `warn` i identyfikatorem użytkownika

---

### I-012 — Kalkulator BMR / TDEE / makroskładników

**Etykiety:** `backend` `research` `P0` · **Estymata:** 6 h · **Zależności:** I-010

**Cel:** deterministyczne wyliczenie celów żywieniowych — wejście dla optymalizatora.

**Zadania:**
- [ ] Implementacja Mifflin-St Jeor dla obu płci
- [ ] Mnożniki aktywności (5 poziomów) → TDEE
- [ ] Modyfikacja wg celu: −20 % / 0 / +15 %
- [ ] Rozkład makro wg celu, przeliczenie na gramy (4/4/9 kcal)
- [ ] **Podłoga bezpieczeństwa:** cel nie schodzi poniżej BMR ani poniżej 1500 kcal (M) / 1200 kcal (K)
- [ ] Alternatywny wzór Harris-Benedict za flagą — do porównania w pracy
- [ ] Dokumentacja wzorów w `docs/nutrition-formulas.md` ze źródłami bibliograficznymi

**Kryteria akceptacji:**
- [ ] Testy jednostkowe na min. 10 przypadkach z ręcznie policzonymi wartościami (oba płcie, wszystkie poziomy aktywności, wszystkie cele)
- [ ] Przypadki brzegowe: bardzo niska waga + redukcja → zadziałała podłoga
- [ ] Suma kalorii z makro = cel kaloryczny ±5 kcal (błąd zaokrągleń)
- [ ] Pokrycie modułu ≥ 95 %

---

### I-013 — Profil żywieniowy

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-012

**Cel:** użytkownik zapisuje dane antropometryczne i cel, system wylicza i zamraża cele.

**Zadania:**
- [ ] Model `NutritionProfile` + migracja
- [ ] `POST /api/v1/users/me/profile` i `PATCH` — walidacja zakresów (waga 30–300 kg, wzrost 100–250 cm, wiek ≥ 16)
- [ ] Automatyczne przeliczenie BMR/TDEE/makro przy każdym zapisie
- [ ] `GET /api/v1/users/me/profile`
- [ ] Publikacja `user.profile.updated` (konsument: recommendations-service — unieważnienie cache)
- [ ] `GET /internal/users/:id/nutrition-profile` — dla recommendations-service

**Kryteria akceptacji:**
- [ ] Zapis profilu zwraca wyliczone `targetCalories` i makro
- [ ] Zmiana wagi → zaktualizowane cele (test integracyjny)
- [ ] Wartości poza zakresem → 400 z listą pól
- [ ] Trasa `/internal/*` bez `X-Service-Token` → 403

---

### I-014 — Alergie, preferencje i wykluczenia

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-013

**Cel:** twarde ograniczenia dla optymalizatora — bezpieczeństwo zdrowotne użytkownika.

**Zadania:**
- [ ] Model `UserRestriction` (`ALLERGEN` / `DIET_TYPE` / `DISLIKED_INGREDIENT`)
- [ ] `PUT /api/v1/users/me/restrictions` — pełne zastąpienie listy
- [ ] Walidacja kodów alergenów wobec słownika 8 alergenów UE
- [ ] Typy diet: `VEGETARIAN`, `VEGAN`, `GLUTEN_FREE`, `LACTOSE_FREE`, `KETO`
- [ ] Zwracanie restrykcji razem z profilem na trasie `/internal/*`

**Kryteria akceptacji:**
- [ ] Nieznany kod alergenu → 400
- [ ] Restrykcje widoczne w odpowiedzi `/internal/users/:id/nutrition-profile`
- [ ] Test: usunięcie restrykcji faktycznie ją kasuje (nie zostaje sierota w bazie)

---

### I-015 — Adresy dostawy z geokodowaniem

**Etykiety:** `backend` `P1` · **Estymata:** 5 h · **Zależności:** I-013

**Cel:** adresy gotowe do optymalizacji tras (ze współrzędnymi).

**Zadania:**
- [ ] Model `Address` + CRUD (`GET`, `POST`, `PATCH`, `DELETE /api/v1/users/me/addresses`)
- [ ] Walidacja kodu pocztowego (format PL `NN-NNN`)
- [ ] Geokodowanie przez ORS `/geocode/search` przy zapisie, zapis lat/lng
- [ ] Obsługa niepowodzenia geokodowania → zapis adresu bez współrzędnych + flaga do ręcznej weryfikacji
- [ ] Logika `isDefault` (dokładnie jeden domyślny)
- [ ] `GET /internal/users/:id/address`

**Kryteria akceptacji:**
- [ ] Poprawny adres warszawski otrzymuje sensowne współrzędne
- [ ] Niedostępność ORS nie blokuje zapisu adresu
- [ ] Ustawienie nowego domyślnego adresu odznacza poprzedni

---

### I-016 — Reset hasła i zmiana hasła

**Etykiety:** `backend` `security` `P1` · **Estymata:** 5 h · **Zależności:** I-010, I-075

**Cel:** bezpieczne odzyskiwanie dostępu do konta.

**Zadania:**
- [ ] `POST /api/v1/auth/password-reset/request` — token jednorazowy, ważny 30 min, **hash w bazie**
- [ ] `POST /api/v1/auth/password-reset/confirm` — walidacja tokenu, ustawienie hasła, unieważnienie tokenu
- [ ] `PATCH /api/v1/users/me/password` — wymaga podania starego hasła
- [ ] **Po zmianie hasła:** unieważnienie wszystkich refresh tokenów użytkownika
- [ ] Publikacja zdarzenia do notifications-service
- [ ] Rate limit: 3 żądania/godz. na e-mail

**Kryteria akceptacji:**
- [ ] Odpowiedź na żądanie resetu jest identyczna dla istniejącego i nieistniejącego e-maila
- [ ] Token użyty dwa razy → 400
- [ ] Po zmianie hasła stare sesje przestają działać (test)

---

### I-017 — Ochrona przed brute force i blokada konta

**Etykiety:** `backend` `security` `P1` · **Estymata:** 4 h · **Zależności:** I-010

**Cel:** logowanie odporne na atak słownikowy.

**Zadania:**
- [ ] Rate limit 5 prób / 15 min na klucz (IP + e-mail), licznik w Redis
- [ ] Blokada konta na 30 min po 10 nieudanych próbach + e-mail powiadamiający
- [ ] Reset licznika po udanym logowaniu
- [ ] Log audytowy nieudanych prób (bez hasła!)
- [ ] Sprawdzanie hasła wobec listy najczęstszych (`zxcvbn` lub lista top-10k)

**Kryteria akceptacji:**
- [ ] 6. próba w oknie → 429 z `Retry-After`
- [ ] Hasło `Password123` odrzucone jako zbyt popularne
- [ ] Test integracyjny odtwarzający scenariusz blokady

---

### I-018 — Panel administratora: zarządzanie użytkownikami

**Etykiety:** `backend` `P3` · **Estymata:** 4 h · **Zależności:** I-013

**Cel:** admin widzi i moderuje konta.

**Zadania:**
- [ ] `GET /api/v1/admin/users` — lista z paginacją, filtrem po roli i statusie
- [ ] `PATCH /api/v1/admin/users/:id` — dezaktywacja/aktywacja konta
- [ ] Middleware `requireRole('ADMIN')` na całym routerze
- [ ] Log audytowy operacji administracyjnych

**Kryteria akceptacji:**
- [ ] CLIENT wywołujący trasę admina → 403
- [ ] Dezaktywowany użytkownik nie może się zalogować
- [ ] Lista nie zwraca hashy haseł ani tokenów
