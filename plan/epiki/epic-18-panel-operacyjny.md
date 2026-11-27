# E18. Administracja katalogiem kontami i logistyką

Źródłem zakresu jest [audyt interfejsu w przeglądzie NutriPlan](../../docs/thesis/przeglad-aplikacji-nutriplan.md#8-audyt-dostępności-funkcji-w-interfejsie). Ścieżki w wykazie zaczynają się od `/api/v1`. Numery zadań wyznaczają kolejność. Odbiór każdego zadania wymaga przejścia rzeczywistej ścieżki użytkownika, sprawdzenia komunikatów błędów i zachowania kontroli ról oraz własności zasobów.

### I-159 - Zarządzanie aktywnością kont

- [x] Osobny widok ADMIN z istniejącą listą użytkowników, filtrowaniem i zmianą aktywności. Serwer nadal rozstrzyga dozwolone operacje.

- `PATCH /admin/users/{id}`

### I-160 - Zbiorcza dostępność menu

- [x] Zaznaczanie posiłków i wspólne włączenie lub wyłączenie dostępności. Odświeżenie widoku po zapisie.

- `PATCH /admin/meals/availability`

### I-161 - Monitoring i ponawianie powiadomień

- [x] Lista metadanych z filtrem statusu oraz ponowienie dozwolonych pozycji. Sprawdzić z lokalnym transportem.

- `GET /admin/notifications`
- `POST /admin/notifications/{id}/retry`

### I-162 - Ustawienia kurierów i przydział wielu tras

- [x] Formularz pojemności, zmiany i obszaru. Wybrani kurierzy, data, algorytm i wynik każdego przydziału. Zachować generowanie jednej trasy.

- `PUT /admin/routes/couriers/{id}`
- `POST /admin/routes/allocate`

Formularz wczytuje istniejące ustawienia aktywnego konta przez
`GET /admin/routes/couriers/{id}`.

## Weryfikacja

Chromium sprawdził filtry i zmianę aktywności konta, zbiorcze włączanie i
wyłączanie posiłków, ponowienie powiadomienia oraz odczyt, zapis i użycie
profilu kuriera w przydziale tras. Testy API objęły członkostwo w rolach,
rzeczywiste ponowienie przez lokalny Mailpit oraz atomowy przydział 60
syntetycznych dostaw z testową macierzą odległości.
