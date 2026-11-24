# EPIC-02 — users-service

**Faza:** 1 (tydzień 4–11) · **Kamień milowy:** M1 · **Estymata:** ~53 h · **Port:** 3001

**Cel epiku:** pełne zarządzanie tożsamością i profilem żywieniowym — od rejestracji
po wyliczone cele kaloryczne i makroskładnikowe, które są wejściem dla optymalizatora.

---

### I-010 — Rejestracja i logowanie

**Etykiety:** `backend` `security` `P0` · **Estymata:** 10 h · **Zależności:** I-005, I-006

**Cel:** użytkownik zakłada konto, a następnie loguje się i otrzymuje sesję według kontraktu §2.8.

**Zadania:**
- [x] Model Prisma `User` + migracja
- [x] Model `RefreshToken` do wydania i unieważnienia sesji; I-011 dodaje rotację i endpoint refresh
- [x] `POST /api/v1/auth/register` — walidacja (express-validator), bcrypt (rounds z ENV, min. 12), 201
- [x] `POST /api/v1/auth/login` — porównanie hasha, wydanie access JWT (15 min) i refresh tokenu
- [x] Refresh token: losowe 256 bit, do bazy wyłącznie hash SHA-256, cookie HttpOnly + SameSite=Strict + Secure w produkcji według §2.8
- [x] `POST /api/v1/auth/logout` — unieważnienie tokenu i wyczyszczenie cookie
- [x] `GET /api/v1/users/me`
- [x] `GET /internal/users/:id/contact` chronione Service-Token, wyłącznie id/email/firstName do powiadomień
- [x] Utworzenie User i `user.registered` w lokalnym outboxie w jednej transakcji; wysyłka poza requestem
- [x] Jawny kontrakt §2.8: register 201 bez autologowania, login 200 z accessToken/expiresIn/user, logout 204, me 200; DTO bez hashy/refresh tokenu
- [x] Hasło min. 10 znaków i maks. 72 bajty UTF-8 dla bcrypt; przekroczenie odrzucane, bez obcinania
- [x] Cookie refresh Path=/api/v1/auth, host-only; Secure w produkcji, lokalny HTTP tylko dev/test; usuwanie z identycznymi atrybutami

**Kryteria akceptacji:**
- [x] Hash bcrypt ma koszt zgodny z `BCRYPT_ROUNDS` i co najmniej 12 (nie wymagamy zawsze dokładnie 12)
- [x] Rejestracja na istniejący e-mail → 409 z ogólnym komunikatem; świadomie dokumentujemy możliwość rozpoznania zajętego adresu po statusie, ograniczaną rate limitingiem
- [x] Błędny e-mail i błędne hasło zwracają **identyczny** komunikat i zbliżony czas odpowiedzi
- [x] Refresh token nie jest dostępny z JavaScriptu (`document.cookie` go nie widzi)
- [x] Testy integracyjne: rejestracja, duplikat, logowanie poprawne/błędne, `/me` bez tokenu
- [x] Awaria Redis przy rejestracji nie gubi zdarzenia; rollback nie zostawia ani konta, ani outboxu

---

### I-011 — Rotacja refresh tokenów z wykrywaniem reuse

**Etykiety:** `backend` `security` `P0` · **Estymata:** 8 h · **Zależności:** I-010

**Cel:** ponowne użycie zużytego refresh tokenu blokuje odświeżanie całej rodziny; access JWT wygasa najpóźniej po 15 min.

**Zadania:**
- [x] Model `RefreshToken` z `familyId`, `revokedAt`, `expiresAt`, `userAgent`, `ipAddress`
- [x] `POST /api/v1/auth/refresh` — jednorazowość tokenu, wydanie następcy w tej samej rodzinie
- [x] Wykrycie użycia unieważnionego tokenu → **unieważnienie całej rodziny** + log bezpieczeństwa
- [x] Atomowe zużycie starego tokenu i zapis następcy; blokada wiersza lub warunkowy UPDATE zapobiega dwóm następcom
- [x] Przy reuse zapis unieważnienia rodziny musi zostać zatwierdzony przed odpowiedzią 401; wyjątek nie może wycofać tej zmiany
- [x] Refresh zwraca accessToken/expiresIn i cookie; dane użytkownika pobiera się osobno przez `/users/me`
- [x] Zadanie czyszczące wygasłe tokeny (cron w serwisie lub `node-cron`)
- [x] Limit aktywnych sesji na użytkownika (np. 5) — najstarsze unieważniane

**Kryteria akceptacji:**
- [x] Test: dwukrotne użycie tego samego refresh tokenu → 401 + wszystkie tokeny rodziny unieważnione
- [x] Wygasły token → 401
- [x] Dwa równoległe odświeżenia nie tworzą dwóch ważnych następców; przy ścisłej polityce reuse kończą się unieważnieniem rodziny
- [x] Zdarzenie reuse pojawia się w logach z poziomem `warn` i identyfikatorem użytkownika

---

### I-012 — Kalkulator BMR / TDEE / makroskładników

**Etykiety:** `backend` `research` `P0` · **Estymata:** 6 h · **Zależności:** I-010

**Cel:** deterministyczne wyliczenie celów żywieniowych — wejście dla optymalizatora.

**Zadania:**
- [x] Implementacja Mifflin-St Jeor dla obu płci
- [x] Mnożniki aktywności (5 poziomów) → TDEE
- [x] Modyfikacja wg celu: −20 % / 0 / +15 %
- [x] Rozkład makro wg celu, przeliczenie na gramy (4/4/9 kcal)
- [x] Reguła prototypu: max(wynik wg celu, BMR, 1500 kcal M / 1200 kcal K); ograniczenie projektowe dla 18+, nie gwarancja medyczna
- [x] Alternatywny wzór Harris-Benedict za flagą — do porównania w pracy
- [x] Dokumentacja wzorów w `docs/nutrition-formulas.md` ze źródłami bibliograficznymi

**Kryteria akceptacji:**
- [x] Testy jednostkowe na min. 10 przypadkach z ręcznie policzonymi wartościami (oba płcie, wszystkie poziomy aktywności, wszystkie cele)
- [x] Przypadki brzegowe: bardzo niska waga + redukcja → zadziałała podłoga
- [x] Suma kalorii z makro = cel kaloryczny ±5 kcal (błąd zaokrągleń)
- [x] Pokrycie modułu ≥ 95 %

---

### I-013 — Profil żywieniowy

**Etykiety:** `backend` `P0` · **Estymata:** 6 h · **Zależności:** I-012

**Cel:** użytkownik zapisuje dane antropometryczne i cel, system wylicza i zamraża cele.

**Zadania:**
- [x] Model `NutritionProfile` + migracja
- [x] `POST /api/v1/users/me/profile` i `PATCH` — walidacja zakresów (waga 30–300 kg, wzrost 100–250 cm, wiek ≥18); MVP: 5 posiłków, budżet w groszach z jawnym domyślnym limitem 700 zł
- [x] Automatyczne przeliczenie BMR/TDEE/makro przy każdym zapisie
- [x] `GET /api/v1/users/me/profile`
- [x] Publikacja `user.profile.updated` (konsument: recommendations-service — unieważnienie cache)
- [x] `GET /internal/users/:id/nutrition-profile` — dla recommendations-service

**Kryteria akceptacji:**
- [x] Zapis profilu zwraca wyliczone `targetCalories` i makro
- [x] Zmiana wagi → zaktualizowane cele (test integracyjny)
- [x] Wartości poza zakresem → 400 z listą pól
- [x] Trasa `/internal/*` bez `X-Service-Token` → 403

---

### I-014 — Alergie, preferencje i wykluczenia

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-013

**Cel:** twarde ograniczenia dla optymalizatora — bezpieczeństwo zdrowotne użytkownika.

**Zadania:**
- [x] Model `UserRestriction` (`ALLERGEN` / `DIET_TYPE` / `DISLIKED_INGREDIENT`)
- [x] `PUT /api/v1/users/me/restrictions` — pełne zastąpienie listy
- [x] Zmiana restrykcji zwiększa profileVersion i zapisuje `user.profile.updated` w outboxie tej samej transakcji
- [x] Walidacja kodów alergenów wobec słownika 14 kategorii alergenów UE
- [x] Słownik wspólny z menu i ewaluatorem (§3.2); `MILK` nie jest zastępowany tagiem `LACTOSE_FREE`
- [x] Typy diet: `VEGETARIAN`, `VEGAN`, `GLUTEN_FREE`, `LACTOSE_FREE`, `KETO`
- [x] Zwracanie restrykcji razem z profilem na trasie `/internal/*`

**Kryteria akceptacji:**
- [x] Nieznany kod alergenu → 400
- [x] Restrykcje widoczne w odpowiedzi `/internal/users/:id/nutrition-profile`
- [x] Test: usunięcie restrykcji faktycznie ją kasuje (nie zostaje sierota w bazie)

---

### I-015 — Adresy dostawy

**Etykiety:** `backend` `P0` · **Estymata:** 5 h · **Zależności:** I-013

**Cel:** poprawny adres możliwy do użycia przy zamówieniu, bez zależności od dostępności ORS.

**Zadania:**
- [x] Model `Address` + CRUD (`GET`, `POST`, `PATCH`, `DELETE /api/v1/users/me/addresses`)
- [x] Walidacja kodu pocztowego (format PL `NN-NNN`)
- [x] Pola lat/lng opcjonalne; geokodowanie i weryfikacja współrzędnych należą do I-086 w fazie dostaw
- [x] Status weryfikacji adresu; brak współrzędnych nie blokuje zapisu ani płatności, ale blokuje wyznaczenie trasy do tego adresu
- [x] Logika `isDefault` (dokładnie jeden domyślny)
- [x] `GET /internal/users/:id/address`

**Kryteria akceptacji:**
- [x] Adres można zapisać i użyć w zamówieniu bez dostępu do ORS
- [x] Zmiana adresu użytkownika nie zmienia jego migawki w istniejącym zamówieniu
- [x] Ustawienie nowego domyślnego adresu odznacza poprzedni

Odbiór 24.11.2026. Test systemowy HTTPS zmienił ulicę przez users-service po
potwierdzeniu zamówienia. Odczyt przez orders-service zwrócił całą pierwotną
migawkę. [Scenariusz](../../scripts/security/system-scenarios.ts).

---

### I-016 — Reset hasła i zmiana hasła

**Etykiety:** `backend` `security` `P1` · **Estymata:** 5 h · **Zależności:** I-010, I-075

**Cel:** bezpieczne odzyskiwanie dostępu do konta.

**Zadania:**
- [x] `POST /api/v1/auth/password-reset/request` — token jednorazowy, ważny 30 min, **hash w bazie**
- [x] `POST /api/v1/auth/password-reset/confirm` — walidacja tokenu, ustawienie hasła, unieważnienie tokenu
- [x] `PATCH /api/v1/users/me/password` — wymaga podania starego hasła
- [x] **Po zmianie hasła:** unieważnienie wszystkich refresh tokenów użytkownika
- [x] Publikacja zdarzenia do notifications-service
- [x] Rate limit: 3 żądania/godz. na e-mail

**Kryteria akceptacji:**
- [x] Odpowiedź na żądanie resetu jest identyczna dla istniejącego i nieistniejącego e-maila
- [x] Token użyty dwa razy → 400
- [x] Po zmianie hasła stare refresh tokeny nie działają; już wydany access JWT zachowuje maksymalnie pozostałe 15 min ważności (jawna granica MVP)

---

### I-017 — Ochrona przed brute force i blokada konta

**Etykiety:** `backend` `security` `P0` · **Estymata:** 4 h · **Zależności:** I-010

**Cel:** logowanie odporne na atak słownikowy.

**Zadania:**
- [x] Rate limit 5 prób / 15 min na klucz (IP + e-mail), licznik w Redis
- [x] Blokada konta na 30 min po 10 nieudanych próbach; zdarzenie powiadomienia w outboxie, e-mail jest dostarczany po wdrożeniu E08
- [x] Reset licznika po udanym logowaniu
- [x] Log audytowy nieudanych prób (bez hasła!)
- [x] Sprawdzanie hasła wobec listy najczęstszych (`zxcvbn` lub lista top-10k)

**Kryteria akceptacji:**
- [x] 6. próba w oknie → 429 z `Retry-After`
- [x] Hasło `Password123` odrzucone jako zbyt popularne
- [x] Test integracyjny odtwarzający scenariusz blokady

---

### I-018 — Panel administratora: zarządzanie użytkownikami

**Etykiety:** `backend` `P3` · **Estymata:** 4 h · **Zależności:** I-013

**Cel:** admin widzi i moderuje konta.

**Zadania:**
- [x] `GET /api/v1/admin/users` — lista z paginacją, filtrem po roli i statusie
- [x] `PATCH /api/v1/admin/users/:id` — dezaktywacja/aktywacja konta
- [x] Middleware `requireRole('ADMIN')` na całym routerze
- [x] Log audytowy operacji administracyjnych

**Kryteria akceptacji:**
- [x] CLIENT wywołujący trasę admina → 403
- [x] Dezaktywowany użytkownik nie może się zalogować
- [x] Lista nie zwraca hashy haseł ani tokenów

## Stan weryfikacji — 2026-11-02

API I-010…I-018 zaimplementowane i sprawdzone lokalnie. I-016 ma działającą
ścieżkę e-mail przez MailHog i minimalnego konsumenta notifications-service;
nie oznacza to ukończenia całego I-075/E08 ani testu rzeczywistego SendGrid.
Jedno kryterium I-015 dotyczące istniejących zamówień pozostaje do testu w E06.
Instrukcja API i uruchomienia: [users-service.md](../../docs/users-service.md).
