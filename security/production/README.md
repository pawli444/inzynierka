# I-118 — przygotowanie konfiguracji produkcyjnej (częściowo)

`docker-compose.prod.yml` jest nakładką na główny Compose. Nadaje oddzielną nazwę
projektu `nutriplan-prod`, dzięki czemu domyślne wolumeny i sieć nie współdzielą
danych z projektem deweloperskim. Nie używaj `-p nutriplan` dla tego wariantu.

Konfiguracja usuwa publikowanie portów PostgreSQL/Redis. Adminer i Mailpit wymagają
profilu `development-tools`, a nawet z tym profilem nie publikują portów.
Wariant z dwoma plikami wystawia gateway HTTP wyłącznie na `127.0.0.1:8080`.
Dodano osobny wariant z Nginx i certyfikatem — [HTTPS, polecenia i dowody](tls.md).
Nie jest to jeszcze zweryfikowane wdrożenie internetowe.

Osiem aplikacji dziedziczy readonly, tmpfs, capabilities i limity z
`docker-compose.hardening.yml`. PostgreSQL i Redis mają własne limity pamięci/CPU.
Ustawiono `NODE_ENV=production`, logowanie `info`, wymagane originy HTTPS oraz
wersjonowane tagi własnych obrazów przez `NUTRIPLAN_RELEASE`. Redis i Mailpit są
przypięte do digestów. Obrazy bazowe Node w Dockerfile wymagają jeszcze przeglądu.

Powiadomienia domyślnie korzystają z `noop`, zapisując status SKIPPED. Nie wysyłają
wtedy e-maili i nie wymagają SendGrid. Po jego konfiguracji można ustawić
`PRODUCTION_EMAIL_TRANSPORT=sendgrid`; odpowiedni klucz i nadawca nadal są wymagane
przez implementację transportu.

## Przygotowanie i walidacja

```sh
cp .env.production.example .env.production
# Wygeneruj cztery niezależne sekrety, np. openssl rand -hex 32 dla każdego.
# Ustaw rzeczywiste PRODUCTION_ALLOWED_ORIGINS i konkretny NUTRIPLAN_RELEASE.
node --import tsx scripts/validate-production-compose.ts
```

Przed pełnym startem uzupełnij też klucze i adresy integracji używanych przez
aplikację (np. Stripe, ORS i Groq; nazwy pól są w `.env.example`). Szablon
produkcyjny nie kopiuje danych kont z deweloperskiego `.env`.

`.env.production` jest ignorowany przez Git. Walidator czyta wyłącznie strukturę
wyrenderowanej konfiguracji i nie wypisuje wartości env. Zmienna
`NUTRIPLAN_PRODUCTION_ENV_FILE` pozwala wskazać inny plik. Walidacja nie sprawdza
ważności kluczy u dostawców ani siły sekretów; przykładowe placeholdery trzeba
zastąpić przed jakąkolwiek próbą uruchomienia.

Do budowy obrazów tego wariantu używa się obu plików i osobnego env:

```sh
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml build
```

Nie uruchomiono konfiguracji produkcyjnej ani nie zmieniono danych użytkownika.
Przed uruchomieniem potrzebne są migracje na docelowej bazie, rzeczywisty certyfikat TLS i pełny test
przepływów aplikacji z ograniczeniami. Nie ma jeszcze potwierdzenia dostępności
wdrożenia, certyfikatu ani runtime'owego testu portów.

## Weryfikacja

[Dowód](config-check-2026-11-16.json) obejmuje faktycznie wyrenderowane warianty
domyślny i z `development-tools`. Użyto wyłącznie syntetycznego env, pominięto
wartości środowiskowe w raporcie. Oba warianty przeszły kontrolę portów, ograniczeń,
limitów, tagów i środowiska. Nie uruchamiano kontenerów.

Testy jednostkowe sprawdzają m.in. odziedziczony port bazy, publiczny HTTP,
readonly, `latest`, błędne originy, zależność od wyłączonej skrzynki, brak limitów
i przypadkowe współdzielenie nazwy projektu z developmentem. Przeszły lint i TypeScript.
