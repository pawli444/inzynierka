# I-041. GA z ograniczeniem funkcji celu dla MILP

W pilotażu GA samodzielnie znajdował plany o wyniku lepszym lub równym hybrydzie
na wszystkich ośmiu wykonalnych instancjach. Ograniczenie funkcji celu nie
przyspieszyło etapu MILP w tym protokole. Pilotaż rozszerza badanie algorytmów
jadłospisu o czwarty wariant.

## Metoda

```bash
npm run benchmark:hybrid -- /tmp/nutriplan-i041-replay
```

GREEDY, MILP, GA i HYBRID otrzymały ten sam przefiltrowany zestaw posiłków
w każdej z 10 instancji. Użyto po dwie instancje S1, S2, S6, S8 i S10, z
zamrożonymi wagami i parametrami GA z I-038. Wyłączono pomiary z rozgrzewki.
Kolejność wariantów zmieniała się między instancjami. Pomiar czasu obejmował
start workera i przygotowanie modelu, z limitem workera dobranym do budżetu
4 s. Czas przetwarzania i dokładny wynik heurystyki mogą się różnić między
uruchomieniami z limitem czasu.

Hybryda daje GA 800 ms czasu obliczeń i sprawdza jego plan przez `evaluatePlan`.
Jeśli plan spełnia C1–C9, model MILP dostaje liniowe ograniczenie `Z ≤ Z(GA) + 10⁻⁷`.
MILP wykorzystuje pozostały czas. Gdy nie zwróci sprawdzonego planu o wyniku
przynajmniej tak dobrym jak GA, hybryda zwraca sprawdzony plan GA. Bez
dopuszczalnego planu GA etap MILP działa bez dodatkowego ograniczenia.

Dla każdej instancji z aktywną granicą uruchomiono osobny kontrolny MILP bez
tej granicy, z tym samym limitem natywnym i limitem workera co zmierzony etap.
Kontrola następowała po hybrydzie, poza czasem jej wykonania. Ten pomiar
pokazuje zachowanie przy ustalonym budżecie. Do wnioskowania o czasie dojścia
do optimum potrzebne są przypadki, w których solwer to optimum udowodnił.

## Wyniki

| Wariant | Dopuszczalne plany | Dowód optimum | Mediana czasu wszystkich prób |
| --- | ---: | ---: | ---: |
| GREEDY | 8/10 | 0 | 0,45 ms |
| MILP | 8/10 | 0 | 3864,75 ms |
| GA | 8/10 | 0 | 1521,17 ms |
| HYBRID | 8/10 | 0 | 3864,92 ms |

W S8 MILP, GA i hybryda udowodniły brak rozwiązania z dolnego ograniczenia
kosztu. GREEDY zakończył się bez dopuszczalnego planu. Wszystkie pozostałe
zwrócone plany zaliczyły niezależną walidację.

| Porównanie Z na wspólnych dopuszczalnych planach | Hybryda lepsza | Remis | Hybryda gorsza | Mediana różnicy Z (hybryda minus porównanie) |
| --- | ---: | ---: | ---: | ---: |
| HYBRID a GREEDY | 8 | 0 | 0 | −0,013277 |
| HYBRID a MILP | 7 | 1 | 0 | −0,015575 |
| HYBRID a GA | 0 | 1 | 7 | +0,000889 |

W siedmiu próbach z granicą MILP zużył cały dostępny czas bez zwrócenia
planu przy tej granicy. Kontrolny MILP zwrócił siedem dopuszczalnych planów,
każdy z wyższym Z niż punkt odniesienia GA. Mediana sparowanej różnicy czasu
(etap z granicą minus kontrola) wyniosła +4,02 ms. Dla ósmej wykonalnej
instancji GA w krótkim etapie nie znalazł planu i hybryda użyła wyniku MILP.

Rozmiar próby i brak dowodów optimum ograniczają wniosek do tego pilotażu.
Porównanie pokazuje koszt wydzielenia części budżetu na MILP, gdy GA szybko
znajduje przyzwoity plan, a MILP w pozostałym czasie go nie poprawia.

[Wyniki CSV](hybrid-data/results.csv) · [Konfiguracja i środowisko](hybrid-data/environment.json)
