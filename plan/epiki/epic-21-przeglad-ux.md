# E21. Przegląd UX i widoki klienta

- [x] I-172. Przejrzeć widoki publiczne, klienta, administratora i kuriera w Chromium na telefonie i komputerze. Poprawić mobilne cele dotykowe nawigacji i sprawdzić jej obsługę klawiaturą.
- [x] I-173. Przebudować subskrypcje i zapisane jadłospisy. Pokazać stan i daty odnowienia oraz oddzielić bieżący jadłospis od historii. Sprawdzić potwierdzenia wstrzymania, zakończenia i usunięcia szkicu.
- [x] I-174. Ujednolicić historię zamówień, płatności, dostawy i kasę. Zapewnić powrót do poprzedniego etapu, czytelne puste listy i paginację wtedy, gdy można zmienić stronę.

## Ustalenia przeglądu

| Obszar | Zmiana |
|---|---|
| Nawigacja globalna i panel administratora | Mobilne linki mają regularny układ i większe cele dotykowe. Skrócono przycisk czatu przy małych szerokościach. |
| Subskrypcje | Na karcie widać status i limit. Aktywna subskrypcja pokazuje osobno datę odnowienia i początek kolejnego jadłospisu. Instrukcja jest dostępna po rozwinięciu. |
| Zapisane jadłospisy | Bieżący plan ma własną kartę z datami, celem i kwotą. Historia podaje pełny zakres tygodnia oraz akcję odpowiednią dla stanu planu. |
| Zamówienia, płatności i dostawy | Wspólna forma nagłówków, kart i etykiet statusu. Puste wyniki pomagają wyczyścić filtr lub przejść do powiązanego widoku. |
| Kasa | Termin, liczba posiłków i wartość są widoczne przed wyborem adresu. Powrót prowadzi do jadłospisu albo do szczegółów utworzonego zamówienia. |

## Weryfikacja

Przegląd układu w Chromium przy 320, 390 i 1440 px objął 37 adresów, w tym
stronę główną, menu, oferty, formularze logowania, planer, konto, kasę,
powrót z płatności, osiem widoków administracji i widok kuriera. Do sprawdzenia
chronionych ekranów użyto danych testowych, a do menu lokalnego katalogu.
Operacje na subskrypcjach i szkicu sprawdzono na odpowiedziach testowych API.
Escape zamyka menu, wybór dania, okno potwierdzenia i czat. Po potwierdzeniu
wstrzymania subskrypcji lub usunięcia szkicu fokus trafia do komunikatu o wyniku.
Kompilacja produkcyjna i 103 testy frontendu przeszły lokalnie.
