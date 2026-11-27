# ADR-003 - Oddzielna baza logiczna na serwis

Każda domena biznesowa ma własną bazę i migracje. Inne usługi korzystają
z kontraktów HTTP i zdarzeń. Zewnętrzne identyfikatory w danych nie wymagają
kluczy obcych między bazami. To pozwala zmieniać lokalny model niezależnie.

Wspólny schemat ułatwiłby zapytania przekrojowe i transakcje, lecz sprzęgałby
zmiany usług. Przyjęta topologia wymaga uzgadniania danych z wielu domen.
Lokalnie bazy logiczne dzielą jeden serwer PostgreSQL i jego zasoby.
[Diagramy ERD](../diagrams/README.md), [utworzenie baz](../../docker/postgres/init-multiple-dbs.sh), [odzyskiwanie zdarzeń](ADR-002-redis-streams-outbox.md).
