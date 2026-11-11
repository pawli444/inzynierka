# I-047 — cache puli i awaria Redis

2026-11-11, Linux/WSL2, Intel Core i5-12450H, 12 logicznych CPU, 16 GB RAM,
Node 24.21.0, PostgreSQL 16 i Redis 7 w Dockerze. Test `plans.integration.test.ts`,
przypadek `measures cold/hit`: rzeczywiste HTTP aplikacji, baza, Redis i zapis
planu; kontrolowane odpowiedzi users/menu, syntetyczny katalog 300 pozycji,
algorytm GREEDY. Dwa żądania rozgrzewkowe, potem trzy pary cold/hit, jedno
żądanie naraz. Przed cold usuwano wyłącznie cache danego użytkownika.

| Para | Bez cache [ms] | Trafienie [ms] |
| --- | ---: | ---: |
| 1 | 40,8078 | 37,1715 |
| 2 | 45,2672 | 49,0924 |
| 3 | 45,8373 | 32,9936 |
| Mediana | 45,2672 | 37,1715 |

Mediana jest około 17,9% niższa. Jedna para jest wolniejsza po trafieniu.
Trzy pary pokazują działanie cache, ale nie są badaniem istotności ani gwarancją
przyspieszenia MILP/GA: tam większość czasu może zajmować sam solver. To nie
zastępuje pomiaru I-045 p95 dla produkcyjnej strategii ani badania I-039.

Pozostałe testy potwierdzają: cache miss po zmianie profileVersion, restrykcji
i menuVersion mimo braku zdarzenia; celowane usunięcie wpisów użytkownika po
user.profile.updated; usunięcie wpisów zależnych od menu po menu.updated;
generację HTTP 201 bez Redis i 429 przy jedenastej próbie. Limiter lustrzanie
liczy także żądania sprzed awarii, aby nie zerować okna po utracie Redis.

Awaryjny limiter w pamięci dotyczy pojedynczej instancji gatewaya/serwisu,
zgodnie z lokalnym MVP. Nie zapewnia globalnej koordynacji wielu replik podczas
awarii Redis; restart procesu resetuje jego stan. Pamięć jest ograniczona do
10000 aktywnych kluczy na limiter; po wyczerpaniu miejsca odmawia żądania.

Zdarzenia są pomocniczą invalidacją. Konsument używa grup Redis Streams,
ponawia wpisy pending i przejmuje osierocone wpisy po 60 s. Usuwanie cache jest
idempotentne. Aktualność nadal zależy od pobrania bieżących wersji z usług,
także gdy Redis jest wyłączony. Stale-while-revalidate pozostaje wyłączone w MVP.
