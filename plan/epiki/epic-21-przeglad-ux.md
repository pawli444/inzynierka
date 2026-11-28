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

## Dalsze poprawki

- [x] I-175. Dodać na stronie głównej podgląd pięciu kategorii aktualnego katalogu. Wyświetlić do trzech różnych dań, ceny i gramaturę. Po kliknięciu otworzyć szczegóły dania. Uszanować ustawienie ograniczonego ruchu.
- [x] I-176. Pokazać postęp ręcznego układania tygodnia, koszt wybranych dań i liczbę miejsc do uzupełnienia. Wyświetlić osobne komunikaty przy przekroczeniu czasu i nieudanym uzupełnieniu wybranego zestawu.

Przy podglądzie menu punktem odniesienia były przykładowe dania i link do pełnego katalogu na stronie [Paczki Smaku](https://paczkasmaku.pl/dieta/z-wyborem-menu/) oraz wybór kategorii i dostęp do składu w [Gousto](https://www.gousto.co.uk/food-box/gousto-menu-and-plans).

W Chromium przy 320, 390 i 1440 px sprawdzono pięć kategorii na lokalnym katalogu oraz przejście do składników i alergenów. Sprawdzono też obsługę klawiaturą, ograniczenie animacji, pustą kategorię i ponowienie pobrania. W planerze sprawdzono zmianę postępu po dodaniu i usunięciu dania oraz oba komunikaty błędu na odpowiedziach testowych API.

- [x] I-177. Ułatwić przeglądanie katalogu. Pokazać deklarowane alergeny na karcie, zwinąć filtry szczegółowe i zachować adres filtrowanego menu przy logowaniu. Udostępnić ulubione z konta i powrót z pustej listy do katalogu.
- [x] I-178. Powiązać trzy scenariusze użytkownika z diagramami w przeglądzie aplikacji. Uzupełnić diagram generowania o pełny i częściowy ręczny wybór oraz sprawdzić źródła i eksporty SVG.
- [x] I-179. Na stronach zestawów porównać wybraną kategorię posiłku i orientacyjne ceny dnia. W przewodniku połączyć wybór ręcznego i automatycznego planowania z właściwym planerem. W Chromium sprawdzono trzy zestawy i zachowanie celu po przekierowaniu do logowania przy 320, 390 i 1440 px.
