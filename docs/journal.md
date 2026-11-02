## 2026-11-02 — konta użytkowników (I-010)

Dodano Prisma 7 z adapterem PostgreSQL, modele User/RefreshToken/OutboxEvent,
rejestrację, logowanie, wylogowanie, publiczne DTO i wewnętrzny kontakt.
Konto i zdarzenie powstają atomowo; worker publikuje do Redis Streams poza
requestem z zachowaniem eventId przy ponowieniu. Nie używa starego EventBus Pub/Sub.
Ujednolicono runtime Docker/CI/.nvmrc do Node 24. Instrukcja: accounts.md.
I-011, I-017 i frontend pozostają następnymi zadaniami.

Weryfikacja: 25 testów jednostkowych i 12 integracyjnych, lint i typecheck.
Audyt zależności produkcyjnych: 0 podatności; pełny audyt nadal raportuje
29 ostrzeżeń low/moderate w narzędziach developerskich.
Obrazy users-service i api-gateway zbudowane poprawnie. Sprawdzono import klienta
Prisma i wykonanie bcrypt w obrazie users-service bez zależności developerskich.
