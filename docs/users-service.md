# users-service - epik 02

Backend działa przez gateway na `http://localhost:8080`. Konta i sesje opisuje
[accounts.md](accounts.md), wzory i zaokrąglenia [nutrition-formulas.md](nutrition-formulas.md).
Komponenty React należą do E10; ten epik dostarcza API.

## Uruchomienie i migracja bez ręcznego eksportowania hasła

Z katalogu głównego, z istniejącym `.env`:

```bash
npm ci
npm run db:generate --workspace=@nutriplan/users-service
docker compose up -d postgres redis mailhog
npm run db:migrate:users
docker compose up -d --build users-service api-gateway notifications-service
```

Skrypt `db:migrate:users` bierze POSTGRES_PASSWORD/POSTGRES_PORT z `.env`, koduje
hasło jako fragment URL i migruje lokalną bazę users. Nie wyświetla sekretu.
Migracja `202611020002_profile_security` zachowuje istniejące konta i tokeny.

## Profil

Wymagane `Authorization: Bearer <accessToken>`:

```http
POST /api/v1/users/me/profile
Content-Type: application/json

{"sex":"MALE","birthDate":"1995-06-15","heightCm":180,"weightKg":80,"activityLevel":"MODERATE","goal":"MAINTENANCE"}
```

POST zwraca 201, drugi POST 409. PATCH tej samej ścieżki przyjmuje częściowe zmiany,
np. `{"weightKg":85}`. GET zwraca zapisany profil z celami i restrictions.
`weeklyBudgetPln` jest historyczną nazwą pola, jego jednostką są **grosze**;
domyślnie 70000 (700 zł). mealsPerDay zawsze 5. Dane spoza zakresu zwracają 400
z listą pól. Version rośnie przy każdym zapisie i zmianie ograniczeń.
Zapis i `user.profile.updated` są jedną transakcją. Wszystkie zdarzenia użytkownika
mają wspólny, rosnący sequence; outbox nie wyprzedza wcześniejszych nieopublikowanych
zdarzeń tego samego użytkownika.

## Ograniczenia

```http
PUT /api/v1/users/me/restrictions
Content-Type: application/json

{"restrictions":[{"type":"ALLERGEN","value":"MILK"},{"type":"DIET_TYPE","value":"LACTOSE_FREE"},{"type":"DISLIKED_INGREDIENT","value":"brokuły"}]}
```

PUT zastępuje całą listę, `{"restrictions":[]}` usuwa wszystkie wpisy. Zduplikowane
wartości są scalane. Wymagany jest istniejący profil. Słownik 14 alergenów i pięciu
diet znajduje się we wspólnym `libs/contracts/src/nutrition.ts`, dla przyszłego
menu i ewaluatora. MILK i LACTOSE_FREE mają odrębne znaczenie.

## Adresy

GET/POST `/api/v1/users/me/addresses`, PATCH/DELETE `/api/v1/users/me/addresses/:id`.
Przykładowe ciało POST:

```json
{
  "street": "Testowa 1/2",
  "city": "Warszawa",
  "postalCode": "00-001",
  "label": "Dom",
  "isDefault": true
}
```

Współrzędne nie są wymagane. Adres jest PENDING; weryfikacja i geokodowanie należą
do E09. Nie przyjmujemy verificationStatus od klienta. Zmiana lokalizacji unieważnia
wcześniejszą weryfikację. Pierwszy adres automatycznie staje się domyślny; ustawienie
innego odznacza poprzedni. Usunięcie domyślnego wybiera kolejny, jeżeli istnieje.
Samo isDefault=false nie usuwa jedynego domyślnego - wybierz inny lub usuń adres.
Blokada użytkownika i częściowy indeks UNIQUE zabezpieczają równoległe operacje.
Cudze adresy zwracają 404. Orders-service w E06 ma zapisywać kopię adresu w zamówieniu;
pełny test niezmienności tej kopii wymaga powstania E06.

## Bezpieczeństwo i hasła

Logowanie: maksymalnie 5 prób / 15 min na (IP,email) w Redis. Szósta próba zwraca
429 z Retry-After. Poprawne logowanie zeruje licznik IP/email i błędy konta.
Dziesięć błędów konta, także z różnych IP, blokuje logowanie na 30 minut i zapisuje
`user.account.locked`. Awaria Redis odmawia logowania/resetu z 503. Gateway nadpisuje
X-Forwarded-For; port users-service jest dostępny wyłącznie w sieci Compose.
Przy dodaniu publicznego reverse proxy trzeba skonfigurować zaufane adresy proxy,
aby zachować rzeczywiste IP klienta. Nie ufamy nagłówkowi podanemu przez przeglądarkę.

Hasła mają minimum 10 znaków i maksimum 72 bajty UTF-8. Przy rejestracji, zmianie
oraz resecie odrzucamy listę SecLists top-10k plus jawne Password123. Źródło i
licencja są w `src/auth/data/README.md`. Starsze hasło można nadal wykorzystać do
logowania; regułę stosujemy przy ustawianiu nowego hasła.

- POST `/api/v1/auth/password-reset/request`: `{"email":"jan@example.com"}` → 202
  z identyczną odpowiedzią dla brakującego konta, limit 3/h na email.
- POST `/api/v1/auth/password-reset/confirm`: `{"token":"<64 znaki hex>","password":"NoweBezpieczneHaslo456!"}` → 204.
  Token jest jednorazowy i ważny 30 min. Kolejne żądanie resetu zastępuje wcześniejsze.
- PATCH `/api/v1/users/me/password`: JWT oraz `{"oldPassword":"...","password":"..."}` → 204.
  Błędne obecne hasło zwraca 401 z kodem `INVALID_CURRENT_PASSWORD`.

Reset i zmiana hasła unieważniają wszystkie refresh tokeny i pozostałe tokeny resetu.
Wydany JWT może działać jeszcze do 15 minut. Nie ma automatycznego logowania po resecie.

## Lokalna poczta i zależność od E08

Uruchomiony notifications-service odbiera trzy zdarzenia bezpieczeństwa przez
Redis Streams. Lokalna skrzynka jest pod `http://localhost:8025`. Wybierz
„Nie pamiętam hasła” na stronie logowania i otwórz link z e-maila.
`/reset-password#token=...` otwiera formularz nowego hasła. Fragment URL ogranicza
przekazanie tokenu w Referer. Adres pochodzi z FRONTEND_URL.

Zalogowany użytkownik może zmienić hasło w „Moim koncie”. Przy błędnym
obecnym haśle sesja pozostaje aktywna. Po pomyślnej zmianie aplikacja wraca
do logowania.

W tabeli resetu zapisany jest SHA-256, w outboxie i Streams kopia zaszyfrowana
AES-256-GCM kluczem wydzielonym z SERVICE_TOKEN. Users i notifications muszą mieć
zgodny SERVICE_TOKEN. Nie zmieniaj tego sekretu w trakcie oczekującej wysyłki.
Surowy token pojawia się dopiero w wiadomości; nie jest logowany.

To fragment E08 potrzebny dla I-016: MailTransport (mailhog/sendgrid/noop), odbiór
Streams, potwierdzenie po wysyłce i lokalny ProcessedEvent. Pozostałe szablony,
Notification, panel, endpoint wysyłki i pełne zarządzanie błędami pozostają E08.
Tryb sendgrid jest transportem SMTP z TLS i kluczem API; rzeczywista wysyłka wymaga
zweryfikowanego EMAIL_FROM. Nie była testowana na zewnętrznym dostawcy.

Wysyłka SMTP i zapis w PostgreSQL nie są wspólną transakcją: awaria pomiędzy nimi
może powtórzyć e-mail. Ten sam eventId ma stały Message-ID; nie obiecujemy exactly-once.
ProcessedEvent usuwa zwykłe duplikaty po poprawnym zatwierdzeniu. Niepotwierdzone
wpisy są przejmowane po 60 sekundach. Nie kasujemy strumieni ani pending entries.

## Administrator i endpointy wewnętrzne

GET `/api/v1/admin/users?page=1&limit=20&role=CLIENT&isActive=true` oraz
PATCH `/api/v1/admin/users/:id` z `{"isActive":false}` wymagają roli ADMIN.
Lista nie ujawnia hashy ani tokenów. Dezaktywacja blokuje login, refresh i endpointy
profilu oraz unieważnia sesje. Operacje są logowane bez haseł i tokenów.
Nie ma publicznego endpointu nadania sobie roli ADMIN.

Endpointy `/internal/users/:id/nutrition-profile`, `/internal/users/:id/address`
i `/internal/users/:id/contact` wymagają X-Service-Token i nie są wystawiane przez
gateway. Profil z ograniczeniami i profileVersion czytamy ze spójnej migawki DB.

## Weryfikacja

```bash
docker compose -f docker-compose.test.yml up -d
npm run db:migrate:users:test
npm run lint
npm run typecheck
npm test
npm run test:integration
```

Testy używają PostgreSQL/Redis i osobnego Mailpit (SMTP 1026, UI 8026).
Podczas tych testów nie uruchamiaj dodatkowego users-service na tej samej bazie
testowej: jego worker outboxu zmieniałby zdarzenia przygotowane przez testy.
Jest tworzy aplikację samodzielnie. W CI sprawdzenie uruchomienia serwisu następuje
po testach i coverage, a proces jest zatrzymywany przez trap EXIT.
Przypadki obejmują wyścigi sesji/adresów, walidację, uprawnienia, blokadę konta,
reset z prawdziwym SMTP, jednorazowość tokenu i idempotencję odbiorcy.
