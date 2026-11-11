# Frontend — I-095 i I-096

Uruchom backend: `docker compose up -d`. Z katalogu głównego uruchom
`npm run dev:frontend`, następnie otwórz **http://localhost:5173**.
Vite nasłuchuje tylko lokalnie. `/api` jest przekazywane do gatewaya na 8080,
dzięki czemu cookie CSRF i refresh działają pod tą samą domeną co aplikacja.
Domyślne ALLOWED_ORIGINS backendu zawiera localhost:5173. Przy innym hoście
trzeba jawnie dostosować tę konfigurację. Plik frontend/.env.example opisuje
opcjonalne VITE_API_URL; nie umieszczaj sekretów w zmiennych VITE_*.

Istnieją strony `/`, `/how-it-works`, `/register`, `/login` i chronione `/account`.
I-056 dodaje chroniony formularz ADMIN `/admin/orders/status` z historią i zmianą
etapu przygotowania/dostawy; szczegóły w [orders-service.md](orders-service.md).
Nieistniejący adres wyświetla stronę 404. Układ dostosowuje się do telefonu.
Komponenty są w TSX, logika w TS; konfiguracja PostCSS jest plikiem konfiguracyjnym
JS. Stos: React 18, Router 6, Vite, Tailwind 3, React Query, axios, react-hook-form
i zod. Typy są sprawdzane w trybie strict.

AuthSession przechowuje access token wyłącznie w pamięci jednej karty.
AuthContext udostępnia stan użytkownika przez useSyncExternalStore. Na starcie
czyta cookie CSRF i wykonuje refresh, następnie `/users/me`, bo sam refresh
nie zawiera użytkownika. Wywołania uruchomione przez React StrictMode współdzielą
ten sam bootstrap. Cookie refresh pozostaje HttpOnly.

Przy 401 żądania oczekują na jeden współdzielony refresh. Opóźnione 401 dla
starego tokenu korzysta z już uzyskanego tokenu. Każde żądanie jest powtarzane
maksymalnie raz. Błąd odświeżenia kończy całą kolejkę i czyści stan. Wylogowanie
czeka na ewentualną rotację cookie, przesyła aktualny X-CSRF-Token, a spóźniona
odpowiedź nie przywraca sesji. Cache zapytań użytkownika jest czyszczony.
Przy awarii wylogowania stan lokalny jest usuwany, ale UI informuje o braku
potwierdzenia unieważnienia cookie po stronie serwera.

Rejestracja prowadzi do logowania; nie zakłada sesji. Logout respektuje 204.
ProtectedRoute przekierowuje do logowania, AdminRoute dopuszcza tylko ADMIN;
ochrona serwerowa pozostaje niezależna. Koordynacja refresh dotyczy jednej
karty. Równoległe karty mogą uruchomić ścisłą ochronę przed reuse i wymagać
ponownego logowania.

Prisma Studio w monorepo ma własną zależność React 19. Vite jawnie rozwiązuje
React i ReactDOM z workspace frontend oraz deduplikuje importy. Testy używają
wydań ESM bibliotek, aby Node nie rozwiązywał ich CommonJS require do innej
wersji Reacta. Dwa znane ostrzeżenia INVALID_ANNOTATION dotyczące komentarzy
Zod są filtrowane wyłącznie dla tej biblioteki; pozostałe ostrzeżenia są widoczne.

Sprawdzenie: `npm run typecheck`, `npm run lint`, `npm run test:frontend`,
`npm run build:frontend`. `make test` zawiera także testy i build frontendu.
11 testów sprawdza bootstrap, przechowywanie tokenu, kolejkę, spóźnione 401,
wylogowanie w trakcie refresh, rejestrację oraz role tras.

W Chromium sprawdzono strony przy 1365 i 375 px oraz pełny przepływ przez
rzeczywisty lokalny gateway/users-service: rejestracja → login → konto → reload
→ jedno odświeżenie sesji → dwa wymuszone 401 i jeden refresh → logout →
chroniona trasa przekierowuje do login. Web Storage jest pusty, refresh cookie
jest HttpOnly, brak błędów JavaScript i poziomego przewijania. Syntetyczne konto
testowe usunięto po sprawdzeniu. Pozostałe ekrany profilu, menu i planu nadal
wymagają implementacji w I-097/I-098/I-100; ten etap ich nie zamyka.
