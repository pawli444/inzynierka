# I-111 — audyt kontroli dostępu

Przegląd obejmuje wszystkie zaimplementowane endpointy z parametrem zasobu:
29 kombinacji metoda/ścieżka. Inwentaryzacja czyta AST TypeScript, w tym dynamiczną
pętlę POST/PATCH adresów, zamiast polegać wyłącznie na wyszukiwaniu tekstu.
`npm run audit:access` wypisuje aktualną listę. Test access-inventory wymaga dla
każdej pozycji zarejestrowanej polityki i istniejącego testu. Rejestr jest w
[access-control-routes.json](access-control-routes.json). Ten test pilnuje kompletności
inwentaryzacji; egzekwowanie uprawnień sprawdzają osobne żądania HTTP poniżej.

## Polityki i wyjątki

Własność jest egzekwowana przez requireOwnership, ścisłe porównanie userId albo
zapytanie złożone id + userId. Samo istnienie JWT nie wystarcza. W planach,
rozmowach AI, adresach i płatnościach ADMIN również nie dostaje dostępu do cudzych
zasobów. Zamówienia i odczyt tras mają jawny wyjątek ADMIN potrzebny do obsługi
realizacji. Akcje kuriera wymagają COURIER i własności — ADMIN nie potwierdza
cudzej dostawy tą ścieżką. stopId musi należeć do wskazanej trasy.

Posiłki są wspólnym katalogiem, a nie własnością klienta: publiczny GET posiłku
jest celowym wyjątkiem od negatywnego testu cudzych danych, zgodnie z I-024.
Wyłączona pozycja daje 404. Zmiana katalogu wymaga ADMIN. Endpointy internal
korzystają z tokenu serwisowego, nie z administracyjnego JWT; przy odczycie adresu
sprawdzana jest także zgodność addressId z userId wskazanym przez zaufaną usługę.

## Tabela endpointów

Każdy wskazany test jest wykonywalnym przypadkiem w repozytorium. Nazwa przypadku
pozwala uruchomić go przez Jest --testNamePattern, a plik przez --runTestsByPath.

| Metoda i ścieżka                                  | Polityka                                      | Dowód HTTP                                                                                                                                                                                                    |
| ------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/routes/:id`                          | Własny COURIER lub ADMIN (odczyt)             | [courier.integration.test.ts](../services/delivery-service/__tests__/courier.integration.test.ts) — restricts generation to admins and route reads to the assigned courier or an admin                        |
| `POST /api/v1/routes/:id/start`                   | COURIER będący właścicielem trasy             | [courier.integration.test.ts](../services/delivery-service/__tests__/courier.integration.test.ts) — blocks foreign route mutations, non-courier actors and cross-route stop IDs without side effects          |
| `PATCH /api/v1/routes/:id/stops/:stopId/complete` | COURIER będący właścicielem trasy             | [courier.integration.test.ts](../services/delivery-service/__tests__/courier.integration.test.ts) — blocks foreign route mutations, non-courier actors and cross-route stop IDs without side effects          |
| `DELETE /api/v1/admin/meals/:id`                  | ADMIN, zasób globalny                         | [menu.integration.test.ts](../services/menu-service/__tests__/menu.integration.test.ts) — denies all menu mutations and administrator reads to CLIENT and COURIER                                             |
| `PATCH /api/v1/admin/meals/:id`                   | ADMIN, zasób globalny                         | [menu.integration.test.ts](../services/menu-service/__tests__/menu.integration.test.ts) — denies all menu mutations and administrator reads to CLIENT and COURIER                                             |
| `PATCH /api/v1/admin/meals/:id/availability`      | ADMIN, zasób globalny                         | [menu.integration.test.ts](../services/menu-service/__tests__/menu.integration.test.ts) — denies all menu mutations and administrator reads to CLIENT and COURIER                                             |
| `GET /api/v1/meals/:id`                           | Publiczny katalog dostępnych posiłków         | [menu.integration.test.ts](../services/menu-service/__tests__/menu.integration.test.ts) — denies all menu mutations and administrator reads to CLIENT and COURIER                                             |
| `POST /api/v1/admin/notifications/:id/retry`      | ADMIN, zasób globalny                         | [queue.integration.test.ts](../services/notifications-service/__tests__/queue.integration.test.ts) — authorizes admin filters and retries atomically without exposing encrypted bodies                        |
| `GET /internal/notifications/preview/:template`   | Token serwisowy, poza gatewayem               | [templates.unit.test.ts](../services/notifications-service/__tests__/templates.unit.test.ts) — protects preview, returns synthetic data only and rejects unknown template names                               |
| `PATCH /api/v1/admin/orders/:id/status`           | ADMIN, zasób globalny                         | [states.integration.test.ts](../services/orders-service/__tests__/states.integration.test.ts) — protects history ownership and administrator API and validates strict request input                           |
| `GET /api/v1/orders/:id`                          | Właściciel lub ADMIN                          | [states.integration.test.ts](../services/orders-service/__tests__/states.integration.test.ts) — returns frozen order details grouped into seven delivery days and enforces ownership                          |
| `GET /api/v1/orders/:id/history`                  | Właściciel lub ADMIN                          | [states.integration.test.ts](../services/orders-service/__tests__/states.integration.test.ts) — protects history ownership and administrator API and validates strict request input                           |
| `GET /internal/orders/:id`                        | Token serwisowy, poza gatewayem               | [states.integration.test.ts](../services/orders-service/__tests__/states.integration.test.ts) — exposes the authoritative internal order snapshot only to services                                            |
| `GET /api/v1/payments/:orderId`                   | Właściciel, także dla ADMIN                   | [checkout.integration.test.ts](../services/payments-service/__tests__/checkout.integration.test.ts) — protects payment details and internal lookups, including canonical UUIDs and missing records            |
| `GET /internal/payments/:orderId`                 | Token serwisowy, poza gatewayem               | [checkout.integration.test.ts](../services/payments-service/__tests__/checkout.integration.test.ts) — protects payment details and internal lookups, including canonical UUIDs and missing records            |
| `GET /api/v1/ai/conversations/:id`                | Właściciel, także dla ADMIN                   | [ai.integration.test.ts](../services/recommendations-service/__tests__/ai.integration.test.ts) — requires external-processing acceptance, sends only safe context and stores redacted conversation with usage |
| `POST /api/v1/ai/conversations/:id/messages`      | Właściciel, także dla ADMIN                   | [ai.integration.test.ts](../services/recommendations-service/__tests__/ai.integration.test.ts) — requires external-processing acceptance, sends only safe context and stores redacted conversation with usage |
| `DELETE /api/v1/meal-plans/:id`                   | Właściciel, także dla ADMIN                   | [plans.integration.test.ts](../services/recommendations-service/__tests__/plans.integration.test.ts) — denies every foreign plan operation and linked AI conversation before changing state                   |
| `GET /api/v1/meal-plans/:id`                      | Właściciel, także dla ADMIN                   | [plans.integration.test.ts](../services/recommendations-service/__tests__/plans.integration.test.ts) — denies every foreign plan operation and linked AI conversation before changing state                   |
| `PATCH /api/v1/meal-plans/:id/accept`             | Właściciel, także dla ADMIN                   | [plans.integration.test.ts](../services/recommendations-service/__tests__/plans.integration.test.ts) — denies every foreign plan operation and linked AI conversation before changing state                   |
| `GET /api/v1/meal-plans/:id/explanation`          | Właściciel, także dla ADMIN                   | [plans.integration.test.ts](../services/recommendations-service/__tests__/plans.integration.test.ts) — denies every foreign plan operation and linked AI conversation before changing state                   |
| `GET /internal/meal-plans/:id`                    | Token serwisowy, poza gatewayem               | [plans.integration.test.ts](../services/recommendations-service/__tests__/plans.integration.test.ts) — denies every foreign plan operation and linked AI conversation before changing state                   |
| `POST /internal/meal-plans/:id/validate-order`    | Token serwisowy + zgodność właściciela zasobu | [plans.integration.test.ts](../services/recommendations-service/__tests__/plans.integration.test.ts) — denies every foreign plan operation and linked AI conversation before changing state                   |
| `GET /internal/users/:id/contact`                 | Token serwisowy, poza gatewayem               | [auth.integration.test.ts](../services/users-service/__tests__/auth.integration.test.ts) — protects /me and internal contact information                                                                      |
| `PATCH /api/v1/admin/users/:id`                   | ADMIN, zasób globalny                         | [profile.integration.test.ts](../services/users-service/__tests__/profile.integration.test.ts) — protects the admin endpoints and never lists secrets                                                         |
| `DELETE /api/v1/users/me/addresses/:id`           | Właściciel, także dla ADMIN                   | [profile.integration.test.ts](../services/users-service/__tests__/profile.integration.test.ts) — keeps exactly one default with concurrent address creation and ignores forged verification                   |
| `PATCH /api/v1/users/me/addresses/:id`            | Właściciel, także dla ADMIN                   | [profile.integration.test.ts](../services/users-service/__tests__/profile.integration.test.ts) — keeps exactly one default with concurrent address creation and ignores forged verification                   |
| `GET /internal/users/:id/address`                 | Token serwisowy + zgodność właściciela zasobu | [profile.integration.test.ts](../services/users-service/__tests__/profile.integration.test.ts) — keeps exactly one default with concurrent address creation and ignores forged verification                   |
| `GET /internal/users/:id/nutrition-profile`       | Token serwisowy, poza gatewayem               | [profile.integration.test.ts](../services/users-service/__tests__/profile.integration.test.ts) — replaces restrictions with shared allergen validation and versioning                                         |

## Dodatkowe identyfikatory i listy

Audyt uwzględnia także referencje przesyłane w body oraz listy bez :id:

- POST /orders: mealPlanId i addressId są weryfikowane dla właściciela JWT przez
  autorytatywne migawki usług. checkout.integration sprawdza obcy plan, brak adresu,
  nieaktualną ofertę i brak zapisu po odrzuceniu.
- POST /payments/checkout: orderId należy do JWT; CLIENT/COURIER/ADMIN z cudzym ID
  dostaje 403 przed wywołaniem Stripe. Historia płatności nie przyjmuje userId z query.
- POST /ai/conversations: wybrany mealPlanId musi być własny; test cudzych planów
  obejmuje również tę referencję. Historia rozmów jest filtrowana po JWT.
- POST /admin/routes/generate: tylko ADMIN, a wskazany kurier musi być aktywnym
  kontem COURIER. /routes/today wybiera kuriera wyłącznie z JWT.
- CRUD, import i zbiorcza availability menu oraz listy users, notifications i deliveries:
  CLIENT i COURIER dostają 403. Dotyczy to także mutacji z identyfikatorami w tablicy.

Gateway nie udostępnia /internal dla żadnej roli. Test obejmuje bezpośrednie adresy
wewnętrzne i dziewięć publicznych prefiksów: zwykłą nazwę, wielkie litery, kodowanie
jedno- i dwukrotne, zakodowane separatory i backslash. Odrzucenie następuje przed
limiterem/proxy, nawet z JWT ADMIN i nagłówkiem X-Service-Token. Nie twierdzimy,
że poprzedni gateway udostępniał usługę internal: brak przepisywania prefiksów
również chronił obecną topologię. Teraz blokada obejmuje te warianty wprost.

## Wyniki i granice audytu

Pełny make test przeszedł: 255 testów jednostkowych, 82 frontendu i 208 integracyjnych.
Dodatkowy test kompletności inwentaryzacji uruchomiono osobno. TypeScript, lint i
build przechodzą. Testy negatywne sprawdzają nie tylko 403/404, ale też brak zmian
w adresie/katalogu, stanie planu, wiadomościach AI, outboxie i dostawach. Obca
wiadomość nie wywołuje dostawcy AI. Próba użycia przystanku z innej trasy daje 404.
Wykorzystano izolowane PostgreSQL i Redis oraz syntetyczne konta; bez publicznego
Stripe, Groq i ORS.

Nowa implementacja w tym zadaniu to jawna blokada zakodowanych ścieżek internal,
inwentaryzator i brakujące testy. Wcześniejszych mechanizmów własności nie opisujemy
jako nowej funkcjonalności. Audyt dotyczy aktualnych tras i opisanych polityk;
nowy endpoint lub zmiana polityki wymaga uzupełnienia rejestru i testu negatywnego.
Audyt JWT, rotacji i sesji jest oddzielnym I-112.
