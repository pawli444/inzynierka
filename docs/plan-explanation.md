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
Bez akceptacji API zwraca 400 z informacją o dostawcy. Groq otrzymuje metryki
planu bez identyfikatorów, nazw posiłków, danych konta i listy restrykcji.
Wybiera dzień z przedstawionych danych i ustala kolejność czterech tematów.
Serwer układa opis z zatwierdzonych szablonów, podstawiając do każdego zdania
właściwe pole i jednostkę. Zwraca 503, gdy odpowiedź dostawcy zawiera nieznane
pola, złą kolejność tematów albo wskazuje dzień spoza danych. Podsumowanie
liczbowe pozostaje dostępne przy zwykłym odczycie endpointu.

Układ opisu ma cache 30 min po hashu podsumowania. Serwer waliduje ten sam
format przy odczycie cache, a opis zawsze powstaje z aktualnego podsumowania.
Awaria cache nie wyłącza wyjaśnienia. Działa też limiter zapytań AI.
Testy porównują metryki z zapisanym planem, sprawdzają cache narracji,
odrzucenie nowych liczb, słownych wartości i błędnej jednostki, działanie HTTP
bez dostawcy i wymóg akceptacji.
