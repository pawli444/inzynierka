# I-118 — konfiguracja produkcyjna i hardening

I-118 ukończono i zweryfikowano lokalnie 2026-11-16. Obowiązkowy wariant planu
obejmuje lokalny certyfikat developerski; publiczna domena i wdrożenie chmurowe
należą do opcjonalnego I-131. [Kryteria, przepływy i dowody](system-verification.md).
Nie odhaczono na tej podstawie późniejszych zadań wdrożeniowych I-130/I-131.

`docker-compose.prod.yml` nakłada się na główny Compose. Odrębny projekt
`nutriplan-prod` ma własne wolumeny i sieć; nie używaj dla niego `-p nutriplan`.
PostgreSQL i Redis nie publikują portów hosta. Adminer i Mailpit wymagają profilu
`development-tools` i również nie publikują portów. Wariant z dwoma plikami
udostępnia HTTP gatewaya tylko na loopback. Docelowy wariant HTTPS dodaje trzeci
plik, `docker-compose.tls.yml`, i usuwa port gatewaya.

Osiem aplikacji działa jako `node`, z readonly, tmpfs, `cap_drop: ALL`,
`no-new-privileges` i limitami pamięci/CPU. PostgreSQL i Redis mają osobne limity.
Własne obrazy otrzymują konkretny tag `NUTRIPLAN_RELEASE`; bazowe obrazy Node oraz
obrazy infrastruktury przypięto do digestów. Używany Node to 24.22.3/Alpine 3.24.
Wcześniejsza weryfikacja runtime porównywała warstwy z przypiętą bazą Node.
W I-130 lżejszy runtime porównuje warstwy przypiętego Alpine oraz hash pliku
Node z etapem budowania, który usuwa symbole ELF z przypiętego Node.

Jednorazowy kontener `migrations` wykonuje migracje siedmiu baz: pięciu przez
`prisma migrate deploy`, powiadomień i dostaw przez ich wersjonowane migratory.
Wszystkie aplikacje czekają na jego pomyślne zakończenie. Migrator także działa
jako `node`, z readonly i ograniczeniami; silnik Prisma jest pobierany przy
budowie obrazu. Ponowne uruchomienie migracji nie zmienia liczby zastosowanych
migracji, co sprawdzono na działającym systemie.

Powiadomienia domyślnie używają transportu `noop`: zdarzenia są obsługiwane,
a wiadomości otrzymują `SKIPPED`. SendGrid nie jest potrzebny do tego wariantu.
Po jego skonfigurowaniu można ustawić `PRODUCTION_EMAIL_TRANSPORT=sendgrid`.

## Przygotowanie i uruchomienie

Wymagane są Docker z Compose obsługującym `!reset`/`!override`, Node oraz
zależności repozytorium (`npm ci`).

```sh
cp .env.production.example .env.production
# Zastąp cztery placeholdery niezależnymi sekretami: openssl rand -hex 32.
# Ustaw konkretny NUTRIPLAN_RELEASE i origin frontendu HTTPS.
docker build -t nutriplan-tls-proxy:1.30.6-patched docker/nginx
node --import tsx scripts/create-local-tls.ts
```

Dla lokalnego HTTPS ustaw w prywatnym `.env.production`:

```dotenv
TLS_SERVER_NAME=localhost
TLS_CERTS_DIR=/home/pawli/projects/inzynierka/.tls/local
PRODUCTION_ALLOWED_ORIGINS=https://localhost
```

Origin musi odpowiadać rzeczywistemu adresowi frontendu. W ramach I-130 obraz
TLS buduje również frontend React i udostępnia go pod tym samym adresem co API.
[Aktualna instrukcja wdrożenia i backupu](../../docs/production.md). Uzupełnij też pola integracji
używanych przy zwykłym uruchomieniu (np. klucz testowy Stripe, sekret webhooka,
adresy powrotu i ORS; nazwy w `.env.example`). `.env.production` nie dziedziczy
wartości z deweloperskiego `.env`.

```sh
node --import tsx scripts/validate-production-compose.ts --tls
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml build
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml up -d --wait
curl --cacert .tls/local/fullchain.pem https://localhost/health
```

Migracje wykonują się automatycznie przed startem aplikacji. Błąd migracji blokuje
ich uruchomienie. Polecenie `up` pozostawia usługi uruchomione; zatrzymanie bez
usuwania danych:

```sh
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml down
```

`.env.production` i `.tls/` są ignorowane przez Git oraz wyłączone z kontekstu
budowania. Walidator kontroluje strukturę konfiguracji bez wypisywania env;
nie potwierdza ważności kluczy u dostawców. Inny plik można wskazać przez
`NUTRIPLAN_PRODUCTION_ENV_FILE`. [Certyfikat, odnowienie i proxy](tls.md).

## Powtarzalny test całego stosu

Test nie potrzebuje `.env.production`, prawdziwych kluczy ani SendGrid:

```sh
node --import tsx scripts/security-system-smoke.ts --build
```

Buduje własne wersjonowane obrazy i uruchamia osiem rzeczywistych aplikacji,
ich workery, prywatny PostgreSQL/Redis i Nginx. Tworzy odrębny projekt, wolumeny,
syntetyczne sekrety oraz certyfikaty. Domyślnie, bez `--build`, korzysta z lokalnych
obrazów aplikacji `:latest`, `nutriplan-postgres:16-patched`,
`nutriplan-migrations:local` i `nutriplan-tls-proxy:1.30.6-patched`; nadaje im
odrębne tagi testowego wydania. Te lokalne aliasy nie są tagami produkcyjnego Compose.

Zewnętrzny Stripe zastępuje izolowany serwer HTTPS używany przez rzeczywisty SDK;
ORS korzysta z istniejącego trybu mock, e-mail z noop. Prywatna sieć backendu
nie ma wyjścia do Internetu. Po teście, również po błędzie, skrypt sprząta własne
kontenery, sieci, wolumeny i pliki tymczasowe. Nie usuwa danych użytkownika.
Raport sukcesu zapisuje dopiero po pomyślnym sprzątaniu; błąd sprzątania oznacza
błąd testu. Bufor budowania i obraz pomocniczy Nginx mogą pozostać w Dockerze.

Raport trafia do `security/production/system-<timestamp>.json`; inną nową ścieżkę
ustawia `NUTRIPLAN_SYSTEM_OUTPUT`. Skrypt odmawia nadpisania istniejącego raportu.
[Pełny wynik](system-verified-2026-11-16.json),
[skan 14 obrazów i npm](system-dependency-check-2026-11-16.json).
