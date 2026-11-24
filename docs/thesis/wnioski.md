# Wnioski i dalsze prace

NutriPlan łączy generowanie tygodniowego jadłospisu z rejestrowaniem zamówień,
płatnością testową i planowaniem dostaw. Wartość projektu polega również na
sprawdzalnym porównaniu metod. Poprawność zapisanego planu wynika z odrębnej
walidacji C1–C9 po wykonaniu solvera.

## Wnioski z dowodów

- W aplikacyjnym budżecie 4 s algorytm genetyczny dał wyższy odsetek poprawnych
  planów niż MILP. Wydłużenie limitu do 10 s zrównało ich odsetki. MILP uzyskał
  wyższą obserwowaną różnorodność. Testy parowane na małej liczbie niezależnych
  instancji pozostają podstawą do opisu próby i jej ograniczeń. [Wyniki badania](badanie-porownawcze.md), [decyzja wdrożeniowa](../adr/ADR-008-default-optimizer.md).
- Pakiet zmian I-125 skrócił odpowiedzi generatora w badanych profilach.
  Zbiorcze i per-endpoint wyniki CRUD pogorszyły się, a próba skoku ruchu nadal
  przekraczała progi. [Rozdział wydajności](wydajnosc.md).
- Próby bezpieczeństwa dają dowody stosowania kontroli w izolowanym systemie.
  Zakres reguł, fixture dostawców i stan CI wyznaczają granice wniosku.
  [Rozdział bezpieczeństwa](bezpieczenstwo.md).
- Lokalnie zweryfikowano uruchomienie, backup i odtworzenie. Porównanie z
  Railway i AWS opisuje przewidywane koszty scenariuszy przy ustalonych
  założeniach. [Weryfikacja lokalna](../../testing/production-I130.md), [analiza chmury](chmura-vs-lokalnie.md).

## Następne pomiary

1. Zwiększyć liczbę niezależnych instancji optymalizacji, dodać walidowany
   katalog spoza generatora i powtórzyć pomiary w odrębnych oknach obciążenia.
2. Powtórzyć profile k6 dla obecnego domyślnego GA. Oddzielnie zbadać kolejkę
   generowania, zapis profilu i zachowanie przy skoku ruchu.
3. Rozszerzyć badanie tras na różne macierze i porównać wynik NN z metodą
   poprawiającą trasę. Próby z rzeczywistą usługą tras rozliczać oddzielnie od
   źródeł zastępczych.
4. Zebrać dane o czasie i zużyciu tokenów dla wielu kontrolowanych interakcji,
   z podziałem na wejście i wyjście oraz datą cennika. Zweryfikować koszty
   infrastruktury po docelowym wdrożeniu przy reprezentatywnym ruchu.
5. Przed publicznym udostępnieniem zweryfikować wymagania przetwarzania danych,
   bezpieczeństwo docelowej konfiguracji i możliwość odtworzenia po awarii.
