# Publikacja zdarzeń — I-057

Users, menu, recommendations, orders i payments korzystają z `publishOutbox` w libs/common.
Każdy nadal zapisuje zdarzenia w swojej lokalnej bazie PostgreSQL razem z efektem
domenowym. Nie ma transakcji obejmującej PostgreSQL i Redis.

Co 2 s worker wybiera gotowe PENDING, po jednym najwcześniejszym zdarzeniu
agregatu, i publikuje zachowaną kopertę przez `EventBus.publishStored` → XADD.
Po postępie pobiera następne zdarzenia, do 50 na przebieg. Nie przechodzi ponad
wcześniejszym PENDING/DEAD. Zablokowany agregat nie zatrzymuje innych agregatów.
PUBLISHED jest zapisywane po potwierdzeniu Streams; nie oznacza obsługi odbiorców.
Starsze metody Pub/Sub w EventBus pozostają dla nietrwałych sygnałów i nie są
używane przez publisher zdarzeń domenowych.

Nieudana publikacja ustawia kolejne opóźnienia 1, 2, 4 i 8 sekund. Piąta próba
bez potwierdzenia oznacza DEAD, usuwa nextAttemptAt i emituje log error z eventId,
typem i aggregateId. Payload nie trafia do tego logu. DEAD wymaga ręcznej
interwencji; powrót Redis sam nie wznawia tych terminalnych wpisów. Wcześniejsze
PENDING są pobierane automatycznie po terminie następnej próby. Wyścig workerów
może dać duplikat, ale zachowuje eventId. Zapis błędu nie cofa PUBLISHED.

Publisher nie generuje nowego identyfikatora, wersji ani occurredAt. Sprawdza
zgodność eventId/type z lokalnym rekordem. XADD bez ID strumienia nie jest
uznawane za potwierdzenie. publishedAt zachowuje datę pierwszej publikacji.

Raz na godzinę aktywny publisher usuwa tylko PUBLISHED starsze niż 30 dni od
publishedAt. Nie usuwa PENDING ani DEAD. Orders wyznacza sequence także z
nieusuwanej historii statusów, users z eventSequence użytkownika, menu z wersji
posiłku; usunięcie outboxu nie resetuje numeracji istniejącego agregatu.
Generacja planu ma jedno zdarzenie na nowy identyfikator planu.

ProcessedEvent jest czyszczony najwyżej raz na godzinę po upływie 31 dni.
Nieznane wiadomości starsze niż 31 dni według occurredAt, czasu wpisu Streams
lub pierwszego błędu nie wykonują handlera: trafiają do trwałej DLQ. Ten sam
stary event nie wykona efektu ponownie po usunięciu dawnej deduplikacji.

`GET /internal/outbox/metrics` w orders-service i payments-service, z X-Service-Token, zwraca
`{data:{pending,published,dead}}`. Gateway nie udostępnia tej trasy publicznie.
Statystyki pochodzą z PostgreSQL, również gdy Redis jest niedostępny.

OUTBOX_PAUSED=true w konfiguracji Compose wstrzymuje publikację i retencję
wszystkich pięciu producentów. Wymaga odtworzenia ich kontenerów z nową
konfiguracją. API nadal może zapisywać nowe zmiany w PostgreSQL. Flaga dotyczy
publikacji. EVENT_CONSUMERS_PAUSED=true zatrzymuje odbiorców notifications
i recommendations (włącznie z invalidacją cache) oraz Sagę orders. Skrypt replay sprawdza
rzeczywiste zmienne działających kontenerów przed zmianami brokera.

Menu ma migrację 202611110001_event_envelopes: trigger zapisuje pełną kopertę,
a historyczne payload-only wpisy są opakowane raz, z istniejącym id i createdAt.
Migracja nie zmienia statusu, publishedAt ani domenowego payloadu. Trigger bez
kontekstu HTTP używa eventId jako correlationId. Stare wpisy już znajdujące się
w Redis nie są przepisywane. Aktualność puli rekomendacji nadal jest sprawdzana
przez bieżące wersje menu/profilu.

Testy korzystają z PostgreSQL i Redis: pięć porażek, backoff, terminalny DEAD,
przepuszczenie innego agregatu, kolejność, stałe eventId/publishedAt, wznowienie
bez ręcznej zmiany pól retry, retencja i pauza. Testy menu sprawdzają rzeczywisty
trigger i idempotentną migrację starego formatu. Test statusów usuwa dawny
opublikowany outbox i potwierdza, że nowe zdarzenie zachowuje rosnący sequence.

## Trwała DLQ odbiorców

Notifications i projekcja order.created w recommendations korzystają ze
wspólnego consumeStoredEvent. Handler nadal musi atomowo zapisać efekt oraz
ProcessedEvent; helper nie zastępuje tej transakcji. XACK następuje po jej
zakończeniu. Awaria samego XACK pozostawia pending, bez zwiększania licznika
błędów handlera. Ponowne dostarczenie znajduje zapisany ProcessedEvent.

ConsumerFailure w lokalnym PostgreSQL przechowuje oryginalne pola Streams,
eventId, grupę, streamId, liczbę prób, termin i kod błędu. Po pięciu błędach
zapisuje DEAD i log error, dopiero potem potwierdza wiadomość w Redis. Nieudany
zapis DLQ pozostawia wiadomość pending. DEAD nie jest automatycznie usuwany.
Własne pending są ponawiane z backoff; porzucone przez inną instancję przejmuje
XAUTOCLAIM. Invalidacja cache pozostaje sygnałem pomocniczym; aktualne wersje
wejścia generacji są autorytatywną kontrolą świeżości.

Ręczne ponowienie konkretnego wpisu po naprawie przyczyny:

```sh
npm run events:redrive -- recommendations '<klucz-ConsumerFailure>'
npm run events:redrive -- recommendations '<klucz-ConsumerFailure>' --apply
```

Analogicznie dla notifications i orders. Domyślne wywołanie pokazuje tylko metadane,
bez treści wiadomości. --apply zachowuje eventId i oryginalne pola. Stan
RETRYING chroni okno między publikacją a zapisem lokalnym; przerwane ponowienie
można ponowić z tym samym kluczem. Stare wiadomości i niepoprawne koperty są
odrzucane, ponieważ wymagają ręcznego uzgodnienia, nie ślepego ponowienia.

## Odbudowa po utracie danych Redis

Najpierw przygotuj aktualne obrazy i migracje. Zwykły restart z zachowanym AOF
nie wymaga pełnego replay. Skrypt nie usuwa danych Redis i odmówi rozpoczęcia
nowej odbudowy, gdy w strumieniach są już zdarzenia. Po rzeczywistej utracie
danych należy wstrzymać workery przed ich ponowną publikacją do pustego brokera.

```sh
# Tylko plan operacji i walidacja kopert, bez zmian Redis/PG i bez restartów:
npm run events:replay

# Pełna operacja po utracie brokera: pauza, weryfikacja, replay i wznowienie:
npm run events:replay -- --apply --pause-workers --start-workers

# Wznowienie przerwanej operacji; workery nadal muszą być wstrzymane:
npm run events:replay -- --apply --continue-replay --start-workers
```

Można wcześniej wstrzymać workery konfiguracją OUTBOX_PAUSED=true oraz
EVENT_CONSUMERS_PAUSED=true i pominąć --pause-workers. Przy błędzie skrypt
pozostawia workery wstrzymane. Gdy trzeba je wznowić po ręcznym uzgodnieniu:

```sh
OUTBOX_PAUSED=false EVENT_CONSUMERS_PAUSED=false docker compose up -d --no-deps --wait users-service menu-service recommendations-service orders-service payments-service notifications-service
```

Rejestr grup obejmuje aktualnych odbiorców, tworzonych od 0-0. Replay odczytuje
całe zachowane okno: PUBLISHED z ostatnich 30 dni oraz PENDING/DEAD. Waliduje
wszystkie koperty przed pierwszą zmianą brokera, zachowuje kolejność agregatu,
eventId, wersję, occurredAt, payload i pierwsze publishedAt. Nie zgaduje, kto
obsłużył zdarzenie. Odbiorcy korzystają z zachowanego PostgreSQL i deduplikacji.

Znacznik recovery:outbox-replay pozwala wznowić tę samą operację przez 24 h.
Ponowienie kopiuje zachowane okno z tymi samymi identyfikatorami; duplikaty
transportowe są oczekiwane. Wznowienie już zakończonej operacji zwraca zapisane
podsumowanie i pozwala uruchomić workery bez kolejnej publikacji. Nowy replay
nie nadpisuje istniejącego znacznika. Domyślny limit to 50 000 zdarzeń na źródło;
większy wolumen wymaga osobnego uzgodnienia procedury, bez częściowej odbudowy.

CLI wymaga jednej działającej instancji każdego z obecnych workerów. Źródła to
users/menu/recommendations/orders/payments w lokalnym PostgreSQL z .env. Opcjonalne
REPLAY_USERS_DATABASE_URL, REPLAY_MENU_DATABASE_URL,
REPLAY_RECOMMENDATIONS_DATABASE_URL, REPLAY_ORDERS_DATABASE_URL i
REPLAY_PAYMENTS_DATABASE_URL nadpisują URL.
Redrive notifications obsługuje także REPLAY_NOTIFICATIONS_DATABASE_URL.
Polecenia pracują w UTC. Dane połączeń nie trafiają do wyjścia ani plików.

Testy symulują całkowitą utratę odseparowanej testowej bazy Redis (FLUSHDB),
z zachowanym PostgreSQL. Odtwarzają strumienie/grupy, brakujący efekt i pomijają
efekt już zapisany. Osobno sprawdzają przerwany replay, crash przed XACK,
trwałość DLQ, redrive i stare duplikaty po retencji. Na środowisku developerskim
wykonano wyłącznie dry-run; dane rzeczywistego Redis nie były kasowane.

I-057 jest ukończone dla obecnych producentów. Payments zapisuje zdarzenia
atomowo, a grupa orders-saga-v1 obsługuje cztery strumienie Sagi, również
w replay i kontroli pauzy. Redrive obsługuje orders. Potwierdzono przepływ
płatności przez publisher i Sagę oraz trwały DEAD przed XACK.
Zob. [order-saga.md](order-saga.md) i [ADR-002](adr/ADR-002-redis-streams-outbox.md).
