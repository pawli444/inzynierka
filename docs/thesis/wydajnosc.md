# Wydajność i skalowalność aplikacji

Badanie I-125 porównało dwie wersje lokalnego stosu przy stałych profilach k6.
Mierzono czas odpowiedzi całej ścieżki HTTP, błędy oraz przepustowość.
Zachowano osobne profile CRUD, generowania z zimną i ciepłą pamięcią podręczną,
testy przeciążenia i próbę smoke. VU jest wirtualnym użytkownikiem k6. Wyniki
poszczególnych profili należy odczytywać z ich progami i etapami ruchu.
[Protokół](../../testing/performance-I125-protocol.md), [bibl. 13](bibliografia.md#dokumentacja-i-dane).

## Wyniki przed zmianami i po nich

| Metryka                               |      Przed |        Po |
| ------------------------------------- | ---------: | --------: |
| p95 CRUD podczas plateau 100 VU       |  401,52 ms | 491,14 ms |
| p95 generowania, 1 VU, cold           | 4271,11 ms | 186,29 ms |
| p95 generowania, 1 VU, warm           | 4217,88 ms | 175,30 ms |
| p95 generowania, 2 VU, warm           | 4358,67 ms | 292,70 ms |
| p95 generowania, 4 VU, warm           | 7325,02 ms | 468,22 ms |
| Błędy HTTP w profilu spike do 1000 VU |     77,38% |     3,70% |

Największa poprawa dotyczyła generowania po pakiecie zmian obejmującym model
próbkowanych jadłospisów dziennych, kolejkę i budżet próby MILP. W CRUD wzrosła
latencja, a przepustowość spadła z 244,73 do 226,31 żąd./s. Zbiorczy p95
mieści się w progu 500 ms, ale zapis profilu osiągnął p95 527,94 ms w przekroju
całego scenariusza. Są to dwa zakresy pomiaru: plateau i cały profil.

Przy skoku ruchu udział błędów zmalał, a po zmianach scenariusz nadal przekraczał
założone progi. Przy interpretacji trzeba uwzględnić wolniejszą obsługę i mniejszą
liczbę wykonanych żądań. Wynik nie ustala pojemności produkcyjnej systemu.
[Raport porównawczy](../../testing/performance-I125.md), [oryginalne podsumowania k6](data/i125/k6), [metryki z kontekstem](../../testing/reports/i125/measurements.json).

## Rysunki do druku

- [Opóźnienia i błędy przed/po](assets/i125/before-after.png).
- [Endpointy CRUD](assets/i125/endpoints-before-after.png).
- [Jakość zwracanych planów](assets/i125/quality-before-after.png).

Wykresy 320 dpi wygenerowano z zachowanych raportów k6. W użytych agregatach
metryki faz zgadzają się z wersjonowanym raportem. Wektory zachowano w [katalogu pomiaru](../../testing/reports/i125).

## Ograniczenia i relacja do badania solverów

Pomiary I-125 obejmują jeden profil żywieniowy, po jednym przebiegu na scenariusz
i współdzielony host. Wyniki nie izolują wpływu pojedynczych zmian ani zmienności
między niezależnymi instancjami. Profile generowania korzystały ze ścieżki
aplikacyjnej MILP przed I-040. Czasy z tego rozdziału nie są pomiarem obecnego
domyślnego GA. I-039 mierzy czasy solverów w osobnym eksperymencie z pełną pulą.
[Analiza I-125](../../testing/performance-I125.md#jakość-planów-i-granice-wnioskowania), [badanie I-039](badanie-porownawcze.md).
