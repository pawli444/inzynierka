# I-112 — JWT i sesje (częściowe domknięcie)

Wdrożono i zweryfikowano część aplikacyjną. Pozostaje odczyt statystyk bcrypt na
rzeczywistej bazie produkcyjnej — w tym środowisku użyto wyłącznie baz testowych.
Nie oznaczamy całego I-112 jako ukończonego na podstawie testów lokalnych.

## Tokeny dostępu

Login i refresh korzystają ze wspólnego issueAccessToken. Każdy token ma HS256,
sub, znaną rolę CLIENT/ADMIN/COURIER, iat, exp, losowe jti, issuer nutriplan-users
i audience nutriplan-api. Czas życia wynosi 900 sekund. authenticate we wszystkich
usługach wymaga poprawnego podpisu oraz tych pól. Weryfikacja odrzuca brak exp/iat,
czas wystawienia w przyszłości, niecałkowite znaczniki czasu, niepoprawny okres
ważności i deklarowany czas życia ponad 15 minut. Tolerancja rozjazdu zegarów to
5 sekund. Wystawca i odbiorca są stałymi wspólnymi dla usług MVP.

Testy bezpieczeństwa konstruują tokeny niezależnym HMAC, bez używania produkcyjnej
funkcji wystawiania do przypadków negatywnych. Obejmują alg none, HS384, inny klucz,
manipulację role bez ponownego podpisania, brak każdego wymaganego pola,
niepoprawne iss/aud/role/sub/jti oraz stare, przyszłe i zbyt długie okresy ważności.
Prawidłowy token jest przyjmowany; kolejne jti są różne.
Plik: libs/common/**tests**/security/auth.unit.test.ts.

Starsze access JWT bez nowych pól nie są już akceptowane. Istniejące poprawne
refresh cookies nadal mogą otrzymać nowy token; zmiana nie wymaga resetowania bazy.
Access JWT pozostaje stateless: logout, zmiana hasła i reuse unieważniają rodziny
refresh, natomiast już wydany token dostępu może działać do wygaśnięcia. Nie ma
natychmiastowej globalnej listy revokacji JWT — to dotychczasowe ograniczenie MVP.

## Refresh, hasła i cookies

Ponowiono testy istniejącej rotacji: zużycie tokenu jest atomowe, reuse zatwierdza
unieważnienie rodziny przed 401, a dwa równoległe odświeżenia nie dają dwóch
następców. Logout zużytego przodka unieważnia także aktualnego następcę.
Zmiana/reset hasła unieważnia aktywne sesje w tej samej transakcji co hasło.
Dowody: refresh.integration.test.ts i security.integration.test.ts users-service.

Nowy test dla nodeEnv=production sprawdza ustawianie i usuwanie host-only cookies:
refresh ma HttpOnly, Secure, SameSite=Strict i Path=/api/v1/auth; CSRF ma Secure,
SameSite=Strict, Path=/ i jest dostępne dla JS. ClearCookie zachowuje te same
ścieżki i flagi, bez Domain. Lokalny dev/test HTTP nadal używa Secure=false.
To sprawdzenie nagłówków HTTP, nie deklaracja wdrożonego HTTPS.

Konfiguracja nie pozwala zapisywać nowych haseł z kosztem bcrypt poniżej 12.
Test rejestracji odczytuje getRounds z rzeczywistego hasha w testowej bazie.
Kontrola produkcyjnych istniejących rekordów wymaga osobnego uruchomienia poniżej.

## Statystyki produkcyjnego bcrypt — do wykonania

`npm run audit:passwords` wymaga USERS_AUDIT_DATABASE_URL wskazującego właściwą
bazę users (najlepiej konto tylko do odczytu). URL należy podać przez środowisko,
a nie argument polecenia. Narzędzie otwiera transakcję READ ONLY, agreguje w SQL
wyłącznie format i koszt hasha, a następnie wypisuje liczby. Hashe, adresy e-mail
i identyfikatory kont nie są pobierane ani wypisywane. Błędy połączenia nie ujawniają
adresu z danymi logowania.

Wynik PASS wymaga niepustej bazy bez niepoprawnych hashy i bez kosztów poniżej 12.
EMPTY nie jest traktowane jako udany audyt. Kod wyjścia: 0 PASS, 1 FAIL/błąd,
2 EMPTY. Narzędzie nie zmienia haseł ani danych. Test PostgreSQL sprawdza koszty
12 i 10, błędny format, brak wycieku hashy i pustą bazę. Nie wykonano tego odczytu
na bazie produkcyjnej; odpowiedni checkbox planu pozostaje otwarty.

## Weryfikacja zestawu

make test: 277 testów jednostkowych, 82 frontendu, 211 integracyjnych — wszystkie
przeszły. TypeScript, lint i build przechodzą. Zestawy backendu używają teraz
poprawnych tokenów z produkcyjnego wystawcy; niezależne negatywne przypadki JWT
pozostają w osobnym audycie. Poprzednie testy kontroli dostępu I-111 nadal przechodzą.
