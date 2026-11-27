# E14. Poprawki po próbach aplikacji

## Doradca, okna modalne i trasy dostaw

### I-138 — Dopytywanie w doradcy żywieniowym

**Etykiety** `backend` `testing` · **Zależności** I-048, I-049, I-102 · **Estymata** 4 h

**Cel** Użytkownik może używać nazw produktów i krótkich dopytań w ramach rozmowy.

- [x] Pytanie o produkt, np. „Czy masło roślinne nadaje się do pieczenia?”, działa również w nowym czacie.
- [x] Dopytanie korzysta z maksymalnie pięciu poprzednich par wiadomości z wybranej rozmowy.
- [x] Lokalne odmowy nie zacierają kontekstu i nie trafiają do dostawcy modelu.
- [x] Zachowano kontrolę własności rozmowy, redakcję danych i blokady tematów medycznych oraz prób zmiany zasad działania.

Testy integracyjne sprawdzają historię zapisaną w bazie. Po przebudowaniu serwisu
sprawdzono też obie przykładowe wiadomości z rzeczywistym modelem Groq.

### I-139 — Zamykanie modali przez kliknięcie w tło

**Etykiety** `frontend` `testing` · **Zależności** I-098, I-100 · **Estymata** 2 h

**Cel** Okna szczegółów posiłku i podmiany pozycji zamykają się po kliknięciu lub dotknięciu przyciemnionego tła.

- [x] Kliknięcie wewnątrz okna zostawia je otwarte.
- [x] Po zamknięciu fokus wraca do elementu otwierającego.
- [x] Przycisk zamknięcia, Escape i tło respektują zapis lub weryfikację podmiany w toku.

### I-140 — Weryfikacja algorytmów dostaw w aplikacji

**Etykiety** `testing` `docs` · **Zależności** I-086, I-087, I-088, I-089 · **Estymata** 2 h

**Cel** Potwierdzić, jakie algorytmy są dostępne z panelu administratora i gdzie kurier widzi przypisaną trasę.

- [x] Sprawdzono wybór algorytmu i porównanie NN oraz 2-opt na danych testowych.
- [x] Udokumentowano ścieżki administratora i kuriera oraz wymagane dane wejściowe.

Algorytmy były już zaimplementowane. Weryfikację wyboru i porównania wykonano w
testach frontendu i dostaw. Opis użycia jest w [dokumentacji tras](../../docs/courier-routes.md).
