# E16. Konto profil dostawy i zapisane plany

Źródłem zakresu jest [audyt interfejsu w przeglądzie NutriPlan](../../docs/thesis/przeglad-aplikacji-nutriplan.md#8-audyt-dostępności-funkcji-w-interfejsie). Ścieżki w wykazie zaczynają się od `/api/v1`. Numery zadań wyznaczają kolejność. Odbiór każdego zadania wymaga przejścia rzeczywistej ścieżki użytkownika, sprawdzenia komunikatów błędów i zachowania kontroli ról oraz własności zasobów.

### I-150 - Odzyskiwanie hasła

- [x] Publiczny formularz zgłoszenia i formularz otwierany z linku wiadomości. Sprawdzić cały przepływ z Mailpit, komunikat neutralny i wygaśnięcie tokenu.

- `POST /auth/password-reset/request`
- `POST /auth/password-reset/confirm`

### I-151 - Zmiana hasła

- [x] Formularz na własnym koncie z potwierdzeniem i ponownym logowaniem po sukcesie.

- `PATCH /users/me/password`

### I-152 - Zarządzanie adresami

- [x] Edycja i usunięcie adresu na koncie, wybór domyślnego oraz odświeżenie listy w checkout.

- `PATCH /users/me/addresses/{id}`
- `DELETE /users/me/addresses/{id}`

### I-153 - Preferowane godziny dostaw

- [x] Odczyt i zapis zakresu UTC w Moich dostawach. Wyjaśnić zastosowanie do nowych dostaw.

- `GET /delivery/preferences`
- `PATCH /delivery/preferences`

### I-154 - Bieżący jadłospis i szkice

- [x] Pokazać aktywny plan, listę zapisanych planów i kasowanie wyłącznie szkiców z potwierdzeniem.

- `GET /meal-plans/current`
- `DELETE /meal-plans/{id}`

## Weryfikacja I-150–I-154

Chromium z lokalnym gatewayem i Mailpit. Reset od formularza logowania przez
prawdziwy link e-mail do ponownego zalogowania. Sprawdzono jednorazowość
linku, błędne obecne hasło i poprawną zmianę hasła. Dla tego samego konta
testowego sprawdzono edycję, wybór domyślnego i usunięcie adresu, odczyt
zapisanego okna dostawy oraz wybór aktualnego tygodnia i usunięcie szkicu.
