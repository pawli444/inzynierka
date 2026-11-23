# I-118 — HTTPS dla API

Dodano `docker-compose.tls.yml`, nakładany **po** głównym i produkcyjnym Compose.
W tym wariancie gateway nie publikuje żadnego portu. Nginx publikuje HTTP/HTTPS
(domyślnie 80/443), przekierowuje HTTP kodem 308 na skonfigurowaną nazwę serwera
i obsługuje TLS 1.2/1.3 oraz HSTS. Nie korzysta z nagłówka Host klienta do budowania
adresu przekierowania; niezgodny Host po HTTPS otrzymuje 421.

Nginx działa jako UID/GID 101, z readonly, tmpfs, bez capabilities, z
`no-new-privileges`, limitem 128 MiB/1 CPU i jednym workerem. Konfiguracja i skrypt
startowy są w obrazie. Obraz bazowy przypięto do digestu, a `libxslt` zaktualizowano
z 1.1.43-r3 do poprawionego pakietu, usuwając trzy High wskazane przez Trivy.
[Skan przed/po](nginx-vulnerability-check-2026-11-16.json).

## Certyfikat i konfiguracja

W prywatnym `.env.production` ustaw:

```dotenv
TLS_SERVER_NAME=api.twoja-domena.pl
TLS_CERTS_DIR=/etc/nutriplan/tls
```

Dla lokalnego wariantu obowiązkowego można utworzyć certyfikat developerski:

```sh
docker build -t nutriplan-tls-proxy:1.30.6-patched docker/nginx
node --import tsx scripts/create-local-tls.ts
```

Wtedy ustaw `TLS_SERVER_NAME=localhost`, a `TLS_CERTS_DIR` na absolutną ścieżkę
`.tls/local`. Certyfikat ma SAN localhost/127.0.0.1 i ważność 7 dni; klient ufa mu
przez jawne wskazanie CA, np. `curl --cacert .tls/local/fullchain.pem`.
Przeglądarka bez dodania go do lokalnego magazynu zaufania zgłosi brak zaufania.
Generator odmawia nadpisania istniejącego katalogu. Nowy certyfikat można
wygenerować do innego katalogu, sprawdzić i przełączyć ścieżkę w prywatnym env.
[Weryfikacja generatora](local-certificate-check-2026-11-16.json).

Dla publicznej domeny katalog musi zawierać **istniejące** `fullchain.pem` oraz
`privkey.pem` od zaufanego wystawcy, ważne dla tej nazwy. Są montowane tylko
do odczytu. Proces z grupą 101
musi móc przejść przez katalog i odczytać klucz, np. katalog `root:101` z trybem
0750, klucz `root:101` 0640, publiczny certyfikat 0644. Nie ustawiaj klucza jako
czytelnego dla wszystkich. Lokalny katalog `.tls/` wykluczono z Git i kontekstu
budowania; dla wdrożenia zalecana jest ścieżka poza repozytorium.

Nie ma automatycznego przejścia na HTTP ani generowania certyfikatu przy starcie.
Brak plików, brak dostępu lub niepoprawna konfiguracja powodują błąd startu.
Wystawienie/odnowienie certyfikatu, DNS i otwarcie portów serwera pozostają pracą
operatora; w tej sesji nie wykonywano tych działań na zewnętrznym środowisku.

```sh
node --import tsx scripts/validate-production-compose.ts --tls
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml build
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml run --rm --no-deps tls-proxy --check
```

Walidator sprawdza strukturę konfiguracji, nie ważność certyfikatu. `--check`
sprawdza odczyt i składnię konfiguracji Nginx, bez publikowania portów; nie
potwierdza zaufania przeglądarki ani aktualności certyfikatu. Sprawdź daty i nazwę
np. `openssl x509 -in /etc/nutriplan/tls/fullchain.pem -noout -dates -checkhost api.twoja-domena.pl`.
Migracje przy pełnym uruchomieniu wykonuje kontener `migrations` przed startem aplikacji.
Po odnowieniu plików certyfikatu przeładuj Nginx (`docker compose` z tymi samymi
trzema plikami i env, `kill -s HUP tls-proxy`).

## Adres klienta i zaufanie do proxy

Sieć `tls-edge` łączy Nginx z gatewayem; Nginx nie jest podłączony do sieci baz.
Adres Nginx jest stały (`172.30.252.2`), podobnie adres gatewaya (`172.30.252.3`);
zapobiega to zajęciu adresu proxy przez dynamiczne przydzielanie IP. Gateway ufa
nagłówkom wyłącznie od bezpośredniego adresu Nginx. `TLS_PROXY_IP`,
`TLS_GATEWAY_IP` i `TLS_EDGE_SUBNET` można zmienić razem, jeśli podsieć koliduje
z inną siecią hosta. Oba adresy muszą być różne i należeć do wybranej podsieci.

Gateway domyślnie nadal nie ufa żadnemu proxy. `TRUSTED_PROXY_IPS` przyjmuje
konkretne adresy IP; odrzuca CIDR, nazwy DNS i wildcardy. Nginx nadpisuje
`X-Forwarded-For` adresem połączenia i `X-Forwarded-Proto` wartością HTTPS, usuwa
podrobione nagłówki ról i tokenu serwisowego. Gateway przekazuje dalej zweryfikowany
adres i protokół. Chroni to limit anonimowego ruchu przed współdzieleniem jednego
licznika przez wszystkich klientów proxy.

Testowana topologia to klient → Nginx → gateway. Dodatkowy load balancer wymaga
osobnej konfiguracji zaufania. Obecny wariant produkcyjny buduje i serwuje
frontend w ramach I-130; osobny obraz `docker/nginx/Dockerfile` pozostaje
wariantem samego proxy API dla wcześniejszych testów transportu.

## Publiczny certyfikat — opcjonalne I-131

Po skonfigurowaniu DNS własnej domeny i udostępnieniu portu 80 można użyć
zainstalowanego na hoście Certbota w trybie standalone. Na czas wystawiania
i odnowień port 80 musi być wolny, więc ten wariant wymaga okna serwisowego
i zatrzymania `tls-proxy`. Przykład dla domeny zastępczej:

```sh
sudo certbot certonly --standalone -d nutriplan.twoja-domena.pl
sudo install -d -o root -g 101 -m 0750 /etc/nutriplan/tls
sudo install -o root -g 101 -m 0644 /etc/letsencrypt/live/nutriplan.twoja-domena.pl/fullchain.pem /etc/nutriplan/tls/fullchain.pem
sudo install -o root -g 101 -m 0640 /etc/letsencrypt/live/nutriplan.twoja-domena.pl/privkey.pem /etc/nutriplan/tls/privkey.pem
```

Ustaw domenę w `TLS_SERVER_NAME`, origin frontendu i adresy powrotu Stripe,
a następnie uruchom proxy. Po odnowieniu Certbotem skopiuj nowe pliki
z tymi samymi prawami i uruchom proxy ponownie. Do automatyzacji służą
pre/post/deploy hooks Certbota; post hook musi wznowić proxy również wtedy,
gdy odnowienie się nie powiedzie. Przetestuj konfigurację `certbot renew --dry-run`
w oknie serwisowym. Nie montuj samych symlinków `live/` bez ich celów.
Nie instalowano tutaj Certbota, harmonogramu odnowień ani publicznego certyfikatu.
[Instrukcja Certbota i hooków](https://eff-certbot.readthedocs.io/en/stable/using.html#automated-renewals).

## Powtarzalny test lokalny

```sh
docker compose build api-gateway
docker build -t nutriplan-tls-proxy:1.30.6-patched docker/nginx
node --import tsx scripts/security-tls-smoke.ts
```

Skrypt tworzy prywatną sieć i własne kontenery: Nginx, rzeczywisty gateway,
Redis oraz kontrolowany upstream. Generuje jednodniowy certyfikat tylko dla
localhost w katalogu tymczasowym; klient sprawdza go za pomocą jawnie wskazanego
CA, bez wyłączania walidacji certyfikatów. Nie używa `.env` użytkownika ani
zewnętrznych dostawców. Sprząta własne kontenery, sieć i pliki również po błędzie;
błąd sprzątania kończy wykonanie niepowodzeniem.

[Raport HTTPS](tls-check-2026-11-16.json) potwierdza negocjację TLS 1.2/1.3,
odrzucenie niezaufanego certyfikatu, przekierowanie na stałą nazwę, odmowę obcego
Host, zachowanie dokładnych bajtów i nagłówka podpisu webhooka, HSTS oraz nagłówka
cookie Secure/HttpOnly. Porównano IP z logiem połączenia Nginx i rzeczywistym
licznikiem Redis; podrobiony adres ani adres proxy nie mają tego licznika.
Sprawdzono też limit body (413), readonly gatewaya i ograniczenia Nginx.

[Walidacja Compose](tls-config-check-2026-11-16.json) używa syntetycznych sekretów.
[Audyt zależności i obrazów](tls-dependency-check-2026-11-16.json) obejmuje teraz
13 obrazów, z nowym proxy. Skanowanie sekretów nadal obejmuje treść szablonów;
kontrola nazw dopuszcza dwa zatwierdzone szablony `.env.example` i `.env.production.example`.

To wcześniejszy test samego transportu i gatewaya z kontrolowanym upstreamem.
Późniejszy [test całego systemu](system-verified-2026-11-16.json) uruchomił wszystkie
osiem rzeczywistych aplikacji i workery z readonly oraz przeszedł logowanie,
optymalizację, zamówienie, płatność i dostawę. Obrazy bazowe zostały przypięte
oraz zweryfikowane runtime. [Zamknięcie kryteriów I-118](system-verification.md)
dotyczy lokalnego certyfikatu, zgodnie z obowiązkowym zakresem planu. Publiczna
domena i certyfikat internetowy pozostają opcjonalnym I-131.

Dokumentacja: [Nginx TLS](https://nginx.org/en/docs/http/ngx_http_ssl_module.html),
[proxy headers](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header).

Przy wcześniejszym teście transportu przeszły: 428 testów jednostkowych, 8 integracyjnych testów limitów,
lint i TypeScript. [Próba sprzątania po wymuszonym błędzie](tls-cleanup-check-2026-11-16.json)
potwierdza brak pozostawionych kontenerów i sieci.
