# I-132 — lokalnie, Railway i AWS

**Stan analizy: 23 listopada 2026 r.** Kwoty miesięczne netto, bez VAT, dla
730 godzin. To analiza infrastruktury NutriPlan, a nie oferta ani rachunek.
Nie utworzono konta AWS, projektu Railway, płatnych zasobów ani workflow wdrożeniowego.
Opcjonalne I-131 pozostaje niewykonane.

## 1. Co zmierzono, a co założono

| Rodzaj dowodu                      | Stan                                                                                 | Gdzie sprawdzić                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Lokalne działanie i backup/restore | Sprawdzone w I-130, także na osobnym pustym silniku Docker; wspólne jądro hosta      | [Raport I-130](../../testing/production-I130.md)                                                                        |
| Lokalna wydajność                  | Pomiar I-125, z ograniczeniami opisanymi w raporcie                                  | [Surowe podsumowanie](../../testing/reports/i125/measurements.json), [interpretacja](../../testing/performance-I125.md) |
| AWS                                | Trzy rzeczywiste eksporty z publicznego AWS Pricing Calculator; projekt architektury | [Dane A/B/C](data/i132/)                                                                                                |
| Railway                            | Model z cennika i założeń średniego zużycia; brak wdrożenia i faktur                 | [Stawki i założenia](data/i132/rates-and-assumptions.json)                                                              |
| Lokalny prąd i sprzęt              | Model; brak pomiaru watomierzem, rachunku autora i wyceny konkretnego komputera      | [Scenariusze](data/i132/)                                                                                               |

Po optymalizacji lokalny profil CRUD osiągnął 226,31 HTTP req/s, a oddzielny profil
`generate-4-warm` — p95 468,22 ms przy 4 VU i 3,23 HTTP req/s. Profil skoku
1000 VU nadal nie spełniał SLO. Są to różne obciążenia; nie można ich sumować ani
uznać za gwarancję pojemności chmury. Nie zmierzono opóźnień AWS/Railway,
wydajności ARM w RDS, kosztów pod obciążeniem ani czasu failover w tych platformach.

## 2. Jednostki wdrożenia i dostępność

Siedem serwisów biznesowych to `users`, `menu`, `recommendations`, `orders`,
`payments`, `notifications` i `delivery`. Do tego dochodzą gateway i frontend.
Jedna replika całości oznacza **9 działających kontenerów aplikacji**: 8 Node oraz
nginx. PostgreSQL przechowuje 7 baz logicznych w jednym procesie; nie oznacza to
7 opłacanych instancji PostgreSQL. Redis jest kolejnym procesem. Migracje są
zadaniem jednorazowym, a nie serwisem działającym 730 godzin.

| Wariant | Przeznaczenie i wymaganie                                        | AWS                                                                                | Railway                                                                                 | Lokalny punkt odniesienia                                               |
| ------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A       | Demonstracja; dopuszczalna przerwa po awarii instancji aplikacji | 1 replika każdego serwisu; infrastruktura danych Multi-AZ jest świadomym nadmiarem | 1 replika; pojedynczy PostgreSQL i Redis                                                | Jeden komputer, brak HA                                                 |
| B       | Projekt produkcji odpornej na awarię pojedynczego hosta/strefy   | 2 repliki, rozmieszczenie w 2 AZ, dane Multi-AZ                                    | 2 repliki i klastry HA; brak udokumentowanej gwarancji rozmieszczenia w niezależnych AZ | Jeden komputer **nie spełnia wymagania HA**                             |
| C       | Większy ruch z wymaganiem jak w B                                | 4 repliki, 2 AZ, większe bazy                                                      | 4 repliki i klastry HA, z tym samym zastrzeżeniem stref                                 | Jeden komputer **nie spełnia wymagania HA**, pojemność niezweryfikowana |

Cena A w AWS zawiera zapasową bazę i cache, mimo słabszego wymagania demonstracji.
To koszt wybranego projektu, a nie najtańsza możliwa demonstracja AWS. Lokalnych
kwot B/C nie przedstawiamy jako zamiennika HA: do równoważnego projektu potrzebne
byłyby niezależne hosty, zasilanie, sieć, replikacja i osobna wycena. Również
Railway HA nie daje podstaw do przypisania aplikacji gwarancji AWS Multi-AZ.
Nie przypisujemy całemu systemowi SLA pojedynczej usługi.

## 3. Projekt AWS

![Projekt AWS NutriPlan](assets/aws-nutriplan.svg)

[Źródło Mermaid](assets/aws-nutriplan.mmd) i wektorowy SVG są wersjonowane.
Diagram przedstawia projekt migracji; bieżące, sprawdzone wdrożenie korzysta z Compose.

Publiczny ALB kończy TLS z certyfikatem ACM. Kieruje `/api` i health do gatewaya,
a pozostałe ścieżki do nginx. Kontenery Fargate są prywatne, bez publicznych IP;
wychodzą do zewnętrznych API przez Regional NAT Gateway obejmujący 2 AZ.
Model zakłada łącznie 4 publiczne IPv4: 2 ALB i 2 NAT. To założenie minimalnej
liczby adresów, które należy zweryfikować podczas wdrożenia i skalowania.
RDS PostgreSQL 16 ma primary i jeden standby w drugiej AZ. ElastiCache Redis OSS 7
ma primary i jedną replikę, Multi-AZ oraz wyłączony cluster mode.

Sekrety dostarczają Secrets Manager i role zadań IAM o ograniczonych uprawnieniach.
Security groups dopuszczają połączenia do baz wyłącznie z uprawnionych usług;
połączenia baz wymagają TLS i weryfikacji certyfikatów. Prywatny DNS Cloud Map
zastępuje nazwy Compose. ECS może zarządzać rejestracją usług i ich zdrowiem;
nie dodajemy proxy Service Connect, którego CPU/RAM nie obejmuje wycena.
[Dokumentacja service discovery](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service-discovery.html).

CloudWatch obejmuje logi aplikacji z retencją 30 dni i 10 standardowych alarmów.
Podstawą skalowania są metryki CPU/RAM ECS i ruch ALB; eksport własnych metryk
Prometheus wymagałby dodatkowo wycenionego kolektora. Obrazy wydań przechowuje ECR.
RDS Multi-AZ i ElastiCache Multi-AZ wymagają konfiguracji failover; sama obecność
2 węzłów w kalkulatorze nie wdraża tych ustawień.
[Multi-AZ RDS](https://aws.amazon.com/rds/postgresql/pricing/),
[Multi-AZ ElastiCache](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html).

### Zmiany potrzebne przed faktycznym wdrożeniem

1. Przygotować definicje zadań ECS, role IAM, VPC, SG, target groups, deployment
   health checks i rozmieszczenie replik. Osobno przetestować awarię strefy.
2. Przygotować nginx HTTP za ALB. Obecna nakładka Compose montuje lokalne
   certyfikaty i kończy TLS w nginx; nie jest gotową konfiguracją ALB.
3. Dostosować zaufanie do reverse proxy. Obecne
   [TRUSTED_PROXY_IPS](../../services/api-gateway/src/trusted-proxy.ts) przyjmuje
   konkretne adresy, a ALB ma zmienne adresy. Rozwiązanie musi wiązać obsługę
   nagłówków z odizolowaną ścieżką sieciową i SG; ustawienie zaufania do wszystkich
   klientów umożliwiłoby podszywanie się pod IP.
4. Utworzyć 7 baz i role aplikacji w RDS, skonfigurować TLS, migracje i budżet
   połączeń dla wszystkich replik. Wybrana klasa RDS nie stanowi potwierdzenia,
   że jej pamięć i limit połączeń wystarczą; przy wzroście może być potrzebny pooling.
5. Przetestować `rediss://`, ponowne łączenie i Redis Streams po failover.
   Redis OSS 7 w ElastiCache nie obsługuje lokalnych ustawień AOF używanych
   w Compose. Replikacja tego wariantu nie daje obietnicy RPO=0.
   [Ograniczenia parametrów](https://docs.aws.amazon.com/AmazonElastiCache/latest/APIReference/API_CreateCacheCluster.html).
   PostgreSQL Outbox pozostaje źródłem replay; [procedura odzyskiwania](../outbox.md)
   wymaga idempotencji konsumentów. Retencja opublikowanego outboxa wynosi 30 dni,
   więc replay nie odtworzy dowolnie starej historii. Snapshoty i próby restore
   pozostają potrzebne. Nowszy mechanizm durability dla Valkey nie jest wycenionym
   tutaj wariantem Redis OSS 7.
6. Uwzględnić limity przypisane do procesu. Kolejka generowania ma
   [2 aktywne zadania i 8 oczekujących](../../services/recommendations-service/src/config/generation-policy.ts)
   **na instancję**. Redisowe limity współdzielą stan, ale awaryjny licznik w pamięci
   jest osobny w każdej replice. Cztery repliki nie tworzą automatycznie jednej
   globalnej kolejki ani identycznego limitu podczas awarii Redis.
7. Sprawdzić pełną ścieżkę użytkownika, backup i odtworzenie w docelowej platformie.
   Uruchamiać migracje przed rolloutem; czas wdrożenia i praca migratora nie są
   uwzględnione w stale działających zadaniach poniżej.

Powyższe punkty są wynikiem analizy I-132, nie wykonaniem opcjonalnego wdrożenia.

## 4. Założenia trzech wycen

W każdym wariancie: Linux/x86 Fargate On-Demand, 730 h, `eu-central-1`, bez Spot,
rezerwacji, Savings Plans, promocyjnych kredytów i czasowego Free Tier.

| Parametr                                       |               A |               B |                C |
| ---------------------------------------------- | --------------: | --------------: | ---------------: |
| Średni RPS / szczytowy RPS                     |           1 / 5 |         10 / 50 |         50 / 100 |
| Modelowy udział generowania                    |              1% |              1% |               1% |
| Repliki każdego z 9 serwisów aplikacji         |               1 |               2 |                4 |
| Faktyczne zadania aplikacji Fargate            |               9 |              18 |               36 |
| Suma vCPU / GiB RAM aplikacji Fargate          |     9,25 / 18,5 |       18,5 / 37 |          37 / 74 |
| Klasa RDS (primary + standby)                  |    db.t4g.small |   db.t4g.medium |     db.m6g.large |
| RDS: vCPU / RAM GiB na węzeł                   |           2 / 2 |           2 / 4 |            2 / 8 |
| RDS gp3 GiB, łącznie dla 7 baz logicznych      |              20 |             100 |              300 |
| Cache: 2 węzły                                 | cache.t4g.micro | cache.t4g.small | cache.t4g.medium |
| Cache: vCPU / RAM GiB na węzeł, wg kalkulatora |         2 / 0,5 |        2 / 1,37 |         2 / 3,09 |
| Żądanie / odpowiedź, bajty aplikacyjne         |     2048 / 8192 |     2048 / 8192 |      2048 / 8192 |
| Internet egress, jednostki GB kalkulatora      |              26 |             251 |             1253 |
| Ruch pomiędzy AZ, wejście do kalkulatora GB    |              20 |             200 |             1000 |
| Dane przetworzone przez NAT, GB                |              10 |             100 |              500 |
| Logi ingest, GB/miesiąc                        |               5 |              50 |              250 |

RPS to prognoza, a nie wynik benchmarku. Wybrane rozmiary baz i cache są
kandydatami do testu, nie udowodnioną pojemnością dla tego RPS. Szczyt określa
scenariusz walidacji; koszt transferu i LCU obliczono ze średniej. Wycena zakłada
stałą liczbę replik, bez modelowania oszczędności autoskalowania.

Siedem zwykłych usług Node na zestaw (gateway + 6 biznesowych) ma po 1 vCPU/2 GiB,
recommendations 2 vCPU/4 GiB, a frontend 0,25 vCPU/0,5 GiB. Pary są zgodne
z [ograniczeniami Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-cpu-memory-error.html).
RAM podniesiono do dopuszczalnych minimów zamiast kopiować lokalne 512 MiB przy
1 CPU. Frontend 0,25 CPU jest założeniem do sprawdzenia. Każde zadanie ma
20 GB domyślnego ephemeral storage, bez dodatkowej przestrzeni.

Transfer odpowiedzi liczony jest jako `średniRPS × 730 × 3600 × 8192 / 2^30`.
Dodano połowę modelowego ruchu NAT jako wychodzące dane zewnętrznych API,
zaokrąglono w górę do pełnych jednostek GB. Przyjęto konwersję 2^30 bajtów na
jednostkę transferu dla obu modeli; szczegóły pomiaru billingowego dostawców
należy skonfrontować z rachunkiem. Nie obejmuje to dodatkowego narzutu TLS/IP.
Ruch NAT jest osobnym, jawnym założeniem; odpowiedzi ALB nie przechodzą przez NAT.
Ruch AZ jest osobną prognozą aplikacji, nie ponownym naliczeniem replikacji
już zawartej w zarządzanej usłudze. Kalkulator nalicza tu 0,02 USD/GB łącznie.

Dla ALB przyjęto 10 żądań na połączenie, nowe połączenia `RPS/10`, czas połączenia
60 s i 2 reguły na żądanie. Dominującym wymiarem LCU są przetworzone bajty
żądania i odpowiedzi, zamiast sumowania czterech wymiarów LCU.
[Zasady ALB](https://aws.amazon.com/elasticloadbalancing/pricing/).

## 5. Wyniki AWS i ślad źródłowy

Eksporty pobrano z interfejsu AWS Pricing Calculator. Dodatkowy plik `*-native.json`
to oryginalna zapisana reprezentacja tego samego publicznego estymatora. Zawiera
m.in. CPU Fargate i rozmiar cache, które zwykły eksport JSON czasem pomija lub
nadpisuje opisem nieaktywnej sekcji. Nie poprawiano ręcznie kwot w eksportach.

| Wariant | Zapisana wycena                                                                                   | Eksport wyniku                     | Pełne wejścia                                    |
| ------- | ------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------ |
| A       | [AWS Calculator A](https://calculator.aws/#/estimate?id=d76d28b2ec3a2643a21c503e2cb11d0ac9fd1f7e) | [aws-a.json](data/i132/aws-a.json) | [aws-a-native.json](data/i132/aws-a-native.json) |
| B       | [AWS Calculator B](https://calculator.aws/#/estimate?id=8af23b2e591d1487a5e683bd750a4264872e83f8) | [aws-b.json](data/i132/aws-b.json) | [aws-b-native.json](data/i132/aws-b-native.json) |
| C       | [AWS Calculator C](https://calculator.aws/#/estimate?id=bda0cb02f5ceca8fbc545fd537d4c3e86bd070cc) | [aws-c.json](data/i132/aws-c.json) | [aws-c-native.json](data/i132/aws-c-native.json) |

Linki są publiczne i zawierają wyłącznie model, bez kont użytkowników i sekretów.
Mogą wygasnąć; wersjonowane eksporty pozostają dowodem.
[Zasady zapisu i udostępniania](https://docs.aws.amazon.com/pricing-calculator/latest/userguide/save-share-estimate.html).

| Składnik USD/miesiąc, źródło: eksport kalkulatora   |          A |           B |           C |
| --------------------------------------------------- | ---------: | ----------: | ----------: |
| Zwykłe Node, 7 × liczba replik                      |     290,14 |      580,29 |     1160,59 |
| Recommendations                                     |      82,90 |      165,80 |      331,59 |
| Frontend nginx                                      |      10,37 |       20,72 |       41,45 |
| RDS Multi-AZ wraz z gp3                             |      59,50 |      136,17 |      358,87 |
| ElastiCache, 2 węzły                                |      26,28 |       52,56 |      105,12 |
| ALB wraz z LCU                                      |      19,91 |       21,72 |       29,74 |
| Secrets Manager: 12 sekretów, 100 tys. wywołań      |       5,30 |        5,30 |        5,30 |
| CloudWatch: logi, archiwizacja miesiąca, 10 alarmów |       4,17 |       32,74 |      159,72 |
| VPC: NAT, IPv4, internet i AZ                       |      93,78 |      122,31 |      249,29 |
| **Suma z kalkulatora**                              | **592,35** | **1137,61** | **2441,67** |

Dodatki obliczone osobno, **poza powyższym eksportem**: rejestr Cloud Map dla
8 × liczba replik po 0,10 USD/resource-month daje 0,80 / 1,60 / 3,20 USD.
Źródło: [cennik Cloud Map](https://aws.amazon.com/cloud-map/pricing/).
Dwie standardowe strefy Route 53 (publiczna i prywatna) po 0,50 USD to 1,00 USD
na wariant; publiczny rekord Alias do ALB i zapytania prywatne przy przyjętej
konfiguracji nie dodają opłat. Nie włączamy odrębnych płatnych health checks
Route 53 ani wywołań API DiscoverInstances przez aplikację.
Źródło: [cennik Route 53](https://aws.amazon.com/route53/pricing/).
ECR: założone 2 GB obrazów wydań × 0,10 USD to 0,20 USD miesięcznie, niezależnie
od liczby działających replik. Źródło: [cennik ECR](https://aws.amazon.com/ecr/pricing/).
**Suma z dodatkami: 594,35 / 1140,41 / 2446,07 USD miesięcznie.**

Stawki Fargate w pobranym feedzie Frankfurt wynoszą 0,04656 USD/vCPU-h
oraz 0,00511 USD/GiB-h. [Migawka stawek](data/i132/fargate-rates.json)
zawiera URL, datę publikacji i hash odpowiedzi. Niezależne przeliczenie każdej roli
jest sprawdzane przez skrypt. Różnice pojedynczego centa względem mnożenia
zestawów wynikają z zaokrągleń pozycji CPU i RAM w kalkulatorze.

Kwoty VPC obejmują 4 IPv4 po 0,005 USD/h, Regional NAT w 2 AZ po 0,052 USD/AZ-h
oraz 0,052 USD/GB przetwarzania. A: `4×730×0,005 = 14,60`,
`2×730×0,052 + 10×0,052 = 76,44`, transfer `26×0,09 + 20×0,02 = 2,74 USD`.
Łącznie 93,78 USD, jak w kalkulatorze.
[Zasady rozliczenia VPC i IPv4](https://aws.amazon.com/vpc/pricing/).
Pozostawiono konserwatywne naliczenie całego transferu internetowego z eksportu;
nie odjęto współdzielonej z innymi usługami bezpłatnej puli transferu konta.

Nie dodajemy ponownie kosztu standby RDS do ceny Multi-AZ. Dla T4g A/B nie
założono nadmiarowych CPU credits: przy przekroczeniu baseline pojawia się
0,075 USD/vCPU-h dodatkowego zużycia. Np. 100 nadmiarowych vCPU-h łącznie
w rozliczanych węzłach oznacza 7,50 USD więcej; nie jest to limit możliwej dopłaty.
Wariant C używa M6g. [Cennik i CPU credits RDS](https://aws.amazon.com/rds/postgresql/pricing/).

## 6. Railway: prognoza zużycia, nie faktura

Wybrano Pro i Amsterdam (`europe-west4-drams3a`), ponieważ prognozowana przestrzeń
przekracza limit Hobby. Region nie jest identyczny z AWS Frankfurt.
[Regiony Railway](https://docs.railway.com/deployments/regions.md).
Bierzemy opublikowane stawki sekundowe: RAM 0,00000386 USD/GB-s,
CPU 0,00000772 USD/vCPU-s, wolumeny 0,00000006 USD/GB-s oraz egress
0,05 USD/GB. Przy 730 h daje to odpowiednio 10,14408 USD/GB RAM,
20,28816 USD/vCPU oraz 0,15768 USD/GB wolumenu miesięcznie.
To jawnie wybrana podstawa, zamiast mieszania zaokrąglonych stawek miesięcznych
z różną długością miesiąca. [Cennik Railway](https://railway.com/pricing).

Miesięczne zobowiązanie Pro 20 USD pokrywa pierwsze 20 USD użycia. Model liczy
`max(20, CPU + RAM + wolumeny + egress)`, bez ponownego dodawania abonamentu.
Brak ruchu nie zeruje pamięci działających procesów.
[Zasady rachunku](https://docs.railway.com/pricing/understanding-your-bill.md).

Railway rozlicza zużyte CPU/RAM, a Fargate żądany rozmiar zadania. Poniższe
**średnie są założeniami**, nie pomiarami RSS/CPU na Railway. Nie wolno na tej
podstawie obiecywać określonego procentu oszczędności przy identycznej wydajności.

| Parametr modelu Railway                            |             A |             B |             C |
| -------------------------------------------------- | ------------: | ------------: | ------------: |
| Średnie CPU aplikacji, na zestaw 9 usług           |         0,125 |          0,42 |          0,98 |
| Średni RAM aplikacji GB, na zestaw 9 usług         |         2,282 |         3,314 |         4,628 |
| Węzły PostgreSQL / Redis / etcd / HAProxy          | 1 / 1 / 0 / 0 | 3 / 3 / 3 / 4 | 3 / 3 / 3 / 4 |
| Średni RAM GB na węzeł PostgreSQL / Redis          |   0,5 / 0,125 |       2 / 0,5 |         4 / 1 |
| Średnie CPU na węzeł PostgreSQL / Redis            |   0,02 / 0,01 |    0,1 / 0,05 |     0,3 / 0,1 |
| Łączne średnie CPU / RAM GB, wraz z infrastrukturą | 0,155 / 2,907 | 1,36 / 14,768 | 5,26 / 34,152 |
| Definicje usług platformy / działające kontenery   |       11 / 11 |       22 / 31 |       22 / 49 |
| Liczba wolumenów / suma GB                         |        2 / 21 |       9 / 309 |       9 / 915 |
| CPU USD                                            |          3,14 |         27,59 |        106,72 |
| RAM USD                                            |         29,49 |        149,81 |        346,44 |
| Wolumeny USD                                       |          3,31 |         48,72 |        144,28 |
| Egress USD                                         |          1,30 |         12,55 |         62,65 |
| **Miesięcznie USD**                                |     **37,24** |    **238,67** |    **660,09** |

Każdy węzeł PostgreSQL ma własny wolumen 20/100/300 GB, Redis 1/2/4 GB,
a etcd 1 GB. Założone etcd zużywa 0,128 GB RAM i 0,01/0,02 CPU na węzeł
(B/C); każdy HAProxy 0,064 GB i 0,01/0,02 CPU. Dwie repliki aplikacji nadal
należą do jednej definicji serwisu; nie traktujemy każdego kontenera jako nowego
abonamentu. Wielkość wolumenu nie jest pomiarem rozmiaru danych.

Model B/C uwzględnia oficjalny PostgreSQL HA: primary + 2 repliki, 3 etcd
oraz wybrane 2 HAProxy. Wymaga obrazu wspieranego przez Railway i migracji z
własnego obrazu inicjalizującego bazy. [Dokumentacja PostgreSQL HA](https://docs.railway.com/databases/postgresql-ha.md).
Redis HA obejmuje primary + 2 repliki z Sentinel i 2 HAProxy, z AOF.
[Dokumentacja Redis HA](https://docs.railway.com/databases/redis-ha.md).
Automatyczny failover tych klastrów nie potwierdza rozmieszczenia w niezależnych
strefach ani SLA aplikacji. Te właściwości wymagają potwierdzenia przed uznaniem
Railway za spełniające wymaganie B/C.

Zmiana założonego średniego CPU i RAM **łącznie o −50% / +50%**, przy niezmiennych
wolumenach i ruchu, daje: A 20,93–53,56 USD, B 149,97–327,37 USD,
C 433,51–886,67 USD. To analiza wrażliwości ceny, nie przedział ufności pomiaru.

## 7. Lokalny model energii, sprzętu i TCO

URE opublikował średnią cenę energii gospodarstw domowych za **2025 r.**:
0,9198 PLN/kWh, z dystrybucją i akcyzą, bez VAT. Użyto jej jako historycznej
podstawy modelu; nie jest taryfą na listopad 2026 ani rachunkiem autora.
[Informacja Prezesa URE 15/2026](https://bip.ure.gov.pl/download/3/20633/InformacjaPURE152026.pdf).

Nie podano danych własnego komputera. Przyjęto jawnie 30/60/120 W średniej
mocy oraz modelową wartość odtworzeniową netto 2000/4000/8000 PLN, amortyzowaną
przez 36 miesięcy. Są to **założenia do analizy wrażliwości**, nie ceny sklepowe
ani dowód wystarczającego CPU/RAM dla A/B/C. Wartości można zastąpić pomiarem
i rzeczywistym kosztem sprzętu w plikach scenariuszy.

`Energia = W / 1000 × 730 h × 0,9198 PLN/kWh`.
Daje to 21,9 / 43,8 / 87,6 kWh i 20,14 / 40,29 / 80,57 PLN/miesiąc.
Amortyzacja to 55,56 / 111,11 / 222,22 PLN/miesiąc. Suma modelowa wynosi
75,70 / 151,40 / 302,79 PLN/miesiąc. Jeśli liczyć jedynie przyrostowy wydatek
na posiadany już komputer, amortyzacja nie jest nową fakturą; pozostaje koszt
energii. Dodatkowe 10 W to w tym modelu 6,71 PLN miesięcznie.

Do przeliczenia USD użyto średniego kursu NBP z 23.11.2026: **4,0601 PLN/USD**,
tabela 227/A/NBP/2026. [Oficjalne API NBP](https://api.nbp.pl/api/exchangerates/rates/a/usd/2026-11-23/?format=json),
[migawka odpowiedzi](data/i132/nbp-usd.json). Nie jest to kurs rozliczenia karty.

| Wariant | AWS z dodatkami PLN/miesiąc | Railway PLN/miesiąc | Lokalnie: energia + amortyzacja PLN/miesiąc |
| ------- | --------------------------: | ------------------: | ------------------------------------------: |
| A       |                     2413,12 |              151,20 |                                       75,70 |
| B       |                     4630,18 |              969,02 |                                      151,40 |
| C       |                     9931,29 |             2680,03 |                                      302,79 |

**To różne topologie i podstawy zużycia, nie ranking cen równoważnego SLA.**
Kolumna lokalna B/C nie spełnia HA. AWS A ma nadmiarową replikację danych,
a modele Railway opierają się na założonym zużyciu zamiast rezerwacji Fargate.

Pełny TCO należy zapisać jako `infrastruktura + praca operatora + usługi zewnętrzne

- domena + dodatkowe kopie + koszt przerw`. Bez pomiaru czasu utrzymania i wyceny
  przerw nie można uczciwie wyznaczyć pełnego TCO. Przykładowa, wyłącznie modelowa
  stawka pracy 80 PLN/h oznacza dodatkowe 80 PLN za każdą godzinę miesięcznie,
  co dla demonstracji może przewyższać samą energię. Nie założono, że utrzymanie
  którejkolwiek platformy jest bezkosztowe.

Wyceny nie obejmują wynagrodzeń, domeny, podatków, kursowej marży płatności,
Stripe/Groq/ORS/SendGrid, płatnego wsparcia, WAF, pełnych trace'ów, dodatkowych
kolektorów, kompilacji i krótkich zadań migracyjnych, nadmiarowych CPU credits,
dodatkowych snapshotów ponad zakres usługi ani kopii poza platformą.
Ruch AWS: nie odjęto współdzielonej darmowej puli egress. Railway: bez kredytów
promocyjnych. Każde rozszerzenie zakresu wymaga dopisania pozycji do modelu.
I-130 zapewnia lokalny mechanizm backup/restore; nie jest dowodem, że kopie
w chmurze lub na zewnętrznym nośniku już działają.

## 8. Porównanie jakościowe

Porównanie realizuje kryteria planu §8.5. Dla B/C brak dowodu spełnienia wymagań
HA przez lokalny pojedynczy host i brak potwierdzenia niezależnych stref Railway
pozostają ograniczeniami, których nie rozstrzyga sama cena.

| Kryterium             | Docker Compose lokalnie                                | Railway, projekt Pro                                    | AWS, projekt Fargate/RDS                                  |
| --------------------- | ------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------- |
| Podstawa kosztu       | Posiadany/odtwarzany sprzęt, energia, czas operatora   | Zużycie, wolumeny, egress; minimum abonamentu           | Żądany rozmiar zadań, instancje danych, sieć i usługi     |
| Dowód kosztu          | Model bez watomierza i rachunku                        | Cennik + model, bez faktury                             | Zapisane wyceny kalkulatora + jawne dodatki               |
| CPU/RAM               | Limity Compose; wspólny fizyczny host                  | Model średniego użycia, limity platformy                | Dopuszczalne pary Fargate; osobne RDS/cache               |
| Skalowanie            | Ograniczenie zasobów jednego hosta                     | Repliki usług i pionowe limity                          | Polityki ECS/ALB do wdrożenia; osobna baza i cache        |
| Awaria instancji      | Restart na tym samym komputerze                        | HA baz dla B/C, automatyczny failover w projekcie       | Repliki aplikacji B/C, standby RDS i cache w 2 AZ         |
| Awaria strefy/łącza   | Nie spełnia wymagania B/C                              | Niezależność stref niepotwierdzona                      | Projekt 2 AZ; awaria całego regionu poza zakresem         |
| SLA aplikacji         | Brak                                                   | Nieudowodnione; target platformy nie jest SLA aplikacji | Nieudowodnione; SLA usług nie sumuje się do SLA aplikacji |
| TLS                   | Sprawdzony lokalny nginx/certyfikat dev                | Publiczne TLS platformy; konfiguracja do wdrożenia      | ACM/ALB, osobno TLS i CA baz                              |
| Sekrety i uprawnienia | Ignorowany plik env, operator hosta                    | Zmienne i uprawnienia projektu                          | Secrets Manager, IAM per zadanie, SG                      |
| Prywatna sieć         | Sieć Compose, brak publicznych portów baz              | Prywatne endpointy i sieć projektu                      | VPC, podsieci, SG, DNS Cloud Map, NAT                     |
| Backup i restore      | Przetestowane I-130; miejsce kopii zależy od operatora | Retencja i restore wymagają wdrożenia/testu             | Polityki RDS i snapshotów wymagają konfiguracji/testu     |
| Monitoring            | Dostępne logi/metryki; obsługa przez autora            | Narzędzia platformy, alertowanie do konfiguracji        | CloudWatch w wycenie; dodatkowe metryki osobno            |
| Spójność zdarzeń      | Outbox, AOF i idempotencja                             | Outbox, Redis AOF, nadal potrzebny replay/failover test | Outbox, Redis OSS bez AOF; wymagany replay i test utraty  |
| Wdrożenia/migracje    | Sprawdzony Compose + jednorazowy migrator              | Do wdrożenia; migracja obrazu PostgreSQL HA             | Do wdrożenia; role, bootstrap baz, migrator, rollout      |
| Vendor lock-in        | Standardowe kontenery i bazy; mały                     | Zależność od prywatnej sieci i zarządzania klastrami    | Zależność od ECS/IAM/Cloud Map/Secrets Manager            |
| Nakład operacyjny/TCO | Własny sprzęt, backup, awarie i aktualizacje           | Mniej konfiguracji infrastruktury, nadal dane i alerty  | Najwięcej konfiguracji polityk, uprawnień i kosztów       |

## 9. Rekomendacja i zagrożenia trafności

Dla pracy i demonstracji rekomendowany jest sprawdzony lokalny wariant I-130.
Obrona nie wymaga płatnej chmury, a procedura odtworzenia jest już zweryfikowana.
Railway A jest kandydatem na późniejsze, opcjonalne publiczne demo: model
151,20 PLN/miesiąc wymaga potwierdzenia rzeczywistym zużyciem i budżetem autora.
Nie jest rekomendacją uruchomienia zasobów bez zgody na koszty.

Dla wymogu odporności na awarię strefy projektem spełniającym założenie
architektoniczne jest AWS B, wyceniony na 4630,18 PLN/miesiąc. Wymaga zmian
wskazanych w §3 i testów docelowych. Nie ma podstaw do uznania go już teraz
za działającą produkcję. C jest analizą większej skali; nie ma pomiaru
uzasadniającego konieczność takich zasobów. Przed zakupem należy profilować
każdy serwis, dobrać najmniejszą poprawną parę Fargate i skalować selektywnie,
zachowując 7 odpowiedzialności biznesowych projektu.

Największe zagrożenia trafności: nieznany miks rzeczywistego ruchu, prognozowane
zużycie Railway, brak chmurowych pomiarów wydajności i failover, różnice CPU
x86/ARM i sieci, nieznana kompresja logów oraz rzeczywiste koszty operatora.
Zmiana cen, kursu, liczby adresów, backupów i danych zewnętrznych zmienia wynik.
Ta analiza nie ustala SLA, RPO ani pojemności na podstawie samej liczby replik.

## 10. Odtworzenie analizy

Z katalogu repozytorium, po standardowym `npm ci`:

```sh
npm run costs:check
npm run costs:write
```

Pierwsze polecenie działa offline: sprawdza zgodność wejść z pełnymi eksportami,
przelicza Fargate z niezależnej migawki stawek, sumuje wszystkie pozycje,
przelicza Railway, waluty, energię i amortyzację, porównuje z zapisanym wynikiem.
Drugie zapisuje wyniki po świadomej zmianie **modelu**. Zmiana parametrów AWS
wymaga nowej wyceny w kalkulatorze i zgodnego eksportu, a nie edycji jego kwoty.

[Skrypt TypeScript](../../scripts/cloud-costs.ts),
[wynik JSON i hashe dowodów](data/i132/results.json),
[wynik CSV](data/i132/results.csv), [tabela generowana](data/i132/costs.md).
W pliku stawek znajdują się URL, daty i hashe pobranych źródeł. Podsumowanie
weryfikacji i zakres ograniczeń zapisano w [raporcie I-132](../../testing/cloud-I132.md).
