# I-115 — izolowane środowisko aplikacji

`createSecurityFixture()` uruchamia rzeczywiste fabryki siedmiu usług i gateway,
na losowych portach 127.0.0.1. Korzysta z oddzielnego schematu PostgreSQL dla
każdej usługi i własnego prefiksu Redis. Nie czyta DATABASE_URL ani kluczy
produkcyjnych. TEST_DATABASE_URL musi wskazywać lokalną bazę z końcówką `_test`,
bez parametrów zmieniających konfigurację połączenia.

## Uruchomienie i sprawdzenie

```bash
docker compose -f docker-compose.test.yml up -d --wait
npm run security:fixture:smoke
npm run security:fixture:smoke -- --zap
docker compose -f docker-compose.test.yml down
```

Zależności Node i wygenerowane klienty Prisma muszą być gotowe (`make test`
przygotowuje je automatycznie). Wariant `--zap` wymaga obrazu przypiętego w
[zap-baseline.ts](../../scripts/zap-baseline.ts); polecenie pull jest w README.
Każde uruchomienie tworzy świeży zestaw danych i samodzielnie zamyka serwery,
połączenia, usuwa własne schematy i klucze Redis. Test integracyjny sprawdza,
że schematy nie istnieją po zakończeniu. Ostatnie polecenie Compose zatrzymuje
wyłącznie zależności testowe; nie uruchamiaj równolegle innego make test.

Przygotowanie danych obejmuje:

- Aktywne konta CLIENT, ADMIN i COURIER z losowymi danymi logowania i JWT.
- Profil żywieniowy klienta i zweryfikowany własny adres.
- Katalog posiłków dla pięciu kategorii, z liczbą wariantów uwzględniającą
  rzeczywisty limit powtórzeń DEFAULT_OPTIMIZER_RULES.
- Jadłospis na przyszły tydzień zapisany przez saveGeneratedPlan i jego niezależny
  evaluatePlan; następnie stan ACCEPTED jako warunek wejściowy scenariusza.
- Zamówienie złożone przez HTTP gateway → orders → recommendations/users/menu,
  na podstawie bieżących cen i adresu, z nagłówkiem idempotencji. Siedem dni
  po pięć posiłków daje snapshot o wartości 35000 groszy.
- Rekord płatności CREATED dla tego przyszłego zamówienia.
- Oddzielne historyczne zamówienie OUT_FOR_DELIVERY i dzisiejszy przystanek,
  z którego właściwy planner Nearest Neighbor buduje trasę kuriera.
- Własną rozmowę i metadane nieudanego powiadomienia do odczytu przez ADMIN.

Stan zaakceptowania planu, płatności i historycznej dostawy jest przygotowany
bezpośrednio jako fixture. Nie wykonuje się pełnego przepływu płatności/Sagi;
workery zdarzeń nie są uruchamiane. Testy Sagi pozostają w zestawach usług.

## Integracje i kontrola dostępu

Groq zastępuje kontrolowana odpowiedź z modelem `security-fixture`. Stripe ma
kontrolowaną niedostępność 503, ORS działa w trybie MOCK, poczta używa NoopTransport.
Wewnętrzny fetch pozwala wyłącznie na originy usług tej instancji i odrzuca
przekierowania; nie są wykonywane płatne wywołania dostawców.

33 sprawdzenia HTTP potwierdzają odczyty trzech ról i poprawność kluczowych
snapshotów: 29 odpowiedzi 200, brak bieżącego planu (404, plan jest przyszły),
401 bez JWT i dwa testy 403 (CLIENT na administracji oraz ADMIN na cudzym planie).
Trasa kuriera ma właściwego właściciela i jeden przystanek. Limity żądań pozostają
włączone; ten etap ich nie obchodzi.

## Skan pasywny trzech ról

Wariant `--zap` wykonuje osobny baseline dla każdej roli. ZAP odczytuje wyłącznie
jawne ścieżki GET ze sprawdzeń zakończonych 200, bez query; zawsze potwierdza
chronione users/me. JWT pozostają w pamięci procesu i nie trafiają do zapisanych
raportów. Lista rzeczywiście odczytanych ścieżek jest w discovery.json każdego
raportu; probes.json opisuje szerszy test HTTP, także odmowy.

To jest skan pasywny działającej aplikacji z kontrolowanymi integracjami.
Nie oznacza pokrycia wszystkich 64 operacji, aktywnego fuzzingu, oceny modelu AI,
operatora Stripe, map ORS ani transportu produkcyjnej poczty. Następny etap
I-115 to import/atak aktywny z odpowiednimi danymi i odtwarzaniem stanu fixture.
