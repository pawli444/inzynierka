# Responsywność i dostępność - I-107

Menu główne jest zwijane poniżej 1024 px. Przycisk ma nazwę, aria-controls i
aktualne aria-expanded; Escape zamyka menu i zwraca fokus na przycisk. Zmiana
strony zamyka menu i przenosi fokus do main. Zmiana samych filtrów w URL nie
odbiera fokusu użytkownikowi wpisującemu tekst. Pozostaje link „Przejdź do treści”.
Przyciski ikonowe i grafiki posiłków mają nazwy/alt; dekoracje nie zastępują tekstu.

Fokus klawiatury ma wyraźny ciemny obrys, także w polach formularzy. Tekst muted
przyciemniono z #64716a do #59675f: wcześniejszy kontrast na zielonym tle wynosił
4,31:1 i nie spełniał progu małego tekstu. Tydzień jadłospisu jest nazwaną,
fokusowalną sekcją przewijaną strzałkami. Paginacja katalogu zawija się na telefonie.
Przewijana tabela ma własny kontekst pozycji, dzięki czemu ukryte nazwy przycisków
nie rozciągają całej strony. Tabela przewija się wewnątrz kontenera.

## Zakres kontroli 2026-11-13

Build produkcyjny Vite, Chromium, API z kontrolowanymi danymi. Sprawdzono każdy
z 22 widoków na szerokościach **375 / 768 / 1440 px**: strona główna, opis działania,
menu, login, rejestracja, konto, profil, jadłospis, checkout, lista i szczegóły
zamówienia, success/cancel płatności, nowa i istniejąca rozmowa AI, katalog i import
menu administratora, statusy zamówień, trasy administratora, trasa kuriera, 403 i 404.

Dodatkowo na tych samych szerokościach sprawdzono trzy dalsze kroki kreatora
profilu, modal szczegółów posiłku i formularz edycji administratora. Razem **81
stanów widoków** bez wykrytych naruszeń reguł axe WCAG A/AA i bez przewijania całej
strony w poziomie. Pierwszy przebieg wykrył problemy kontrastu, dostępu do przewijania
i szerokości katalogu; zostały poprawione, a odpowiednie kontrole ponowione.

| Lighthouse Accessibility, snapshot 1440 px | Wynik |
| ------------------------------------------ | ----- |
| Strona główna                              | 100   |
| Publiczne menu                             | 100   |
| Checkout                                   | 100   |
| Doradca AI                                 | 100   |
| Katalog administratora                     | 100   |

Lighthouse snapshot sprawdza załadowany ekran, także po uwierzytelnieniu; nie jest
pomiarem wydajności nawigacji. Wstępny wynik strony głównej 95 został podniesiony
do 100 po poprawie kontrastu. Szczegóły narzędzi, ścieżek i wyników są w
[frontend-accessibility.json](quality/frontend-accessibility.json).

## Klawiatura i ograniczenia

Na 375 i 1440 px wykonano samą klawiaturą: login → wejście do jadłospisu → generowanie
→ akceptacja → checkout → zgoda na regulamin → utworzenie zamówienia → ponowna zgoda
na ekranie płatności → przekierowanie Stripe. Użyto Tab, Enter, Space i wpisywania
tekstu, bez kliknięć i programowego ustawiania fokusu. API i docelowa strona Stripe
były kontrolowane, więc ta próba nie obciąża karty i nie dowodzi działania dostawcy.
Rzeczywistą integrację Stripe sprawdzono osobno w I-103. Tydzień na telefonie
osiągnięto Tab, a strzałki przesunęły go o 320 px.

82 testy frontendu, TypeScript, lint i build przechodzą. Nowe testy komponentu
sprawdzają rozwijanie menu, Escape, powrót fokusu i zmianę strony. Automatyczne
wyniki i przegląd klawiatury nie są deklaracją pełnej zgodności z WCAG ani testem
wszystkich czytników ekranu. Pomiar wydajności jest opisany w
[I-108](frontend-performance.md).
