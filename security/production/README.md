# I-118 — przygotowanie konfiguracji produkcyjnej (częściowo)

`docker-compose.prod.yml` jest nakładką na główny Compose. Nadaje oddzielną nazwę
projektu `nutriplan-prod`, dzięki czemu domyślne wolumeny i sieć nie współdzielą
danych z projektem deweloperskim. Nie używaj `-p nutriplan` dla tego wariantu.

Konfiguracja usuwa publikowanie portów PostgreSQL/Redis. Adminer i Mailpit wymagają
profilu `development-tools`, a nawet z tym profilem nie publikują portów.
Gateway wystawia HTTP wyłącznie na `127.0.0.1:8080`; publiczny reverse proxy z TLS
pozostaje następnym krokiem. Nie jest to jeszcze gotowe wdrożenie internetowe.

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
Przed uruchomieniem potrzebne są migracje na docelowej bazie, TLS i pełny test
przepływów aplikacji z ograniczeniami. Nie ma jeszcze potwierdzenia dostępności
wdrożenia, certyfikatu ani runtime'owego testu portów.

## Weryfikacja

[Dowód](config-check-2026-11-16.json) obejmuje faktycznie wyrenderowane warianty
domyślny i z `development-tools`. Użyto wyłącznie syntetycznego env, pominięto
wartości środowiskowe w raporcie. Oba warianty przeszły kontrolę portów, ograniczeń,
limitów, tagów i środowiska. Nie uruchamiano kontenerów.

Siedem testów jednostkowych sprawdza m.in. odziedziczony port bazy, publiczny HTTP,
readonly, `latest`, błędne originy, zależność od wyłączonej skrzynki, brak limitów
i przypadkowe współdzielenie nazwy projektu z developmentem. Przeszły lint i TypeScript.
