# I-038 - protokół strojenia GA i kalibracji wspólnych reguł

Ten protokół ustalono przed pełnym pomiarem. Wszystkie dane i seedy są ze zbioru
`tuning`; dobór konfiguracji nie korzysta z wyników `evaluation`.

## Etapy i liczebności

| Etap       | Zakres                                                                                  | Pomiary |
| ---------- | --------------------------------------------------------------------------------------- | ------: |
| Kalibracja | 2 zestawy wag × 2 zestawy granic × S2/S4/S5/S6 × 5 instancji × 2 próby × MILP/GA/greedy |     480 |
| Siatka GA  | 4 populacje × 3 pc × 4 pm × S2/S5/S6 × 5 instancji × 2 próby                            |    1440 |

S2 reprezentuje redukcję, S4 niski budżet, S5 masę i S6 wykluczenia. Dane każdej
instancji i seedy powtórzeń są wspólne między wariantami, a seedy rozgrzewek osobne.
Dziesięć prób na scenariusz to pięć niezależnych instancji po dwa uruchomienia;
nie traktujemy tych dziesięciu prób jako dziesięciu niezależnych problemów.

Siatka: populacja {50, 100, 150, 300}, pc {0.70, 0.85, 0.95}, pm {0.01, 0.03, 0.05, 0.10}.
Pozostałe parametry są stałe: 500 pokoleń, stagnacja 60, turniej 3, elityzm 3,
mutacja ukierunkowana 20%, kara 10. Kalibracja używa początkowego GA: populacja 150,
pc=0.85, pm=0.03. Sterowania początkowe są jawne w kodzie protokołu i nie zmieniają
się po zamrożeniu zwycięzcy.

## Wagi i C3–C5

| Wariant   | Kcal / koszt / makro |
| --------- | -------------------- |
| start     | 0.50 / 0.20 / 0.30   |
| nutrition | 0.45 / 0.10 / 0.45   |

| Granice  | Korytarz kcal | Minimum białka | Maksimum tłuszczu |
| -------- | ------------- | -------------- | ----------------- |
| standard | ±8%           | 85% celu       | 115% celu         |
| strict   | ±6%           | 90% celu       | 110% celu         |

Powstają cztery kombinacje. Zapisujemy faktyczne błędy kcal/makro, koszt i odsetek
poprawnych planów. **Nie porównujemy wartości Z pomiędzy różnymi wagami.** Koszt
pozostaje składnikiem ważonego celu i ograniczeniem budżetu, nie tie-breakerem.

Przed siatką wybieramy kalibrację według: największy odsetek poprawnych planów,
następnie najmniejsza średnia MAPE kcal i MAPE makro. Najpierw liczymy medianę
prób instancji, potem średnią po instancjach, a następnie równoważne grupy
scenariusz/metoda. Przy idealnym remisie rozstrzyga stabilny ID wariantu, nie cena.
Brak planu nie otrzymuje fikcyjnych metryk; pozostaje w mianowniku wykonalności.

Siatka używa już jednej kalibracji. Ranking: wykonalność, potem średnia median Z
po instancjach i scenariuszach. Czas rozstrzyga tylko remis Z; na końcu stabilny ID.
Raport pokazuje także czas i jakość każdego wariantu populacji oraz wszystkie
nieudane próby. Nie zmieniamy reguły wyboru po obejrzeniu wyników.

## Uruchomienie, czas i wznowienie

```sh
npm run benchmark:tune -- --out benchmarks/tuning/runs/i038-v1
npm run benchmark:tune -- --out benchmarks/tuning/runs/i038-v1 --resume
```

Metody pracują sekwencyjnie. Limit natywny wynosi 4 s, watchdog 5 s. Pula pełna
po filtrach twardych; Top-N i fallback są wyłączone. Każda konfiguracja/metoda ma
stałego workera z trzema odrzuconymi rozgrzewkami przed pierwszym pomiarem. Worker
pozostaje rozgrzany między instancjami; po awarii wymaga ponownych rozgrzewek.
To protokół tuningu, osobny od końcowego benchmarku z rozgrzewką per instancja/metoda.
Kolejność konfiguracji jest deterministycznie przemieszana, aby ograniczyć związek
rozmiaru populacji z porą wykonania.

Pomiar `worker-wall` obejmuje przygotowanie i rozwiązanie wewnątrz workera, bez
zapisu na dysk i niezależnej ewaluacji przez runner. Pomiary awaryjne są oznaczane
osobno; nie trafiają do statystyk czasu solvera. DEADLINE/MAX_GENERATIONS nie są
raportowane jako osiągnięta zbieżność. Przy STAGNATION podajemy pokolenie ostatniej
poprawy: liczba pokoleń minus limit stagnacji, bez obietnicy dowodu optimum.

Każdy ukończony pomiar jest synchronizowany na dysk. JSONL zawiera reguły, parametry,
seedy i wybory posiłków; przy wznowieniu oraz publikacji plany są odtwarzane z
kanonicznych danych i ponownie oceniane. Duplikaty lub zmienione metryki są błędem.
Manifest zapisuje kod, sprzęt, stan i postęp. Wznowienie wymaga tej samej wersji
źródeł i środowiska. SIGINT/SIGTERM zachowuje ukończone przypadki.

## Raport i zamrożenie

Wymagane środowisko wykresów z I-037: `npm run benchmark:report:setup`.

```sh
npm run benchmark:tune:report -- --run benchmarks/tuning/runs/i038-v1 --out benchmarks/tuning --freeze
```

Raport powstaje wyłącznie z kompletnego, zweryfikowanego przebiegu. Zawiera tabelę
48 kombinacji, heatmapę, kompromis jakości/czasu, kalibrację oraz pełne pomiary
w `evidence.jsonl.gz`. SHA-256 dotyczy rozpakowanego JSONL. Nie nadpisujemy raportów.

`--freeze` zapisuje parametry do wspólnego `src/config/optimizer-defaults.ts` oraz
`.env.example`. Nie zmienia lokalnego `.env`. Domyślne reguły ewaluatora, MILP, GA,
greedy i generatora benchmarku pochodzą z tego samego pliku; S10 zachowuje swój
zaplanowany korytarz ±3%. Konfiguracja i ID są zapisywane w nowych rekordach CSV.
CLI końcowego benchmarku wymaga zamrożenia i odrzuca nadpisanie parametrów GA.
Domyślna strategia `milp` pozostaje do decyzji I-040 po badaniu I-039.

Tryb kontrolny narzędzia:

```sh
npm run benchmark:tune -- --smoke --out benchmarks/tuning/runs/smoke
```

Smoke ma zredukowaną liczebność i budżet, a jego wyników nie można zamrozić.
Właściwy raport z pomiarów jest osobnym `report.md`, gdy pełny przebieg się zakończy.
