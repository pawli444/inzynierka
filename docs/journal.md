## 2026-11-02 - konta użytkowników (I-010)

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

## 2026-11-02 - rotacja sesji (I-011)

Dodano endpoint refresh z rotacją cookies i podpisanym CSRF, wykrywaniem reuse
oraz logiem warn z userId i familyId. Blokada wiersza użytkownika w PostgreSQL
serializuje zmiany rodzin również między procesami; wynik reuse wraca poza
transakcję, aby odpowiedź 401 nie wycofywała unieważnienia. Logout stosuje tę
samą blokadę. Limit pięciu sesji liczony jest po rodzinach i ich pierwotnej dacie.
Czyszczenie co godzinę zachowuje przodków aktywnych rodzin. Nie ma nowej migracji.
Weryfikacja: 21 testów integracyjnych, w tym 9 nowych testów sesji; lint i typecheck.

## 2026-11-02 - pozostałe funkcje epika 02

Dodano profil i kalkulator (Mifflin / Harris-Benedict za flagą), słownik ograniczeń,
wersjonowanie i outbox, adresy z blokadą i indeksem jednego domyślnego, panel admina,
blokadę konta i limity Redis, reset/zmianę hasła. Gateway nadpisuje nagłówek IP.
Profil i ograniczenia odczytywane są ze spójnej migawki RepeatableRead.
Reset ma hash SHA-256, a jego materiał wysyłkowy w outboxie jest szyfrowany
AES-256-GCM. Minimalny notifications-service dostarcza wiadomości bezpieczeństwa
przez MailHog; pełny E08 pozostaje osobnym etapem. Awaria pomiędzy SMTP i commitem
może powtórzyć e-mail, co opisano jawnie w users-service.md.

Weryfikacja: lint, typecheck, 40 testów jednostkowych, 34 integracyjne (prawdziwy
PostgreSQL/Redis/MailHog); kalkulator 100% linii i 96.77% gałęzi. Pełny audyt ma
29 low/moderate w narzędziach dev, bez high/critical; produkcyjne zależności bez
znanych podatności. Naprawiono konfigurację Redis w GitHub Actions (services nie
obsługuje command); środowisko CI ma osobny Redis bez hasła, Compose nadal z hasłem.
Dodano migrację lokalną bez ręcznego eksportu DATABASE_URL i migrację w make test.

Test niezmienności adresu w istniejącym zamówieniu jest odłożony jawnie do E06,
ponieważ orders-service nie istnieje. Nie oznaczono tego kryterium jako sprawdzonego.

Migracja zastosowana także w lokalnej bazie users. Uruchomione users-service,
api-gateway i notifications-service mają healthy. Test przez gateway potwierdził:
rejestracja 201, login 200, profil 201, ograniczenia 200, adres 201, odmowa admina
CLIENT 403, żądanie resetu 202, dostarczenie przez Streams/notifications do MailHog,
potwierdzenie resetu 204 i logowanie nowym hasłem 200. Użyto tymczasowego konta,
które usunięto po teście; istniejące konta użytkownika zachowano.
