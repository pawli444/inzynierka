# Dokumentacja API — I-133

Każda z ośmiu aplikacji serwerowych udostępnia lokalny Swagger UI pod `/docs/`
i specyfikację pod `/docs/openapi.json`. `/docs` przekierowuje na `/docs/`.
Dokumentacja gatewaya agreguje **95 publicznych operacji biznesowych** siedmiu serwisów.
Dane dokumentów są statyczne; odczyt dokumentacji nie łączy się z bazą.

| Aplikacja       | Adres lokalny po uruchomieniu aplikacji | Zakres                                                 |
| --------------- | --------------------------------------- | ------------------------------------------------------ |
| Gateway         | `http://localhost:8080/docs/`           | Wszystkie 73 operacji                                  |
| Users           | `http://localhost:3001/docs/`           | Auth, profil, adresy, ograniczenia, admin użytkowników |
| Menu            | `http://localhost:3002/docs/`           | Katalog, wyszukiwanie, admin i import CSV              |
| Orders          | `http://localhost:3003/docs/`           | Zamówienia i zmiana stanu admina                       |
| Recommendations | `http://localhost:3004/docs/`           | Plany, wyjaśnienia i rozmowy AI                        |
| Payments        | `http://localhost:3005/docs/`           | Checkout, statusy i webhook Stripe                     |
| Notifications   | `http://localhost:3006/docs/`           | Preferencje, wypisanie i administracja powiadomieniami |
| Delivery        | `http://localhost:3007/docs/`           | Status dostaw, preferencje, admin i kurier             |

Port serwisu musi być dostępny w danym sposobie uruchomienia. W produkcyjnym
Compose bazy i mikroserwisy pozostają prywatne: korzystaj z
`https://localhost/docs/` przez nginx i gateway. Vite przekazuje `/docs` i `/api`
do gatewaya, więc po uruchomieniu obu aplikacji działa też
`http://localhost:5173/docs/`. Nie trzeba odsłaniać portów baz ani serwisów.

W rozwoju najprościej używać adresu Vite. Jeżeli otwierasz Swagger bezpośrednio
na porcie 8080 lub 3001–3007, dodaj dokładny origin tej strony do
`ALLOWED_ORIGINS` danej aplikacji, aby również żądania POST z przeglądarki były
dozwolone. W produkcji używaj originu wpisanego w `PRODUCTION_ALLOWED_ORIGINS`.

`GET /health` opisuje stan procesu; `GET /health/ready` sprawdza wymagane
zależności siedmiu serwisów. Gateway ma własny agregujący `/health`.
To trasy operacyjne poza liczbą 92. `/metrics` i `/internal/*` pozostają chronione
według istniejących reguł i nie są publikowane w specyfikacji publicznego API.

## Wywołanie z tokenem

1. Rozwiń `POST /api/v1/auth/login`, wybierz **Try it out**, wpisz dane własnego
   konta i wykonaj żądanie. Przykład dokumentacyjny nie tworzy konta testowego
   automatycznie; nowe konto można wcześniej utworzyć przez `register`.
2. Skopiuj `data.accessToken`. W **Authorize**, w sekcji `bearerAuth`, wklej sam
   token, bez słowa `Bearer`, i zatwierdź.
3. Rozwiń np. `GET /api/v1/users/me/profile`, wybierz **Try it out → Execute**.
   Swagger wyśle nagłówek `Authorization: Bearer …`. Brak tokenu daje 401;
   brak uprawnień lub zasobu ma status zgodny z daną operacją.
4. Operacje ADMIN/COURIER wymagają odpowiedniej roli; autoryzacja w Swaggerze
   nie nadaje uprawnień i nie omija kontroli właściciela.

Token jest przechowywany w pamięci otwartej strony, bez `persistAuthorization`.
Logowanie ustawia też cookies zgodnie z kontraktem. Przy odświeżeniu/wylogowaniu
przeglądarka przesyła istniejące cookies tego samego originu. Wartość czytelnego
cookie `csrf_token` wpisz do `csrfHeader` w **Authorize**. Swagger nie służy do
ręcznego tworzenia HttpOnly `refresh_token`; najpierw trzeba się zalogować.

Webhook wymaga prawdziwego podpisu świeżego zdarzenia Stripe. Pokazany JSON
ilustruje strukturę; sam w sobie nie ma ważnego podpisu. Test dostarczenia
wykonuj przez [lokalną procedurę Stripe](payments-service.md), nie przez kopiowanie
przykładowego podpisu z dokumentacji. SendGrid nie jest potrzebny do dokumentacji.

## Specyfikacje i przykłady

Źródłami są moduły w [docs/openapi](openapi/). Users składa się z `auth.json`
i `users-profile.json`; pozostałe serwisy mają własny moduł. Polecenie budowania
tworzy [agregację gatewaya](openapi/openapi.json) i
[7 dokumentów serwisowych](openapi/services/). Nie poprawiaj ręcznie plików
wygenerowanych — zmień moduł źródłowy i przebuduj.

Żądania z body, parametry i odpowiedzi z treścią mają przykłady; 204 nie wymaga
fikcyjnego body. Przykłady są syntetyczne, z walidacją schematów. Dodatkowo
sprawdzane są makro/kalorie tworzonego posiłku, format importu CSV, dozwolone
przejście stanu zamówienia oraz poniedziałek `weekStart`. ID trzeba zastąpić
własnymi rekordami, a stan zamówienia musi odpowiadać rzeczywistemu stanowi bazy.
Przykładowe daty, w tym `2026-11-30`, należy zaktualizować przed użyciem.
Przykłady odpowiedzi planów ilustrują kontrakt JSON; nie są wynikami badania
solverów ani świadectwem spełnienia C1–C9. Kwoty o historycznej nazwie `…Pln`
są całkowitymi groszami zgodnie z [konwencjami API](api-conventions.md).

```sh
npm run openapi:examples
npm run openapi:build
npm run openapi:postman
npm run openapi:validate
npm run audit:openapi -- docs/openapi/openapi.json
```

Walidacja struktury używa `@apidevtools/swagger-parser`; Ajv sprawdza konkretne
przykłady po rozwiązaniu odwołań. Konwersja otwartych granic liczbowych dotyczy
wyłącznie walidatora JSON Schema, nie zmienia kontraktu OpenAPI 3.0.
Audyt z kodu porównuje metody i ścieżki publicznego API, nie tylko liczbę plików.
Nie zastępuje testów odpowiedzi działającej aplikacji.

Przeglądarkowy smoke sprawdza prawdziwy Swagger UI, JWT gatewaya oraz lokalny
kontrolowany serwer upstream, bez bazy i płatnych API:

```sh
npm run openapi:smoke
```

Wymaga Chromium Playwright i bibliotek systemowych przeglądarki. Przy niestandardowej
lokalizacji użyj `PLAYWRIGHT_BROWSERS_PATH`. Skrypt zamyka przeglądarkę i swoje
serwery, a raport nie zawiera JWT. [Wynik](../testing/reports/i133-swagger-browser.json).

## Kolekcja Postmana

Zaimportuj [nutriplan.postman_collection.json](postman/nutriplan.postman_collection.json).
To 92 żądania z przykładami odpowiedzi i polami identyfikatorów jako zmiennymi.
Ustaw lokalnie `baseUrl`, np. `http://localhost:8080` lub własny adres HTTPS.
Wybieraj pojedyncze żądania; kolekcja zawiera także zmiany i usuwanie danych.

Zmienne `accessToken` i `stripeSignature` w repo są puste. Po świadomym wywołaniu
logowania lokalny skrypt Postmana zapisuje krótko żyjący access token w zmiennej
kolekcji. Cookie jar obsługuje cookies, a skrypt przed żądaniem przekazuje
`csrf_token` jako `X-CSRF-Token`. ID własnych rekordów uzupełnij w `mealPlanId`,
`orderId`, `addressId` itd. Opcjonalne filtry query są domyślnie wyłączone.
Nie eksportuj swojej uzupełnionej kolekcji z tokenami do repo.

Kolekcję sprawdzono względem oficjalnego schematu Postman Collection v2.1
(draft-07); [wynik kontroli](../testing/reports/i133-postman.json).

## Nagłówki i wdrożenie

Swagger korzysta z lokalnych skryptów/CSS i lokalnego JSON, z wyłączonym zewnętrznym
walidatorem. CSP dokumentacji zezwala na skrypty i połączenia tylko do własnego
originu. Style Swaggera wymagają `unsafe-inline`; wyjątek dotyczy dokumentacji,
a publiczne odpowiedzi API zachowują restrykcyjną politykę JSON. JSON i zasoby
dokumentacji mają `Cache-Control: no-store`. Nie wstrzykujemy kluczy ani tokenów
z konfiguracji serwera do UI.

Obrazy ośmiu aplikacji zawierają wygenerowane dokumenty i zależność produkcyjną
`swagger-ui-express`. Po zmianie specyfikacji przebuduj obrazy. nginx przekazuje
`/docs` do gatewaya, zamiast zwracać stronę Reacta. Nie dodano workflow GitHub.

Podsumowanie sprawdzeń, zimnego budowania i ograniczeń:
[testing/api-docs-I133.md](../testing/api-docs-I133.md).

Źródła narzędzi: [Swagger UI Express](https://github.com/scottie1984/swagger-ui-express),
[Swagger UI — konfiguracja](https://swagger.io/docs/open-source-tools/swagger-ui/usage/configuration/),
[Swagger Parser](https://apidevtools.com/swagger-parser/),
[Ajv OpenAPI](https://ajv.js.org/json-schema.html#openapi-support),
[oficjalne schematy Postmana](https://github.com/postmanlabs/schemas).
