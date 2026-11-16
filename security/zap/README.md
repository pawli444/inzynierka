# I-115 — lokalny OWASP ZAP (częściowe)

Działa lokalny skan pasywny z przypiętym obrazem Dockera i zapisem raportów
HTML/JSON. Skaner może zalogować konto testowe i wysłać JWT wyłącznie do dokładnie
tego samego originu. Pozytywny odczyt `/api/v1/users/me` jest sprawdzany przed
skanem oraz osobno przez ZAP; `discovery.json` przechowuje ścieżki i statusy.
To potwierdza dostęp do chronionej trasy, bez deklarowania pełnego pokrycia API.

## Uruchomienie powtarzalnego smoke testu

Wymagane Linux, Docker i zależności Node projektu. Pobierz przypięty obraz:

```bash
docker pull ghcr.io/zaproxy/zaproxy@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af
docker compose -f docker-compose.test.yml up -d --wait
npm run db:generate --workspace=@nutriplan/users-service
npm run db:migrate:users:test
npm run security:zap:smoke
docker compose -f docker-compose.test.yml down
```

Skrypt tworzy syntetyczne konto, uruchamia rzeczywisty users-service i gateway
na losowych portach lokalnych, loguje się przez HTTP i skanuje `/health` oraz
`/api/v1/users/me`. Pozostałe usługi nie są uruchamiane ani badane; ich cele health
w gatewayu wskazują fixture users-service. Używa wyłącznie lokalnego
TEST_DATABASE_URL z nazwą bazy kończącą się `_test`, nigdy DATABASE_URL ani `.env`.
Domyślne zależności to PostgreSQL 5433 i Redis 6380 z Compose testowego.
Po zakończeniu usuwa konto, sesję, własne klucze Redis i zamyka serwery.
Ostatnie polecenie Compose zatrzymuje zależności; nie uruchamiaj go na wspólnej,
aktualnie używanej przez inne testy instancji.

## Własny lokalny cel

Uruchom lokalne API i ustaw NUTRIPLAN_ZAP_TARGET na jego origin HTTP
(domyślnie `http://127.0.0.1:8080`). `make zap` lub `npm run security:zap`
wykona skan `/health` bez logowania. Wariant chroniony:

```bash
npm run security:zap -- --authenticated
```

W swoim środowisku ustaw NUTRIPLAN_ZAP_EMAIL i NUTRIPLAN_ZAP_PASSWORD dla konta
**testowego** albo sam NUTRIPLAN_ZAP_TOKEN. Nie zapisuj tych wartości w Git.
Token nie trafia do argumentów procesu, stdout ani zapisanych raportów.
NUTRIPLAN_ZAP_OUTPUT wskazuje nowy katalog wynikowy; istniejący nie zostanie
nadpisany. Domyślnie raporty trafiają do `security/zap/reports/<czas>`.
Runner przyjmuje tylko lokalny origin, bez credentials, ścieżki ani query.

Hook wysyła tylko GET na jawne ścieżki, blokuje odkrywanie tras auth, wyłącza
wysyłanie formularzy i nie uruchamia aktywnych reguł atakujących. Obraz ma limit
2 GiB i 2 CPU; po 5 minutach runner zatrzymuje kontener. Kod zakończenia:
0 — ukończono bez High, 1 — znaleziono High, 3 — brak kompletnego wyniku/błąd.
Low/Medium pozostają w raportach do przeglądu. Nie są ignorowane przez konfigurację.

## Pierwszy wykonany skan

Raport z 14 listopada 2026 jest w
[reports/smoke-2026-11-14T14-33-44.256Z/report.html](reports/smoke-2026-11-14T14-33-44.256Z/report.html),
a zakres i statusy w towarzyszących summary.json oraz discovery.json.
Oba GET-y dały 200. ZAP zgłosił zero High, Medium i Low oraz jeden informacyjny
alert 10049 „Non-Storable Content”, związany z odpowiedziami, których nie należy
cache'ować. Nie wymaga usuwania ochrony danych konta.

Weryfikacja runnera: 19 testów ograniczania celu/ścieżek i bramki raportu,
TypeScript, ESLint oraz rzeczywiste uruchomienie obrazu ZAP. Raporty zachowano
w oryginalnym formacie skanera; etap publikacji usuwa jawne poświadczenia.
Nie znaleziono w nich wzorca JWT.

## Kontrola kompletności OpenAPI

Spis [api-route-inventory.json](api-route-inventory.json) zawiera 64 jawnie
zadeklarowane operacje zewnętrznego API, także wymagające JWT. Powstał z AST
routerów; nie obejmuje tras internal ani health. To inwentarz, nie specyfikacja
OpenAPI ani dowód wykonania skanu.

Po przygotowaniu specyfikacji uruchom:

```bash
npm run audit:openapi -- sciezka/do/openapi.json
```

Narzędzie porównuje metodę i ścieżkę, zamieniając `:id` na `{id}`. Wypisuje
brakujące i nadmiarowe operacje. Kod 0 oznacza zgodność spisu, 1 rozbieżności,
2 błędny/niedostępny dokument. Wymaga JSON OpenAPI 3.0/3.1 z rozwiniętymi
referencjami Path Item i opisanymi odpowiedziami operacji. Nie zastępuje pełnej
walidacji schematów żądań/odpowiedzi ani nie uruchamia skanowania.
Logout także musi być udokumentowany; wykluczenie go ze skanu to osobna zasada.

Spis można odtworzyć bez bannerów npm:

```bash
node --import tsx scripts/audit-openapi.ts --inventory > security/zap/api-route-inventory.json
```

## Gotowy moduł logowania i sesji

[docs/openapi/auth.json](../../docs/openapi/auth.json) opisuje wszystkie osiem
zewnętrznych operacji z routerów auth/routes.ts i auth/passwords.ts: rejestrację,
logowanie, refresh, logout, reset hasła (request/confirm), zmianę hasła i własne
konto. Zawiera DTO z odrzucaniem dodatkowych pól, schematy odpowiedzi, błędy,
limity, cookies i wymaganą kombinację cookies/nagłówka CSRF. Opisano także
ograniczenie hasła do 72 bajtów UTF-8, którego sam maxLength nie wyraża.

Specyfikacja przeszła walidację OpenAPI 3.0.3 (`swagger-cli validate`). Test
porównuje ją z obydwoma rzeczywistymi routerami, żeby wykrywać rozjazd tras.
[openapi-auth-coverage.json](openapi-auth-coverage.json) pokazuje stan całości:
8 udokumentowanych operacji z 64, bez nadmiarowych; pozostałych 56 brakuje.
Dlatego sprawdzenie tego modułu względem całego API zwraca obecnie kod 1.
Nie jest to jeszcze plik do pełnego skanu aktywnego; nie importowano go do ZAP.

## Profile, adresy i agregacja

[users-profile.json](../../docs/openapi/users-profile.json) obejmuje 11 operacji:
profil/config, wyliczone cele i ograniczenia, własne adresy oraz administrację
aktywnością kont. Odpowiedź adresu zachowuje współrzędne jako tekst Decimal;
profil zwraca weightKg jako liczbę. Kwoty budżetu to grosze.

`npm run openapi:build` łączy moduły w
[openapi.json](../../docs/openapi/openapi.json), zachowując wymagania autoryzacji
każdego modułu i wyjątki publiczne. Konflikty komponentów, operacji i operationId
przerywają agregację. Test sprawdza też aktualność wygenerowanego pliku.

[menu.json](../../docs/openapi/menu.json) obejmuje wszystkie 14 operacji katalogu:
publiczne listy/szczegóły/wyszukiwanie, panel ADMIN, słowniki, dostępność i import.
Opisano różnicę meta listy administratora, UUID lub slug na trasie szczegółów,
filtry rozdzielane przecinkami oraz surowy CSV/JSON i częściowe raporty importu.

Pozostałe moduły obejmują zamówienia i ich idempotencję, Stripe Checkout oraz
podpisany webhook, administrację powiadomieniami, jadłospisy i doradcę AI,
preferencje dostaw i działania kuriera. Schematy zachowują rzeczywiste różnice:
plan zwraca Decimal jako tekst, lista planów używa data.items, płatności mają
card=null lub last4/brand, a dzisiejsza trasa może dać data=null. Role są opisane
przy operacjach, a ograniczenia właściciela w ich opisach. Wygenerowana agregacja
przeszła walidację OpenAPI 3.0.3; test porównuje każdy moduł z routerami usługi.

Bieżący stan agregacji zapisuje [openapi-coverage.json](openapi-coverage.json):
64/64 operacje, bez braków i nadmiarowych tras. Odświeżenie raportu:

```bash
node --import tsx scripts/audit-openapi.ts docs/openapi/openapi.json > security/zap/openapi-coverage.json
```

Dla pełnej agregacji kontrola pokrycia zwraca już kod 0. Samo pokrycie tras
nie zastępuje sprawdzenia danych testowych i wykonania skanu.

## Wykonany test importera OpenAPI

```bash
npm run openapi:build
npm run security:zap:import:smoke
```

Wymaga tylko obrazu ZAP z poprzedniej instrukcji. Skrypt uruchamia własny serwer
HTTP, który rejestruje metodę i ścieżkę, odpowiada syntetycznym JSON-em i nie
wykonuje kodu aplikacji, SQL ani połączeń z dostawcami. Cel jest wybierany przez
skrypt na losowym porcie loopback; użytkownik nie podaje adresu skanowanej aplikacji.
Referencje do zewnętrznych schematów i serwery na poziomie path/operation są
odrzucane przed importem. Standardowy baseline aplikacji pozostaje bez zmian.

ZAP importuje specyfikację w osobnym kontekście z wykluczonym logout. Skrypt
porównuje oczekiwane metody i szablony ścieżek zarówno z historią ZAP, jak i
żądaniami odebranymi przez serwer. Nie wystarczy samo zadeklarowanie tras w pliku.
Brak trasy albo faktycznie wysłany logout przerywają test. Kontener ma limit
2 GiB/2 CPU, czas 5 minut; kontener, serwer i katalog roboczy są sprzątane.

Wynik z 16 listopada 2026:
[import-2026-11-16T13-10-18.856Z.json](reports/import-2026-11-16T13-10-18.856Z.json).
ZAP zaimportował 63/63 oczekiwane operacje, serwer potwierdził te same 63,
POST logout nie został wysłany, importer nie zgłosił ostrzeżeń. Raport zawiera
hash specyfikacji i digest obrazu. To test kompatybilności importera,
**nie wynik skanu bezpieczeństwa działającej aplikacji**.

Pełny zestaw testów jednostkowych po zmianie: 385; TypeScript i ESLint przechodzą.

## Działająca aplikacja: siedem usług i trzy role

Gotowe środowisko jest opisane w [application-fixture.md](application-fixture.md).
`npm run security:fixture:smoke` uruchamia usługi na prywatnych schematach,
przygotowuje dane i wykonuje 33 sprawdzenia HTTP. `-- --zap` dodaje osobne skany
pasywne CLIENT, ADMIN i COURIER; żadne klucze płatnych integracji nie są używane.

Wyniki z 16 listopada 2026:

- [CLIENT](reports/application-2026-11-16T13-30-01.814Z/client/report.html)
- [ADMIN](reports/application-2026-11-16T13-30-01.814Z/admin/report.html)
- [COURIER](reports/application-2026-11-16T13-30-01.814Z/courier/report.html)

Każdy baseline ma zero High/Medium/Low i jeden informacyjny alert 10049.
`probes.json` i `discovery.json` pokazują rzeczywisty zakres — są to wybrane
odczyty GET, nie kompletne 64 operacje ani aktywny fuzzing. JWT nie występują
w zapisanych raportach. Schematy i serwery usunięto po testach.

Weryfikacja: pełne make test — 390 jednostkowych, 82 frontendu i 222 integracyjne,
build frontendu, TypeScript i ESLint. Po rozdzieleniu przyszłego zamówienia od
historycznej trasy powtórzono test integracyjny fixture i trzy baselines.

## Aktywny skan i poprawki

[active-scan.md](active-scan.md) opisuje wykonane skany z JWT, limity i wyłączenia,
raport przed/po oraz naprawioną obsługę kodowania żądań. Po poprawkach trzy role
wysłały łącznie 22 900 oznaczonych żądań, bez High/Medium/Low. Każda rola miała
świeży stan fixture, import 63 operacji i pozytywną kontrolę uwierzytelnienia.

## Co pozostaje otwarte w I-115

- Automatyczny skan PR i blokowanie merge. Workflow GitHub pozostają wyłączone
  zgodnie z decyzją użytkownika; kod ich nie reaktywuje. I-115 pozostaje częściowe.
- Produkcyjny odczyt kosztów bcrypt z zależnego I-112 nadal jest niewykonany.

Dokumentacja API I-133 również pozostaje częściowa (np. Swagger UI i kolekcja
klienta nie są dostarczone przez samo przygotowanie specyfikacji).

Źródła konfiguracji: oficjalny
[ZAP Baseline Scan](https://www.zaproxy.org/docs/docker/baseline-scan/),
[Scan Hooks](https://www.zaproxy.org/docs/docker/scan-hooks/) i
[API Scan](https://www.zaproxy.org/docs/docker/api-scan/).
