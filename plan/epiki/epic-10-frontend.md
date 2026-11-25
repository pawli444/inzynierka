# EPIC-10 — Frontend (React 18 + Vite)

**Fazy:** 1–5 (praca równoległa) · **Estymata:** ~96 h · **Port dev:** 5173

**Cel epiku:** interfejs pokrywający pełną ścieżkę klienta oraz panel administratora.
Frontend rozwijany **równolegle** z backendem — każda funkcja backendu ma swój ekran
w tej samej iteracji.

---

### I-095 — Szkielet aplikacji

**Etykiety:** `frontend` `P0` · **Estymata:** 6 h · **Zależności:** I-006

**Zadania:**
- [x] Vite z szablonem `react-ts`, React 18 + React Router 6; komponenty `.tsx`, logika i klient API `.ts`, `strict` w TypeScript
- [x] Tailwind CSS z paletą i typografią projektu
- [x] React Query (`@tanstack/react-query`) z domyślną konfiguracją (retry, staleTime)
- [x] Klient HTTP (axios) z bazowym URL i interceptorami
- [x] Layout: nagłówek, nawigacja, stopka, kontener treści
- [x] Struktura: `pages/`, `components/`, `hooks/`, `api/`, `lib/`, `contexts/`
- [x] Zmienne środowiskowe Vite (`VITE_API_URL`)

**Kryteria akceptacji:**
- [x] `npm run dev` → aplikacja na `:5173`
- [x] Routing działa, layout responsywny
- [x] Build produkcyjny bez ostrzeżeń

---

### I-096 — Uwierzytelnianie po stronie klienta

**Etykiety:** `frontend` `security` `P0` · **Estymata:** 8 h · **Zależności:** I-010, I-011, I-095

**Zadania:**
- [x] `AuthContext` — access token **wyłącznie w pamięci** (nigdy localStorage)
- [x] Formularze rejestracji i logowania z walidacją (react-hook-form + zod)
- [x] Interceptor axios: `Authorization: Bearer`, `withCredentials: true` dla cookie refresh
- [x] **Automatyczne odświeżanie tokenu przy 401** + kolejkowanie żądań w trakcie odświeżania
- [x] `ProtectedRoute` i `AdminRoute`
- [x] Odtworzenie sesji po odświeżeniu strony (wywołanie `/auth/refresh` przy starcie)
- [x] Po refresh pobranie `/users/me`, bo odpowiedź refresh nie zawiera usera; błędne odświeżenie kończy kolejkę bez pętli retry
- [x] Formularze i cookies zgodne z kontraktem §2.8: rejestracja prowadzi do logowania, logout 204, nagłówek CSRF dla sesji cookie
- [x] Kolejkowanie dotyczy jednej karty; ścisła polityka reuse przy równoległych kartach może wymagać ponownego logowania (ograniczenie MVP)
- [x] Wylogowanie z czyszczeniem stanu

**Kryteria akceptacji:**
- [x] Odświeżenie strony nie wylogowuje użytkownika
- [x] Access token **nie występuje** w localStorage ani sessionStorage (weryfikacja w DevTools)
- [x] Wygaśnięcie tokenu podczas pracy → transparentne odświeżenie, użytkownik nic nie zauważa
- [x] Dwa równoległe żądania z wygasłym tokenem → **jedno** wywołanie `/auth/refresh`

> I-095/I-096: build, strict typecheck i lint przechodzą. 11 testów sesji/tras;
> sprawdzono Chromium desktop/mobile oraz rejestrację, login, reload, kolejkę
> 401 i logout z prawdziwym users-service przez gateway. Zob. docs/frontend.md.
> Profile, menu, jadłospis i administracyjne akcje zamówień nie należą do tego zamknięcia.

---

### I-097 — Kreator profilu żywieniowego

**Etykiety:** `frontend` `P0` · **Estymata:** 8 h · **Zależności:** I-014, I-096

**Zadania:**
- [x] Wielokrokowy formularz: dane podstawowe → aktywność → cel → restrykcje
- [x] Wskaźnik postępu, walidacja per krok, możliwość cofnięcia
- [x] Podgląd na żywo wyliczonego BMR/TDEE/makro
- [x] Wizualizacja rozkładu makro (wykres kołowy, Recharts)
- [x] Wybór alergenów (multiselect z ikonami) i typu diety
- [x] Walidacja 18+, stałe 5 posiłków w MVP i edycja tygodniowego budżetu z widocznym domyślnym limitem 700 zł
- [x] Ekran edycji profilu z podświetleniem zmian celów

**Kryteria akceptacji:**
- [x] Pełny przepływ kreatora bez odświeżania strony
- [x] Zmiana wagi natychmiast aktualizuje podgląd celów
- [x] Błędy walidacji z backendu wyświetlane przy właściwych polach

---

### I-098 — Przeglądanie menu

**Etykiety:** `frontend` `P0` · **Estymata:** 7 h · **Zależności:** I-024, I-095

**Zadania:**
- [x] Siatka kart posiłków ze zdjęciem, makro i ceną
- [x] Panel filtrów: kategoria, kalorie (suwak), makro, dieta, cena
- [x] Wyszukiwarka z debounce
- [x] Paginacja lub infinite scroll (React Query `useInfiniteQuery`)
- [x] Modal szczegółów: składniki, alergeny, pełne makro
- [x] **Wyróżnienie posiłków niezgodnych z profilem** (ikona alergenu)
- [x] Skeleton loading i stan pusty

**Kryteria akceptacji:**
- [x] Filtry łączą się poprawnie i są odzwierciedlone w URL (możliwość udostępnienia linku)
- [x] Posiłek z alergenem użytkownika jest wyraźnie oznaczony
- [x] Lista 300 posiłków przewija się płynnie

---

### I-099 — Strona główna i informacyjna

**Etykiety:** `frontend` `P2` · **Estymata:** 5 h · **Zależności:** I-095

**Zadania:**
- [x] Landing z opisem usługi i wezwaniem do działania
- [x] **Kalkulator kalorii dla gości** (bez logowania) — wyliczenie po stronie klienta
- [x] Sekcja „jak to działa”, cennik, FAQ
- [x] Widoczna klauzula: system nie zastępuje porady dietetyka/lekarza
- [x] Podstawowe SEO (tytuły, meta description)

**Kryteria akceptacji:**
- [x] Kalkulator dla gościa daje wynik zgodny z backendem
- [x] Strona działa bez zalogowania
- [x] Klauzula prawna widoczna bez przewijania na ekranie kalkulatora

> Sprawdzono bez logowania w Chromium przy szerokościach 390 i 1365 px.
> Kalkulator 18+ używa funkcji wspólnej dla profilu i aktualnego wzoru
> z API. Formularz nie wysyła wartości, a wynik dotyczy szacunkowego
> wydatku energii. Cennik odsyła do bieżących cen dań w menu.

---

### I-100 — Generowanie i prezentacja jadłospisu

**Etykiety:** `frontend` `P0` · **Estymata:** 10 h · **Zależności:** I-045, I-046, I-051, I-097

**Cel:** najważniejszy ekran aplikacji.

**Zadania:**
- [x] Przycisk „Generuj plan” z ekranem ładowania (generowanie może trwać sekundy)
- [x] Wybór pierwszego dnia planu; checkout pokaże cały wygenerowany tydzień, bez zmiany dat po akceptacji
- [x] Widok tygodniowy: 7 dni × sloty posiłkowe, siatka kart
- [x] Podsumowanie dnia: kalorie, makro, koszt — z porównaniem do celu
- [x] **Wizualizacja odchylenia** (pasek postępu: cel vs. rzeczywistość, kolor wg odchylenia)
- [x] Podsumowanie tygodnia: średnie kalorie, koszt, różnorodność
- [x] Widok mobilny: przewijanie dni w poziomie
- [x] Obsługa 422 (brak rozwiązania) z czytelnym komunikatem i sugestią
- [x] Akceptacja poprawnego planu przez I-051 przed przejściem do zamówienia

**Kryteria akceptacji:**
- [x] Plan generuje się i wyświetla bez przeładowania strony
- [x] Plan poza C1–C9 nigdy nie jest prezentowany jako gotowy do zamówienia; błąd 422/504 ma czytelny komunikat
- [x] Komunikat przy braku rozwiązania jest zrozumiały dla laika
- [x] Widok czytelny na ekranie 375 px

---

### I-101 — Podmiana posiłku i re-optymalizacja

**Etykiety:** `frontend` `P2` · **Estymata:** 6 h · **Zależności:** I-042, I-100

**Zadania:**
- [x] Przycisk podmiany na karcie posiłku
- [x] Modal z propozycjami alternatyw (posortowane po dopasowaniu)
- [x] Blokowanie posiłków (ikona kłódki) przed re-optymalizacją
- [x] **Podgląd wpływu zmiany:** metryki przed/po
- [x] Cofnięcie zmiany (undo)

**Kryteria akceptacji:**
- [x] Podmiana aktualizuje podsumowanie dnia bez przeładowania
- [x] Zablokowane posiłki pozostają po re-optymalizacji
- [x] Undo przywraca poprzedni stan planu

Ukończono 2026-11-25. Test TSX i próba Chromium na szerokościach 390 i 1365 px
przeszły ścieżkę blokady, podglądu, zapisu i cofnięcia. Klient aktualizuje
podsumowanie z odpowiedzi API. [Edycja szkicu](../../docs/plan-lifecycle.md#edycja-szkicu).

---

### I-102 — Czat z doradcą AI

**Etykiety:** `frontend` `P0` · **Estymata:** 7 h · **Zależności:** I-049, I-096

**Zadania:**
- [x] Widget czatu (panel boczny lub dedykowana strona)
- [x] Lista wiadomości z rozróżnieniem ról, wskaźnik pisania
- [x] Sugerowane pytania startowe („dlaczego tyle białka?”, „czym zastąpić nabiał?”)
- [x] Historia rozmów
- [x] Odbiór odpowiedzi SSE i zachowanie szkicu po błędzie strumienia
- [x] **Widoczna klauzula** o charakterze informacyjnym porad
- [x] Obsługa 429 i 503 z komunikatem

**Kryteria akceptacji:**
- [x] Odpowiedź pojawia się w < 5 s lub widoczny jest wskaźnik oczekiwania
- [x] Niedostępność AI nie blokuje reszty aplikacji
- [x] Klauzula widoczna w interfejsie czatu

> Chromium potwierdziło podgląd fragmentu przed końcowym zdarzeniem,
> wyświetlenie zapisanej odpowiedzi oraz zachowanie szkicu po błędzie 503.
> Scenariusz użył lokalnej odpowiedzi testowej.

---

### I-103 — Składanie zamówienia

**Etykiety:** `frontend` `P0` · **Estymata:** 8 h · **Zależności:** I-015, I-051, I-055, I-067, I-100

**Zadania:**
- [x] Podsumowanie zamówienia: plan, okres, adres, kwota
- [x] Daty z zaakceptowanego planu i wybór adresu (z możliwością dodania nowego); zmiana tygodnia wymaga nowego planu
- [x] Kody rabatowe nie należą do tego zadania; pole pojawia się dopiero z opcjonalnym I-060
- [x] Akceptacja regulaminu (checkbox wymagany)
- [x] Przekierowanie do Stripe Checkout
- [x] Strony `success` i `cancel` z odpytywaniem statusu płatności (polling)

**Kryteria akceptacji:**
- [x] Pełna ścieżka do Stripe działa z kartą testową
- [x] Powrót ze Stripe pokazuje aktualny status zamówienia
- [x] Powrót przez cancel_url pokazuje nieopłacone zamówienie i pozwala wrócić do tej samej otwartej sesji; nie oznacza CANCELLED

---

### I-104 — Historia zamówień i śledzenie

**Etykiety:** `frontend` `P1` · **Estymata:** 6 h · **Zależności:** I-059, I-103

**Zadania:**
- [x] Lista zamówień z filtrem po statusie
- [x] Szczegóły zamówienia z osią czasu statusów
- [x] Status zamówienia i postęp realizacji; szczegółowy harmonogram/ETA dopiero z opcjonalnym I-091
- [x] Brak ręcznego anulowania w MVP; status wygasłej płatności aktualizuje backend po potwierdzeniu przez Stripe
- [x] Ponowny zakup wymaga nowego planu na nowe daty i ponownej akceptacji, zamiast ponownego użycia mealPlanId

**Kryteria akceptacji:**
- [x] Oś czasu odzwierciedla `OrderStatusHistory`
- [x] Wygaśnięcie sesji i oczekiwanie na jej rozstrzygnięcie mają różne, czytelne komunikaty; brak obietnicy zwrotów w MVP
- [x] Widok działa na urządzeniu mobilnym

---

### I-105 — Panel administratora

**Etykiety:** `frontend` `P0` · **Estymata:** 10 h · **Zależności:** I-021, I-096

**Zadania:**
- [x] Layout panelu z nawigacją boczną, dostęp tylko dla `ADMIN`
- [x] CRUD posiłków: tabela, formularz, przypisywanie składników i alergenów
- [x] Import CSV z podglądem i raportem błędów
- [x] Podstawowe zadanie obejmuje wyłącznie zarządzanie menu; panel zamówień, dashboard i benchmarki pozostają rozszerzeniem realizowanym wraz z I-061/I-052

**Kryteria akceptacji:**
- [x] CLIENT wpisujący `/admin` → przekierowanie, brak dostępu do danych
- [x] Dodanie posiłku natychmiast widoczne w menu klienta
- [x] CRUD menu działa bez implementacji opcjonalnych API administratora zamówień i benchmarków

---

### I-106 — Obsługa błędów i stanów granicznych

**Etykiety:** `frontend` `P0` · **Estymata:** 5 h · **Zależności:** I-095

**Zadania:**
- [x] `ErrorBoundary` z ekranem awaryjnym
- [x] Toasty dla błędów API z komunikatami po polsku (mapowanie kodów błędów)
- [x] Skeletony ładowania dla każdego widoku listowego
- [x] Stany puste z podpowiedzią działania („nie masz jeszcze planu — wygeneruj pierwszy”)
- [x] Strona 404 i 403
- [x] Wykrycie braku połączenia z API + komunikat

**Kryteria akceptacji:**
- [x] Błąd 500 z API nie powoduje białego ekranu
- [x] Każdy widok listowy ma stan ładowania i stan pusty
- [x] Komunikaty są zrozumiałe dla użytkownika nietechnicznego

---

### I-107 — Responsywność i dostępność

**Etykiety:** `frontend` `P1` · **Estymata:** 5 h · **Zależności:** I-100, I-103

**Zadania:**
- [x] Przegląd wszystkich widoków na szerokościach 375 / 768 / 1440 px
- [x] Nawigacja mobilna (hamburger)
- [x] Kontrast zgodny z WCAG AA
- [x] Nawigacja klawiaturą, widoczny focus
- [x] `aria-label` na przyciskach ikonowych, `alt` na obrazach
- [x] Audyt Lighthouse

**Kryteria akceptacji:**
- [x] Lighthouse Accessibility ≥ 90
- [x] Pełna ścieżka zakupowa wykonalna wyłącznie klawiaturą
- [x] Brak poziomego przewijania na 375 px

---

### I-108 — Optymalizacja wydajności frontendu

**Etykiety:** `frontend` `P3` · **Estymata:** 5 h · **Zależności:** I-105

**Zadania:**
- [x] Code splitting per trasa (`React.lazy` + `Suspense`)
- [x] Lazy loading obrazów posiłków
- [x] Memoizacja kosztownych komponentów listy
- [x] Konfiguracja `staleTime` i `gcTime` w React Query
- [x] Analiza rozmiaru bundla (`rollup-plugin-visualizer`)

**Kryteria akceptacji:**
- [x] Początkowy bundle < 300 kB (gzip)
- [x] Lighthouse Performance ≥ 85
- [x] Panel admina nie jest ładowany dla zwykłego użytkownika

Ukończono 2026-11-25. W lokalnym buildzie strona główna pobrała 127 355 bajtów
JS i CSS po gzip. Lighthouse Mobile Performance dał 100/100. Chromium
potwierdził przekierowanie klienta do `/403` bez pobrania kodu panelu.
[Wyniki i polecenia](../../docs/frontend-performance.md).
