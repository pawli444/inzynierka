# Panel menu - I-105

`/admin` przekierowuje administratora do `/admin/menu`. Panel ma boczną nawigację
(katalog, import, statusy zamówień, trasy); na telefonie układa się nad treścią.
Konto CLIENT/COURIER trafia na `/403` przed zamontowaniem panelu i pobraniem danych.
Backend niezależnie wymaga podpisanego JWT z rolą ADMIN na każdym endpointcie.

## Katalog i formularz

Tabela ma wyszukiwanie po nazwie, filtr dostępności i paginację po 20 pozycji.
Uwzględnia także wyłączone posiłki, których nie zwraca publiczne menu. Formularz
pozwala dodać i edytować nazwę, unikalny slug, opis, kategorię, cenę, zdjęcie,
źródło, czas przygotowania, składniki i gramatury, alergeny, diety oraz dostępność.
Cena jest wpisywana w złotych, a zapisywana w groszach. Kalorie, makro, błonnik
i masa są obliczane z istniejących składników na podglądzie; autorytatywny zapis
ponownie przelicza je triggerem PostgreSQL. Alergeny i diety oznacza administrator.
Formularz nie tworzy nowych składników ani nie udaje weryfikacji receptury.

Wyłączenie wymaga potwierdzenia i korzysta z istniejącego soft delete. Historię
zamówień zachowuje backend. Przywrócenie oferty jest możliwe w edycji wyłączonego
posiłku. Zapis/import/wyłączenie unieważnia zapytania katalogu, publicznego menu
i szczegółów w React Query oraz cache backendu przez istniejącą ścieżkę CRUD.

## API odczytu dodane dla panelu

- `GET /api/v1/admin/meals?page=1&limit=20&q=...&available=false` - pełny katalog.
- `GET /api/v1/admin/meals/dictionaries` - kody i nazwy składników z wartościami
  na 100 g oraz słownik alergenów.
- `POST /api/v1/admin/meals/import/preview` z `{ csv }` - walidacja bez zapisu,
  podgląd pierwszych 10 poprawnych pozycji i raport błędów z numerami wierszy.

Zapis korzysta z dotychczasowych POST/PATCH/DELETE `/api/v1/admin/meals` oraz
POST `/api/v1/admin/meals/import`. Nie wymaga opcjonalnego dashboardu zamówień,
benchmarków ani kuponów. Widoki menu są ładowane przez React.lazy.

## CSV

Widok `/admin/menu/import` przyjmuje plik UTF-8 albo wklejoną treść: maksymalnie
256 KiB w UI i 1–500 wierszy danych w backendzie. CSV ma przecinki między kolumnami,
średniki między tagami i alergenami oraz `code:amountG|code:amountG` dla składników.
Cena jest w groszach. UI pokazuje format i przykład struktury.
Gateway i menu-service mają limit JSON 1 MiB wyłącznie dla dwóch endpointów importu,
żeby import nie zależał od domyślnego limitu 100 KiB pozostałych żądań.

Podgląd sprawdza pola, makro, istnienie kodów i unikalność slugów w katalogu/pliku.
Nie zmienia posiłków, wersji menu ani outboxa. Import jest osobnym, świadomym
potwierdzeniem. Każdy wiersz jest ponownie sprawdzany i zapisywany transakcyjnie;
wynik może się różnić od podglądu, np. po równoległej zmianie katalogu. Poprawne
wiersze zapisują się mimo błędów innych. Po zakończeniu UI usuwa możliwość
ponownego importu tego samego podglądu i pokazuje rzeczywisty raport.
Zmiana tekstu unieważnia wcześniejszy podgląd. Po błędzie sieci należy sprawdzić
katalog przed ponowieniem - import nie ma klucza idempotencji całego pliku.

## Weryfikacja

Testy TSX: dodanie i edycja, gramatura i makro, cena w groszach, odznaczenie alergenu,
walidacja kalorii, potwierdzenie wyłączenia, awaria listy, podgląd/zmiana/zatwierdzenie
CSV i unieważnienie publicznego menu. Testy integracyjne potwierdzają ochronę API,
odczyt wyłączonych pozycji, liczbowy słownik, brak efektów podglądu, raport błędów
i import 150 pozycji. Gateway przepuszcza większe JSON-y importu do menu-service,
z zachowaniem autoryzacji i treści. Lint, TypeScript i build przechodzą.

Chromium 375/1365 px z prawdziwym menu-service, izolowanym PostgreSQL i Redis:
dodanie → odczyt publicznego menu → edycja gramatury → wyłączenie → podgląd CSV →
import. Brak błędów JavaScript i przewijania całej strony w poziomie. Sesja testu
przeglądarkowego jest kontrolowana; prawdziwe logowanie było sprawdzone w I-096.

## Porcje jednego przepisu

W imporcie CSV opcjonalna kolumna `recipeKey` łączy porcje tego samego przepisu w ramach kategorii, np. `chili-sin-carne`. Kolumna `portionLabel` nazywa porcję, np. „klasyczna”. Każdy wiersz ma własny slug, cenę i skład. Pozycja bez klucza ma własną kartę. Katalog klienta używa `GET /api/v1/meals?groupBy=recipe`. Filtry działają na porcjach, a licznik i paginacja dotyczą przepisów. Planer i zamówienia nadal zapisują identyfikator konkretnej porcji.
