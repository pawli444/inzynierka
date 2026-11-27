# I-117 - zależności, historia Git i obrazy

Data: 2026-11-16. **Zadanie pozostaje częściowe.** Końcowy lokalny audyt przeszedł: **0 High/Critical we wszystkich 12 obrazach**
i w zależnościach npm, bez nierozstrzygniętych znalezisk sekretów. Otwarte są
ustawienia GitHuba, rotacja kluczy i wyłączona bramka CI.

Dowody:

- [Końcowy wynik audytu](dependencies/audit-patched-2026-11-16.json): wersje narzędzi i bazy CVE,
  identyfikatory obrazów, znaleziska, status Git/npm i wynik bramki.
- [Wcześniejszy niezaliczony audyt](dependencies/audit-2026-11-16.json) zachowano jako dowód przed naprawą obrazów pomocniczych.
- [Obrazy przed zmianą](dependencies/images-before.json).
- [Próby uruchomienia ośmiu obrazów aplikacji](dependencies/runtime-patched-2026-11-16.json).
- [Przegląd pięciu fałszywych alarmów Gitleaks](dependencies/gitleaks-review.json).
- [Próby poprawionego Adminera i helpera PostgreSQL](dependencies/infrastructure-smoke-2026-11-16.json).

## Wyniki

Kontrola lokalna z 26 listopada objęła 119 commitów i zależności npm. Gitleaks
zgłosił trzy sumy SHA-256 i historyczną atrapę klucza w teście instalacji.
Sumy odtworzono z plików w tych samych commitach. Atrapę zweryfikowano
w skrypcie testu bez wywołań Stripe. Po zapisaniu czterech dokładnych wyjątków
skan dał zero nierozstrzygniętych wpisów i zero prywatnych plików `.env`
w historii. `npm audit` zwrócił 29 Moderate, 0 High i 0 Critical. Wyniki
skanu obrazów poniżej pochodzą z 16 listopada.

`npm audit --audit-level=high`: **0 High, 0 Critical**, 27 Moderate, 3 Low.
Niższe poziomy pozostają widoczne w raporcie; nie uruchamiano automatycznego
`npm audit fix --force` ani sugerowanych przez npm zmian głównych wersji.

Gitleaks 8.30.1 przeskanował pełną dostępną historię `--all` w niespłyconym
repozytorium (72 dostępne commity). Wynik po przeglądzie: **0 nierozstrzygniętych
znalezisk**. Surowy przebieg zgłosił pięć wartości syntetycznych: trzy frazy JWT
w testach, atrapę klucza Stripe używaną lokalnie do podpisywania webhooków oraz
historyczny przykład żądania logowania. Wyjątki w `.gitleaksignore` obejmują
wyłącznie konkretne fingerprinty: commit, plik, regułę i linię. Nie wyłączają
całych katalogów ani reguł. Raport przeglądu nie zawiera wartości sekretów.

Przegląd nazw plików we wszystkich commitach nie wykazał `.env` ani jego wariantów
konfiguracyjnych; dozwolone są wyłącznie zatwierdzone szablony `.env.example` i `.env.production.example`.
To weryfikacja historii dostępnej przez lokalne refs, nie usuniętych obiektów,
zewnętrznych kopii ani sekretów wklejonych poza repozytorium.

Trivy 0.76.2, baza z 2026-11-16 13:03 UTC, skaner `vuln`, próg High/Critical:

| Zakres                          | High przed | Critical przed | High po | Critical po |
| ------------------------------- | ---------: | -------------: | ------: | ----------: |
| Osiem obrazów aplikacji łącznie |         48 |              0 |   **0** |       **0** |
| PostgreSQL 16 Alpine            |         44 |              1 |       0 |           0 |
| Redis 7 Alpine                  |          0 |              0 |       0 |           0 |
| Adminer 4 → 6.3.0               |         64 |              1 |       0 |           0 |
| MailHog → Mailpit               |       1481 |            109 |       0 |           0 |

Liczby oznaczają wystąpienia podatności w pakietach/binariach. MailHog ma
94 unikalne identyfikatory CVE; biblioteka standardowa Go występuje w wielu
binariach, dlatego 1590 wystąpień nie oznacza 1590 różnych CVE. Skan zależności
nie potwierdza osiągalności każdej podatnej funkcji przez sieć.

## Wykonane poprawki

W każdym z ośmiu obrazów aplikacji znaleziono te same sześć High: dwa wpisy
`brace-expansion` 5.0.9 i cztery `undici` 6.28.0, dostarczane przez **globalny npm**
w bazowym obrazie Node. Nie były to zależności aplikacji wykazane przez npm audit.

Obrazy uruchomieniowe nie potrzebują globalnego npm/npx: ich CMD używa lokalnego
tsx i Node. Usunięto globalne npm/npx z końcowego systemu plików. W obrazach
wieloetapowych npm nadal pozostaje w etapie instalacji zależności i generowania
Prisma. Dwa obrazy jednoetapowe usuwają go po `npm ci`.

Po przebudowie sprawdzono wszystkie osiem obrazów: brak globalnego npm/npx,
import rzeczywistego modułu aplikacji, wykonanie lokalnego tsx, UID 1000, a następnie
ponowny skan High/Critical. Próby wykonano bez sieci. Nie są one pełnym testem
uruchomienia wszystkich kontenerów ze skonfigurowanymi dostawcami.
Polecenia administracyjne npm wykonuje się z repozytorium na hoście.

Zaktualizowano Adminera do 6.3.0, a w obrazie `nutriplan-adminer:6.3.0-patched`
zaktualizowano `libpq` do 18.7-r0. Po instalacji pakietu obraz wraca do użytkownika
`adminer`. Strona HTTP zwraca 200, sterownik `pdo_pgsql` jest dostępny.

W obrazie `nutriplan-postgres:16-patched` pozostaje oficjalny PostgreSQL 16.
Podmieniono wyłącznie helper `gosu` na tę samą wersję 1.19, skompilowaną Go 1.27.4.
Zachowano oryginalny entrypoint i sposób inicjalizacji bazy. Zweryfikowano wersję
helpera i zmianę użytkownika na UID 70, następnie start pustej bazy, migracje
oraz pełny zestaw integracji. Oba Dockerfile są w `docker/`, a obrazy bazowe
przypięto do digestów.

MailHog 1.0.1 zastąpiono obrazem Mailpit 1.33.1 przypiętym do digestu. SMTP nadal
korzysta z portu 1025, podgląd z 8025. Zachowano nazwy usług `mailhog`/`mailhog-test`,
zmienne portów i `EMAIL_TRANSPORT=mailhog`, aby istniejące lokalne `.env` działały
bez zmian. Wartość `mailhog` pozostaje zgodnościową nazwą transportu SMTP w API
oraz zapisanych rekordach. Nowe testy odczytują wiadomości przez rzeczywiste API
Mailpit; sprawdzają odbiorcę, reset hasła, Message-ID i multipart tekst/HTML.
SendGrid nie jest wymagany.

Identyfikatory faktycznie przeskanowanych obrazów są zapisane w raportach.
Końcowy raport ma `workspaceDirty: true`, ponieważ wykonano go przed commitem
poprawek infrastruktury. Raporty wcześniejszych niezaliczonych przebiegów pozostają
niezmienionymi dowodami; końcowy wynik należy odczytywać z `audit-patched-2026-11-16.json`.

## Otwarte problemy i dalsze działania

- Moderate/Low npm wymagają osobnego przeglądu, w tym bibliotek CSV i routera.
- Przygotowano `.github/dependabot.yml`: cotygodniowe aktualizacje npm, limit
  pięciu PR, grupowanie drobnych aktualizacji zależności deweloperskich, bez auto-merge.
  Faktycznej pracy bota po stronie GitHuba nie zweryfikowano w tym lokalnym audycie.
- GitHub secret scanning i rotacja kluczy u dostawców pozostają niezweryfikowane.
- CI i bramka blokująca merge pozostają wyłączone zgodnie z decyzją użytkownika.
  Nie utworzono ani nie włączono workflowa GitHub Actions.

Lokalne kryterium zera High/Critical w całym zestawie obrazów i zależności jest spełnione.
Cały I-117 pozostaje częściowy ze względu na wymienione punkty zewnętrzne.
Nie oznaczono też wykonania I-118 na podstawie tego audytu.

## Powtórzenie

```sh
npm run security:tools
npm run security:dependencies
docker compose build
docker compose pull redis mailhog
npm run security:images:smoke
npm run security:dependencies -- --images
```

Instalator Linux x86_64 pobiera przypięte Gitleaks 8.30.1 i Trivy 0.76.2,
weryfikuje SHA-256 i zapisuje je w cache użytkownika. `GITLEAKS_BIN` i `TRIVY_BIN`
pozwalają wskazać własne binaria; `TRIVY_CACHE_DIR` wybiera cache Trivy.
Nie instaluje niczego globalnie ani nie zmienia konfiguracji konta GitHub.

Domyślne raporty mają nowe nazwy. `NUTRIPLAN_DEPENDENCIES_OUTPUT` oraz
`NUTRIPLAN_IMAGE_SMOKE_OUTPUT` pozwalają podać własny **nowy** plik; nadpisanie
istniejącego jest zabronione. Lista obrazów jest w `container-targets.json`.
Skan wiąże tag z identyfikatorem obrazu, po czym skanuje ten identyfikator.
Obrazy są skanowane kolejno, ponieważ współdzielony cache Trivy ma blokadę.

Polecenie bez `--images` sprawdza historię i npm; jego wynik nie oznacza zaliczenia
skanu obrazów. Wariant z `--images` kończy się niepowodzeniem przy dowolnym
High/Critical. Brak raportu, błąd narzędzia lub niespójność wyniku również nie
mogą dać wyniku pozytywnego. Trzy testy regresyjne sprawdzają te ścieżki błędów.

Po zmianach przeszły: lint, TypeScript, 403 testy jednostkowe i wszystkie
224 testy integracyjne. Kontenery testowe usunięto po weryfikacji.

Dokumentacja narzędzi: [Gitleaks](https://github.com/gitleaks/gitleaks),
[Trivy - obrazy](https://trivy.dev/docs/latest/target/container_image/),
[oficjalne wydania Adminera](https://github.com/docker-library/official-images/blob/master/library/adminer).
