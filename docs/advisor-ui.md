# Interfejs doradcy AI

Po zalogowaniu ikonka w prawym dolnym rogu otwiera czat. Nagłówek zawiera
powrót do zapisanych rozmów, utworzenie nowego wątku i zamknięcie panelu.
Środek pokazuje dymki, a pole pisania i przycisk wysyłania są stale na dole.
Enter wysyła wiadomość, a Shift+Enter dodaje nową linię. Pierwsza wiadomość
zakłada wątek po udostępnieniu informacji o Groq przy polu pisania.

Link z jadłospisu otwiera rozmowę uwzględniającą kontekst tygodnia. Serwer
sprawdza własność planu i rozmowy. Starszy link `/advisor` otwiera ten sam
układ samodzielnie. Przy zwinięciu panel zachowuje wątek i szkic. Odpowiedź
SSE może pokazać fragmenty, a historia końcowa pochodzi z serwera. Po błędzie
pole zachowuje treść. Komunikat z linkiem do profilu pojawia się, gdy serwer
zgłasza jego brak. [API doradcy](ai-advisor.md)

W aktualnym układzie Chromium na 375 i 1440 px sprawdził pierwszą wiadomość,
przewijanie 40 wiadomości z nieruchomym polem pisania, otwarcie historii,
zachowanie szkicu po zamknięciu oraz rozpoczęcie nowego wątku. Próba użyła
kontrolowanych odpowiedzi API.

## Weryfikacja pierwszej wersji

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
