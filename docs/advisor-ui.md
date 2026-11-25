# Ekran doradcy AI — I-102 i domknięcie UI I-049

Zalogowany użytkownik otwiera `/advisor` z nawigacji lub linku przy jadłospisie.
Link przy planie przekazuje mealPlanId do nowej rozmowy; backend sprawdza jego
własność. Pozostałe rozmowy korzystają z kontekstu profilu. Sekrety Groq pozostają
wyłącznie w recommendations-service.

Przed utworzeniem rozmowy ekran pobiera aktualną informację z `/ai/disclosure`
i wymaga zaznaczenia domyślnie pustego checkboxa. Bez niego nie wykonuje POST
rozmowy. Informacja wyjaśnia przekazanie wiadomości i ograniczonego kontekstu
zewnętrznemu dostawcy oraz ograniczenia redakcji danych osobowych. Wersję informacji
i czas akceptacji zapisuje istniejący backend. Klauzula o informacyjnym charakterze
AI i niezastępowaniu porady lekarskiej/dietetyka jest stale widoczna przy nagłówku.
Backend dopisuje klauzulę również do każdej odpowiedzi.

## Rozmowy i błędy

Historia obejmuje do 50 ostatnich własnych rozmów. Wybór zapisuje UUID w URL;
odświeżenie strony wraca do rozmowy i pobiera do 100 ostatnich wiadomości.
Klucze React Query zawierają identyfikator konta. Wiadomości są renderowane jako
zwykły tekst React, bez HTML pochodzącego od modelu. Role i czas są rozróżnione.

Na pustej rozmowie dostępne są trzy propozycje pytań. Wybranie propozycji wypełnia
pole, ale go nie wysyła. Wiadomość ma maksymalnie 2000 znaków. Po świadomym wysłaniu
od razu pojawia się wskaźnik oczekiwania i blokada ponownej wysyłki w tym widoku.
Po sukcesie odczytywana jest historia z serwera, także z redakcją tekstu użytkownika.
Nie zapisujemy tokenów ani historii do localStorage.

Nie ma automatycznego ponawiania wiadomości. Po błędzie zachowujemy tekst w polu:
429 wyjaśnia limit 20 prób/h, 503/504 niedostępność AI, 409 równoległą zmianę rozmowy,
a 422 NUTRITION_PROFILE_REQUIRED prowadzi do profilu. Przy utracie odpowiedzi
użytkownik powinien odświeżyć historię przed ponowieniem, bo zapis mógł się udać.
Awaria AI nie blokuje pozostałych tras aplikacji. Odczyty listy i rozmowy mają
osobne komunikaty oraz przyciski odświeżenia. Błędny UUID w URL nie jest wysyłany
jako zapytanie rozmowy. Cudza rozmowa jest chroniona również po stronie API.

Ekran pobiera odpowiedź jako SSE przez istniejący klient HTTP z JWT. Wskaźnik
oczekiwania pojawia się od razu. Zatwierdzone fragmenty mogą pojawić się w
podglądzie, a czytnik ekranu otrzymuje całą wiadomość po odebraniu końcowego
zdarzenia. Przy błędzie lub przerwaniu połączenia podgląd znika, a szkic
pozostaje w polu. Szczegóły protokołu opisuje [API doradcy](ai-advisor.md#odpowiedź-przez-sse).

## Weryfikacja

9 testów TSX obejmuje zgodę i wybrany plan, wskaźnik oczekiwania, zapis i odczyt
wiadomości, 429/503/409 bez ponowień, brak profilu, historię i bezpieczne
renderowanie HTML jako tekstu oraz błędny link i limit pola. Cały zestaw frontendu
ma 74 przechodzące testy. TypeScript, lint i build przechodzą.
Ponowiono 18 testów jednostkowych warstwy AI i 3 integracyjne: minimalizacja
kontekstu, redakcja, lokalne odmowy, własność i rate limit z prawdziwym Redis.
Backendowe zabezpieczenia I-049 były wdrożone wcześniej; ten etap dodaje ich
brakującą część UI, a nie przypisuje ich ponownej implementacji.

Chromium 375/1365 px: zgoda → nowa rozmowa → pytanie → odpowiedź → reload
z zachowaniem historii → kontrolowane 503 z zachowaniem szkicu. Test używa
prawdziwego API rozmów, izolowanego PostgreSQL i Redis, syntetycznego profilu
oraz kontrolowanego dostawcy AI. Nie wysyła danych do Groq i nie mierzy
rzeczywistej latencji modelu. Brak błędów JavaScript i przewijania w poziomie.
