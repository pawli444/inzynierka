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
Dotychczasowy konsument zdarzeń bezpieczeństwa konta też korzysta z rejestru:
nieudana próba pozostawia `FAILED`, a zdarzenie może zostać ponowione.

Przed kontaktem z dostawcą powstaje `SENDING`. Akceptacja SMTP zmienia go na `SENT`,
błąd na `FAILED`, a `noop` na `SKIPPED`. `SENT` oznacza akceptację przez SMTP,
nie gwarancję dotarcia do skrzynki. `providerId` to potwierdzenie kolejki SMTP,
z zapasowym RFC Message-ID, nie identyfikator webhooka SendGrid.

Wysyłka u dostawcy i zapis w PostgreSQL nie są jedną transakcją. Awaria procesu
lub bazy po akceptacji wiadomości może zostawić `SENDING`; ponowienie może wysłać
duplikat. Nie ma jeszcze workera odzyskującego takie rekordy ani kolejki wysyłki.
Dotychczasowy konsument zabezpiecza powtórzone zdarzenia przez `ProcessedEvent`,
ale nadal ma to okno awarii pomiędzy SMTP a zatwierdzeniem transakcji.
Transakcyjne tworzenie zadań z odbieranych zdarzeń należy do I-077,
a kolejka, retry, blokady i panel administratora do I-078.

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
