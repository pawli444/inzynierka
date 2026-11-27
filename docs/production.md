# Lokalne wydanie produkcyjne - I-130

Wariant obowiązkowy uruchamia aplikację na Dockerze, z lokalnym certyfikatem.
Publiczna domena i wdrożenie chmurowe należą do opcjonalnego I-131.
SendGrid pozostaje wyłączony (`PRODUCTION_EMAIL_TRANSPORT=noop`);
powiadomienia zapisują się jako `SKIPPED`, bez wysyłania wiadomości.

## Przygotowanie

Potrzebne są Docker Engine, Compose obsługujący `!reset` i `!override`,
Node 24, npm oraz OpenSSL. Budowanie wymaga dostępu do rejestrów obrazów
i npm. Nie wymaga lokalnego PostgreSQL ani Redis.

```sh
npm ci
cp .env.production.example .env.production
chmod 600 .env.production
```

W `.env.production` zastąp cztery placeholdery osobnymi wynikami
`openssl rand -hex 32`. Nie używaj projektu Compose `nutriplan`: jest przeznaczony
na środowisko developerskie. Domyślny projekt produkcyjny to `nutriplan-prod`,
z osobnymi wolumenami danych.

Wygeneruj lokalny certyfikat według [instrukcji TLS](../security/production/tls.md).
Narzędzie korzysta z małego obrazu pomocniczego do ustawienia praw dostępu:

```sh
docker build -t nutriplan-tls-proxy:1.30.6-patched docker/nginx
node --import tsx scripts/create-local-tls.ts
```

Ustaw prywatną konfigurację:

```dotenv
TLS_SERVER_NAME=localhost
TLS_CERTS_DIR=/bezwzgledna/sciezka/do/repo/.tls/local
PRODUCTION_ALLOWED_ORIGINS=https://localhost
NUTRIPLAN_RELEASE=2026.11.18-1
PRODUCTION_EMAIL_TRANSPORT=noop
STRIPE_SUCCESS_URL=https://localhost/orders/success
STRIPE_CANCEL_URL=https://localhost/orders/cancel
FRONTEND_URL=https://localhost
```

Plik nie dziedziczy kluczy z `.env`. Do zdrowego startu pełnego stosu wymagany
jest poprawny klucz testowy Stripe `sk_test_…`, nawet gdy jeszcze nie używasz
płatności. Sekret webhooka jest potrzebny do ich zakończenia. Dodaj także Groq
i ORS dla używanych integracji, według nazw w `.env.example`.
Brak Groq ogranicza czat, brak ORS wymaga jawnego `ORS_MOCK=true` na demonstracji.
Klucze dostawców nie trafiają do budowania frontendu; jego publiczna konfiguracja
to względne `/api/v1`.

## Budowanie i start

```sh
node --import tsx scripts/validate-production-compose.ts --tls
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml build
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml up -d --wait
curl --cacert .tls/local/fullchain.pem https://localhost/health
```

Wejdź na `https://localhost`. Certyfikat developerski wymaga lokalnego zaufania
lub wyjątku przeglądarki. HTTP przekierowuje na HTTPS. Nginx obsługuje pliki
frontendu, brakujące pliki `/assets/` zwracają 404, a trasy Reacta otrzymują
`index.html`. `/api` i `/health` trafiają do gatewaya. Pliki z hashem mają roczny
cache, dokument HTML wymaga ponownej walidacji.

PostgreSQL tworzy siedem baz ze skryptu wbudowanego w obraz. Kontener `migrations`
wykonuje migracje przed uruchomieniem aplikacji. Nie wystawia portu ani nie jest
stale działającym serwisem.

Osiem obrazów aplikacji ma wspólne manifesty, oddzielny etap generowania Prisma
i instalację zależności tylko wybranego workspace z `npm ci --omit=dev --legacy-peer-deps`.
Flaga dotycząca peer dependencies zapobiega instalowaniu opcjonalnych narzędzi
Prisma CLI i TypeScript z głównego lockfile. Runtime zawiera kod TypeScript
i `tsx`, zgodnie z obecnym sposobem uruchamiania workerów. Nie zawiera npm,
Prisma CLI, Jest, kompilatora TypeScript ani Playwright. Pozostawia tylko kompilator
Prisma dla PostgreSQL używany przez wygenerowanego klienta; usunięcie pozostałych
wariantów jest zabezpieczone sprawdzeniem wersji Prisma 7.10.1 i musi zostać
ponownie sprawdzone przy aktualizacji. Node pochodzi z przypiętego obrazu 24.22.3;
po usunięciu symboli ELF trafia do przypiętego Alpine 3.24.4 wraz z bibliotekami
C++ i certyfikatami CA. Test porównuje hash pliku Node z niezależnie zbudowanym
etapem tego samego Dockerfile. Frontend jest budowany
w osobnym etapie; finalny nginx zawiera tylko wynik budowania i konfigurację.

Aplikacje działają jako `node`, nginx jako UID 101, z readonly, ograniczonym tmpfs,
usuniętymi capabilities oraz limitami CPU/RAM. Restart to `unless-stopped`.
PostgreSQL i Redis mają własne limity i trwałe wolumeny; ich porty są niewidoczne
na hoście. Kod, inicjalizacja baz i frontend są w obrazach. Jedyny hostowy mount
w zwykłym wariancie TLS to katalog certyfikatu, tylko do odczytu. Nie montuje się
kodu ani katalogów danych z hosta.

Zatrzymanie zachowujące dane:

```sh
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml down
```

Nie dodawaj `--volumes` do tego polecenia przy zwykłym zatrzymaniu.
Obsługę kopii, harmonogram i bezpieczne odtworzenie opisuje
[instrukcja backupu](production-backup.md). Kopia obejmuje siedem baz **oraz Redis**,
z krótkim zatrzymaniem aplikacji na czas uzyskania spójnej migawki.

## Powtarzalna weryfikacja

```sh
node --import tsx scripts/security-system-smoke.ts --production --build
docker build -t nutriplan-postgres:16-patched docker/postgres
docker pull redis:7-alpine@sha256:57e4255cc971b1c8d6f8a6ca283ac01bc3ecdd914273ef6bfaede87aaecd6541
node scripts/production/test-backup.ts
```

Pierwszy test buduje obrazy i tworzy osobne sieci, puste wolumeny, lokalny
certyfikat i syntetyczne sekrety. Sprawdza rozmiary wszystkich ośmiu obrazów,
ograniczenia runtime, migracje, frontend/HTTPS i pełną ścieżkę biznesową.
Następnie wykonuje rzeczywisty backup aplikacji i porównuje dane biznesowe
odtworzone w kolejnym, nowym projekcie. Stripe zastępuje lokalny serwer HTTPS
obsługiwany przez prawdziwy SDK, ORS pracuje w trybie mock, e-mail używa noop.
To weryfikacja na świeżych zasobach Dockera na tym samym komputerze;
nie zastępuje próby na drugim fizycznym komputerze ani publicznego wdrożenia.

Drugi test sprawdza dodatkowo Redis Streams, grupy konsumenckie, PEL,
potwierdzenia i trwałość AOF po restarcie. Oba testy sprzątają własne zasoby.
Nie korzystają z prywatnych plików `.env` projektu.

Test budowania od zera na osobnym, pustym silniku Docker:

```sh
node scripts/production/cold-check.ts
```

Wymaga Linuxa, Node 24, Git, tar, Dockera i co najmniej 12 GiB RAM dostępnej
maszyny. Tworzy uprzywilejowany kontener z osobnym demonem Docker oraz siecią;
nie montuje socketu hosta ani jego kodu, zależności czy cache. Eksportuje bieżącą
wersję plików źródłowych bez prywatnych envów, certyfikatów i wygenerowanych plików.
W nowym środowisku instaluje Node/npm i zależności, buduje obrazy i uruchamia pełny
test produkcyjny. Magazyn obrazów ma osobny tmpfs 7 GiB; kontener ma limit
10 GiB RAM, 4 CPU i skończone timeouty operacji. Workspace ma tmpfs 2 GiB,
a demon dodatkowo niezależny limit życia 25 minut. Wrapper DinD przygotowuje
cgroups v2; przed budowaniem sprawdzane są rzeczywiste limity zagnieżdżonego
kontenera. Po teście narzędzie usuwa własny kontener
oraz sieć. Raporty JSON pozostają w `testing/reports`, logi w ignorowanym
`testing/load-results`. Środowisko współdzieli jądro hosta i służy testowaniu
zaufanego kodu repozytorium; nie stanowi osobnej maszyny wirtualnej.
