# Publikacja zdarzeń — I-057 (częściowo)

Users, menu, recommendations i orders korzystają z `publishOutbox` w libs/common.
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

ProcessedEvent odbiorców obecnie nie jest automatycznie usuwany, więc zachowany
jest wymagany minimalny okres 31 dni. Kontrolowane czyszczenie odbiorców i ochrona
przed obsługą zbyt starych pending pozostają częścią domknięcia I-057.

`GET /internal/outbox/metrics` w orders-service, z X-Service-Token, zwraca
`{data:{pending,published,dead}}`. Gateway nie udostępnia tej trasy publicznie.
Statystyki pochodzą z PostgreSQL, również gdy Redis jest niedostępny.

OUTBOX_PAUSED=true w konfiguracji Compose wstrzymuje publikację i retencję
wszystkich czterech producentów. Wymaga odtworzenia ich kontenerów z nową
konfiguracją. API nadal może zapisywać nowe zmiany w PostgreSQL. Flaga dotyczy
publikacji; pełna procedura replay wymaga dodatkowo kontrolowanego wstrzymania
odbiorców i odbudowy grup/strumieni.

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

I-057 pozostaje otwarte: do wykonania są trwała DLQ odbiorców, bezpieczna retencja
ich deduplikacji, skrypt pełnej odbudowy po utracie Redis i testy crash/replay.
Payments podłączy ten sam publisher po utworzeniu swojej lokalnej tabeli.
Nie jest to jeszcze kompletna procedura odtwarzania brokera. Decyzję i ograniczenia
opisuje [ADR-002](adr/ADR-002-redis-streams-outbox.md).
