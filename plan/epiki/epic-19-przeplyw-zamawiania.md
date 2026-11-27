# E19. Wybór posiłków i przepływ zamawiania

Inspiracje funkcjonalne to wybór dań na dany dzień i kalendarz z Kuchni Vikinga
oraz tygodniowe menu i prosty podgląd oferty z Paczki Smaku.
[Wybór menu Kuchni Vikinga](https://kuchniavikinga.pl/diety-z-wyborem-menu/) · [Menu Paczki Smaku](https://paczkasmaku.pl/menu/)

### I-163 - Uproszczenie nawigacji i opis procesu zakupu

- [x] Zostawić jedną główną akcję na stronie startowej, pokazać aktualne dania i ceny oraz wyjaśnić sposób planowania i dostawy.
- [x] Skrócić nagłówek, zachować dojście do profilu i zamówień przez konto i sprawdzić ścieżki gościa i klienta.

### I-164 - Własny jadłospis od pustego tygodnia

- [x] Wybrać datę i dania dla każdego z pięciu posiłków w każdym dniu tygodnia. Zachować niedokończony wybór na czas sesji przeglądarki.
- [x] Zapisać dokładny wybór jako zwykły szkic po sprawdzeniu cen, dostępności, profilu i C1–C9 na serwerze. Pokazać powody odrzucenia. Zachować akceptację i checkout.

### I-165 - Rozpoczynanie i wyjaśnienie subskrypcji

- [x] Pokazać płatność tygodniową w kasie przy zamówieniu od poniedziałku, gdy serwis udostępnia testowy tryb subskrypcji. Płatność jednorazowa jest domyślna.
- [x] Zapisać jawną zgodę i limit, umożliwić wznowienie istniejącej sesji z jej zakresem zgody, wyjaśnić automatyczny dobór kolejnych tygodni i wstrzymanie.

### I-166 - Uzupełnianie tygodnia wokół wybranych dań

- [x] Przekazać częściowy tydzień do generatora i utrzymać wskazane dania na właściwych dniach i w kategoriach. Sprawdzić wynik przed zapisaniem, oznaczyć wybrane dania jako zablokowane i pokazać błąd bez utraty wyborów.

### I-167 - Zamawianie prosto z menu

- [x] Udostępnić dodanie dania do konkretnego dnia z karty menu i pokazać widoczne przejście do wspólnego tygodnia.
- [x] Przejść z przeglądu tygodnia do kasy po akceptacji serwera i zachować zgodę na regulamin w obrębie rozpoczętego zamówienia.

## Weryfikacja

Chromium sprawdził publiczny podgląd rzeczywistego menu, przekierowanie gościa
do logowania, wybór wszystkich 35 posiłków z odzyskaniem po odświeżeniu oraz
zapis po odrzuceniu i ponowieniu. Opcje płatności i powrót do zapisanej zgody
sprawdzono w przeglądarce z kontrolowanymi odpowiedziami, a zasady backendu
w integracji z PostgreSQL i lokalnym emulatorem Stripe. Zakres płatności
cyklicznych pozostaje demonstracyjny.

I-166 i I-167 sprawdzono w Chromium przy szerokości 390 px z rzeczywistym API,
bazą i solverem. Ścieżka obejmuje logowanie z karty dania, wybór dnia,
odświeżenie menu, uzupełnienie tygodnia bez zmiany wybranego posiłku,
bezpośrednie przejście do kasy i ekran płatności. Test zakończono przed
otwarciem Stripe. Test integracyjny potwierdził zachowanie kilku wyborów
na różnych dniach oraz odrzucenie złej kategorii i nadmiarowych powtórzeń.
