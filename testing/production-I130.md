# I-130 - produkcyjny Docker i odtworzenie danych

Stan: **ukończone w zakresie lokalnym, 2026-11-23**. Budowanie i start sprawdzono
na świeżym systemie plików Linux i osobnym, początkowo pustym silniku Docker,
z wyeksportowaną czystą kopią źródeł oraz nowo instalowanymi zależnościami.
Środowisko współdzieliło jądro hosta; nie była to osobna VM ani fizyczny komputer.
Publiczna domena i certyfikat pozostają opcjonalnym I-131.

## Zmiany

- Wieloetapowe obrazy wszystkich ośmiu aplikacji: instalacja tylko zależności
  wybranego workspace, bez dev i opcjonalnych peer tools. Oddzielne generowanie
  Prisma, runtime ze sprawdzonym kompilatorem PostgreSQL i usuniętymi mapami/typami.
- Przypięty Node 24.22.3 po usunięciu symboli ELF w przypiętym Alpine 3.24.4.
  Test runtime porównuje hash Node i warstwy Alpine z etapem budowania.
- Produkcyjny nginx serwuje zbudowany frontend React i przekazuje API do gatewaya.
  Obsługuje trasy SPA, MIME JS/CSS, cache plików z hashem i osobne 404 dla assets/API.
- Inicjalizacja siedmiu baz w obrazie PostgreSQL zamiast skryptu montowanego z hosta.
- Backup zatrzymuje działające aplikacje, kopiuje siedem baz i Redis, następnie
  wznawia wcześniejszy zestaw kontenerów. Restore wymaga nowego projektu,
  sprawdza własność zasobów i sumy archiwów. Chroni Streams, grupy i PEL.
- Przygotowany i zweryfikowany harmonogram systemd; nie instalowano go na hoście.

Istniejące limity CPU/RAM, readonly, brak portów baz i restart `unless-stopped`
zostały zachowane i sprawdzone na działających aplikacjach. SendGrid pozostaje
wyłączony; obsługa zdarzeń i wiadomości `SKIPPED` działa przez transport noop.

## Rozmiary obrazów

Jednostka MB oznacza 1 000 000 bajtów. Kryterium mierzy sumę rozpakowanych warstw,
odczytaną z Docker Engine history API. Raport zapisuje także surowe `inspect .Size`
i lokalne zużycie magazynu, a dla containerd również rozmiar skompresowany.
W używanym Dockerze 29 z containerd
`image inspect .Size` pokazuje rozmiar skompresowany, a `image ls` uwzględnia także
lokalną rozpakowaną zawartość; wartości te nie są zamienne.

| Serwis | Host/containerd, 2026-11-18 [MB] | Pusty Engine/overlay2, 2026-11-23 [MB] |
|---|---:|---:|
| api-gateway | 160,11 | 151,66 |
| users-service | 175,29 | 161,73 |
| menu-service | 168,05 | 159,20 |
| recommendations-service | 173,44 | 164,13 |
| orders-service | 166,46 | 157,72 |
| payments-service | 171,07 | 160,40 |
| notifications-service | 167,68 | 157,94 |
| delivery-service | 159,66 | 151,33 |

Oba pomiary pochodzą z API historii warstw. Rozliczanie rozmiaru warstw i metadanych
różni się między magazynami; nie interpretujemy różnicy jako kolejnej optymalizacji.

Limit dotyczy ośmiu stale działających aplikacji. Jednorazowy migrator zawiera
Prisma CLI, a PostgreSQL i Redis mają własne obrazy infrastrukturalne.
Kopie i obrazy nadal zużywają miejsce na dysku; suma lokalnego magazynu może być
większa od rozmiaru samych rozpakowanych warstw.

## Weryfikacja

[Pierwszy pełny scenariusz](reports/i130-system-256073dc.json) przeszedł start
ośmiu aplikacji, migracje z powtórzeniem, HTTPS, frontend, RBAC, generowanie planu,
zamówienie, rzeczywisty SDK Stripe z lokalnym dostawcą HTTPS, sagę płatności,
dostawy i powiadomienia noop. Następnie wykonano backup, odtworzono siedem baz
w kolejnym pustym projekcie i porównano liczności oraz skróty 19 tabel biznesowych.
Wszystkie osiem aplikacji źródłowych wróciło do stanu healthy.
Porównanie skrótów pomija `updatedAt`, `passwordHash` oraz współrzędne i status
geokodowania tabeli Delivery; pełny zrzut SQL obejmuje również te kolumny.

[Samodzielny test kopii](reports/i130-backup.json) potwierdza dodatkowo payload
Streams, grupę i PEL, TTL w Redis DB 2, trwałość XACK po restarcie AOF, uprawnienia
archiwów, odrzucenie zmienionych sum i istniejącego celu. Wymuszony błąd pg_dump
nie pozostawia niepełnej kopii i wznawia aplikacje. Zastępcze kontenery w tym
teście służą tylko sprawdzeniu stop/start; rzeczywiste aplikacje sprawdza pełny test.

[Powtórzony pełny test](reports/i130-system-7a188342.json) przeszedł również ze
świeżo zbudowanym migratorem: 19 tabel biznesowych z siedmiu baz odtworzono bez
różnic, a osiem aplikacji wznowiło pracę. Czas tego przebiegu wyniósł około 220 s.
Zachowano też [nieudaną próbę](reports/i130-system-0f4e0239.json): pierwsza
rejestracja zwróciła 503. Jej przyczyny nie udało się ustalić; raport nie zawierał
jeszcze logów ani identyfikatora korelacji. Późniejszy sukces nie dowodzi usunięcia
przyczyny. Orkiestrator zapisuje teraz logi przed sprzątaniem, a dla kolejnych
błędów także bezpieczną kategorię odpowiedzi i identyfikator korelacji.

[Kontrola źródeł](reports/i130-source-check.json) porównuje zawartość plików
runtime ośmiu obrazów z checkoutem. Test walidatora produkcyjnego: 17/17.
TypeScript i lint sprawdzono dla zmian w narzędziach. Budowanie frontendu obejmuje
również jego typecheck. Po korekcie wspólnego `.dockerignore` wykonano pełny
zestaw: [870 testów, 89 zestawów, seed 13023](reports/nutriplan-tests-6d2881c6.json).
Weryfikacja API potwierdziła świadków odpowiedzi pozytywnych i negatywnych
dla wszystkich 64 endpointów. Środowisko testowe posprzątano.

Instrukcja odtworzenia testów i startu: [docs/production.md](../docs/production.md),
[backup i harmonogram](../docs/production-backup.md).

## Budowanie od zera i pełne odtworzenie

[Raport końcowy](reports/i130-cold-9d1b3274-9c83-4e22-93d5-b8a744ad27a9.json)
zawiera pełny wynik wewnętrznego orkiestratora oraz stan początkowy osobnego
demona: zero obrazów, kontenerów i wolumenów. Nie montowano socketu hosta,
prywatnych envów, jego node_modules, wygenerowanych klientów ani cache.
Zainstalowano Node 24.22.3 i npm, wykonano npm ci i zbudowano obrazy z lockfile.
Sprawdzono migracje i ich powtórzenie, HTTPS, frontend, pełną ścieżkę biznesową
oraz backup/restore. Wszystkie kolumny 54 publicznych tabel z siedmiu baz miały
zgodne liczności i skróty. Wzorzec pobrano po zatrzymaniu wszystkich aplikacji,
przed pg_dump. Osiem aplikacji źródłowych wróciło do stanu healthy.

Próba trwała 366,6 s. Maksymalne zaobserwowane użycie prywatnego magazynu
w tmpfs wyniosło około 3829 MiB, a workspace 702 MiB. Wewnętrzne kontenery
i wolumeny oraz zewnętrzny kontener i sieć zostały usunięte. Cache tego demona
nie pozostał na dysku hosta. [Ponowna próba backupu](reports/i130-backup-20261123.json)
sprawdziła też wykonanie punktu pomiarowego przy zatrzymanych aplikacjach i ich
wznowienie po celowo nieudanym pg_dump.

Zachowano nieudane próby przygotowania środowiska: konfigurację cgroups
([raport](reports/i130-cold-35026e8d-8f33-4a73-a57b-6c0306f1b5a8.json)),
brak uprawnienia exec na workspace
([raport](reports/i130-cold-9e156916-f430-473a-8580-035d516b0cce.json)) oraz odczyt
raportu przez docker cp z prywatnego tmpfs
([raport](reports/i130-cold-bdee41ac-ff2f-419e-800d-f6d9f3d4fda3.json)).
W pierwszym z nich stare pole cleanupComplete oznaczało łączny sukces próby;
nie rozdzielało jeszcze błędu testu od sprzątania.

[Próba z wcześniejszym porównaniem danych](reports/i130-cold-1fabf20e-4730-4587-8146-934a5f582a78.json)
wykazała rozbieżność, lecz wzorzec pobierano wtedy przy działających workerach.
Taki wzorzec dopuszczał wyścig. Nie dowodzi to utraty danych ani nie wskazuje
konkretnej zmienionej tabeli. Pomiar przeniesiono na moment po zatrzymaniu aplikacji,
a porównanie rozszerzono z 19 tabel i wybranych kolumn do wszystkich kolumn
54 tabel źródłowych. Nowy przebieg przeszedł bez różnic.

Porównanie wierszy nie jest osobnym audytem DDL, wartości sekwencji ani dodatkowych
tabel celu. Restore wymaga pustych baz, pg_restore kończy się bez błędu,
a Redis Streams/PEL sprawdza osobna próba. Nie badano tutaj żywych dostawców
Stripe/Groq/ORS, publicznego certyfikatu ani wdrożenia chmurowego. Weryfikacja
README przez osobę trzecią na osobnej maszynie pozostaje kryterium I-135.
