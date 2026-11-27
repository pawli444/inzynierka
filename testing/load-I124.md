# I-124 - weryfikacja infrastruktury k6

Ukończono 17.11.2026. Polecenia i zakres:
[load-tests/README.md](../load-tests/README.md).
Nie włączano CI zgodnie z decyzją użytkownika.

Końcowy minutowy smoke na pustych bazach: **11 pełnych iteracji, 55 żądań,
77/77 sprawdzeń, zero błędów HTTP i biznesowych**, około 0,89 RPS.
Każda iteracja loguje się, odczytuje menu, generuje plan 7×5, akceptuje go i tworzy
zamówienie. Audyt ośmiu usług wykazał zero prób wywołania zewnętrznych API.

| Metryka                   |    Smoke, 1 VU |
| ------------------------- | -------------: |
| p95 CRUD                  |       84,70 ms |
| p95 logowania             |      414,26 ms |
| p95 utworzenia zamówienia |      247,55 ms |
| p95 generowania           | **4383,25 ms** |

Generowanie przekracza cel 3000 ms dla 1 VU. Ten wynik jest jawny; smoke sprawdza
poprawność ścieżki, a osobny `generate.ts` egzekwuje cel 3 s. Pełne obciążenie
100 VU i porównanie przed/po pozostają zadaniem **I-125**. Samo istnienie profili
500/1000 VU nie jest wynikiem ich wykonania.

![Oddzielne osie latencji CRUD, logowania i solvera](reports/i124-smoke-p95.png)

Weryfikacja danych i konfiguracji obejmuje:

- rzeczywisty zasiew 1000 kont testowych i przetworzenie 1001 rejestracji,
  z osobnym kontem pomocniczym; następnie jedną iterację CRUD i dwie generacje
  na trzech VU, bez udawania pełnego testu spike;
- równe hashe znormalizowanego katalogu w niezależnych środowiskach;
- pełny katalog: 180 posiłków i 226 składników, jawny profil żywieniowy;
- prawdziwe generacje na rozgrzanym cache: dwa trafienia, zero chybień,
  po opróżnieniu kolejek unieważniania; cold smoke miał jedno chybienie i 10 trafień;
- `k6 inspect --execution-requirements` dla siedmiu konfiguracji: smoke, load,
  generacja 1/2/4, stress, spike; kompilacja bez sieci i wywołań HTTP;
- 235 testów jednostkowych w 25 zestawach dwóch zmienionych usług;
- cztery próby uruchomienia prawdziwych obrazów z podwyższonymi limitami w
  production/development - wszystkie odrzucone przed startem usługi;
- test obserwatora diagnostycznego: wewnętrzny HTTP pominięty, kontrolowana
  atrapa rozpoznana, zewnętrzny dostawca wykryty, bez wykonywania połączenia;
- lint, TypeScript backendu, frontendu i k6, format zmienionych plików.

Podczas przygotowania jedna próba przekroczyła czas oczekiwania na start
Postgresa, przed pomiarem k6. Nie jest zaliczona do wyników. Runner zachowuje
diagnostykę startu przy błędach i sprząta środowisko także wtedy.

Sprzęt: i5-12450H, 12 logicznych CPU, ok. 15,48 GiB RAM przydzielonego WSL.
Generator współdzieli maszynę z usługami. Limity: zwykłe usługi i gateway
1 CPU/512 MiB; rekomendacje 2 CPU/1 GiB; Postgres 2 CPU/1 GiB; Redis
1 CPU/256 MiB; Nginx 1 CPU/128 MiB; k6 2 CPU/2 GiB. Sterownik pg 8.23.1 ma
domyślną pulę 10 połączeń na usługę, bez dodatkowego override. Solver korzysta
z worker_threads per żądanie; nie dodano skrótu optymalizatora do testu.

Raport zapisuje obrazy, limity, profile, stan cache, RPS i liczniki sieci. Cold
oznacza pusty Redis rekomendacji; bufory DB i systemu po zasiewie nie są czyszczone.
Nie zapisujemy surowego strumienia wszystkich żądań. Po przebiegach brak
kontenerów testowych, obrazu k6 i cache budowania; wolumeny aplikacji zachowano.

[Raport liczbowy](reports/i124-load-final.json),
[konfiguracje odczytane przez k6](reports/i124-k6-profiles.json).
