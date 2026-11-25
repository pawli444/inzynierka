# I-126 — metryki usług i lokalny monitoring

Ukończono 2026-11-18. Pełny zestaw: 858 testów w 88 zestawach, 64/64
endpointy API; TypeScript i lint przeszły. Końcowy smoke z monitoringiem:
200 żądań, 40 planów, 320/320 sprawdzeń, zero błędów i prób wyjścia do
zewnętrznych dostawców. Potwierdzono 8/8 targetów, dziewięć paneli, zdrowie
datasource i osiem ramek danych pobranych przez API Grafany. Nie wykonano
testu interfejsu przeglądarkowego Grafany. Wszystkie środowiska usunięto;
pozostawiono 11 istniejących wolumenów danych deweloperskich.

- [Dane z Prometheus](reports/i126/observability.json),
  [zestawienie weryfikacji](reports/i126/validation.json),
  [pełny raport testów](reports/nutriplan-tests-38799f59.json).
- Wykres z okresu k6: [PNG](reports/i126/k6-observability.png),
  [SVG](reports/i126/k6-observability.svg).
- [Dashboard JSON](../docker/observability/grafana/dashboards/nutriplan.json).

Wszystkie osiem aplikacji używa wspólnego modułu `libs/common/src/metrics.ts`,
ale każda instancja aplikacji ma osobny rejestr. Klient to
`@prometheus-io/client@0.16.1`, oficjalny następca wycofanego pakietu
`prom-client` z planu. Zależność i obrazy monitoringu są przypięte do wersji;
obrazy Prometheus/Grafana także do digestów.

## Uruchomienie

Wymagana jest działająca aplikacja oraz istniejący `SERVICE_TOKEN` w `.env`.
SendGrid i dodatkowe klucze API nie są potrzebne.

```sh
npm run observability:setup
docker compose --profile observability up -d prometheus grafana
```

Grafana: `http://localhost:3000`, użytkownik `admin`. Hasło jest w lokalnym
pliku `.observability/grafana-password`; skrypt nie wypisuje go do logów.
Prometheus: `http://localhost:9090`. Porty są przypisane wyłącznie do loopback;
opcjonalne `GRAFANA_PORT` i `PROMETHEUS_PORT` zmieniają ich wartości.
Dashboard **NutriPlan — usługi i generowanie planów** jest provisionowany
automatycznie w folderze NutriPlan. Jego UID to `nutriplan-overview`.

Skrypt tworzy katalog sekretów z prawami 0700 i osobne pliki montowane do
kontenerów. Ponowne wykonanie zachowuje hasło Grafany i aktualizuje kopię
tokenu usługowego. Po zmianie tokena odtwórz kontener Prometheus:
`docker compose --profile observability up -d --force-recreate prometheus`.
Katalog jest wyłączony z Git i kontekstu Docker. Nie kopiuj go do repozytorium.

Wyłączenie monitoringu bez ruszania aplikacji i baz:

```sh
docker compose --profile observability stop prometheus grafana
```

Profil nie uruchamia się przy zwykłym `docker compose up`. Prometheus
przechowuje najwyżej 24 h danych z limitem TSDB 128 MB; ma limit RAM 256 MiB
i CPU 0,5. Grafana ma limit RAM 512 MiB i CPU 1. Dane monitoringu mają własne
wolumeny. Nie należy używać globalnego `down --volumes` do sprzątania monitoringu.

## Dostęp i znaczenie metryk

`GET /metrics` wymaga `Authorization: Bearer <SERVICE_TOKEN>`. Brak tokena
w konfiguracji także zamyka dostęp. Odczyt bazy następuje dopiero po sprawdzeniu
tokenu. Prometheus pobiera go z montowanego pliku. Nie dodano publicznej trasy
przekazującej metryki przez API gateway ani Nginx.

| Metryka | Znaczenie |
|---|---|
| `nutriplan_http_requests_total` | zakończone odpowiedzi, według usługi, metody, zadeklarowanej trasy i statusu |
| `nutriplan_http_request_duration_seconds` | histogram czasu ściennego HTTP, wraz z middleware i I/O |
| `nutriplan_http_errors_total` | odpowiedzi 4xx i 5xx |
| `nutriplan_solver_duration_seconds` | czas ścienny każdej próby optymalizatora, według algorytmu, wariantu modelu i statusu |
| `nutriplan_outbox_events` | liczba zdarzeń PENDING/PUBLISHED/DEAD w lokalnym outboxie producenta |
| `nutriplan_outbox_collection_success` | poprawność bieżącego odczytu outboxa; 0 przy awarii bazy |

Outbox mierzą users, menu, recommendations, orders, payments i delivery.
Gateway oraz notifications nie produkują lokalnego outboxa, więc nie emitują
fikcyjnych zer. Błąd odczytu daje NaN oraz wskaźnik poprawności 0; metryki
wracają po odzyskaniu bazy. Nie zmienia to retry, publikacji ani potwierdzania
zdarzeń. Odczyt odbywa się podczas scrape, bez nowego workera lub timera.

Etykiety nie zawierają URL z identyfikatorami, query stringów, JWT, emaili,
treści żądań ani komunikatów błędów. Nieznana trasa ma etykietę `_unmatched`,
a gateway stosuje stały prefiks usługi z `/*`. Healthchecki i scrape są
pomijane w statystykach HTTP. Metryki liczą zakończone odpowiedzi serwera:
timeout klienta k6 nie musi odpowiadać błędowi HTTP zarejestrowanemu przez
serwer, który może dokończyć pracę później.

Czas solvera w Prometheus zawsze jest czasem ściennym całej próby. Nie
wykorzystuje heterogenicznego `solveTimeMs` ze starszych modeli; wyklucza
oczekiwanie w kolejce HTTP. Jednostką histogramów są sekundy. Dashboard
wylicza p50/p95/p99 przez `histogram_quantile`: to przybliżenia z kubełków,
nie identyczne percentyle jak bezpośredni pomiar żądań k6.

## Alerty

Prometheus pokazuje alerty pod `http://localhost:9090/alerts`. Próg to ponad
5% odpowiedzi HTTP 5xx lub p95 powyżej 1 s dla danej usługi. Każdy warunek
jest liczony na podstawie ostatnich 5 minut. Alert wymaga 5 minut
nieprzerwanego przekroczenia progu.
Alerty są widoczne w Prometheusie. Profil lokalny nie wysyła powiadomień.

## Weryfikacja

```sh
npm run test:load -- --scenario smoke --observability
```

Ta opcja uruchamia prawdziwe osiem entrypointów i k6 z osobnymi, tymczasowymi
Prometheus/Grafana. Nie odczytuje `.env`, nie używa danych deweloperskich,
nie publikuje portów i nie wymaga prawdziwych dostawców. Dane sidecarów są
w tmpfs. Runner sprawdza osiem targetów `up`, provisionowanie dziewięciu
paneli, zdrowie datasource oraz osiem ramek danych pobranych przez API
Grafany. Pobiera też rzeczywiste szeregi czasowe wszystkich paneli z okresu k6.
Wynik `observability.json` powstaje obok raportu k6; kontenery i dane są usuwane.

To kontrola funkcjonalna monitoringu, a nie ponowienie badania I-125. Wersja
aplikacji mierzona w I-125 nie zawierała tej instrumentacji. Okna `rate` w
krótkiej kontroli mają 30 s: początek wykresu może obejmować także końcówkę
przygotowania fixture. Brak ruchu w usłudze nie oznacza jej awarii; osobny
panel dostępności opiera się na `up`.

Odtworzenie wykresu z zapisanych surowych danych:

```sh
.venv-benchmark/bin/python scripts/report-observability.py \
  testing/load-results/i126-20261118-final/observability.json --output testing/reports/i126
```

Alerty były opcjonalne w I-126 i nie zostały zaimplementowane. Progi błędów
klienckich i serwerowych wymagają rozdzielenia przed włączeniem powiadomień.

Źródła konfiguracji: [klient Prometheus](https://github.com/prometheus/client_js),
[scrape i uwierzytelnianie](https://prometheus.io/docs/prometheus/latest/configuration/configuration/),
[provisionowanie Grafany](https://grafana.com/docs/grafana/latest/administration/provisioning/).
