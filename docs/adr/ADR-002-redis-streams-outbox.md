# ADR-002 - Redis Streams i lokalne outboxy

Status: przyjęty kierunek architektury; wdrożenie I-057 jest ukończone dla obecnych producentów.

## Decyzja

PostgreSQL jest źródłem stanu domenowego i zachowanych zdarzeń. Każdy producent
ma lokalny OutboxEvent zapisany atomowo z operacją biznesową. Redis Streams
przenosi te zdarzenia do osobnych grup odbiorców. Pub/Sub nie jest transportem
trwałych zdarzeń domenowych.
Compose ustawia jawnie AOF oraz appendfsync=everysec. Odtwarzanie po utracie
wolumenu nadal opiera się na zachowanym PostgreSQL i opisanym niżej oknie.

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
retencja publikacji, pauza publishera i metryki orders. Odbiorcy notifications
i recommendations mają trwałą DLQ, retencję ProcessedEvent 31 dni i kontrolę
wieku wiadomości. Skrypt replay waliduje źródła, wymaga pauzy, odtwarza grupy
od 0-0 i zachowuje tożsamość zdarzeń. Przerwany replay można wznowić.

Sprawdzono utratę wszystkich danych odseparowanej testowej bazy Redis przy
zachowanym PostgreSQL, pomijanie starych efektów i odtworzenie brakujących.
Próby obejmują również crash przed XACK i wznowienie częściowego replay.
Limit operacyjny CLI to 50 000 zdarzeń na źródło, jedna instancja każdego
workera i 24 h na wznowienie danej operacji. Większy wolumen lub dłuższa
przerwa wymagają osobnego uzgodnienia stanu/procedury.

Payments i grupy Sagi są podłączone. Rejestr replay uwzględnia orders-saga-v1,
a narzędzia sprawdzają pauzę orders oraz wspierają jego redrive. Nie zmienia
to ograniczeń retencji i wymagań dotyczących backupów opisanych powyżej.
