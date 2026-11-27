# I-113 - walidacja danych wejściowych

Audyt z 14 listopada 2026 obejmuje wszystkie 37 zaimplementowanych tras
POST/PATCH/PUT/DELETE w usługach. Polecenie `npm run audit:validation` wylicza
je z AST TypeScript, również dla tras deklarowanych w pętlach. Spis walidatorów
jest w [input-validation-routes.json](input-validation-routes.json); test
`access-inventory.unit.test.ts` porównuje go z aktualnymi routerami.

## Zasady i poprawki

Zod strict i `allowBodyFields` odrzucają nadmiarowe pola zamiast je ignorować.
Dotyczy to także pustych akcji, elementów restrictions i ingredients, importu,
zmiany dostępności i ponowienia powiadomienia. Typy, zakresy, UUID i wymagane pola
sprawdzają dotychczasowe walidatory domenowe. Nie można przesłać role, userId,
statusu weryfikacji adresu ani obliczonej kwoty jako dodatkowego pola.

Wspólna kontrola danych odrzuca NUL, niepoprawne surogaty Unicode, nieskończone
liczby i zagnieżdżenie ponad 32 poziomy; zwykłe znaki polskie i emoji pozostają
poprawne. Kontrola obejmuje body i query oraz NUL w ścieżce. Parametry zasobów
sprawdzają walidatory routerów. Dane podpisanego webhooka Stripe zachowują surowe
bajty; integralność, dozwolone zdarzenia i uzgodnienie płatności sprawdza jego
własny protokół. Pola dostawcy nie są DTO użytkownika.

Adresy obrazów i źródeł menu dopuszczają HTTP(S) bez danych logowania.
Niepoprawny URL w dodatkowym walidatorze zwraca 400, także w szablonach e-mail.
Tekst nie jest filtrowany przez usuwanie słów SQL czy znaczników HTML: jest
przechowywany jako wartość, parametryzowany w SQL i escapowany przy renderowaniu.
Szablony Handlebars mają stałe źródło i zwykłe podwójne klamry; linki odrzucają
javascript/data. Test szablonów potwierdza escapowanie `<script>` i brak
interpretacji treści `{{subject}}` użytkownika.

Import przyjmuje text/csv, application/csv lub JSON z wyłącznie polem csv.
Gateway i menu-service ograniczają body do 1 MiB (UI: 256 KiB), parser do
1–500 wierszy. Nagłówki muszą być znane, unikalne i zawierać wymagane kolumny.
Pusty wymagany numer, nieskończoność i nieznana wartość logiczna to błąd wiersza.
Błędny format/nagłówek daje 400, przekroczenie rozmiaru 413, błędy poszczególnych
wierszy są raportowane zgodnie z kontraktem częściowego importu. Niepoprawne
bajty UTF-8 dają 400 przed konwersją tekstu; BOM i poprawne bajty proxy zachowuje.

## Dowody

- 70 przypadków `libs/common/__tests__/security/input-validation.unit.test.ts`:
  rzeczywiste fabryki HTTP i routery, nadmiarowe pola na 36 trasach użytkownika
  i wewnętrznych, SQLi/NoSQLi, traversal, długości, ujemne liczby, przepełnienie,
  URL-e, Unicode, zagnieżdżenie i prototype pollution. Niepoprawne wejścia
  kończą się 400 przed operacją biznesową; nie ma błędów 500.
- `services/menu-service/__tests__/menu.integration.test.ts`: w PostgreSQL
  tekst SQLi/XSS/emoji pozostaje dosłowną wartością, wyszukiwanie nie ujawnia
  innych rekordów, błędne aktualizacje i import nie tworzą wpisów ani outboxa.
  Dotychczasowy poprawny import 150 dań nadal przechodzi.
- `services/api-gateway/__tests__/gateway.unit.test.ts`: zachowanie bajtów
  webhooka i CSV oraz odrzucenie uploadu powyżej 1 MiB.
- `services/notifications-service/__tests__/templates.unit.test.ts`:
  bezpieczny HTML i schematy linków w e-mailach.

Przegląd `rg -n '\$(queryRawUnsafe|executeRawUnsafe)' services/*/src libs/*/src
scripts --glob '*.ts' --glob '!**/generated/**'` nie wykazał użyć w kodzie
aplikacji. Zapytania Prisma korzystają z tagged templates/Prisma.sql; adapter
pg przekazuje wartości osobno przez parametry. Dynamiczne nazwy schematów w
fixture'ach testów integracyjnych są kontrolowanym DDL, poza kodem aplikacji.
Nie jest to deklaracja wykonania skanu ZAP ani testów penetracyjnych I-115/I-116.

Weryfikacja: pełne `make test` - 348 testów jednostkowych, 82 frontendu
i 213 integracyjnych; wszystkie przeszły, podobnie build frontendu, kontrola
TypeScript i ESLint. I-112 nadal ma osobny otwarty odczyt produkcji.
