# I-122 — wykonane testy integracyjne API

Ukończono 2026-11-17. [Pomiar przed uzupełnieniami](reports/i122-api-baseline.json)
wykazał 53/64 operacje z oboma rodzajami scenariuszy, mimo 227 poprawnych testów
integracyjnych. Samo istnienie testów i dokumentacji nie wystarczało do zamknięcia.

[Końcowy przebieg](reports/i122-api-final.json) potwierdza **64/64 operacje**,
803/803 testy w 81 zestawach oraz zero błędnych formatów odpowiedzi 4xx.
Jest wykonał całość w około 121 s. Przeszły też progi pokrycia I-121:
90,03% linii globalnie; pomiar kodu aplikacji nie obejmuje pomocniczego obserwatora.
Oba środowiska posprzątano po przebiegach.

## Zakres i sposób sprawdzania

Zakres to wszystkie aktualnie zadeklarowane biznesowe operacje GET/POST/PUT/
PATCH/DELETE pod `/api/v1`, zgodne z inwentarzem AST używanym już przez audyt
OpenAPI. Health/readiness i prywatne `/internal` nie należą do tych 64 operacji;
mają osobne testy.

| Usługa               | Operacje z pozytywnym i negatywnym scenariuszem |
| -------------------- | ----------------------------------------------- |
| users                | 19/19                                           |
| menu                 | 14/14                                           |
| recommendations / AI | 12/12                                           |
| delivery             | 8/8                                             |
| orders               | 5/5                                             |
| payments             | 4/4                                             |
| notifications        | 2/2                                             |

Obserwator w `libs/testing/src/http-coverage.ts` rejestruje rzeczywiste odpowiedzi
Supertest wyłącznie z plików integracyjnych. Sprawdza, czy konkretny Express
zarejestrował dany zasób/metodę, także w zagnieżdżonym routerze. Samo middleware
proxy gatewaya ani odpowiedź atrapionego upstreamu nie zaliczają zasobu.
Ścieżki statyczne (np. `categories`) mają pierwszeństwo przed `/{id}`.

Sukces oznacza 2xx, negatywny scenariusz oznacza 4xx. Odpowiedź awarii 5xx nie
zastępuje negatywnego testu klienta. Bramka wymaga też zaobserwowania kodów
400/401/403/404/409/422/429 w całym zestawie i pól błędu: tekstowe `code`,
`message` oraz `correlationId` jako tekst albo null. Każda niepoprawna 4xx blokuje
wynik, nawet jeśli inna odpowiedź tej samej operacji miała poprawny format.

Raport zawiera metodę, szablon ścieżki, status i świadków: plik oraz nazwę testu.
Nie zapisuje body, cookies, tokenów, nagłówków ani konkretnych identyfikatorów
z URL. Test obserwatora potwierdza pominięcie proxy oraz prywatność raportu.

## Uzupełnione scenariusze

- Publiczne kategorie/alergeny i odrzucenie obcego originu. To odczyty bez
  parametrów biznesowych; negatywny przypadek sprawdza ich granicę CORS.
- Zbiorcza zmiana dostępności posiłków, zapis w bazie i usunięcie pozycji
  z publicznej oferty; wyszukiwanie odrzucające zbyt krótki tekst.
- Lista adresów właściciela, brak cudzych adresów i odmowa anonimowego odczytu.
- Odmowa anonimowej zmiany hasła z potwierdzeniem niezmienności hasha.
- Odczyt własnej rozmowy AI z zapisanymi wiadomościami, disclosure i odmowy
  anonimowego dostępu do disclosure/listy, bez wywołania dostawcy AI.
- Odmowa anonimowego listowania planów i filtrowana datą lista dostaw administratora.

## Zdarzenia, saga i odporność

W końcowym przebiegu wykonano istniejące integracje prawdziwego PostgreSQL/Redis:

- `payments-service/__tests__/checkout.integration.test.ts`: utworzenie
  zamówienia przez rzeczywiste HTTP usług, podpisane webhooki próby/sukcesu,
  outbox, Redis Streams i rzeczywisty konsument sagi przechodzący do CONFIRMED;
  również rekoncyliacja po zgubionym webhooku i duplikaty.
- `orders-service/__tests__/outbox.integration.test.ts`: awaria Redis nie usuwa
  zdarzenia w PostgreSQL, ponowienie zachowuje eventId i kolejność agregatu.
- `libs/common/__tests__/stream-consumer.integration.test.ts`: publikacja przed
  uruchomieniem odbiorcy, idempotencja, retry/DLQ, replay po utracie Redis i
  brak podwójnego maila/efektu.

Rozszerzony przypadek crash-before-XACK zatwierdza efekt i ProcessedEvent,
a następnie celowo odrzuca ACK. Redis zachowuje wpis w PEL. Test ustawia jego
idle na 61 s przez XCLAIM, wykonuje rzeczywiste XAUTOCLAIM z limitem 60 s,
sprawdza nowego właściciela i przetwarza odzyskany wpis. Handler nie jest
wywołany ponownie, efekt ma licznik 1, a PEL jest pusty. Nie trzeba czekać minuty
w czasie rzeczywistym. Bazy i strumienie są osobne dla testu.

Stripe używa rzeczywistego SDK z lokalnym dostawcą testowym; pozostałe API
zewnętrzne są zastąpione lokalnymi transportami. To backendowe E2E sagi,
nie przeglądarkowy Playwright ani transakcja u rzeczywistego dostawcy płatności.

## Polecenia i bramki

```sh
npm test
npm run test:integration
npm run test:coverage -- --seed=1223
```

Wszystkie trzy polecenia domyślnie włączają teraz bramkę API. Brak świadków albo
błędny format 4xx oznacza niezerowy kod, również gdy sam Jest zgłasza sukces.
Pomiar przed uzupełnieniami zakończył się takim oczekiwanym odrzuceniem.
Do lokalnego debugowania wybranego fragmentu bez certyfikacji całego API:

```sh
node --import tsx scripts/test.ts --integration --selectProjects users-service
```

Workflow GitHub pozostają wyłączone zgodnie z poleceniem użytkownika. Wymaganie
CI na każdym PR zastąpiono lokalną bramką; nie zmieniono statusów I-123 i następnych
zadań ani nie odhaczono samego audytu jako ich realizacji.
