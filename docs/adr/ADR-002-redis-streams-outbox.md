# ADR-002 — Redis Streams i lokalne outboxy

Status: przyjęty kierunek architektury; wdrożenie I-057 jest częściowe.

## Decyzja

PostgreSQL jest źródłem stanu domenowego i zachowanych zdarzeń. Każdy producent
ma lokalny OutboxEvent zapisany atomowo z operacją biznesową. Redis Streams
przenosi te zdarzenia do osobnych grup odbiorców. Pub/Sub nie jest transportem
trwałych zdarzeń domenowych.

Potwierdzenie XADD oznacza PUBLISHED w lokalnej bazie. Nie jest potwierdzeniem
obsługi przez wszystkie grupy. Publikację można powtórzyć z tym samym eventId;
odbiorca zapisuje efekt i ProcessedEvent w jednej transakcji przed XACK.
Zewnętrzne skutki, np. SMTP, wymagają osobnego uwzględnienia duplikatów i nie
stają się atomowe z PostgreSQL dzięki samemu ProcessedEvent.

## Uzasadnienie

Projekt używa już Redis do cache i limitów. Streams pozwalają rozwijać MVP bez
wprowadzania kolejnego brokera. Ceną jest konieczność własnej obsługi ponowień,
deduplikacji, porzuconych wiadomości, DLQ i odtwarzania po utracie danych brokera.
Nie zakładamy dostarczenia dokładnie raz ani nieograniczonej trwałości historii.

## Retencja i odtwarzanie

Opublikowany outbox przechowujemy 30 dni od pierwszego publishedAt, a deduplikację
co najmniej 31 dni od processedAt. PENDING i DEAD wymagają rozstrzygnięcia i nie
są czyszczone automatycznie. Numeracja agregatu musi przetrwać retencję outboxu.
Replay nie może przesuwać daty pierwszej publikacji ani nadawać nowego eventId.

Po utracie Redis należy wstrzymać publikację i odbiorców, odbudować strumienie
i grupy od 0-0, powtórzyć całe zachowane okno w kolejności producenta/agregatu,
a potem wznowić odbiorców i publikację. Nie zgadujemy, kto zdążył obsłużyć wpis:
PUBLISHED nie zawiera takiej informacji. Istniejące ProcessedEvent mają pominąć
już wykonane efekty. Braki poprzedników wymagają odłożenia obsługi bez ACK.

Zdarzeń usuniętych poza oknem retencji nie odzyskamy z outboxu. Potrzebne są
backupy albo uzgodnienie stanu domenowego. Utrata PostgreSQL również wymaga
backupów. Odbiorcy wracający po dłuższej przerwie wymagają kontroli wieku pending
i ręcznego uzgodnienia, aby nie wykonać ponownie efektu po usunięciu deduplikacji.

## Stan wdrożenia

Gotowy jest wspólny publisher czterech producentów, retry/DEAD, porządek agregatu,
retencja publikacji, pauza publishera i metryki orders. Istniejący odbiorcy
przechowują deduplikację bez automatycznego usuwania.

Trwała DLQ odbiorców, kontrola wieku pending, skrypt pełnego replay i test utraty
całego Redis pozostają do wykonania. Niniejszy ADR opisuje wymagany protokół;
nie stanowi dowodu ukończenia mechanizmu odzyskiwania. Szczegóły aktualnego kodu:
[outbox.md](../outbox.md).
