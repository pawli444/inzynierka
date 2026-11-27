# Błędy i stany widoków - I-106

ErrorBoundary otacza aplikację razem z sesją. Błąd renderowania lub ładowania
komponentu pokazuje ekran awaryjny z odświeżeniem i powrotem do strony głównej.
Nie wyświetla treści wyjątku ani stack trace. Błędy zapytań API obsługuje nadal
konkretny widok: komunikat i ponowienie odczytu zamiast pustej strony.

ApiFeedback obserwuje zwykłego klienta axios i osobnego klienta logowania/refresh.
Błędy API dostają krótkie powiadomienia po polsku. Mapowanie kodów jest allowlistą,
a nie wyświetleniem dowolnej treści błędu serwera. Do trzech różnych powiadomień
pozostaje na ekranie przez 10 sekund; można je zamknąć. Równoległe identyczne błędy
nie tworzą duplikatów. Zwykłe 401/404 z odtwarzania sesji lub braku zasobu oraz
anulowane odczyty nie tworzą toastów - te stany obsługują formularze i strony.

Brak odpowiedzi sieciowej oraz zdarzenia online/offline przeglądarki pokazują baner
połączenia. Odpowiedź HTTP, także błąd biznesowy, potwierdza osiągalność API.
503 konkretnego serwisu dostaje komunikat, bez deklarowania awarii całego systemu.
Przycisk „Odśwież dane” ponawia wyłącznie aktywne odczyty React Query. Nie ponawia
mutacji ani płatności. Baner znika po odzyskaniu połączenia; nie ma dodatkowego
cyklicznego odpytywania serwera tylko na potrzeby tej informacji.

## Listy i puste widoki

| Widok                  | Ładowanie i pusty wynik                                                        |
| ---------------------- | ------------------------------------------------------------------------------ |
| Publiczne menu         | Dotychczasowe skeletony kart; zmiana filtrów przy braku pozycji                |
| Tydzień jadłospisu     | Skeleton odczytu; zachęta do wygenerowania pierwszego planu                    |
| Zamówienia i szczegóły | Skeletony odczytu; link do zaplanowania nowego tygodnia                        |
| Checkout / adresy      | Skeleton podsumowania; zachęta do dodania pierwszego adresu                    |
| Katalog administratora | Skeleton katalogu; zmiana filtrów lub dodanie pierwszej pozycji                |
| Statusy zamówienia     | Skeleton historii po wskazaniu zamówienia; formularz identyfikatora na wejściu |
| Planowanie tras        | Skeleton początkowego odczytu; pusty dzień i brak aktywnych kurierów           |
| Panel kuriera          | Skeleton przystanków; informacja o braku przydziału                            |
| Doradca AI             | Skeleton historii i wiadomości; nowa rozmowa i propozycje pytań                |

Skeletony mają tekst dla czytników ekranu, dekorację aria-hidden i wyłączoną
animację przy prefers-reduced-motion. Okresowe odświeżanie dostaw nie zastępuje
już listy skeletonem. Niepoprawny/pusty dzień ma komunikat zamiast oczekiwania
na wyłączone zapytanie. Strony `/403` i dowolny nieistniejący URL mają czytelny
stan i link powrotu. To nie zamyka odrębnego audytu dostępności I-107.

## Weryfikacja

80 testów frontendu przechodzi. Nowe przypadki sprawdzają awarię renderowania,
ukrycie szczegółów, brak połączenia i powrót, polskie mapowanie kodów, deduplikację,
zamknięcie/wygaśnięcie toastów, normalne 401/404, anulowanie i zdarzenia offline.
Dotychczasowe testy formularzy, menu, zamówień, kuriera i AI przechodzą po zmianie
stanów ładowania. TypeScript, lint i build produkcyjny przechodzą.

Chromium 375/1365 px z kontrolowanymi odpowiedziami API: HTTP 500 publicznego menu
zostawia nagłówek, komunikat i przycisk ponowienia, bez szczegółów serwera. Zerwanie
połączenia pokazuje baner; sprawdzono także 404 i 403. Brak przewijania całej strony
w poziomie. Ekran awaryjny błędu React jest sprawdzony testem komponentu.
