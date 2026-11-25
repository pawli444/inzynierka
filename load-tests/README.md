# I-124 — lokalne testy obciążeniowe k6

```bash
npm run test:load -- --scenario smoke
npm run test:load -- --scenario load
npm run test:load -- --scenario generate --vus 1
npm run test:load -- --scenario generate --vus 2
npm run test:load -- --scenario generate --vus 4
npm run test:load -- --scenario stress
npm run test:load -- --scenario spike
```

Wymagane: Node, Docker Compose, OpenSSL, lokalne obrazy aplikacji oraz środowisko
wykresów przygotowane przez `npm run benchmark:report:setup`. Zmienione źródła są
wykrywane przez porównanie SHA-256. `--build` buduje aktualne obrazy w osobnym
środowisku. Pobranie obrazów wymaga sieci; pomiar działa bez dostępu do Internetu.
Nie wymaga kluczy API ani `.env`. Workflow GitHub pozostają wyłączone.

| Profil   | Wykonanie                                       | Cel                                                                                   |
| -------- | ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| smoke    | 1 VU, 1 min                                     | logowanie → menu → plan 7×5 → akceptacja → zamówienie → płatność mock → potwierdzenie |
| load     | 2 min do 100 VU, 10 min plateau, 2 min zejścia  | CRUD bez solvera i logowania                                                          |
| generate | 1, 2 lub 4 VU, 3 min                            | rzeczywisty solver przez API                                                          |
| stress   | etapy 50/100/200/500 VU, 2 min plateau, zejście | granica wydajności CRUD                                                               |
| spike    | 10 → 1000 VU w 30 s, 30 s plateau, zejście      | nagły skok CRUD                                                                       |

VU to jeden wirtualny użytkownik. Warianty 2/4 mierzą nakładające się generacje
w modelu zamkniętym z sekundą przerwy, bez gwarancji rozpoczęcia w tej samej ms.
CRUD obejmuje menu, konto, odczyt i zapis profilu, dodanie/usunięcie adresu oraz
listę zamówień. Profil smoke rotuje cztery konta, składa zamówienia z nowymi
planami i płaci lokalnym mockiem Stripe. Sprawdza zmiany stanu `SUCCEEDED`
w płatnościach i `CONFIRMED` w zamówieniach. Raport porównuje liczbę obu stanów
z PostgreSQL i sprawdza brak połączeń do Stripe.

Żądania mają osobne tagi `workload=crud`, `generatePlan`, `auth` oraz `payment`.
Progi CRUD: p95 < 500 ms i p99 < 1000 ms; generacja ma oddzielny cel p95 < 3000 ms
w `generate.ts` dla 1 VU. Warianty 2/4 badają granicę i nie mają gwarancji 3 s.
Smoke sprawdza poprawność pełnej ścieżki i próg CRUD, bez
nakładania progu 500 ms na solver. W każdym profilu błędy HTTP < 1%, poprawne
sprawdzenia > 99%, zero błędów biznesowych. Nieudany próg kończy polecenie błędem;
JSON i wykres pozostają do analizy. Stress może poprawnie ujawnić przekroczenia.

Każdy profil uruchamia nowy projekt Docker: osiem prawdziwych usług, workerów,
migracje, PostgreSQL i Redis. K6 działa we wspólnej przestrzeni sieciowej proxy
TLS. Obie sieci są `internal`: bazy ani HTTP aplikacji nie są publikowane na
hoście. Przygotowanie danych używa HTTP w kontenerze gatewaya; pomiar przechodzi
przez HTTPS Nginxa. Testowy certyfikat jest akceptowany wyłącznie w k6.

Używany jest katalog **180 posiłków i 226 składników** z CSV. Pula kont zależy
od profilu: 4/100/1–4/500/1000, plus osobne konto pomocnicze. Wszystkie mają ten
sam jawny profil: mężczyzna, 80 kg, 180 cm, urodzony 1995-06-15, umiarkowana
aktywność, utrzymanie, 900 zł tygodniowo. To pomiar konkretnego profilu, nie
przegląd całej populacji. Identyfikatory klientów i posiłków są deterministyczne;
raport zapisuje hash CSV i znormalizowanego wejścia. Zdarzenia rejestracji i ich
projekcje są obsłużone przed pomiarem, aby zasiew nie tworzył sztucznego obciążenia.

Dla load/stress/spike przygotowujemy prawidłowe JWT, zamiast obciążać bcrypt na
starcie setek VU. Produkcyjny czas ważności **900 s pozostaje bez zmian**; tokeny
powstają tuż przed pomiarem. Najdłuższy profil ma 14 min + 30 s wygaszania.
Smoke loguje użytkownika przez prawdziwy endpoint w każdej iteracji.

Gateway i rekomendacje mają zwiększony limit 1 000 000 wyłącznie przy
`NODE_ENV=test`, `RATE_LIMIT_PROFILE=load` oraz poprawnym identyfikatorze
`nutriplan-load-<8 znaków hex>`. Produkcja i development odrzucają ten profil przy starcie.
W smoke serwis płatności działa w `NODE_ENV=test` z `STRIPE_MOCK=true`.
Produkcja odrzuca tę flagę przy starcie. Produkcyjne limity wynoszą nadal
100/15 min dla gatewaya oraz 10/h dla generacji; ich testy bezpieczeństwa są osobne.

`--cache cold` oznacza świeży Redis przed pomiarem, a nie opróżnienie buforów
Postgresa czy cache systemu operacyjnego. `--cache warm` wykonuje odczyt menu
i generacje dla rzeczywistych kont generatora przed pomiarem. Przygotowanie
i rozgrzewanie nie trafiają do statystyk k6. Telemetria raportuje zdarzenia cache
w oknie pomiaru. Nie zmieniamy budżetów solvera na potrzeby testu.

Smoke używa mocka płatności w procesie, a pozostałe profile mają lokalny
endpoint HTTPS dla Stripe SDK. ORS używa istniejącego mocka, e-mail ma transport
`noop`, a Groq jest wyłączony. W repozytorium
nie ma flagi `GROQ_MOCK` — nie traktujemy jej jako działającego przełącznika.
Hook `diagnostics_channel`, ładowany przed entrypointami ośmiu usług, liczy
próby HTTP do dostawców. Wynik z próbą wywołania zewnętrznego API jest odrzucany.
Nie ma eksportu do Grafana Cloud ani obciążania prawdziwego Stripe.

Wyniki znajdują się w ignorowanym `testing/load-results/<data>/`:

- `summary.json` — agregaty k6, RPS, per-endpoint p95/p99 i progi;
- `metadata.json` — CPU/RAM, dane, cache, sesje, konfiguracja solvera, audyt sieci;
- `runtime.json` — obrazy i limity CPU/RAM kontenerów, również gdy próg nie przejdzie;
- `system.json` — udane scenariusze i sprzątanie;
- `runner.json` — wynik całego polecenia;
- `endpoint-p95.png/.svg` — osobne osie CRUD, logowania i generacji.

Nie zapisujemy surowych próbek każdego żądania: wielominutowy test nie produkuje
gigabajtów trace. Po przebiegu usuwamy własne kontenery, wolumeny, sieci, pobrany
obraz k6 oraz cache budowania. Wolumeny aplikacji pozostają. Na WSL sprawdzamy
fizyczne wolne miejsce na C:, jak w [instrukcji sprzątania](../docs/development-disk-space.md).

Do szybkiego sprawdzenia dużego zasiewu i kontraktów służy:

```bash
npm run test:load -- --scenario spike --verify
```

Przygotowuje 1000 kont, ale wykonuje **tylko jedną iterację CRUD i dwie generacje**
na trzech VU. `verificationOnly=true` w raporcie. Nie zalicza testu 1000 VU ani
pełnego profilu stress. Pełne pomiary i porównanie przed/po należą do I-125.
