# Architektura i implementacja aplikacji NutriPlan

NutriPlan łączy planowanie posiłków, obsługę zamówień cateringowych i organizację dostaw. Klient przegląda i edytuje plan sprawdzony przez serwer. Administrator zarządza ofertą oraz realizacją, a kurier wykonuje trasę. Część badawcza porównuje metody optymalizacji na wspólnych danych. W aplikacji i badaniu obowiązuje wspólny model ograniczeń, lecz inne procedury doboru puli i limity czasu.

Opis przedstawia stan implementacji po dodaniu ulubionych dań i uproszczeniu czatu. Obejmuje 98 operacji publicznego HTTP API, 18 operacji wewnętrznych oraz trasy techniczne i testowe. Dostępność funkcji sprawdzono względem aktualnych tras Reacta, miejsc wywołań i argumentów wysyłanych w żądaniach. Wyniki badań zachowują zakres wersji i środowisk, w których powstały.

## Spis treści

1. [Zakres i role](#1-zakres-i-role)
2. [Architektura i dane](#2-architektura-i-dane)
3. [Przepływy aplikacji](#3-przepływy-aplikacji)
4. [Algorytmy](#4-algorytmy)
5. [Kontrakt HTTP](#5-kontrakt-http)
6. [Publiczne API](#6-publiczne-api)
7. [API wewnętrzne i techniczne](#7-api-wewnętrzne-i-techniczne)
8. [Audyt dostępności funkcji w interfejsie](#8-audyt-dostępności-funkcji-w-interfejsie)
9. [Bezpieczeństwo i niezawodność](#9-bezpieczeństwo-i-niezawodność)
10. [Uruchomienie i weryfikacja](#10-uruchomienie-i-weryfikacja)
11. [Wyniki badań i ograniczenia](#11-wyniki-badań-i-ograniczenia)

## 1 Zakres i role

| Rola | Czynności w aplikacji |
| --- | --- |
| Gość | Strona startowa, opis działania, publiczne menu i szczegóły dań, kalkulator 18+, rejestracja, logowanie i wypisanie z marketingu przez link. |
| Klient | Profil i ograniczenia, ulubione, tworzenie i edycja szkiców, akceptacja, checkout z adresem i rabatem, historia zamówień, terminy dostaw, czat. |
| Administrator | Oferta i CSV, zamówienia i statystyki, operacyjne przejścia statusów, plan pojedynczej trasy, porównanie NN z 2-opt, pomiary i demonstracja solvera. |
| Kurier | Dzisiejsza własna trasa, mapa, rozpoczęcie przejazdu i potwierdzenie kolejnych przystanków. |

Wybór 7, 14 lub 28 dni oznacza odpowiednio jeden, dwa lub cztery tygodnie generowane w osobnych wywołaniach. Cena, akceptacja i zakup dotyczą pojedynczego tygodnia. Edytowany plan ma stan `DRAFT`. Użytkownik może zaznaczyć preferowane potrawy, a akcja „Dodaj do jadłospisu” otwiera podmianę dania w konkretnym dniu. [Trasy Reacta](../../frontend/src/App.tsx) · [Jadłospis](../../frontend/src/pages/MealPlanPage.tsx) · [Zakres poprawek klienckich](../../plan/epiki/epic-15-jadlospis-dostawy-i-strona-startowa.md)

## 2 Architektura i dane

Kod jest monorepo npm workspaces. Frontend wykorzystuje React 18, TypeScript i TSX, Vite, React Router, TanStack Query, Axios, Zod i Tailwind CSS. Leaflet wyświetla mapy, a Recharts wspiera widoki pomiarów. Backend działa na Node.js i Express. Pakiet `libs/contracts` udostępnia wspólne kontrakty, a `libs/common` mechanizmy autoryzacji, błędów, logowania i zdarzeń. Pięć serwisów używa Prisma. Serwisy dostaw i powiadomień korzystają z `pg` oraz migracji SQL. [Workspaces](../../package.json) · [Pakiet frontendu](../../frontend/package.json) · [Decyzje architektoniczne](../adr/README.md)

```mermaid
flowchart LR
    UI[Przeglądarka React] --> GW[API Gateway]
    GW --> S[Serwisy domenowe]
    S --> DB[(Osobne bazy PostgreSQL)]
    S --> R[(Redis Streams i cache)]
    S --> EXT[Stripe, ORS, Groq, transport e-mail]
```

Gateway stosuje reguły dostępu i kieruje ruch według prefiksu. Serwis sprawdza wymagania domenowe w kontekście danej operacji. Prywatny REST służy do odczytów potrzebnych w trakcie żądania, np. aktualności oferty albo dowodu płatności. Redis Streams dostarcza zdarzenia asynchroniczne. Ten sam Redis obsługuje wybrane pamięci podręczne i limity ruchu. Źródłem trwałych danych domeny pozostaje PostgreSQL. Identyfikatory między bazami tworzą powiązania logiczne. [Gateway](../../services/api-gateway/src/app.ts) · [ADR o bazach](../adr/ADR-003-database-per-service.md) · [Diagramy C4 i ERD](../diagrams/README.md)

| Aplikacja | Port procesu lokalnego | Odpowiedzialność i główne rekordy |
| --- | --- | --- |
| API Gateway | 8080 | Publiczne proxy, dostęp, limity, CORS, stan serwisów i Swagger. Bez osobnej bazy domenowej. |
| Users | 3001 | Konto i ulubione `User`, `RefreshToken`, `PasswordResetToken`, `NutritionProfile`, `UserRestriction`, `Address`. |
| Menu | 3002 | `Meal`, `Ingredient`, `Allergen`, powiązania składników, `MealPriceHistory`, wersja oferty w `MenuState`. |
| Orders | 3003 | `Order`, migawki `OrderItem`, `OrderStatusHistory`, `OrderCancellation`, `CompletedDelivery`, `DiscountCode`, `Subscription`. |
| Recommendations | 3004 | `MealPlan`, `MealPlanDay`, `MealPlanItem`, `MealPlanUndo`, `RenewalPlan`, `AiConversation`, `AiMessage`, `BenchmarkRun`. |
| Payments | 3005 | `Payment`, `PaymentMandate`, `Refund`, `CheckoutClosure`, `ProcessedWebhook`. |
| Notifications | 3006 | `Notification`, `NotificationPreference`, obsługa kolejki i próby wysyłki. |
| Delivery | 3007 | `DeliveryOrder`, `Delivery`, `Courier`, `DeliveryPreference`, `Route`, `RouteStop`, `DistanceMatrixCache`. |

Tabela podaje port procesu. Dostęp z hosta zależy od Compose. Vite pod 5173 przekazuje ruch API do gatewaya. W wariancie produkcyjnym nginx serwuje statyczny build frontendu i pośredniczy w ruchu API. [Compose lokalny](../../docker-compose.yml) · [Compose produkcyjny](../../docker-compose.prod.yml)

### Zdarzenia i transakcje

Przy zmianie domenowej serwis może zapisać wpis w Outbox w tej samej transakcji PostgreSQL. Worker przekazuje wpis do Redis Streams i oznacza publikację po potwierdzeniu. Każda grupa odbiorców ma własną pozycję. Konsument utrwala efekt i deduplikację, po czym potwierdza odbiór. Awarie są ponawiane, a nierozwiązane przypadki trafiają do trwałego rejestru błędów. Replay może ponownie dostarczyć zdarzenie. Efekt chroni idempotencja konsumenta. Gwarancje dotyczące zewnętrznej wysyłki SMTP są odrębne. [Outbox](../outbox.md) · [ADR o Redis Streams](../adr/ADR-002-redis-streams-outbox.md)

| Zdarzenia | Główne efekty |
| --- | --- |
| `user.registered`, `user.password.reset.requested`, `user.password.changed`, `user.account.locked` | Kolejka powiadomień o koncie. |
| `user.profile.updated`, `menu.updated` | Unieważnianie cache rekomendacji. Generowanie kontroluje też aktualne wersje wejścia. |
| `mealplan.generated` | Powiadomienie o gotowym planie. |
| `order.created` | Powiadomienie i projekcja kupionego planu. |
| `order.confirmed`, `order.status.changed`, `order.cancelled` | Projekcja dostaw. Anulowanie może też uruchomić kompensację płatności i powiadomienie. |
| `payment.succeeded`, `payment.failed`, `payment.expired`, `payment.refunded` | Saga zamówień i powiadomienia. Saga weryfikuje aktualny status płatności. |
| `delivery.scheduled`, `delivery.reminder`, `delivery.completed` | Informacje dostaw. Potwierdzenie aktualizuje też postęp zamówienia. |
| `subscription.renewal.reminder` | Powiadomienie o nadchodzącym odnowieniu. |

[Katalog 19 typów i grup konsumentów](../diagrams/event-catalog.json) · [Diagram zdarzeń](../diagrams/event-flow.svg)

## 3 Przepływy aplikacji

### Konto profil i oferta

Rejestracja tworzy konto CLIENT. Access token jest w pamięci karty, a odświeżanie sesji korzysta z ciasteczek. Profil zapisuje zweryfikowane dane wejściowe, cele wyliczone przez serwer, limit tygodniowy i ograniczenia. Publiczny kalkulator korzysta ze współdzielonej logiki i pobiera konfigurację wzoru BMR. Kalkulator i formularz profilu wymagają ukończenia 18 lat. Menu pokazuje dostępne pozycje, skład, cenę i alergeny zadeklarowane w katalogu. Administrator może sprawdzić CSV bez zapisu przed importem. Zmiany cen i wersje oferty pozwalają sprawdzić aktualność planu. [Sesje](../../services/users-service/src/auth/routes.ts) · [Profil](../../services/users-service/src/nutrition/routes.ts) · [Wzory](../nutrition-formulas.md) · [Katalog](../admin-menu.md)

### Generowanie i edycja

Recommendations pobiera profil i ofertę za pośrednictwem prywatnych API. Filtry twarde uwzględniają dostępność, alergeny, typ diety i wykluczone składniki. Podobieństwo kosinusowe porządkuje pulę dań. Cechy ulubionych spełniających filtry mają 30% udziału w wektorze preferencji. Ulubione uzyskują też pierwszeństwo w części rankingu po podobieństwie. Kolejne miejsca w puli uwzględniają m.in. koszt, gęstość białka i rozpiętość kaloryczności. Selekcja ma do 40 pozycji na kategorię, z mechanizmem użycia szerszej puli. Niezależny evaluator sprawdza wynik przekazany przez solver. [Filtry i ranking](../../services/recommendations-service/src/filtering/content-based.ts) · [Generowanie](../../services/recommendations-service/src/plans/generate.ts)

Szkic zawiera migawkę posiłków, cele, wersje wejścia, metodę i metryki. Można zablokować pozycje i obejrzeć skutki podmiany. Wskazane danie jest wymuszaną pozycją w próbie podmiany, a inne pozycje dnia mogą się zmienić w celu spełnienia ograniczeń. Zapis sprawdza rewizję planu i zgodność z odciskiem podglądu. Akceptacja weryfikuje bieżącą ofertę i profil. Zdarzenie zamówienia aktualizuje status planu na `ORDERED`. [Cykl życia](../plan-lifecycle.md) · [Edycja szkicu](../../services/recommendations-service/src/plans/edit.ts)

### Zamówienie płatność i odnowienie

Orders weryfikuje aktualny zaakceptowany plan i własny adres klienta, przelicza cenę oraz zapisuje migawkę. Klucz idempotencji pozwala bezpiecznie ponowić żądanie. Stripe Checkout obsługuje płatność, a stan jest rozstrzygany przez podpisane zdarzenie lub uzgodnienie z operatorem. Saga może zmienić `PENDING_PAYMENT` przez `PAID` na `CONFIRMED`. Następnie zamówienie przechodzi przez `IN_PREPARATION` i `OUT_FOR_DELIVERY`. Siedem różnych potwierdzonych dni powoduje `DELIVERED`. Anulowanie i pełny zwrot mają własne ścieżki stanów. [Zamówienia](../orders-service.md) · [Stripe i zwroty](../payments-service.md) · [Saga](../order-saga.md)

Odnowienie tygodniowe korzysta z testowo zapisanej metody płatności i limitu kwoty. Wymaga włącznika testowego i jawnej zgody przesłanej do API. Checkout w React obsługuje zakup jednorazowy. Odnowienie jest odrębne od ustawienia 14 lub 28 dni w planie. [Zgoda na odnowienia](../payments-service.md#zgoda-na-metodę-płatności-do-odnowień)

### Dostawy

Potwierdzenie zamówienia tworzy projekcję dni dostawy. Zweryfikowane współrzędne są warunkiem użycia punktu w planowaniu. Kurier widzi własną dzisiejszą trasę oraz ETA. Trasa, jej przystanki i przypisania dostaw zapisują się atomowo. Klient może przenieść pojedynczą dostawę w stanie `SCHEDULED`, gdy do początku dnia UTC pozostało co najmniej 48 godzin. Nowy termin mieści się w zakresie od pierwotnej daty do 30 dni później i nie koliduje z innym terminem tego zamówienia. Trasy i przypomnienia używają aktualnej daty. Potwierdzenie zachowuje tożsamość pierwotnego opłaconego dnia. [Dostawy i kurier](../courier-routes.md) · [Zmiana terminu](../../services/delivery-service/src/tracking.ts)

### Doradca AI

Panel czatu pokazuje rozmowę i pole wysyłania. Historia i nowy wątek są pod ikonami w nagłówku. Przy pierwszej wiadomości panel udostępnia informację o Groq. Wysłanie zakłada rozmowę i zapisuje wersję informacji o przetwarzaniu. Serwer przekazuje ograniczony kontekst i do pięciu poprzednich par z wątku. Można zacząć rozmowę powiązaną z tygodniem. Serwis stosuje redakcję treści oraz reguły zakresu. Domyślna odpowiedź to kilka krótkich zdań. Optymalizację jadłospisu wykonują solvery niezależne od Groq. [Czat](../../frontend/src/pages/AdvisorPage.tsx) · [Przetwarzanie kontekstu](../ai-advisor.md)

## 4 Algorytmy

### Model jadłospisu

Wybór posiłku dla dnia jest zmienną binarną. Funkcja celu to ważona suma średniego względnego błędu kalorii, stosunku kosztu do budżetu i średniego względnego błędu makroskładników. Bazowe wagi mają odpowiednio 0,45, 0,10 i 0,45. Koszt uczestniczy w kompromisie między dopuszczalnymi rozwiązaniami, a limit budżetu jest osobnym warunkiem twardym. [Model i eksperyment](../../plan/04-optymalizacja-badanie.md) · [Evaluator](../../services/recommendations-service/src/evaluation/evaluate-plan.ts) · [Konfiguracja](../../services/recommendations-service/src/config/optimizer-defaults.ts)

| Warunek | Znaczenie |
| --- | --- |
| C1 | Siedem dni i dokładnie jedna pozycja w każdej kategorii danego dnia. |
| C2 | Bilans kaloryczny z odchyleniami w MILP. Evaluator oblicza odchylenie bezpośrednio. |
| C3 | Dzienny korytarz kaloryczny, bazowo ±8%. |
| C4 | Dzienne minimum białka, bazowo 85% celu. |
| C5 | Dzienne maksimum tłuszczu, bazowo 115% celu. |
| C6 | Wykluczenie alergenów z profilu. |
| C7 | Limit powtórzeń tygodniowych, domyślnie dwa użycia dania. |
| C8 | Najwyżej jedno użycie tego samego dania danego dnia. |
| C9 | Suma kosztów nie przekracza budżetu tygodniowego. |

**MILP** używa GLPK przez WebAssembly. Dopuszczalny wynik może zostać zapisany po weryfikacji, zanim solver udowodni optymalność. Aplikacja może też użyć modelu próbkowanych jadłospisów dziennych. **Algorytm genetyczny** korzysta z populacji, selekcji turniejowej, krzyżowania, mutacji i elit. Jest domyślną strategią. **Greedy** konstruuje plan krokami z wyborem lokalnym i pozostaje punktem odniesienia oraz metodą awaryjną. Każda metoda może zakończyć bez dopuszczalnego planu.

Kaskada wykorzystuje pozostały czas żądania. Budżet HTTP na generowanie wynosi 8 s, z rezerwą 750 ms na zapis, do 3 s oczekiwania, dwiema pozycjami wykonywanymi równolegle oraz ośmioma oczekującymi. Pojedyncza aplikacyjna próba MILP ma limit 2 s. Eksperyment ma własne limity i parametry. [Strategia](../../services/recommendations-service/src/optimizers/strategy.ts) · [Budżety HTTP](../../services/recommendations-service/src/config/generation-policy.ts) · [Wybór strategii](../adr/ADR-008-default-optimizer.md)

### Algorytmy tras

Najbliższy sąsiad (NN) zaczyna i kończy w bazie. W każdym kroku wybiera najbliższy nieodwiedzony przystanek według odległości wychodzącej. Tryb multi-start testuje różne pierwsze przystanki. 2-opt odwraca fragmenty sekwencji i mierzy zmianę dystansu w macierzy skierowanej. Są to heurystyki bez gwarancji optimum globalnego. ORS dostarcza geokodowanie, macierz i geometrię. Kod rozróżnia źródło ORS, przybliżenie Haversine i dane kontrolowane. ETA uwzględnia czas obsługi przystanków. Okna dostaw pełnią rolę informacyjną. Backend ma też podział dostaw metodą klastrowania z uwzględnieniem pojemności, obszaru i godzin pracy kurierów. [Algorytmy tras](../route-planning.md) · [ORS](../openrouteservice.md) · [Przydział wielu kurierów](../../services/delivery-service/src/courier-allocation.ts)

## 5 Kontrakt HTTP

Publiczne operacje mają prefiks `/api/v1`. Sukces zwykle zwraca `data`, a listy mają też metadane lub osobną strukturę, np. `data.items` dla planów. `204` oznacza sukces bez ciała, a `202` przyjęcie pracy. Pole `pricePln` albo `totalPln` przechowuje całkowite grosze. Daty i godziny systemu są oparte na UTC. Interfejs polski wyświetla lokalny czas tam, gdzie reguły prezentacji tego wymagają.

JWT jest przesyłany przez `Authorization`. Wybrane operacje korzystają z cookies i CSRF, a webhook Stripe z odrębnego podpisu. Błędy mają kopertę `{ error: { code, message, details?, correlationId } }`. Nagłówek `X-Correlation-Id` pozwala powiązać żądanie z logami. `400` oznacza zwykle błędne wejście, `401` brak uwierzytelnienia, `403` odmowę, `404` brak zasobu, `409` konflikt, `422` niespełnione warunki domenowe, `429` limit ruchu, a `503–504` awarię lub przekroczenie czasu. [Konwencje](../api-conventions.md) · [Kontrakt](../openapi/openapi.json)

## 6 Publiczne API

Każdy wiersz oznacza jedną operację. Wspólny prefiks `/api/v1` pominięto w tabelach. Znak `?` oznacza opcjonalny parametr lub pole. Odsyłacz w nazwie metody prowadzi do miejsca rejestracji operacji. Kolumna „Interfejs” wskazuje rzeczywiste wejście w React, użycie pośrednie, ograniczony wariant, brak akcji albo integrację techniczną. [Pełne schematy, przykłady i kody błędów](../openapi/openapi.json)

### Konta profil i adresy 22 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [POST](../../services/users-service/src/auth/routes.ts#L146) `/auth/register` | Gość | Utwórz konto CLIENT. | body `email`, `password`, `firstName`, `lastName` | 201 `user` | UI `/register` |
| [POST](../../services/users-service/src/auth/routes.ts#L191) `/auth/login` | Gość | Zaloguj użytkownika. | body `email`, `password` | 200 `accessToken`, `expiresIn`, `user` | UI `/login` |
| [POST](../../services/users-service/src/auth/routes.ts#L107) `/auth/refresh` | Cookies sesji + CSRF | Obróć sesję i wydaj nowy JWT. | body `EmptyInput` | 200 `accessToken`, `expiresIn` | UI sesja |
| [POST](../../services/users-service/src/auth/routes.ts#L264) `/auth/logout` | Cookies sesji + CSRF przy sesji | Unieważnij rodzinę sesji i usuń cookies. | body `EmptyInput` | 204 bez treści | UI sesja |
| [POST](../../services/users-service/src/auth/passwords.ts#L35) `/auth/password-reset/request` | Gość | Inicjuje odzyskanie konta i zleca e-mail. Zwraca jednolitą odpowiedź niezależnie od istnienia adresu. | body `email` | 202 `message` | Brak UI konta |
| [POST](../../services/users-service/src/auth/passwords.ts#L78) `/auth/password-reset/confirm` | Gość | Ustawia nowe hasło na podstawie ważnego tokenu jednorazowego i zamyka sesje odświeżania. | body `token`, `password` | 204 bez treści | Brak UI konta |
| [PATCH](../../services/users-service/src/auth/passwords.ts#L119) `/users/me/password` | JWT | Sprawdza dotychczasowe hasło, ustawia nowe i unieważnia odświeżanie sesji. | body `oldPassword`, `password` | 204 bez treści | Brak UI konta |
| [GET](../../services/users-service/src/auth/routes.ts#L277) `/users/me` | JWT | Pobierz publiczne dane własnego konta. | - | 200 `user` | UI sesja |
| [GET](../../services/users-service/src/nutrition/routes.ts#L88) `/users/nutrition-config` | Gość | Pobierz wzór kalkulatora dla gości. | - | 200 `bmrFormula` | UI `/calculator` |
| [GET](../../services/users-service/src/nutrition/routes.ts#L161) `/users/me/profile/config` | JWT | Pobierz konfigurację obliczeń. | - | 200 `bmrFormula`, `mealsPerDay`, `defaultWeeklyBudgetPln` | UI `/profile` |
| [GET](../../services/users-service/src/nutrition/routes.ts#L249) `/users/me/profile` | JWT | Profil żywieniowy użytkownika. | - | 200 `NutritionProfile` | UI `/profile` |
| [POST](../../services/users-service/src/nutrition/routes.ts#L171) `/users/me/profile` | JWT | Profil żywieniowy użytkownika. | body `sex`, `birthDate`, `heightCm`, `weightKg`, `activityLevel`, `goal`, `mealsPerDay?`, `weeklyBudgetPln?` | 201 `NutritionProfile` | UI `/profile` |
| [PATCH](../../services/users-service/src/nutrition/routes.ts#L171) `/users/me/profile` | JWT | Profil żywieniowy użytkownika. | body `sex?`, `birthDate?`, `heightCm?`, `weightKg?`, `activityLevel?`, `goal?`, `mealsPerDay?`, `weeklyBudgetPln?` | 200 `NutritionProfile` | UI `/profile` |
| [PUT](../../services/users-service/src/nutrition/routes.ts#L255) `/users/me/restrictions` | JWT | Zastępuje całą listę ograniczeń, w tym alergeny, typ diety i wykluczone składniki. | body `restrictions` | 200 `NutritionProfile` | Częściowo · `/profile` edytuje alergeny i typ diety |
| [GET](../../services/users-service/src/nutrition/routes.ts#L331) `/users/me/addresses` | JWT | Pobierz własne adresy. | - | 200 lista | UI `/checkout` |
| [POST](../../services/users-service/src/nutrition/routes.ts#L343) `/users/me/addresses` | JWT | Dodaj adres. | body `label?`, `street`, `city`, `postalCode`, `latitude?`, `longitude?`, `isDefault?` | 201 `Address` | UI `/checkout` |
| [PATCH](../../services/users-service/src/nutrition/routes.ts#L343) `/users/me/addresses/{id}` | JWT | Zmień własny adres. | body `label?`, `street?`, `city?`, `postalCode?`, `latitude?`, `longitude?`, `isDefault?` | 200 `Address` | Brak UI edycji adresu |
| [DELETE](../../services/users-service/src/nutrition/routes.ts#L407) `/users/me/addresses/{id}` | JWT | Usuń własny adres. | - | 204 bez treści | Brak UI edycji adresu |
| [GET](../../services/users-service/src/nutrition/routes.ts#L437) `/admin/users` | ADMIN | Pobierz listę użytkowników. | query `page?` · query `limit?` · query `role?` · query `isActive?` | 200 lista + meta | Pośrednio · wybór kuriera w `/admin/routes` |
| [PATCH](../../services/users-service/src/nutrition/routes.ts#L468) `/admin/users/{id}` | ADMIN | Zmień aktywność konta. | body `isActive` | 200 `AdminUser` | Brak UI zarządzania użytkownikami |
| [GET](../../services/users-service/src/nutrition/routes.ts#L124) `/users/me/favorite-meals` | JWT | Zwraca zapisane identyfikatory dań. Działa również bez profilu żywieniowego. | - | 200 lista | UI `/menu` |
| [PUT](../../services/users-service/src/nutrition/routes.ts#L134) `/users/me/favorite-meals` | JWT | Idempotentnie zapisuje lub usuwa wskazane danie. Limit 20 identyfikatorów na konto. | body `mealId`, `favorite` | 200 lista | UI `/menu` |

### Katalog posiłków 14 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [GET](../../services/menu-service/src/menu/routes.ts#L338) `/meals` | Gość | Lista dostępnych posiłków. | query `page?` · query `limit?` · query `q?` · query `category?` · query `maxCalories?` · query `minProtein?` · query `maxPrice?` · query `sort?` · query `order?` · query `dietTags?` · query `excludeAllergens?` | 200 lista + meta | UI `/menu` |
| [GET](../../services/menu-service/src/menu/routes.ts#L288) `/meals/search` | Gość | Wyszukaj dostępne posiłki pełnotekstowo. | query `q` · query `limit?` | 200 lista | Alternatywa · `/menu` używa listy z filtrem `q` |
| [GET](../../services/menu-service/src/menu/routes.ts#L273) `/meals/categories` | Gość | Kategorie posiłków. | - | 200 lista | Alternatywa · słowniki współdzielone w frontendzie |
| [GET](../../services/menu-service/src/menu/routes.ts#L280) `/meals/allergens` | Gość | Słownik alergenów. | - | 200 lista | Alternatywa · słowniki współdzielone w frontendzie |
| [GET](../../services/menu-service/src/menu/routes.ts#L404) `/meals/{id}` | Gość | Szczegóły dostępnego posiłku. | - | 200 `Meal` | UI `/menu` |
| [GET](../../services/menu-service/src/menu/routes.ts#L115) `/admin/meals` | ADMIN | Lista całego katalogu. | query `page?` · query `limit?` · query `q?` · query `available?` | 200 lista + meta | UI `/admin/menu` |
| [POST](../../services/menu-service/src/menu/routes.ts#L233) `/admin/meals` | ADMIN | Dodaj posiłek. | body `slug?`, `name`, `description`, `category`, `pricePln`, `weightG`, `calories`, `proteinG`, `carbsG`, `fatG`, `fiberG?`, `imageUrl?`, `prepTimeMin?`, `dietTags?`, `allergenCodes?`, `ingredients`, `source?`, `sourceUrl?`, `isAvailable?` | 201 `Meal` | UI `/admin/menu` |
| [GET](../../services/menu-service/src/menu/routes.ts#L145) `/admin/meals/dictionaries` | ADMIN | Składniki i alergeny do edycji. | - | 200 `ingredients`, `allergens` | UI `/admin/menu` |
| [PATCH](../../services/menu-service/src/menu/routes.ts#L242) `/admin/meals/{id}` | ADMIN | Zmień posiłek. | body `slug?`, `name?`, `description?`, `category?`, `pricePln?`, `weightG?`, `calories?`, `proteinG?`, `carbsG?`, `fatG?`, `fiberG?`, `imageUrl?`, `prepTimeMin?`, `dietTags?`, `allergenCodes?`, `ingredients?`, `source?`, `sourceUrl?`, `isAvailable?` | 200 `Meal` | UI `/admin/menu` |
| [DELETE](../../services/menu-service/src/menu/routes.ts#L263) `/admin/meals/{id}` | ADMIN | Wyłącz posiłek (soft delete). | - | 204 bez treści | UI `/admin/menu` |
| [PATCH](../../services/menu-service/src/menu/routes.ts#L251) `/admin/meals/{id}/availability` | ADMIN | Zmień dostępność posiłku. | body `isAvailable` | 200 `Meal` | Alternatywa · edycja pojedynczej pozycji w `/admin/menu` |
| [PATCH](../../services/menu-service/src/menu/routes.ts#L209) `/admin/meals/availability` | ADMIN | Zmień dostępność wielu posiłków. | body `ids`, `isAvailable` | 200 `updated` | Brak UI masowej zmiany dostępności |
| [POST](../../services/menu-service/src/menu/routes.ts#L177) `/admin/meals/import/preview` | ADMIN | Sprawdź CSV bez zapisu. | body `csv` | 200 `total`, `valid`, `failed`, `items`, `errors` | UI `/admin/menu/import` |
| [POST](../../services/menu-service/src/menu/routes.ts#L191) `/admin/meals/import` | ADMIN | Importuj CSV z raportem częściowych wyników. | body `csv` | 200 `total`, `imported`, `failed`, `errors` | UI `/admin/menu/import` |

### Jadłospisy AI i benchmarki 20 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [POST](../../services/recommendations-service/src/app.ts#L196) `/meal-plans/generate` | JWT | Generuje dopuszczalny tydzień i zapisuje migawkę szkicu. Administrator może wskazać metodę. | body `weekStart`, `algorithm?` | 201 `MealPlan` | Częściowo · `/meal-plan` bez wyboru solvera |
| [GET](../../services/recommendations-service/src/app.ts#L225) `/meal-plans` | JWT | Zwraca stronicowany wykaz zapisanych planów własnego konta. | query `page?` · query `limit?` | 200 `items`, `total`, `page`, `limit` | Częściowo · szkice przy wyborze dania |
| [GET](../../services/recommendations-service/src/app.ts#L164) `/meal-plans/current` | JWT | Aktywny jadłospis na bieżący tydzień. | - | 200 `MealPlan` | Brak UI bieżącego planu i kasowania szkicu |
| [GET](../../services/recommendations-service/src/app.ts#L249) `/meal-plans/{id}` | JWT | Pobierz własny jadłospis. | - | 200 `MealPlan` | UI `/meal-plan` |
| [DELETE](../../services/recommendations-service/src/app.ts#L262) `/meal-plans/{id}` | JWT | Usuń własny szkic DRAFT. | - | 204 bez treści | Brak UI bieżącego planu i kasowania szkicu |
| [PATCH](../../services/recommendations-service/src/app.ts#L270) `/meal-plans/{id}/accept` | JWT | Potwierdza własny szkic po ponownej walidacji profilu, oferty, dostępności i ceny. | - | 200 `MealPlan` | UI `/meal-plan` |
| [POST](../../services/recommendations-service/src/app.ts#L285) `/meal-plans/{id}/reoptimize` | JWT | Przelicz szkic z blokadami. | body `expectedRevision`, `lockedItemIds`, `day?` | 200 `PlanEdit` | UI `/meal-plan` |
| [GET](../../services/recommendations-service/src/app.ts#L302) `/meal-plans/{id}/items/{itemId}/alternatives` | JWT | Alternatywy posiłku według dopasowania. | - | 200 lista | UI `/meal-plan` |
| [POST](../../services/recommendations-service/src/app.ts#L314) `/meal-plans/{id}/items/{itemId}/swap` | JWT | Sprawdza albo zapisuje podmianę pozycji. Zapis może wymagać odcisku podglądu. | body `expectedRevision`, `mealId`, `lockedItemIds?`, `preview?`, `expectedPreview?` | 200 `PlanEdit` | UI `/meal-plan` |
| [POST](../../services/recommendations-service/src/app.ts#L332) `/meal-plans/{id}/undo` | JWT | Cofnij ostatnią edycję szkicu. | body `expectedRevision` | 200 `PlanEdit` | UI `/meal-plan` |
| [GET](../../services/recommendations-service/src/app.ts#L353) `/meal-plans/{id}/explanation` | JWT | Zwraca deterministyczne metryki. Opcjonalna narracja wymaga odrębnego potwierdzenia przetwarzania. | query `narrative?` · query `externalProcessingAccepted?` | 200 `deterministic`, `narrative` | Częściowo · `/meal-plan` wyjaśnienie liczbowe |
| [GET](../../services/recommendations-service/src/ai/routes.ts#L77) `/ai/disclosure` | JWT | Informacja o zewnętrznym przetwarzaniu danych. | - | 200 `version`, `text` | UI czat |
| [POST](../../services/recommendations-service/src/ai/routes.ts#L80) `/ai/conversations` | JWT | Zakłada wątek z wersją informacji o Groq i opcjonalnym kontekstem własnego planu. | body `externalProcessingAccepted`, `mealPlanId?` | 201 `AiConversation` | UI czat |
| [GET](../../services/recommendations-service/src/ai/routes.ts#L107) `/ai/conversations` | JWT | Lista własnych rozmów. | - | 200 lista | UI czat |
| [GET](../../services/recommendations-service/src/ai/routes.ts#L125) `/ai/conversations/{id}` | JWT | Rozmowa i ostatnie wiadomości. | - | 200 `AiConversationDetail` | UI czat |
| [POST](../../services/recommendations-service/src/ai/routes.ts#L137) `/ai/conversations/{id}/messages` | JWT | Przyjmuje wiadomość, zapisuje odpowiedź i może zwrócić wynik jako SSE. | body `content` | 200 SSE lub 201 `AiMessage` | UI czat |
| [GET](../../services/recommendations-service/src/benchmark/routes.ts#L28) `/admin/benchmarks` | ADMIN | Lista zapisanych pomiarów optymalizacji. | query `scenarioId?` · query `algorithm?` · query `sessionId?` · query `page?` · query `limit?` | 200 lista + meta | UI `/admin/benchmarks` |
| [GET](../../services/recommendations-service/src/benchmark/routes.ts#L71) `/admin/benchmarks/summary` | ADMIN | Statystyki wybranej sesji. | query `scenarioId?` · query `algorithm?` · query `sessionId?` | 200 lista + meta | UI `/admin/benchmarks` |
| [POST](../../services/recommendations-service/src/benchmark/routes.ts#L114) `/admin/benchmarks/run` | ADMIN | Zleca demonstracyjny przebieg porównania w tle, odrębnie od oficjalnych danych badania. | body `scenarioId` | 202 `BenchmarkJob` | UI `/admin/benchmarks` |
| [GET](../../services/recommendations-service/src/benchmark/routes.ts#L124) `/admin/benchmarks/jobs/{id}` | ADMIN | Zwraca stan zadania w tle i wynik po zakończeniu. | - | 200 `BenchmarkJob` | UI `/admin/benchmarks` |

### Zamówienia rabaty i subskrypcje 17 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [GET](../../services/orders-service/src/app.ts#L212) `/orders` | JWT | Lista wyłącznie własnych zamówień. | query `page?` · query `limit?` · query `status?` | 200 lista + meta | UI `/orders` |
| [POST](../../services/orders-service/src/app.ts#L253) `/orders` | JWT | Waliduje zaakceptowany plan i adres, liczy cenę po stronie serwera oraz zapisuje migawkę z kluczem idempotencji. | header `Idempotency-Key` · body `mealPlanId`, `addressId?`, `discountCode?`, `expectedTotalPln?` | 200 `CreatedOrder` lub 201 `CreatedOrder` | UI `/checkout` |
| [GET](../../services/orders-service/src/app.ts#L229) `/orders/{id}` | Właściciel lub ADMIN | Snapshot zamówienia w podziale na dni. | - | 200 `OrderDetails` | UI `/orders/:id` |
| [GET](../../services/orders-service/src/app.ts#L276) `/orders/{id}/history` | Właściciel lub ADMIN | Historia i dozwolone zmiany statusu. | - | 200 lista + meta | UI `/orders/:id` |
| [GET](../../services/orders-service/src/app.ts#L372) `/admin/orders` | ADMIN | Lista zamówień dla administratora. | query `page?` · query `limit?` · query `status?` · query `userId?` · query `from?` · query `to?` | 200 lista + meta | UI `/admin/orders/status` |
| [GET](../../services/orders-service/src/app.ts#L389) `/admin/orders/stats` | ADMIN | Statystyki zamówień dla administratora. | query `status?` · query `userId?` · query `from?` · query `to?` | 200 lista + meta | UI `/admin/orders/status` |
| [PATCH](../../services/orders-service/src/app.ts#L430) `/admin/orders/{id}/status` | ADMIN | Zmień status operacyjny zamówienia. | body `status`, `expectedStatus`, `reason` | 200 `id`, `orderNumber`, `status`, `allowedNextStatuses` | UI `/admin/orders/status` |
| [POST](../../services/orders-service/src/app.ts#L237) `/orders/validate-discount` | JWT | Sprawdza kod i zwraca aktualną wycenę przed złożeniem zamówienia. | body `mealPlanId`, `code` | 200 `code`, `subtotalPln`, `discountPln`, `totalPln` | UI `/checkout` |
| [GET](../../services/orders-service/src/app.ts#L298) `/admin/orders/discounts` | ADMIN | Pobierz kody rabatowe i liczbę użyć. | query `page?` · query `limit?` | 200 lista + meta | Brak UI administracji rabatami |
| [POST](../../services/orders-service/src/app.ts#L317) `/admin/orders/discounts` | ADMIN | Dodaj kod rabatowy. | body `type`, `value`, `startsAt`, `expiresAt`, `maxUses`, `maxUsesPerUser`, `minimumOrderPln`, `enabled?`, `code` | 201 `DiscountCode` | Brak UI administracji rabatami |
| [GET](../../services/orders-service/src/app.ts#L332) `/admin/orders/discounts/{id}` | ADMIN | Pobierz kod i liczbę użyć. | - | 200 `DiscountCode` | Brak UI administracji rabatami |
| [PUT](../../services/orders-service/src/app.ts#L345) `/admin/orders/discounts/{id}` | ADMIN | Zmień zasady kodu rabatowego. | body `type`, `value`, `startsAt`, `expiresAt`, `maxUses`, `maxUsesPerUser`, `minimumOrderPln`, `enabled?` | 200 `DiscountCode` | Brak UI administracji rabatami |
| [DELETE](../../services/orders-service/src/app.ts#L359) `/admin/orders/discounts/{id}` | ADMIN | Wyłącza kod, zachowując historię użyć. | - | 204 bez treści | Brak UI administracji rabatami |
| [POST](../../services/orders-service/src/app.ts#L411) `/admin/orders/{id}/cancel` | ADMIN | Zleca procedurę anulowania wraz z weryfikacją stanu checkoutu i ewentualną kompensacją. | body `reason` | 200 `id`, `status`, `cancellationStatus` lub 202 `id`, `status`, `cancellationStatus` | Brak UI anulowania zamówienia |
| [POST](../../services/orders-service/src/app.ts#L195) `/subscriptions/{id}/pause` | CLIENT właściciel | Wstrzymuje przyszłe tygodniowe odnowienia. | - | 200 `Subscription` | Brak UI subskrypcji |
| [POST](../../services/orders-service/src/app.ts#L195) `/subscriptions/{id}/cancel` | CLIENT właściciel | Kończy subskrypcję. Dotychczasowe zamówienia pozostają w historii. | - | 200 `Subscription` | Brak UI subskrypcji |
| [GET](../../services/orders-service/src/app.ts#L178) `/subscriptions` | CLIENT właściciel | Lista własnych subskrypcji tygodniowych. | query `page?` · query `limit?` | 200 lista + meta | Brak UI subskrypcji |

### Płatności 5 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [GET](../../services/payments-service/src/app.ts#L225) `/payments` | JWT | Lista własnych płatności. | query `page?` · query `limit?` · query `status?` | 200 lista + meta | Brak UI listy płatności |
| [GET](../../services/payments-service/src/app.ts#L242) `/payments/{orderId}` | Właściciel | Zwraca stan płatności odpowiadający wskazanemu zamówieniu. | - | 200 `PaymentSummary` | UI `/orders/:id` i powrót z checkout |
| [POST](../../services/payments-service/src/app.ts#L281) `/payments/checkout` | JWT | Tworzy lub przywraca sesję płatności. Kontrolowany tryb testowy dopuszcza zgodę na odnowienia. | body `orderId`, `recurringConsent?` | 200 `CheckoutResult` lub 201 `CheckoutResult` | Częściowo · `/checkout` bez zgody na odnowienia |
| [POST](../../services/payments-service/src/app.ts#L108) `/payments/webhook` | Podpis Stripe | Weryfikuje podpis Stripe i przekazuje zdarzenie płatności do deduplikowanej obsługi. | header `Stripe-Signature` · body JSON | 200 `received` | Integracja Stripe |
| [POST](../../services/payments-service/src/app.ts#L252) `/admin/payments/{id}/refund` | ADMIN | Rejestruje pełny albo częściowy zwrot i ponawia operację w granicach idempotencji. | header `Idempotency-Key` · body `amountPln` albo `full: true` | 200, 201 lub 202 z danymi zwrotu | Brak UI zwrotów |

### Powiadomienia 5 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [GET](../../services/notifications-service/src/app.ts#L195) `/admin/notifications` | ADMIN | Lista metadanych powiadomień. | query `page?` · query `limit?` · query `status?` | 200 lista + meta | Brak UI administracji powiadomieniami |
| [POST](../../services/notifications-service/src/app.ts#L235) `/admin/notifications/{id}/retry` | ADMIN | Ponów dostarczenie wiadomości. | - | 202 `id`, `status` | Brak UI administracji powiadomieniami |
| [GET](../../services/notifications-service/src/app.ts#L155) `/users/me/notification-preferences` | JWT | Odczytaj własne preferencje powiadomień. | - | 200 `marketingUpdates`, `payment`, `delivery` | UI `/account` |
| [PATCH](../../services/notifications-service/src/app.ts#L165) `/users/me/notification-preferences` | JWT | Zmień zgodę na wiadomości o nowościach. | body `marketingUpdates` | 200 `marketingUpdates`, `payment`, `delivery` | UI `/account` |
| [POST](../../services/notifications-service/src/app.ts#L179) `/notifications/unsubscribe` | Token wypisania | Wyłącz wiadomości o nowościach jednorazowym tokenem. | body `token` | 200 `unsubscribed` | UI z linku marketingowego |

### Dostawy i trasy 15 operacji

| Metoda i ścieżka | Dostęp | Działanie | Wejście poza ścieżką | Sukces | Interfejs |
| --- | --- | --- | --- | --- | --- |
| [GET](../../services/delivery-service/src/app.ts#L70) `/delivery/preferences` | JWT | Własne preferencje godzin dostawy. | - | 200 `DeliveryWindow` | Brak UI preferencji godzin dostawy |
| [PATCH](../../services/delivery-service/src/app.ts#L82) `/delivery/preferences` | JWT | Zapisz preferencje godzin dostawy. | body `timeWindowFrom`, `timeWindowTo` | 200 `DeliveryWindow` | Brak UI preferencji godzin dostawy |
| [GET](../../services/delivery-service/src/routes-api.ts#L87) `/admin/deliveries` | ADMIN | Lista dostaw na wskazany dzień. | query `date` | 200 lista | UI `/admin/routes` |
| [POST](../../services/delivery-service/src/routes-api.ts#L101) `/admin/routes/generate` | ADMIN | Zaplanuj trasę kuriera. | body `date`, `courierId`, `algorithm?`, `departureTime?` | 201 `RouteView` | UI `/admin/routes` |
| [PUT](../../services/delivery-service/src/routes-api.ts#L143) `/admin/routes/couriers/{id}` | ADMIN | Zapisuje pojemność, obszar i godziny pracy aktywnego kuriera. | body `capacityBoxes`, `workFrom`, `workTo`, `area` | 200 `id`, `capacityBoxes`, `workFrom`, `workTo`, `area` | Brak UI ustawień i przydziału wielu kurierów |
| [POST](../../services/delivery-service/src/routes-api.ts#L157) `/admin/routes/allocate` | ADMIN | Przypisuje dostawy kilku kurierom i atomowo zapisuje ich trasy. | body `date`, `courierIds`, `algorithm?` | 201 lista | Brak UI ustawień i przydziału wielu kurierów |
| [GET](../../services/delivery-service/src/routes-api.ts#L189) `/admin/routes/compare` | ADMIN | Porównaj NN i NN+2-opt dla zweryfikowanych dostaw. | query `date` | 200 `RouteMap` | UI `/admin/routes` |
| [GET](../../services/delivery-service/src/routes-api.ts#L206) `/routes/today` | COURIER | Dzisiejsza własna trasa kuriera. | - | 200 `NullableRouteView` | UI `/courier/route` |
| [GET](../../services/delivery-service/src/routes-api.ts#L254) `/routes/{id}` | COURIER właściciel lub ADMIN | Szczegóły trasy i przystanków. | - | 200 `RouteView` | Alternatywa · kurier odczytuje dzisiejszą trasę |
| [GET](../../services/delivery-service/src/routes-api.ts#L239) `/routes/{id}/map` | COURIER właściciel lub ADMIN | Mapa zapisanej trasy kuriera. | - | 200 `RouteMap` | UI `/courier/route` mapa |
| [POST](../../services/delivery-service/src/routes-api.ts#L263) `/routes/{id}/start` | COURIER właściciel | Rozpocznij własną trasę. | - | 200 `RouteView` | UI `/courier/route` |
| [PATCH](../../services/delivery-service/src/routes-api.ts#L277) `/routes/{id}/stops/{stopId}/complete` | COURIER właściciel | Zapisuje wykonanie kolejnego dozwolonego przystanku i publikuje potwierdzenie. | - | 200 `RouteView` | UI `/courier/route` |
| [GET](../../services/delivery-service/src/tracking.ts#L27) `/deliveries` | JWT | Lista własnych dostaw z ETA. | query `orderId?` · query `page?` · query `limit?` | 200 lista + meta | UI `/deliveries` |
| [GET](../../services/delivery-service/src/tracking.ts#L52) `/deliveries/{id}` | JWT | Status i ETA własnej dostawy. | - | 200 `DeliveryTrackingItem` | Alternatywa · status i ETA w liście dostaw |
| [PATCH](../../services/delivery-service/src/tracking.ts#L67) `/deliveries/{id}/date` | JWT | Przenosi zaplanowany dzień po kontroli własności, terminu, dostępności dnia i przypisania kuriera. | body `date` | 200 `DeliveryTrackingItem` | UI `/deliveries` |

## 7 API wewnętrzne i techniczne

### Prywatny REST

Prywatne operacje korzystają z uwierzytelnienia serwisu. Ścieżek `/internal/*` nie wystawia publiczny gateway. Są dostępne na hoście procesu albo przez sieć serwisów, zależnie od środowiska. W tabeli żądania pokazano z pełnymi ścieżkami.

| Metoda i ścieżka | Serwis docelowy | Dane i zastosowanie |
| --- | --- | --- |
| `GET /internal/users/{id}/contact` | Users | Minimalny kontakt i stan aktywności. Używany przez powiadomienia i operacje sprawdzające rolę kuriera. |
| `GET /internal/users/{id}/nutrition-profile` | Users | Cele, ograniczenia, wersja profilu i identyfikatory ulubionych. Używany w generowaniu, walidacji i przygotowaniu okrojonego kontekstu AI. |
| `GET /internal/users/{id}/address` | Users | Domyślny adres lub własny adres wskazany przez `addressId`. Orders korzysta z niego przy tworzeniu migawki zamówienia. |
| `GET /internal/meals` | Menu | Posiłki, ceny, skład i wersja oferty. `available=true` ogranicza zestaw do aktywnych. |
| `GET /internal/meals/version` | Menu | Wersja katalogu do kontroli cache i aktualności planu. |
| `GET /internal/meal-plans/{id}` | Recommendations | Plan jako migawka wewnętrzna. Dane przeglądarki podlegają osobnym regułom publicznym. |
| `POST /internal/meal-plans/{id}/validate-order` | Recommendations | Sprawdza właściciela, stan, aktualne dane, dopuszczalność i powiązanie odnowienia. Orders pobiera aktualną ofertę. |
| `POST /internal/meal-plans/renewal` | Recommendations | Tworzy lub odtwarza plan odnowienia z identyfikatorem, tygodniem i limitem. Używany przez worker Orders. |
| `GET /internal/orders/{id}` | Orders | Migawka zamówienia z danymi potrzebnymi płatnościom, dostawom i powiadomieniom. |
| `GET /internal/subscriptions/{id}` | Orders | Właściciel, stan i terminy odnowienia. Notifications sprawdza, czy przypomnienie jest nadal aktualne. |
| `GET /internal/outbox/metrics` | Orders | Metryki zaległości i stanu outboxa Orders. |
| `GET /internal/payments/{orderId}` | Payments | Stan płatności dla zamówienia wraz z identyfikatorami i kwotą potrzebną do uzgodnienia zdarzenia. |
| `POST /internal/payments/{orderId}/renewal` | Payments | Przetwarza płatność odnowienia po sprawdzeniu zgody, limitu i zamówienia. |
| `POST /internal/payments/{orderId}/close-checkout` | Payments | Zamyka lub rozstrzyga aktualny stan checkoutu w procedurze anulowania. |
| `GET /internal/outbox/metrics` | Payments | Metryki zaległości i stanu outboxa Payments. |
| `GET /internal/notifications/preview/{template}` | Notifications | Kontrolowany podgląd szablonu wiadomości. |
| `POST /internal/notifications` | Notifications | Żądanie powiadomienia zgodnego z przyjętym typem i schematem danych. |
| `POST /internal/notifications/marketing` | Notifications | Zlecenie wiadomości marketingowej z weryfikacją aktualnej preferencji. |

[Users](../../services/users-service/src/nutrition/routes.ts) · [Menu](../../services/menu-service/src/menu/routes.ts) · [Recommendations](../../services/recommendations-service/src/app.ts) · [Orders](../../services/orders-service/src/app.ts) · [Payments](../../services/payments-service/src/app.ts) · [Notifications](../../services/notifications-service/src/app.ts)

### Obsługa środowiska i dokumentacja

| Metoda i ścieżka | Zakres | Działanie |
| --- | --- | --- |
| `GET /health` | Gateway | Zwraca listę stanów serwisów oraz `ok` lub `degraded` w ciele. Status HTTP samej agregacji pozostaje 200. |
| `GET /health` | Siedem serwisów domenowych | Kontrola żywotności procesu. |
| `GET /health/ready` | Siedem serwisów domenowych | Kontrola zależności właściwych dla serwisu, np. bazy i Redisa. Zwraca 503 przy braku gotowości. |
| `GET /docs` | Gateway i serwisy | Przekierowanie 308 do `/docs/`. |
| `GET /docs/` | Gateway i serwisy | Interfejs Swagger UI ze statycznymi zasobami i kontraktem odpowiedniego procesu. |
| `GET /docs/openapi.json` | Gateway i serwisy | Zbiorczy lub lokalny kontrakt HTTP, bez połączenia z danymi klienta. |
| `GET /metrics` | Gateway i serwisy z metrykami | Chroniona odpowiedź w formacie Prometheus. Metryki obejmują m.in. czas i liczbę żądań, zależnie od procesu także solver i outbox. |
| `POST /api/v1/payments/mock/complete/{sessionId}` | Payments, jawny tryb testowy | Symuluje wynik sesji do prób lokalnych. Nie jest częścią produkcyjnego kontraktu. |

[Dokumentacja HTTP](../api-documentation.md) · [Kod Swaggera](../../libs/common/src/api-docs.ts) · [Metryki](../../libs/common/src/metrics.ts) · [Zdrowie gatewaya](../../services/api-gateway/src/app.ts)

## 8 Audyt dostępności funkcji w interfejsie

Wykaz opisuje stan po E15. Postęp we wdrażaniu brakujących operacji jest w epikach [E16 - konto i dostawy](../../plan/epiki/epic-16-domkniecie-konta.md), [E17 - zamówienia i płatności](../../plan/epiki/epic-17-obsluga-zamowien-i-platnosci.md) i [E18 - panel operacyjny](../../plan/epiki/epic-18-panel-operacyjny.md).

Po ukończeniu E16–E18 wszystkie 26 operacji ujętych w tym wykazie ma ścieżkę w React. E16 objął 9 operacji konta, dostaw i jadłospisu. E17 dodał 11 operacji płatności, subskrypcji, zamówień i rabatów. E18 dodał 6 operacji administracyjnych dotyczących użytkowników, dostępności menu, powiadomień i tras. Dwa dodatkowe odczyty tylko dla administratora, `GET /admin/payments/orders/{orderId}` i `GET /admin/routes/couriers/{id}`, pozwalają wczytać odpowiednio saldo zwrotów i zapisany profil kuriera. Umieszczono je w aktualnym kontrakcie zawierającym 100 publicznych operacji. [OpenAPI](../openapi/openapi.json)

Inwentaryzacja tras korzysta z drzewa składni TypeScript po stronie serwera i z kontraktu OpenAPI. Klasyfikacja po stronie Reacta pochodzi z tras, adapterów HTTP, komponentów i parametrów rzeczywiście wysyłanych przez widoki. W grupie 98 operacji jest 59 używanych w całości z UI, pięć używanych częściowo, jedna używana pośrednio, sześć z pokryciem analogicznej funkcji inną ścieżką, 26 bez odpowiedniej akcji oraz jeden webhook integracyjny. Liczby dotyczą operacji HTTP, a jedna funkcja biznesowa może mieć kilka operacji. Wykaz nie stanowi testu E2E każdej z 98 operacji. [Router React](../../frontend/src/App.tsx) · [Adaptery przeglądarki](../../frontend/src/api/) · [Inwentaryzacja serwera](../../scripts/audit-access-routes.ts)

| Funkcja | Co kod wykonuje | Stan w React i konsekwencja |
| --- | --- | --- |
| Odzyskiwanie hasła | API inicjuje reset, tworzy token i przyjmuje nowe hasło. Notifications buduje link `/reset-password` z tokenem we fragmencie URL. | Brakuje formularza zgłoszenia w logowaniu oraz trasy z formularzem pod linkiem. W obecnym przebiegu użytkownik nie kończy resetu w aplikacji. [Logowanie](../../frontend/src/pages/LoginPage.tsx) · [Generowanie linku](../../services/notifications-service/src/event-jobs.ts) |
| Zmiana znanego hasła | Serwer potwierdza stare hasło, zapisuje nowe i zamyka sesje odświeżania. | Brakuje formularza w „Moim koncie”. [Konto](../../frontend/src/pages/AccountPage.tsx) · [Auth API](../../services/users-service/src/auth/routes.ts) |
| Edycja i usuwanie adresów | Users obsługuje dodanie, zmianę i usunięcie własnego adresu. | Checkout wyświetla listę i pozwala dodać adres. Nie udostępnia edycji ani usuwania zapisanego adresu. [Checkout](../../frontend/src/pages/CheckoutPage.tsx) |
| Okno godzinowe dostaw | Delivery zapisuje i odczytuje preferowane godziny. Projekcja wykorzystuje je przy tworzeniu dostaw. | „Moje dostawy” pokazują godziny i zmianę dnia. Brakuje ustawienia preferowanego okna. [Serwis](../../services/delivery-service/src/app.ts) · [Widok](../../frontend/src/pages/DeliveriesPage.tsx) |
| Niechciane składniki | Profil i solver znają ograniczenie `DISLIKED_INGREDIENT`. | Formularz zachowuje istniejące wpisy, lecz klient nie może ich dodać ani usunąć. [Adapter profilu](../../frontend/src/api/profile.ts) |
| Historia planów, aktywny tydzień i kasowanie szkicu | Recommendations listuje plany, wybiera aktywny tydzień i usuwa własne szkice. | Lista pokazuje szkice w ścieżce dodawania dania. Brakuje pełnego widoku historii, wejścia do aktywnego tygodnia z konta i usuwania szkicu. [Widok planu](../../frontend/src/pages/MealPlanPage.tsx) · [Odczyty planów](../../services/recommendations-service/src/app.ts) |
| Wybór solvera dla planu i narracja | Administrator może wskazać algorytm przy generowaniu. Wyjaśnienie rozróżnia metryki i opcjonalną narrację Groq. | Zwykły formularz wysyła datę, a widok korzysta z metryk liczbowych. Panel benchmarków jest osobnym wejściem. Czat może omawiać plan przez odrębny kontrakt. [Adapter planów](../../frontend/src/api/meal-plans.ts) |
| Ustawienia i przydział wielu kurierów | Delivery zapisuje zmianę, pojemność i obszar kuriera. Endpoint klastruje i przydziela dostawy kilku osobom w jednym kroku. | Administrator planuje jedną trasę i porównuje algorytmy. Brakuje formularza ustawień kuriera i przydzielania wielu tras. [Panel tras](../../frontend/src/pages/AdminRoutesPage.tsx) · [Przydział](../../services/delivery-service/src/routes-api.ts) |
| Anulowanie i zwroty | Orders koordynuje anulowanie z płatnościami, a Payments obsługuje zwroty pełne i częściowe. | Panel ma przejścia operacyjne statusu, lecz nie ma akcji anulowania ani zwrotu. Przeniesienie dnia zachowuje kupiony posiłek i cenę. [Panel zamówień](../../frontend/src/pages/AdminOrderStatusPage.tsx) · [Anulowanie](../payment-cancellation-protocol.md) |
| Subskrypcje | API może w teście zapisać zgodę na odnowienia. Istnieją lista, pauza, anulowanie oraz worker tygodniowy. | Checkout wysyła żądanie płatności jednorazowej. W koncie nie ma panelu subskrypcji. [Adapter kasy](../../frontend/src/api/checkout.ts) · [Subskrypcje](../orders-service.md#wstrzymanie-i-anulowanie-subskrypcji-tygodniowej) |
| Zarządzanie rabatami i płatnościami | Orders ma API cyklu życia kodów. Payments ma osobny wykaz płatności. | Klient sprawdza kod w kasie i widzi stan płatności dla zamówienia. Administrator nie ma edycji kodów, a klient nie ma osobnego wykazu płatności. [Panel administracji](../../frontend/src/components/AdminLayout.tsx) |
| Konta i powiadomienia administracyjne | Users ma listę kont oraz zmianę aktywności. Notifications udostępnia metadane i ponowienie wysyłki. | Lista Users jest używana jako źródło aktywnych kurierów. Brakuje widoków zarządzania kontami i powiadomieniami. Preferencje marketingowe klienta mają własny widok. [Adapter tras](../../frontend/src/api/routes.ts) · [Panel administracji](../../frontend/src/components/AdminLayout.tsx) |
| Zbiorcza dostępność w menu | Menu może zmienić stan wielu pozycji jedną operacją. | Formularz edytuje pojedynczą pozycję, ale brakuje zaznaczania wielu i wspólnej zmiany stanu. [Formularz](../../frontend/src/pages/AdminMealForm.tsx) · [Katalog](../../services/menu-service/src/menu/routes.ts) |

Publiczne wyszukiwanie w UI używa listy z `q`. Kurier pobiera dzisiejszą trasę, a klient widzi status i ETA na liście dostaw. API pozwala również odczytać trasę lub pojedynczą dostawę po ID. Menu korzysta z etykiet kategorii z kodu i pokazuje alergeny ze szczegółów dań. Formularz profilu używa wspólnego katalogu alergenów. Webhook, wewnętrzny REST i zadania okresowe mają odbiorcę poza przeglądarką. [Menu](../../frontend/src/api/meals.ts) · [Dostawy](../../frontend/src/api/routes.ts)

Pole `emailVerified` należy do modelu konta. Obecny kontrakt nie zawiera operacji potwierdzenia adresu e-mail, więc sam stan w danych nie tworzy kompletnego procesu. Gateway ma także wpis dopuszczający `/api/v1/users/health`, podczas gdy Users rejestruje techniczne `/health` i `/health/ready`. Publiczny monitor stanu stosu korzysta z `GET /health` na gatewayu. Te dwa przypadki są poza grupą 26 operacji biznesowych bez akcji w React. [Model konta](../../services/users-service/prisma/schema.prisma) · [Reguły gatewaya](../../services/api-gateway/src/app.ts)

Zbiorcze OpenAPI odpowiada wszystkim 98 operacjom w kodzie. Zapisany eksport Postmana ma 95 żądań i pomija dwa wywołania ulubionych oraz zmianę terminu dostawy. Eksport i kontrakt są odrębnymi artefaktami. [OpenAPI](../openapi/openapi.json) · [Zapisana kolekcja](../postman/nutriplan.postman_collection.json)

## 9 Bezpieczeństwo i niezawodność

Role określają dostęp do funkcji, a własność chroni konkretne plany, rozmowy, zamówienia i trasy. Access token jest krótkotrwały. Rotacja refresh tokena, rodziny sesji i kontrola CSRF odpowiadają za odświeżenie i wylogowanie. Walidacja jest także po stronie serwera, a logiczne identyfikatory z innej bazy są weryfikowane przez właściciela domeny. Kwotę płatności wylicza serwer i uzgadnia ją ze stanem operatora. Zmiany profilu i oferty powodują sprawdzanie wersji wejściowej podczas planowania i przed zamówieniem. [Sesje](../adr/ADR-006-refresh-cookie.md) · [Macierz dostępu](../../security/access-control-audit.md) · [Walidacja planu](../../services/recommendations-service/src/plans/lifecycle.ts)

Odtwarzanie zdarzeń przywraca projekcje za pomocą danych źródłowych i rejestrów przetworzenia. Mechanizmy ponowień i trwałych błędów współdziałają z potwierdzeniami Redis. Brak dostawcy AI może przerwać czat lub narrację, a generowanie korzysta odrębnie z profilu i oferty. ORS może zwrócić błąd lub rozwiązanie zastępcze zależnie od funkcji i konfiguracji. Polityka AI ogranicza temat, redaguje wybrane dane identyfikujące i nie udziela modelowi narzędzi do zmian. Redakcja jest środkiem ograniczania danych. Właściwości i ryzyko zewnętrznego modelu pozostają osobnym zagadnieniem. [Odporność](../resilience.md) · [Prywatność czatu](../ai-advisor.md) · [Backup](../production-backup.md)

## 10 Uruchomienie i weryfikacja

Wymagane są Linux lub WSL2, Node.js 24, npm, Make i Docker Compose. `npm ci` instaluje workspace’y, a lokalny `.env` korzysta z nazw ustawień z `.env.example`. `make up` uruchamia bazy, migracje i serwisy, `make seed` przygotowuje katalog i przykładowe konta, a `make frontend` uruchamia Vite. Podstawowe wejścia to 5173 dla Reacta i 8080 dla gatewaya, w tym `/health` i `/docs/`. Wariant standardowy wykorzystuje testowy Stripe, a wariant mock jest dostępny w środowisku lokalnym lub testowym. Groq i ORS wymagają własnej konfiguracji przy wywołaniu rzeczywistego dostawcy. Mailpit przechwytuje pocztę lokalną. SendGrid jest konfigurowalnym zewnętrznym transportem. [Uruchomienie](../../README.md#uruchomienie-deweloperskie-krok-po-kroku) · [Przykładowe nazwy konfiguracji](../../.env.example)

| Warstwa testu | Co weryfikuje | Główne polecenie |
| --- | --- | --- |
| Jednostkowa backendu | Evaluator, solvery, filtrację, reguły domenowe i kontrakty. | `npm run test:unit` |
| Frontend | Czynności klienta, formularze, walidację widoku, stany ładowania i błędy. | `npm run test:frontend` |
| Integracyjna | REST, realne PostgreSQL i Redis w izolacji, propagację zdarzeń, idempotencję i kontrolowane integracje. | `npm run test:integration` |
| E2E | Kluczowe przebiegi przeglądarkowe z odizolowanym stosem. | `npm run test:e2e -- --build` |
| Kontrakt API | Zgodność operacji kodu z OpenAPI i walidację przykładów. | `npm run openapi:validate` |
| TypeScript i build | Spójność typów oraz kompilację i produkcyjny build frontendu. | `npm run typecheck`, `npm run build:frontend` |
| Obciążenie | Profile k6, przepustowość, opóźnienia i błędy. | `make load` |
| Artefakty architektury | Zgodność katalogów, diagramów i wersji sprawdzonych źródeł. | `npm run diagrams:check` |

Workflow GitHub są wyłączone. Weryfikacja opiera się na poleceniach lokalnych i odtwarzalnych środowiskach testowych. Wariant lokalnego wydania produkcyjnego obejmuje nginx, TLS, prywatne serwisy i bazy, migracje oraz sprawdzane odtworzenie z kopii. Wyceny Railway, AWS i hosta lokalnego są scenariuszami. Publiczne uruchomienie i rzeczywiste koszty pozostają odrębnymi pytaniami. [Testy](../../testing/README.md) · [Lokalne wydanie produkcyjne](../production.md) · [Porównanie kosztów](chmura-vs-lokalnie.md)

## 11 Wyniki badań i ograniczenia

Badanie I-039 używało odrębnych danych tuning i evaluation. W wariancie 4 s porównanie dopuszczalności obejmuje 45 wykonalnych instancji, po 30 uruchomień danej metody na instancję. Oddzielny scenariusz S8 był konstrukcyjnie niewykonalny. Próbki z tej samej instancji nie są niezależnymi instancjami. Przy 4 s algorytm genetyczny dał 1350/1350 dopuszczalnych wyników, MILP 1199/1350, a Greedy 1320/1350. Przy 10 s GA i MILP uzyskały 1350/1350. MILP wykazał wyższą różnorodność w dostępnych parach. GA wybrano jako domyślny na podstawie przyjętego kryterium aplikacyjnego. Wyniki badania dotyczą pełnej puli i pojedynczych metod, zatem nie są pomiarem kaskady aktualnego HTTP. [Porównanie](badanie-porownawcze.md) · [Decyzja wdrożeniowa](../adr/ADR-008-default-optimizer.md) · [Protokół analizy](../../benchmarks/analysis-protocol.md)

Badanie tras porównało NN i NN+2-opt na 100 instancjach tej samej syntetycznej sieci kierunkowej. 2-opt skrócił dystans w 95/100 instancji, z medianą skrócenia 8,27%. Czas solvera nie obejmował zewnętrznej budowy macierzy. Krótszy dystans może oznaczać inny, czasem dłuższy czas przejazdu. Wynik dotyczy użytej sieci i konfiguracji algorytmu. [Raport tras](../../benchmarks/routing-report.md)

W historycznym pomiarze I-125 po pakiecie zmian p95 generowania z zimnym cache przy 1 VU spadł z 4271,11 ms do 186,29 ms. Zbiorczy p95 CRUD przy plateau 100 VU wzrósł z 401,52 ms do 491,14 ms. Profil przeciążenia po poprawkach wciąż przekraczał własne założenia. Próba generowania dotyczyła wcześniejszej ścieżki aplikacyjnej MILP. Obecna strategia GA, większa liczba profili i rzeczywisty ruch wymagają osobnej oceny. [Pomiary wydajności](wydajnosc.md) · [Dane I-125](data/i125/README.md)

Najważniejsze w demonstracji pracy są trzy osobne ścieżki. Klient generuje i zamawia sprawdzony tydzień. Administrator planuje dostawy i porównuje trasy. Rozdział badawczy zestawia metody rozwiązania tego samego problemu na zamrożonych danych. Pokrycie kontraktu, testy funkcjonalne i wyniki benchmarku są odrębnymi dowodami. Historyczne raporty bezpieczeństwa i wydajności zachowują swój pierwotny zakres. [Materiały źródłowe do pracy](README.md) · [Bezpieczeństwo](bezpieczenstwo.md) · [Scenariusz obrony](../defense/scenariusz.md) · [Bibliografia](bibliografia.md)

## 12 Przepływ zakupowy po E19

Strona startowa pokazuje dania i ceny z Menu, a nagłówek prowadzi do jadłospisu
i konta. Własny jadłospis zaczyna się od pustej rozpiski siedmiu dni.
Przeglądarka przechowuje robocze wybory w sesji. Recommendations zapisuje
dokładny zestaw zweryfikowany na podstawie aktualnego profilu, menu i C1–C9.
Metoda `MANUAL` rozróżnia ten przypadek od generowania przez algorytm.
Akceptacja, wycena i zamówienie korzystają ze wspólnego procesu.
Kasa umożliwia cotygodniowe odnowienie w konfiguracji testowej, po ustawieniu
limitu i wyrażeniu zgody. Powrót do Stripe odczytuje pierwotną zgodę.
Lokalny transport to Mailpit. Kod integracji SendGrid można włączyć przez
konfigurację i klucz dostawcy. [Zakres E19](../../plan/epiki/epic-19-przeplyw-zamawiania.md)

### Jak prześledzić drogę użytkownika na diagramach

| Scenariusz | Powiązanie widoku z architekturą |
|---|---|
| Gość wybiera kategorię, sprawdza cenę i alergeny | Wejście przez gateway obrazuje [C4 kontenerów](../diagrams/c4-containers.svg), a związki posiłku ze składnikami i alergenami opisuje [ERD menu](../diagrams/erd-menu.svg). |
| Klient wybiera kilka dań i uzupełnia tydzień | [Generowanie planu](../diagrams/plan-generation.svg) pokazuje walidację ręcznych wyborów i dobór pozostałych pozycji. Przy komplecie 35 dań aplikacja od razu sprawdza aktualność i ocenia plan przed zapisem. |
| Klient wraca po płatności, aby sprawdzić dostawy | [Saga zamówienia](../diagrams/order-saga.svg) wiąże potwierdzenie płatności z dostawami. [Przepływ zdarzeń](../diagrams/event-flow.svg) wskazuje usługi reagujące na zmianę statusu. |
