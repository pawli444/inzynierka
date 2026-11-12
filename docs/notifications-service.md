# Powiadomienia — I-075

Serwis działa na porcie 3006. W Docker Compose jest dostępny w sieci wewnętrznej,
bez publicznego portu. Wysyłka lokalna korzysta z MailHog: SMTP `mailhog:1025`,
skrzynka w przeglądarce `http://localhost:8025`. Klucz SendGrid nie jest potrzebny.

## Transport

`EMAIL_TRANSPORT` wybiera implementację `MailTransport`:

| Wartość               | Działanie                                            | Konfiguracja                                                               |
| --------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `mailhog` (domyślnie) | SMTP, klasa `SmtpTransport`                          | `SMTP_HOST`, `SMTP_PORT`, `EMAIL_FROM`                                     |
| `sendgrid`            | SMTP z wymaganym STARTTLS, klasa `SendGridTransport` | `SENDGRID_API_KEY`, `EMAIL_FROM` zgodny ze zweryfikowanym nadawcą dostawcy |
| `noop`                | pomija wysyłkę, klasa `NoopTransport`                | bez dostawcy                                                               |

Nieznany transport, nieprawidłowy port SMTP lub brak wymaganej konfiguracji SendGrid
powoduje błąd przy starcie. Awaria dostawcy w trakcie wysyłki nie zatrzymuje serwisu.
Transport SMTP ma ograniczenia czasu połączenia i operacji.

## Wysyłka wewnętrzna

`POST /internal/notifications`, nagłówek `X-Service-Token` z wartością `SERVICE_TOKEN`:

```json
{
  "to": "jan@example.com",
  "subject": "Potwierdzenie NutriPlan",
  "text": "Treść wiadomości.",
  "html": "<p>Treść wiadomości.</p>"
}
```

`html` jest opcjonalne; wersja tekstowa wymagana. API przyjmuje pojedynczy adres e-mail,
tytuł do 200 znaków bez CR/LF i treść do 50 000 znaków. Obce pola są odrzucane,
a całe żądanie ma limit 100 kB. Dostęp wymaga tokenu serwisowego; JWT użytkownika
nie zastępuje tego tokenu. HTML jest gotową treścią od zaufanego serwisu;
renderowanie i escapowanie zmiennych szablonów należy do I-076.

Po akceptacji SMTP odpowiedź ma status 201:

```json
{ "data": { "id": "uuid", "status": "SENT", "providerId": "potwierdzenie kolejki SMTP" } }
```

Awaria SMTP daje 502 oraz `data` z identyfikatorem rekordu, statusem `FAILED`
i `providerId: null`. Szczegóły błędu dostawcy nie trafiają do odpowiedzi.
Tryb `noop` daje 201 z `SKIPPED` i `providerId: null`.
Nieprawidłowe dane dają 400, brak lub błędny token 403, nieznana trasa 404.
Ponowienie POST tworzy nową próbę; ten endpoint nie deklaruje idempotencji.

## Zapis i migracja

Serwis używa istniejącego klienta `pg` i własnej bazy `notifications`.
Wersjonowana migracja `migrations/001_notifications.sql` wykonywana jest przy starcie
w transakcji z blokadą PostgreSQL; tabela `NotificationMigration` zapobiega ponownemu
wykonaniu. Obsługuje istniejącą tabelę `ProcessedEvent` ze starszej wersji serwisu.

`Notification` zapisuje identyfikator UUID, adres odbiorcy, tytuł, transport,
status, `providerId`, stały kod błędu i czas utworzenia/aktualizacji.
Treść wiadomości oraz token resetowania hasła nie są zapisywane w tym rejestrze.
Konsument zdarzeń korzysta z trwałych zadań opisanych w części I-077;
nieudana wysyłka nie cofa potwierdzenia odebranego zdarzenia.

Przed kontaktem z dostawcą powstaje `SENDING`. Akceptacja SMTP zmienia go na `SENT`,
błąd na `FAILED`, a `noop` na `SKIPPED`. `SENT` oznacza akceptację przez SMTP,
nie gwarancję dotarcia do skrzynki. `providerId` to potwierdzenie kolejki SMTP,
z zapasowym RFC Message-ID, nie identyfikator webhooka SendGrid.

Wysyłka u dostawcy i zapis w PostgreSQL nie są jedną transakcją. Awaria procesu
lub bazy po akceptacji wiadomości może zostawić `SENDING`; ponowienie może wysłać
duplikat. Dla synchronicznego POST nie ma jeszcze odzyskiwania SENDING.
Zdarzenia mają atomowy zapis zadania i ledgeru (I-077), a retry i panel
administratora należą do I-078.

`GET /health` sprawdza działanie procesu. `GET /health/ready` sprawdza PostgreSQL
i Redis; niedostępny SMTP nie wyłącza tych endpointów.

## Weryfikacja

Testy integracyjne I-075 obejmują równoległe zastosowanie migracji, kontrolę tokenu,
odrzucenie błędnych odbiorców/nagłówków, rzeczywistą wysyłkę do testowego MailHog,
zapis potwierdzenia SMTP, rzeczywistą odmowę połączenia SMTP i dalszą dostępność
serwisu oraz tryb `noop`. Istniejący test bezpieczeństwa konta sprawdza reset hasła
przez MailHog i deduplikację zdarzenia po wprowadzeniu rejestru wysyłek.
Wysyłka przez rzeczywiste konto SendGrid pozostaje niesprawdzona — zgodnie z decyzją
o odłożeniu aktywacji tego dostawcy.

## Szablony — I-076

`src/templates.ts` używa osobnej instancji Handlebars, wspólnego layoutu HTML i wersji
tekstowej. Udostępnia 13 szablonów wymienionych w planie. Każdy ma własny schemat
danych; nieznane pola i brak wymaganych wartości powodują błąd. Kwoty są w groszach
i formatowane jako PLN. Linki wymagają HTTP/HTTPS, a zmienne w HTML są escapowane.
Tekst użytkownika nie jest kompilowany jako kod szablonu. Wiadomości nie zawierają
marketingu ani linku wypisania.

Alternatywny format `POST /internal/notifications`:

```json
{ "to": "jan@example.com", "template": "WELCOME", "data": { "firstName": "Jan" } }
```

`GET /internal/notifications/preview/:template` wymaga tego samego tokenu serwisowego.
Zwraca JSON `data: { subject, html, text }` ze stałymi danymi przykładowymi
i `Cache-Control: no-store`; nie odczytuje danych użytkowników. Nieznany szablon
daje 404. Przykłady wszystkich szablonów znajdują się w funkcji `previewTemplate`.
Wysyłka wymaga danych zgodnych z definicją w `definitions` (np. `actionUrl` dla resetu,
`orderId` dla zamówień, dodatkowo `amount` i `currency: "PLN"` dla wpłaty/zwrotu).
Dotychczasowe wiadomości bezpieczeństwa korzystają już z tych szablonów.

## Zdarzenia — I-077

Konsument `notifications-email` subskrybuje 12 typów: rejestrację, trzy zdarzenia
bezpieczeństwa konta, utworzenie/anulowanie zamówienia, sukces/błąd/wygaśnięcie
płatności, zaplanowanie/zrealizowanie dostawy oraz gotowy jadłospis.
Zwroty płatności nie są jeszcze subskrybowane (I-068).
Lista w `event-jobs.ts` określa szablon i oczekiwanego producenta; strumień musi
odpowiadać typowi w kopercie v1. `payment.expired` ma dodatkowy szablon
`PAYMENT_EXPIRED`, który informuje o wygaśnięciu sesji bez przedwczesnego stwierdzenia
anulowania zamówienia. `order.cancelled` ma osobny komunikat.

Kontakt jest pobierany przez `GET /internal/users/:id/contact` z tokenem serwisowym
i limitem 4 sekund. Dla zdarzeń dostawy userId pochodzi z wewnętrznego snapshotu
zamówienia, ponieważ kontrakt dostawy nie wymaga userId. Adresy usług określają
`USERS_SERVICE_URL` i `ORDERS_SERVICE_URL`. 404 kontaktu powoduje log warn i trwałe
pominięcie zdarzenia. Timeout/503 i niezgodny identyfikator są błędami obsługi,
ponawianymi przez istniejący protokół ConsumerFailure/DLQ. Nieobsługiwany typ
przekazany handlerowi jest ignorowany z warn; nieznana koperta spoza kontraktu
przesłana przez Redis nadal podlega walidacji i DLQ we wspólnej bibliotece.

Migracja 002 wprowadza `QUEUED`, unikalny `sourceEventId`, `encryptedMessage`
i `expiresAt`. Zadanie `Notification` i `ProcessedEvent` powstają atomowo pod blokadą
zdarzenia, przed XACK. Równoległe dostarczenia tworzą jeden rekord. Duplikat nie
wymaga dostępnego users-service. Awaria zapisu ledgeru wycofuje także zadanie.
Treść oczekującego zadania jest szyfrowana AES-GCM kluczem wyprowadzonym z SERVICE_TOKEN
z osobną domeną `notification-body`. Po SENT/SKIPPED szyfrogram jest usuwany.
Zmiana SERVICE_TOKEN wymaga opróżnienia lub migracji oczekujących wiadomości.
Reset hasła ma termin ważności od czasu zdarzenia; przeterminowany link nie jest wysyłany.

Podstawowy dispatcher przetwarza do 20 QUEUED w pętli serwisu i zapisuje SENT/FAILED/SKIPPED.
Blokada wiersza `FOR UPDATE SKIP LOCKED` chroni równoległe pobranie.
W tej wersji FAILED nie jest automatycznie ponawiane; harmonogram, Redis,
odzyskiwanie oraz administracja należą do I-078. Wysłany e-mail nadal może zostać
powtórzony po awarii między akceptacją SMTP a zatwierdzeniem wyniku w PostgreSQL.

Testy integracyjne sprawdzają rzeczywisty Redis, PostgreSQL, lokalne HTTP kontaktów
i MailHog: zapis przed ACK, jedną wiadomość po duplikacie, wszystkie mapowania,
równoległe dostarczenia, rollback, awarie zależności, brak kontaktu,
awarię transportu i wygasły reset. Obsługa zdarzeń dostaw jest przygotowana;
producent dostaw pozostaje osobnym zadaniem EPIC-09.
