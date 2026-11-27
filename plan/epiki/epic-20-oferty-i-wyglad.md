# E20. Oferty pokazowe i czytelny wybór dań

- [x] I-168. Pokazać makroskładniki porcji przy wyborze dowolnego dania, w tym deseru, w menu i planerze.
- [x] I-169. Dodać trzy przykładowe zestawy z menu dnia, orientacyjną ceną i działającymi szczegółami. Ceny demonstracyjne pozostają oddzielone od zamówień i rabatów.
- [x] I-170. Zmienić paletę i odświeżyć stronę główną. Sprawdzić układ, kontrast i nawigację.

Punkty odniesienia to [karty ofert Paczki Smaku](https://paczkasmaku.pl/cennik/),
[wybór menu Kuchni Vikinga](https://kuchniavikinga.pl/diety-z-wyborem-menu/)
i [moduł aktualnych dań Gousto](https://www.gousto.co.uk/).

## Projekt i dane pokazowe

Porównano granat z morelą, turkus z żółcią oraz pomidorową czerwień z
ciepłym kremem i żółcią. Wybrano trzeci wariant. Miętowe karty i niebieski
baner oddzielają oferty i link do deserów. Moduły zdjęcie, nazwa i cena
mają punkt odniesienia także w projekcie
[Dishpatch](https://dribbble.com/shots/26373552-DISHPATCH-UX-UI-Gourmet-Meal-Delivery-Membership-Website).

Nazwy, ceny i przykładowe dania są w module `frontend/src/lib/demo-meal-sets.ts`.
Podane kwoty pokazują docelowy tańszy wariant gotowego zestawu. Są przykładowe.
Strona zestawu odsyła do aktualnej oferty. Po dodaniu prawdziwego menu ceny
pakietowe trzeba powiązać z katalogiem i rozliczeniem po stronie serwera.

Zdjęcia WebP pochodzą z jednego obrazu wygenerowanego wbudowanym narzędziem.
Brief: trzy sąsiadujące kadry oryginalnej fotografii kulinarnej w świetle
dziennym, bez napisów, z glazurowanym łososiem na pomidorowym tle, jogurtem
z owocami na żółtym i pieczoną dynią z ciecierzycą na miętowym.
Karty używają osobnych kadrów w `frontend/public/images/set-*.webp`.

## Weryfikacja

Chromium sprawdził stronę główną i wszystkie trzy szczegóły zestawów
na szerokościach 390 i 1440 px. Sprawdzono odczyt makro porcji w menu
deserów, w oknie przypisania dnia i w planerze. Kontrast sprawdzonych
tekstów i głównej akcji wynosił co najmniej 6,37:1.

### I-171 - Uporządkowanie widoku Moje konto

- [x] Przebudować nagłówek, nawigację konta, adresy i kartę powiadomień.
- [x] Otwierać zmianę hasła w dostępnym oknie i zachować walidację oraz ponowne logowanie.
- [x] Zweryfikować układ mobilny, obsługę klawiaturą i komunikaty zapisu.

W Chromium sprawdzono układ przy szerokościach 320, 390 i 1440 px.
Na lokalnym koncie testowym przełącznik zapisał ustawienie i odtworzył je
po odświeżeniu. Okno hasła przejmuje i przywraca fokus, zamyka się przez
Escape i kliknięcie tła. Sprawdzono odrzucenie nieprawidłowego hasła,
zmianę hasła oraz ponowne logowanie. [Wzorzec okna modalnego W3C](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) · [Wzorzec przełącznika W3C](https://www.w3.org/WAI/ARIA/apg/patterns/switch/)
