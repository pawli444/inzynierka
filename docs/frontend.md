# Frontend - I-095 i I-096

Uruchom backend: `docker compose up -d`. Z katalogu głównego uruchom
`npm run dev:frontend`, następnie otwórz **http://localhost:5173**.
Vite nasłuchuje tylko lokalnie. `/api` jest przekazywane do gatewaya na 8080,
dzięki czemu cookie CSRF i refresh działają pod tą samą domeną co aplikacja.
Domyślne ALLOWED_ORIGINS backendu zawiera localhost:5173. Przy innym hoście
trzeba jawnie dostosować tę konfigurację. Plik frontend/.env.example opisuje
opcjonalne VITE_API_URL; nie umieszczaj sekretów w zmiennych VITE_*.

Publiczne strony to m.in. `/`, `/how-it-works`, `/calculator`, `/menu`,
`/register` i `/login`. Strona `/account` wymaga zalogowania.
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

W monorepo React i ReactDOM 18.3.1 są również przypięte jako zależności dev
w katalogu głównym, aby testy i biblioteki formularzy/wykresów współdzieliły
jedną instancję Reacta. Vite dodatkowo deduplikuje importy. Testy używają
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
testowe usunięto po sprawdzeniu. Powyższy historyczny test obejmował I-095/I-096;
wdrożenie profilu I-097 opisano poniżej. Menu i plan pozostają I-098/I-100.

## Strony publiczne - I-099

`/how-it-works` opisuje wybór planu, wycenę tygodnia i najczęstsze pytania.
`/calculator` szacuje wydatek energii dla dorosłych. Pobiera nazwę aktywnego
wzoru z publicznego `GET /api/v1/users/nutrition-config` i używa tej samej funkcji
z `@nutriplan/contracts` co zapis profilu. Dane formularza są używane lokalnie
do obliczeń. Chromium potwierdziło działanie bez sesji, wynik dla syntetycznych
danych i widoczną klauzulę przy szerokościach 390 i 1365 px.

## Profil żywieniowy - I-097

Chroniona strona `/profile` jest dostępna z nawigacji i ekranu konta. Cztery kroki
prowadzą przez dane podstawowe, aktywność, cel/budżet i restrykcje. Każdy krok
waliduje swoje pola przed przejściem dalej. Cofnięcie zachowuje wpisane wartości.
Obsługiwane są osoby 18–120 lat, wzrost 100–250 cm i waga 30–300 kg.
Budżet jest pokazywany w złotych, a wysyłany w groszach; domyślnie 700 zł.
Liczba posiłków jest stała i wynosi 5.

Podgląd BMR/TDEE i kalorii/makro aktualizuje się lokalnie przy zmianie danych.
Front i backend importują wspólny kalkulator z contracts. Chroniony endpoint
`GET /api/v1/users/me/profile/config` udostępnia aktywny wzór BMR, więc podgląd
uwzględnia też serwer skonfigurowany na Harris–Benedicta. Wynik jest orientacyjny;
ostateczne cele zapisuje backend. Recharts pokazuje udział kalorii z białka,
węglowodanów i tłuszczu; tekstowa legenda i lista celów są dostępne obok wykresu.
Wykres i kreator ładują się dopiero po wejściu na tę stronę.

Edycja korzysta z tego samego kreatora i ładuje istniejący profil. Zmienione cele
są podświetlane wraz z poprzednimi wartościami. Alergeny można zaznaczać wielokrotnie,
osobno wybierane są typy diety. Istniejące kody nielubianych składników są zachowane.
Serwerowe błędy pól przenoszą do właściwego kroku i pojawiają się przy polu.

Zapis profilu i restrykcji to dwa istniejące wywołania API. Jeżeli drugi zapis
zawiedzie, użytkownik widzi informację o częściowym sukcesie i może ponowić;
ponowienie aktualizuje utworzony profil przez PATCH, zachowując wybór restrykcji.
Nie ma deklaracji atomowości między tymi żądaniami.

Weryfikacja: testy interakcji kreatora i formatów żądań, istniejące testy kalkulatora,
integracja PostgreSQL/users-service z konfiguracją obu wzorów, lint, typecheck i build.
To zamknięcie nie obejmuje rzeczywistego przejścia przez Stripe ani generowania planu.

## Menu - I-098

Publiczna strona `/menu` pokazuje karty posiłków, zdjęcia (z czytelnym zamiennikiem
przy braku lub błędzie obrazu), makro i cenę w złotych. Na stronie jest 12 kart,
więc katalog 300 pozycji nie powoduje renderowania całej listy naraz.
Filtry kategorii, maksymalnych kalorii (suwak), minimalnego białka, typu diety
i maksymalnej ceny są łączone z wyszukiwaniem tekstowym. Ekran wysyła wyszukiwanie
po 300 ms od wpisania od 2 do 100 znaków. Zmiana filtra resetuje numer strony.
Ceny w API są w groszach.

URL zachowuje `q`, `category`, `maxCalories`, `minProtein`, `maxPrice`, `dietTags`
i `page`; można udostępnić link lub użyć nawigacji wstecz. Nieprawidłowy filtr
wyświetla błąd i nie uruchamia żądania. Lista `/api/v1/meals` otrzymała opcjonalne
`q` (1–100 znaków, fragment nazwy/opisu/składnika) działające przed paginacją
w połączeniu z filtrami; sortowanie ma stabilny dodatkowy klucz id.
Osobny istniejący `/meals/search` zachowuje wyszukiwanie pełnotekstowe.

Szczegóły otwierają natywny dialog z nazwą, opisem, składnikami i gramaturami,
alergenami, błonnikiem i pełnym makro. Fokus jest zamknięty w dialogu przez
przeglądarkę, Escape i przycisk zamykają okno. Parametr `meal` pozwala także
otworzyć szczegóły bezpośrednim linkiem.

Profil zalogowanej osoby służy do oznaczania konfliktów alergenów, diety
i kodów nielubianych składników. Ostrzeżenia nie ukrywają automatycznie posiłków.
Awaria odczytu profilu ma osobny komunikat, aby brak ostrzeżeń nie sugerował
sprawdzonej zgodności. Stan pusty, skeleton i błędy katalogu mają własne widoki.

Weryfikacja: pięć testów interakcji UI oraz integracja PostgreSQL filtrów i wyszukiwania.
W Chromium sprawdzono build przy 375 i 1365 px z kontrolowanym API katalogu 300 pozycji:
renderowanie 12 kart, przejście na drugą stronę, natywny fokus i Escape dialogu,
brak poziomego przewijania menu i kreatora profilu oraz brak błędów JavaScript.
Ten test przeglądarkowy używał danych syntetycznych, a nie rzeczywistego menu-service.

## Jadłospis - I-100

Chroniona strona `/meal-plan` generuje tydzień od wybranej daty. Domyślny pierwszy
dzień to najbliższa pełna data z co najmniej 48 godzinami wyprzedzenia (checkout
ponownie sprawdza ten warunek na serwerze). POST wysyła wyłącznie `weekStart`,
bez nadpisywania metody optymalizacji przez klienta. Powstaje link
`/meal-plan?id=<uuid>`, który pozwala wrócić do tego samego planu po przeładowaniu.

Widok ma 7 przewijanych poziomo kolumn, w każdej 5 kanonicznych slotów, migawki
nazw posiłków, makro i cen. Podsumowania porównują dzień z celami za pomocą
tekstowych wartości i pasków; kolory wyrażają odchylenie, nie zastępują oceny
dopuszczalności. Tydzień pokazuje średnie kalorie, koszt/budżet i liczbę różnych dań.

Przed prezentacją planu jako dopuszczalnego frontend pobiera zapisany plan oraz
deterministyczną ocenę `/meal-plans/:id/explanation` bez zewnętrznego AI.
Wymaga feasible=true i pustej listy naruszeń, sprawdza strukturę 7×5, daty,
zgodność sum makro, kosztów i celów pomiędzy odpowiedziami. Niepełna odpowiedź
lub brak potwierdzenia blokuje akceptację i link checkoutu. Decyzja C1–C9 pochodzi
z niezależnego backendowego evaluatePlan, a nie z kolorów pasków ani solvera.

Przycisk akceptacji wywołuje istniejące PATCH `/meal-plans/:id/accept`, które
ponownie sprawdza aktualny profil i menu. Dopiero status ACCEPTED odczytany z API
udostępnia przejście do checkoutu (I-103). ORDERED i ARCHIVED nie pozwalają
ponownie kupić tego samego planu. Zmiana dat wymaga nowej generacji.

Błędy 422 wyjaśniają brak dopuszczalnego zestawu i sugerują zmianę budżetu lub
preferencji bez usuwania wykluczeń alergicznych. 504 ma komunikat o przekroczonym
czasie, 409 wymaga nowej generacji, a brak profilu prowadzi do kreatora.
Podczas obliczeń i akceptacji widoczny jest stan oczekiwania i blokada przycisku.

Testy: odczyt obu odpowiedzi, konwersja Decimal, odrzucenie niepełnych planów,
rozbieżnych sum i przekroczenia budżetu, wybór daty, generowanie i akceptacja,
błędy 422/504/409. Chromium z kontrolowanym API przy 375 i 1365 px potwierdziło
7×5 pozycji, poziome przewijanie dni bez przewijania całej strony i akceptację.
Ten przegląd nie jest testem prawdziwego solvera ani Stripe.

## Checkout - I-103

Chroniony `/checkout?mealPlanId=<uuid>` pobiera zaakceptowany plan razem z oceną
i listą własnych adresów. Pokazuje cały tydzień i kwotę; wybrany adres jest przekazywany
jako opcjonalne addressId do orders-service, bez zmiany domyślnego adresu użytkownika.
Formularz dodawania adresu waliduje ulicę, miejscowość i polski kod pocztowy.
Przed utworzeniem zamówienia wymagany jest checkbox akceptacji widocznego regulaminu
wersji demonstracyjnej. Nie jest to regulamin komercyjnej usługi.

Po utworzeniu zamówienia widok pokazuje zapisane daty, migawkę adresu i ostateczną
kwotę z GET `/orders/:id`. Przycisk płatności wywołuje POST `/payments/checkout`
wyłącznie z orderId. Front sprawdza zgodność kwoty, waluty i identyfikatora oraz
dopuszcza przekierowanie tylko do HTTPS checkout.stripe.com bez userinfo.
Kody rabatowe i zmiana dat nie są częścią tego widoku.

Przed pierwszym POST zamówienia sessionStorage zapisuje klucz próby oraz ID adresu,
scopowane identyfikatorem użytkownika i planu. Nie zapisuje tokenu sesji, treści
adresu ani adresu Stripe. Utrata odpowiedzi lub reload ponawia ten sam klucz i body;
adres pozostaje zablokowany do rozstrzygnięcia. Definitywne 400/404 umożliwia poprawę
adresu. Po sukcesie zapisuje się także orderId; ponowne wejście odzyskuje istniejące
zamówienie. Skończone utworzenie prowadzi do `/checkout?orderId=<uuid>`.

`/orders/success?orderId=<uuid>` i `/orders/cancel?orderId=<uuid>` odczytują niezależnie
płatność i zamówienie. Parametry return URL nie dowodzą wpłaty. Polling co 2 sekundy
trwa do ustalenia końcowego statusu zamówienia lub przez maksymalnie 2 minuty;
pozostaje też przycisk ręcznego odświeżenia. Cancel nie zmienia statusu i pozwala
wrócić przez ten sam checkout do otwartej sesji. Czas po expiresAt to oczekiwanie
na wynik z backendu, odrębne od potwierdzonego EXPIRED/CANCELLED. requiresReview
blokuje ponawianie. Pozytywna wiadomość wymaga potwierdzenia SUCCEEDED z API.

Testy sprawdzają walidację/zgody, wybór i dodanie adresu, migawkę, odtwarzanie próby
po utracie odpowiedzi, bezpieczny adres Stripe i stany return URL. Integracja
backendu sprawdza własność adresu, zgodność ID, idempotencję i konflikt zmiany adresu.

12.11.2026 sprawdzono rzeczywistą ścieżkę w Chromium przez Vite i gateway:
rejestracja → login → kreator profilu → prawdziwy solver → niezależna ocena →
akceptacja → nowy adres → zamówienie → rzeczywisty Checkout Stripe.
Powrót cancel pozostawił PENDING_PAYMENT i wznowił ten sam stripeSessionId.
Testową Visę 4242 potwierdzono oficjalnym mechanizmem fixture Stripe CLI
na istniejącej sesji aplikacji. Podpisany webhook przez lokalny listener doprowadził
do SUCCEEDED i CONFIRMED, a strona success odczytała te stany z rzeczywistych API.
Nie wpisywano danych karty w hostowanym formularzu Stripe; w środowisku headless
formularz zewnętrzny zgłosił błąd pobierania własnego init, niezależny od widoku NutriPlan.
Terminalny powrót w osobnym przebiegu nie zgłosił błędów JavaScript aplikacji.
Rzeczywiste widoki zapisanego zamówienia i potwierdzonego powrotu sprawdzono również
przy 375 i 1365 px, bez poziomego przewijania całej strony.
Wzorzec fixture: [oficjalny trigger Stripe CLI](https://github.com/stripe/stripe-cli/blob/master/pkg/fixtures/triggers/checkout.session.completed.json).

Po tym zestawie zmian pełne `make test` przeszło: 210 testów Jest unit,
46 frontendowych i 176 integracyjnych (432 łącznie), wraz z buildem frontendu.
Stary test protokołu konsumenta dostosowano do rozdzielenia enqueue/dispatch;
sprawdza commit zadania i ACK przed wysyłką oraz jedną wysyłkę po duplikacie.

## Historia zamówień - I-104

Chroniona lista `/orders` korzysta z własnych zamówień z I-059, filtra statusu
i paginacji po 10 pozycji, zapisanych w URL. Szczegóły `/orders/:id` pokazują
zapisany adres, daty, koszt i posiłki. Oś czasu pochodzi z OrderStatusHistory,
jest uporządkowana po sequence i zawiera faktyczne daty oraz powody zmian.
Pasek postępu pokazuje etap, ale nie dopisuje fikcyjnych wpisów historii.
Nie ma szczegółowego ETA ani harmonogramu kuriera (I-091).

Status płatności jest odczytywany osobno; jego niedostępność nie ukrywa historii.
Przekroczony termin CREATED i potwierdzone EXPIRED mają różne opisy; tylko
status CANCELLED zamówienia oznacza potwierdzone anulowanie. Nie ma przycisku
ręcznego anulowania ani żądania zwrotu. Nowy zakup prowadzi do `/meal-plan`,
bez przekazywania starego mealPlanId, i wymaga nowego zaakceptowanego planu.

Testy UI obejmują filtry/paginację, przejście do szczegółów, zgodność osi czasu,
migawki posiłków, rozróżnienie statusów płatności, awarię płatności i brak dostępu.
Po I-104 wszystkie 52 testy frontendowe przeszły. Chromium z rzeczywistym gatewayem
i zamówieniem opłaconym w teście I-103 potwierdziło listę oraz historię
PENDING_PAYMENT → PAID → CONFIRMED przy 375 i 1365 px, bez poziomego przewijania.
