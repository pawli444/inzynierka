# I-133 — kompletna dokumentacja publicznego API

Data: 2026-11-23. Zakres: 64 publiczne operacje biznesowe, Swagger UI w 8 aplikacjach,
przykłady, walidacja oraz kolekcja Postmana. [Instrukcja](../docs/api-documentation.md).

## Weryfikacja kontraktów

- `npm run openapi:validate`: 16 poprawnych dokumentów OpenAPI 3.0.3 (8 modułów,
  agregacja i 7 dokumentów serwisowych), 192 operacje z powtórzeniami między
  dokumentami oraz 2235 sprawdzonych przykładów parametrów/treści. To nie 192
  różne endpointy. Audyt kodu potwierdza **64/64** bez brakujących i nadmiarowych
  operacji biznesowych.
- Oficjalny `@apidevtools/swagger-parser` waliduje dokument i odwołania; Ajv
  sprawdza przykłady. Dodatkowe sprawdzenia reguł domeny obejmują spójność makro
  posiłku, import CSV, przejście stanu admina i poniedziałek generowanego tygodnia.
- Kolekcja Postmana zawiera **64 żądania**, deklaruje wszystkie użyte zmienne,
  ma parsowalne JSON bodies i puste pola tokenów. Walidacja względem oficjalnego
  schematu v2.1 draft-07 przeszła. [Raport](reports/i133-postman.json).
- Przykłady są syntetyczne; ID, role, stan danych i aktualne daty wymagają
  przygotowania przez użytkownika. Przykłady odpowiedzi planów nie są dowodami
  wykonalności diety ani nowymi wynikami benchmarku.

## Działający Swagger i regresja

- [Test Chromium](reports/i133-swagger-browser.json): strona i lokalne zasoby
  działają z CSP, „Try it out” daje 401 bez JWT i 200 po użyciu **Authorize**,
  z prawdziwą weryfikacją tokenu i przekazaniem tożsamości przez gateway.
  Upstream jest kontrolowanym lokalnym serwerem, bez bazy. Sprawdzono brak
  zewnętrznych żądań, błędów CSP i zapisu JWT w localStorage/sessionStorage.
- Testy HTTP wszystkich 8 aplikacji sprawdzają dokument serwisu, lokalne zasoby,
  przekierowanie `/docs`, cache, oddzielne CSP i brak sekretów w specyfikacji.
  Istniejące kontrole API zachowują restrykcyjne CSP JSON i reguły CORS.
- `npm run test:unit`: **641 testów / 63 zestawy — PASS**.
- `npm run test:frontend`: **82 testy / 16 zestawów — PASS**.
- `npm run typecheck`, `npm run lint` i `npm run build:frontend`: **PASS**.
- Sprawdzono generowanie klienta Prisma 7.10.1 po korekcie zależności.

## Czysta instalacja i obrazy produkcyjne

[Końcowa próba](reports/i130-cold-c9747d09-bc89-4d6e-9eeb-4d945ee67404.json) — **PASS**:

- pusty, oddzielny silnik Docker, bez hostowych zależności, sekretów i cache;
- pełna instalacja, budowanie i zdrowy start 8 aplikacji; obrazy 158–172 MB
  (rozpakowane warstwy, osobno od PostgreSQL i migratora);
- `/docs/` i `/docs/openapi.json` dostępne przez rzeczywisty nginx z walidowanym TLS,
  z zachowaniem tras SPA, API, health i przekierowania HTTP;
- pełna ścieżka biznesowa oraz backup/restore 7 baz, z porównaniem wszystkich
  kolumn 54 publicznych tabel;
- 420,678 s, szczyt magazynu izolowanego Dockera ok. 3975 MiB i kopii roboczej
  ok. 721 MiB; dane te usunięto wraz z prywatnym silnikiem po teście;
- brak pozostałych kontenerów/wolumenów fixture; oryginalnych 11 wolumenów nie usuwano.

To kontener Linux ze współdzielonym jądrem hosta, nie osobna VM i nie publiczne
wdrożenie. Narzędzie zachowuje nazwę I-130, ponieważ sprawdza regresję jego
konfiguracji po I-133; nie jest to ponowne odhaczanie I-130.

Dwie wcześniejsze próby z czystego środowiska wykryły rzeczywiste problemy
zależności i nie są przedstawiane jako sukces:

1. [Pierwsza próba](reports/i130-cold-e052eb97-57cd-4a2d-8c95-9ebf5634b3cc.json):
   brak peer dependency `openapi-types` w lockfile po instalacji z pominięciem
   peer dependencies. Dodano jawną zależność developerską.
2. [Druga próba](reports/i130-cold-9e13d2b3-e326-40f0-a772-85e3ee7fd05a.json):
   kompilacja testów frontendu wykryła brak `@testing-library/dom`. Dodano go
   jawnie do devDependencies frontendu; zwykłe budowanie i 82 testy przeszły.

Poprawiono też diagnostykę smoke: łączy ograniczone końcówki stdout/stderr
z zachowaniem redakcji sekretów fixture, aby ostrzeżenie na stderr nie zasłaniało
właściwego błędu kompilatora na stdout. Testy nie używają prywatnego `.env`,
oryginalnych wolumenów użytkownika ani jego danych.

## Stan zależności i zakres bezpieczeństwa

Audyt wykrył high w zależności Effect 3.20 używanej przez narzędzia Prisma.
Ustawiono zgodne wydanie 3.x: `effect@3.22.1` przez override; klient Prisma,
walidacja typów i testy przeszły.
[Advisory i poprawka](https://github.com/advisories/GHSA-7589-6fvf-x4pw).
Nie cofano Prisma do innej głównej wersji.

Końcowy audyt z 2026-11-23 raportuje **0 high/critical**, **29 moderate** w pełnym
zestawie, w tym **3 moderate** w zależnościach produkcyjnych (`csv-parse`,
`react-router`, `react-router-dom`). Są to zgłoszenia istniejących zależności,
nie `swagger-ui-express` ani nowego walidatora. Nie wykonano automatycznego
`audit fix --force` zmieniającego główne wersje aplikacji. Nie jest to raport
„0 podatności” ani ponowne wykonanie pełnego pentestu I-115.

Dokumentacja nie wywołuje zewnętrznego walidatora, nie zapisuje JWT w pamięci
trwałej przeglądarki i nie zawiera prawdziwych sekretów. Nie dodano workflow,
publicznego wdrożenia ani aktywacji SendGrid.
