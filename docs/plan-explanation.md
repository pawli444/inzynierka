# I-050 — wyjaśnienie jadłospisu

`GET /api/v1/meal-plans/:id/explanation` wymaga JWT właściciela planu. Domyślnie
zwraca `data.deterministic` i `narrative: null`. Liczby są obliczane przez
evaluatePlan z lokalnych snapshotów; endpoint nie potrzebuje Groq ani menu-service.
Cele są snapshotem z generowania, nie aktualnym profilem użytkownika.

Zwracane są kalorie per dzień/slot, realizacja makro, koszt i budżet w groszach
oraz złotych, odsetek wykorzystania budżetu, unikalne posiłki, różnorodność,
entropia, błędy MAPE i naruszenia reguł. Nowe plany zapisują listę posiłków
odrzuconych przez alergeny, dietę, nielubiane składniki, dostępność lub limit
puli. Starsze plany mają w tym miejscu null — brak historycznych danych.
Kaloryczność jest ograniczana na poziomie dnia, więc samo niewybranie dania
nie uprawnia do przypisania mu powodu „zła kaloryczność”.

Opcjonalne parametry `?narrative=true&externalProcessingAccepted=true` włączają
opis Groq po jawnej akceptacji zewnętrznego przetwarzania, tak jak w czacie.
Bez akceptacji API zwraca 400 z informacją o dostawcy. Kontekst AI zawiera
podsumowanie liczbowe, bez ID/nazw posiłków, danych konta i listy restrykcji.
Wartości zaokrąglamy do dwóch miejsc przed przekazaniem. Każdy literał liczbowy
z opisu jest sprawdzany względem danych; nieznana liczba daje 503. Sprawdzenie
nie zapewnia poprawnego przypisania wartości do opisu ani interpretacji słownie
zapisanych liczb. Część deterministyczna pozostaje źródłem wiarygodnych wartości.

Opis ma cache 30 min po hashu podsumowania; zmiana danych zmienia klucz.
Awaria cache nie wyłącza wyjaśnienia. Działa też limiter zapytań AI.
Testy porównują metryki z zapisanym planem, sprawdzają cache narracji,
odrzucenie zmyślonej liczby, działanie HTTP bez dostawcy i wymóg akceptacji.
