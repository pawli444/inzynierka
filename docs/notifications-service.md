# Powiadomienia — I-075

Serwis działa na porcie 3006. W Docker Compose jest dostępny w sieci wewnętrznej,
bez publicznego portu. Wysyłka lokalna korzysta z Mailpit: SMTP `mailhog:1025`,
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
i `providerId: null`. Worker ponowi tę samą wiadomość; nie należy powtarzać POST
tylko z powodu 502. Szczegóły błędu dostawcy nie trafiają do odpowiedzi.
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
Treść oczekujących wiadomości jest zapisywana wyłącznie jako szyfrogram;
po SENT/SKIPPED jest usuwana. Jawna treść i tokeny resetowania nie są przechowywane.
Konsument zdarzeń korzysta z trwałych zadań opisanych w części I-077;
nieudana wysyłka nie cofa potwierdzenia odebranego zdarzenia.

Przed kontaktem z dostawcą powstaje `SENDING`. Akceptacja SMTP zmienia go na `SENT`,
błąd na `FAILED`, a `noop` na `SKIPPED`. `SENT` oznacza akceptację przez SMTP,
nie gwarancję dotarcia do skrzynki. `providerId` to potwierdzenie kolejki SMTP,
z zapasowym RFC Message-ID, nie identyfikator webhooka SendGrid.

Wysyłka u dostawcy i zapis w PostgreSQL nie są jedną transakcją. Awaria procesu
lub bazy po akceptacji wiadomości może zostawić `SENDING`; ponowienie może wysłać
duplikat. Worker odzyskuje SENDING z zachowaną zaszyfrowaną treścią.
Zdarzenia mają atomowy zapis zadania i ledgeru (I-077), a retry i panel
administratora opisano w części I-078.

`GET /health` sprawdza działanie procesu. `GET /health/ready` sprawdza PostgreSQL
i Redis; niedostępny SMTP nie wyłącza tych endpointów.

## Weryfikacja

Testy integracyjne I-075 obejmują równoległe zastosowanie migracji, kontrolę tokenu,
odrzucenie błędnych odbiorców/nagłówków, rzeczywistą wysyłkę do testowego Mailpit,
zapis potwierdzenia SMTP, rzeczywistą odmowę połączenia SMTP i dalszą dostępność
serwisu oraz tryb `noop`. Istniejący test bezpieczeństwa konta sprawdza reset hasła
przez Mailpit i deduplikację zdarzenia po wprowadzeniu rejestru wysyłek.
Wysyłka przez rzeczywiste konto SendGrid pozostaje niesprawdzona — zgodnie z decyzją
o odłożeniu aktywacji tego dostawcy.

## Szablony — I-076

`src/templates.ts` używa osobnej instancji Handlebars, wspólnego layoutu HTML i wersji
tekstowej. Każdy szablon ma własny schemat
danych; nieznane pola i brak wymaganych wartości powodują błąd. Kwoty są w groszach
i formatowane jako PLN. Linki wymagają HTTP/HTTPS, a zmienne w HTML są escapowane.
Tekst użytkownika nie jest kompilowany jako kod szablonu. Wiadomości o nowościach
mają osobną stopkę z linkiem wypisania.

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

## Preferencje powiadomień

W **Twoim koncie** można włączyć lub wyłączyć wiadomości o nowościach. Domyślna
zgoda jest wyłączona. `GET` i `PATCH /api/v1/users/me/notification-preferences`
używają JWT konta. PATCH przyjmuje pole `marketingUpdates`. Potwierdzenia
płatności i dostaw są ustawieniami tylko do odczytu.

Chroniony `POST /internal/notifications/marketing` przyjmuje `{ "userId": "…" }`.
Serwis sam ustala adres odbiorcy. Kolejka sprawdza aktualną zgodę i jej wersję
przed próbą wysyłki. Wiadomość z kolejki utworzona przed wypisaniem jest pomijana
również wtedy, gdy użytkownik później ponownie włączy zgodę.

Link w stopce otwiera ekran potwierdzenia bez logowania. Kliknięcie przycisku
przekazuje token do `POST /api/v1/notifications/unsubscribe`. Jedno skuteczne
potwierdzenie unieważnia pozostałe linki z tej samej wersji zgody. Token jest
we fragmencie URL i trafia do API w treści żądania.

## Limity wysyłki

Wysyłki bezpośrednie i kolejka korzystają ze wspólnego limitera Redis. Zlicza
on do 10 prób na znormalizowany adres w ruchomym oknie godziny. Reset hasła
i wiadomości o płatności omijają limit odbiorcy. Dwie osobne wiadomości o tej
samej treści i do tego samego odbiorcy są deduplikowane przez 5 minut.
Ponowienie tego samego zadania po błędzie dostawcy nadal może trafić do kolejki.
Pominięcia mają status `SKIPPED` i kod przyczyny bez treści wiadomości w logach.

Po włączeniu SendGrid ustaw `SENDGRID_DAILY_LIMIT` na limit dzienny swojego
konta. Serwis zlicza próby SMTP w dniach UTC i zapisuje alert po osiągnięciu
80 procent tej wartości. Do Mailpit i `noop` zmienna jest zbędna.

## Zdarzenia — I-077

Konsument `notifications-email` subskrybuje 13 typów: rejestrację, trzy zdarzenia
bezpieczeństwa konta, utworzenie/anulowanie zamówienia, sukces/błąd/wygaśnięcie
płatności, zaplanowanie/przypomnienie/zrealizowanie dostawy oraz gotowy jadłospis.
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

Dispatcher przetwarza do 20 rekordów i zapisuje wynik. Blokada wiersza
`FOR UPDATE SKIP LOCKED` chroni równoległe pobranie. I-078 dodaje harmonogram
i ponowienia opisane poniżej. Wysłany e-mail nadal może zostać
powtórzony po awarii między akceptacją SMTP a zatwierdzeniem wyniku w PostgreSQL.

Testy integracyjne sprawdzają rzeczywisty Redis, PostgreSQL, lokalne HTTP kontaktów
i Mailpit: zapis przed ACK, jedną wiadomość po duplikacie, wszystkie mapowania,
równoległe dostarczenia, rollback, awarie zależności, brak kontaktu,
awarię transportu i wygasły reset. Obsługa zdarzeń dostaw jest przygotowana;
producent dostaw pozostaje osobnym zadaniem EPIC-09.

## Kolejka i administracja — I-078

Niezależny worker co 10 sekund obsługuje do 20 rekordów bez nakładania się przebiegów.
Nieudane lub przerwane synchroniczne wysyłki wewnętrzne też mogą być ponawiane.
Migracja 003 dodaje `attempts`, `nextAttemptAt`, `DEAD_LETTER`.
Limit to **3 próby łącznie**: pierwsza od razu, druga po 1 minucie, trzecia po kolejnych
5 minutach. Trzecia porażka daje `DEAD_LETTER` i log error. Usunięto z planu dodatkowe
15 minut, bo oznaczałoby to czwartą próbę wbrew kryterium akceptacji.

Worker blokuje wiersz PostgreSQL przez cały kontakt z dostawcą i używa dodatkowej
blokady Redis `notification:send:<id>` z losowym tokenem i TTL 45 sekund. Zwalnia
wyłącznie własny token. Blokada wiersza chroni przed równoległą wysyłką także wtedy,
gdy TTL Redis upłynie w trakcie operacji. Przy niedostępnym Redis worker nie wysyła
i nie zużywa próby. Zamknięcie procesu czeka na bieżący przebieg workera.
Aktualizacja SENDING i wyniku workera jest jedną transakcją, więc równoległy odczyt
może widzieć poprzedni zatwierdzony status do zakończenia próby.

Przerwanie przed zapisem wyniku cofa transakcję i umożliwia ponowienie. Synchroniczne
SENDING z treścią i bez aktualizacji od minuty kwalifikuje się do odzyskania.
Historyczne rekordy bez zaszyfrowanej treści pozostają w rejestrze, ale nie można
ich odtworzyć ani ponowić. Akceptacja u dostawcy, a potem awaria procesu/bazy
nadal może skutkować duplikatem. Nie ma gwarancji exactly-once e-mail.
Tokeny resetowania nadal wygasają po 30 minutach.

API administratora wymaga JWT z rolą ADMIN również w samym serwisie i jest
udostępnione przez gateway:

- `GET /api/v1/admin/notifications?status=FAILED&page=1&limit=20` — lista z `meta`
  zawierającym page, limit i total; limit 1–100, status ze znanego enum.
- `POST /api/v1/admin/notifications/:id/retry` — FAILED lub DEAD_LETTER → QUEUED,
  zeruje licznik prób; 202 po sukcesie, 409 przy niedozwolonym stanie lub wygasłej
  wiadomości, 404 przy brakującym rekordzie. Równoległe żądania nie resetują drugi raz zadania.

Lista zawiera adres, tytuł, transport, status, providerId, stały kod błędu, licznik
i daty. Nie zwraca treści wiadomości, szyfrogramu ani tokenów resetowania.
SERVICE_TOKEN nie daje dostępu do API administratora. JWT_SECRET jest wymagany
przy starcie serwisu. SendGrid nadal nie jest wymagany w trybie Mailpit.

Testy integracyjne sprawdzają harmonogram bez czekania w czasie rzeczywistym,
limit prób, odzyskanie dostawcy, dwa równoległe workery, własność blokady Redis,
awarię Redis, odzyskiwanie SENDING, ochronę wygasłych resetów oraz autoryzację,
filtry i ręczne ponowienia. Gateway ma osobny test przekazania trasy retry.

Po aktualizacji bezpieczeństwa I-117 lokalną skrzynką jest Mailpit. Nazwa usługi
`mailhog`, zmienne `MAILHOG_*`/`TEST_MAILHOG_PORT` i wartość transportu `mailhog`
pozostają zgodnościowymi nazwami lokalnego SMTP; istniejący `.env` nie wymaga zmian.
API podglądu to teraz `/api/v1/messages` (lista) i `/api/v1/message/{ID}` (treść).
