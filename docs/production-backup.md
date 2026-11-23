# Kopia i odtworzenie NutriPlan (I-130)

Polecenia wymagają Linuxa, Node.js 24, działającego Docker Engine z Compose V2 oraz dostępu do demona Docker. Skrypt korzysta z bazowego, produkcyjnego i TLS-owego pliku Compose. Wskaż ten sam projekt i plik środowiska, z którymi wdrożono wydanie. Odtworzenie wymaga lokalnych obrazów PostgreSQL tego wydania i Redis 7 z digestem z produkcyjnego Compose.

## Wykonanie kopii

```sh
node scripts/production-backup.ts backup \
  --project nutriplan-prod --env-file /etc/nutriplan/nutriplan-prod.env \
  --directory /var/backups/nutriplan/nutriplan-prod
```

Standardowe wyjście zawiera ścieżkę gotowej migawki. Proces odczytuje działające kontenery projektu po etykietach Compose i sprawdza właściciela obu wolumenów. Zatrzymuje najpierw gateway, następnie pozostałe działające serwisy aplikacyjne. W tym oknie HTTPS może zwracać 502, a wywołania aplikacji trzeba ponowić. Administrator powinien wstrzymać zewnętrznych klientów zapisujących bezpośrednio do PostgreSQL lub Redis. Migrator i Adminer muszą być wyłączone. Po zakończeniu odczytu, także w razie błędu, skrypt uruchamia wcześniej działające kontenery. Ich gotowość można sprawdzić przez `docker compose … ps`.

Kopia obejmuje siedem baz aplikacyjnych w formacie `pg_dump -Fc` i pełny RDB z `SAVE` dla Redis, w tym grupy konsumentów, wpisy oczekujące i czasy wygaśnięcia. Czas wygaśnięcia kluczy Redis biegnie również podczas przechowywania kopii. W przypadku operacji trwających w chwili zatrzymania aplikacji wznowienie dostarczania zdarzeń podlega zwykłym zasadom ponowień aplikacji. Manifest podaje projekt, czas UTC, wersje silników, identyfikatory obrazów, nazwy plików, liczby bajtów i sumy SHA-256. Skrypt publikuje katalog atomowo po zakończeniu wszystkich zrzutów. Katalog ma prawa 0700, pliki 0600. Dane biznesowe w archiwach są jawne. Umieść archiwa na szyfrowanym nośniku i kopiuj ukończone katalogi na odrębny nośnik zgodnie z lokalną retencją. Oddzielnie zachowaj plik środowiska, klucze TLS i obrazy danego wydania.

## Odtworzenie

```sh
node scripts/production-backup.ts restore \
  --project nutriplan-restore-proba01 --env-file /etc/nutriplan/nutriplan-prod.env \
  --directory /var/backups/nutriplan/nutriplan-prod/IDENTYFIKATOR-MIGAWKI
```

Wybierz nową nazwę z prefiksem `nutriplan-restore-`. Skrypt wymaga osobnego, dotąd pustego projektu, sprawdza sumy archiwów przed utworzeniem kontenerów i zakłada wolumeny tego projektu. Przed importem sprawdza etykiety i montowania oraz potwierdza puste bazy. Przywraca każdą bazę w transakcji i instaluje RDB jako bazę wieloczęściowego AOF Redis 7. Obie bazy pozostają uruchomione, bez opublikowanych portów. Włączaj aplikacje dopiero po sprawdzeniu danych. Przy równoległym uruchomieniu pełnego środowiska dobierz wolne porty HTTP/HTTPS i osobną podsieć TLS w pliku środowiska kopii oraz właściwy origin i adresy powrotu. Dla niestandardowego portu HTTPS wchodź bezpośrednio na `https://NAZWA:PORT`: przekierowanie HTTP celuje w standardowy port 443. Automatyczny restore uruchamia tylko PostgreSQL i Redis, więc nie zajmuje portów HTTP/HTTPS.

Po błędzie importu skrypt pozostawia odizolowany projekt do diagnostyki. Kolejną próbę wykonaj pod nową nazwą. Po akceptacji danych albo porzuceniu próby usuń wyłącznie zasoby konkretnego próbnego projektu:

```sh
docker compose -p nutriplan-restore-proba01 --env-file /etc/nutriplan/nutriplan-prod.env \
  -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.tls.yml down -v
```

Blokada `nutriplan-data-lock-NAZWA_PROJEKTU` na hoście Docker wyklucza drugą operację na tym samym projekcie. Twarde zakończenie procesu lub awaria hosta mogą pozostawić blokadę i zatrzymane aplikacje. Po sprawdzeniu, że operator i timer zakończyli pracę, zweryfikuj stan usług oraz etykietę `nutriplan.backup.lock` kontenera blokady. Uruchom wymagane aplikacje i usuń wyłącznie potwierdzoną osieroconą blokadę przez `docker rm -v IDENTYFIKATOR`.

## Harmonogram systemd

Jednostka wykonuje kopię codziennie o 03:15 czasu lokalnego hosta. `Persistent=true` pozwala nadrobić pominięte uruchomienie po włączeniu maszyny. Maksymalny planowy odstęp między kopiami wynosi dobę. Dobierz godzinę do okna serwisowego i monitoruj ostatnie udane wykonanie. Szablon zakłada repozytorium w `/opt/nutriplan`, Node.js 24 w systemowym `PATH` jednostki, konto techniczne `nutriplan` z dostępem do grupy `docker` i do odczytu odpowiedniego pliku w `/etc/nutriplan`. Dostęp do demona Docker daje temu kontu uprawnienia administracyjne na hoście.

```sh
sudo install -d -m 0700 -o nutriplan /var/backups/nutriplan/nutriplan-prod
sudo install -m 0644 docker/backup/nutriplan-backup@.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nutriplan-backup@nutriplan-prod.timer
systemctl list-timers 'nutriplan-backup@*'
journalctl -u nutriplan-backup@nutriplan-prod.service
```

## Próba odtworzeniowa

```sh
node scripts/production/test-backup.ts
```

Test wymaga lokalnych obrazów `nutriplan-postgres:16-patched` i przypiętego Redis. Tworzy dwa losowo nazwane projekty ze świeżymi wolumenami i syntetycznym środowiskiem. Porównuje rekord w każdej bazie, treść zdarzenia, grupę konsumentów z wpisem oczekującym, TTL w dodatkowej bazie Redis oraz zapis potwierdzenia po ponownym uruchomieniu Redis. Sprawdza odrzucenie podmienionej sumy kontrolnej i wcześniejszego projektu oraz stan dwóch kontenerów zastępujących aplikacje. Po próbie usuwa własne projekty i wolumeny. [Raport próby odtworzeniowej](../testing/reports/i130-backup.json).
