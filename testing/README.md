# I-120 — infrastruktura testów

## Uruchomienie

Wymagane: Node 24, `npm ci` oraz Docker z Compose obsługującym `!reset`.
Nie potrzebujesz `.env`, kluczy API ani SendGrid.

```sh
npm test -- --seed=1201
npm run test:integration -- --seed=1202
npm run test:unit -- --randomize --seed=1201
npm run test:unit -- --selectProjects users-service common
npm run test:coverage -- --seed=1211
make test
```

`npm test` wykonuje wszystkie backendowe testy jednostkowe i integracyjne.
`test:integration` używa tego samego izolowanego środowiska, wybierając wyłącznie
pliki integracyjne. `test:unit` działa na hoście i nie uruchamia baz; wymaga
wygenerowanych klientów Prisma, jak dotychczas. Projekty Jest mają nazwy usług,
`common`, `contracts`, `testing` i `service-template`. Starsze selektory
`--selectProjects unit/integration` zastępują powyższe skrypty.

`make test` dodatkowo uruchamia testy frontendu i jego produkcyjny build.
Vitest używa maksymalnie dwóch workerów jsdom, żeby równoległe kontrole na tym
samym komputerze nie powodowały losowych timeoutów oczekiwania na interfejs.
Workflow GitHub pozostają wyłączone.

## Izolacja i powtarzalność

Orkiestrator `scripts/test.ts` tworzy nowy projekt `nutriplan-tests-<uuid>` dla
każdego przebiegu. Obraz testowy instaluje zależności oraz generuje pięć klientów
Prisma podczas budowania. Pierwsze pobranie zależności i obrazów wymaga Internetu;
wykonywanie testów odbywa się już bez dostępu do niego.

Nakładka `docker-compose.test.offline.yml` dodaje sieć `internal: true` i wspólną
prywatną przestrzeń sieciową kontenerów. Postgres, Redis, Mailpit i runner widzą
się przez loopback. Żaden z nich nie publikuje portów hosta. Orkiestrator sprawdza
ustawienie sieci i odrzucenie wychodzącego połączenia TCP przed startem Jest.
Pozwala to zachować istniejące testy lokalnych serwerów HTTP i restrykcyjne
zabezpieczenia fixture bezpieczeństwa.

Postgres i Redis mają dane w tmpfs. Dla konta/profilu i katalogu uruchamiane są
rzeczywiste migracje SQL; pozostałe zestawy tworzą własne schematy i migracje.
Kod runnera jest tylko do odczytu. SWC otrzymuje osobny cache w pamięci z prawami
użytkownika `node`; jego addon i pomocnicze skrypty testowe wymagają wykonywalnych
mountów tmpfs w runnerze. Wynik Jest trafia do osobnego katalogu tymczasowego,
żeby zachował się również po zakończeniu kontenera.

Wspólny `setupFiles` ustawia `NODE_ENV=test`, omija deweloperski `.env` i usuwa
klucze dostawców z procesu. Orkiestrator przekazuje Dockerowi wyłącznie zmienne
potrzebne do jego obsługi i syntetyczną konfigurację testu. `.dockerignore`
wyklucza prywatne envy i certyfikaty; dopuszcza dwa publiczne szablony env,
ponieważ test zgodności ustawień optymalizatora odczytuje `.env.example`.

`setupFilesAfterEnv` blokuje zewnętrzne sockety. Mocki HTTP aktywują Nock z
`disableNetConnect()` i wyjątkiem dla loopback. Po każdym teście wymagane mocki
muszą być wykorzystane, a interceptory są usuwane. Testy celowo uszkodzonych
żądań trafiają bezpośrednio do rzeczywistego parsera HTTP.

Każdy przebieg losuje kolejność przypadków, zapisując seed; podanie `--seed`
pozwala odtworzyć kolejność. Zestawy działają kolejno (`runInBand`), co zapobiega
ściganiu się testów, które sprawdzają rzeczywisty Redis i jego grupy konsumentów.
Testy auth, profilu, SMTP, audytu haseł i płatności mają niezależne dane dla
każdego przypadku. W płatnościach resetowane są także strumienie i stan dostawcy.

Po sukcesie lub błędzie orkiestrator usuwa wyłącznie swój projekt, dane i pliki
robocze. Bufor budowania Docker pozostaje do ponownego użycia. Nie uruchamia ani
nie zatrzymuje stosu deweloperskiego użytkownika.

## Wspólne narzędzia

`libs/testing` jest prywatnym workspace używanym podczas testów:

- `userFactory`, `profileFactory`, `mealFactory`, `planFactory`, `orderFactory`:
  niezależne obiekty z unikalnymi identyfikatorami i nadpisywanymi polami.
  Fabryki tworzą dane domenowe, nie gotowe body każdego endpointu. Nie zapisują
  ich automatycznie w bazie ani nie generują haseł.
- Domyślny plan ma 7 dni × 5 posiłków, cztery warianty na kategorię i spełnia
  ograniczenia dla domyślnego profilu. Powtarzane posiłki są głęboko kopiowane,
  więc mutacja jednego dnia nie modyfikuje pozostałych.
- `authToken(role, userId, secret)` używa rzeczywistego wystawcy JWT aplikacji;
  domyślny sekret jest wyłącznie syntetycznym materiałem testowym.
- `testDatabase()` i `resetDatabase(pool, schema)` odrzucają cele poza lokalną
  bazą `*_test` i trybem testowym. Reset wykonuje
  `TRUNCATE ... RESTART IDENTITY CASCADE`, zachowując tabele historii migracji.
  Odrzuca niepoprawne identyfikatory oraz klucze obce wymagające kaskady poza
  wskazanym schematem. Nie używaj tego helpera dla danych deweloperskich.
- `mockStripeSession`, `mockGroqReply`, `mockOrsMatrix` z eksportu
  `@nutriplan/testing/providers` przechwytują HTTP rzeczywistych klientów.
  SendGrid jest w aplikacji transportem SMTP: `smtpAcknowledgement()` zastępuje
  klienta Nodemailer, z testem konfiguracji TLS i potwierdzenia wysyłki.
  Osobne integracje wysyłają prawdziwe lokalne SMTP do Mailpit.

```ts
import { planFactory, profileFactory, authToken } from '@nutriplan/testing';

const profile = profileFactory({ weeklyBudgetPln: 50000 });
const plan = planFactory();
const token = authToken('CLIENT', profile.userId);
```

Tradycyjny `docker-compose.test.yml` nadal pozwala uruchomić same zależności na
portach loopback 5433/6380/1026/8026. Jest oddzielony od automatycznych projektów;
`npm test` nie wykorzystuje tych portów ani istniejących danych.

## Raporty

Nowy raport JSON powstaje w `testing/reports/nutriplan-tests-<uuid>.json`.
`NUTRIPLAN_TEST_OUTPUT` ustawia inną nową ścieżkę; istniejący raport nie jest
nadpisywany. Raport zawiera seed, czas przygotowania, czas testów, liczbę zestawów
oraz przypadków, weryfikację izolacji i wynik sprzątania. Surowy wynik Jest
pozostaje jedynie w usuwanym katalogu tymczasowym.

Ukończenie I-120 dotyczy infrastruktury. Pokrycie domeny, kompletność endpointów,
Playwright i obciążenie pozostają osobnymi zadaniami I-121…I-125.

Pomiar globalny i progi jakości: [I-121 — pokrycie domeny](coverage-I121.md).

Pełne polecenia testowe sprawdzają też świadków każdego publicznego endpointu:
[I-122 — integracje i bramka API](api-I122.md). Aby uruchomić wybrany serwis
bez oceny całego API: `node --import tsx scripts/test.ts --integration --selectProjects users-service`.

Testy przeglądarkowe uruchamiane osobno: [I-123 — Playwright](e2e-I123.md).

Obciążenie API: [I-124 — profile k6 i izolowane środowisko](../load-tests/README.md).

Pomiar przed/po: [I-125 — protokół](performance-I125-protocol.md),
[wyniki i ograniczenia](performance-I125.md),
[tabele endpointów i jakości planów](reports/i125/measurements.md).

Monitoring: [I-126 — metryki, Prometheus i Grafana](observability-I126.md).

Odporność: [I-127 — kontrolowane awarie i odzyskiwanie](../docs/resilience.md).

Wdrożenie i kopie: [I-130 — obrazy, HTTPS, start od zera i odtworzenie danych](production-I130.md).
