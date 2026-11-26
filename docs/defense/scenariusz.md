# Demonstracja na 9 minut

## Przygotowanie przed prezentacją

1. Uruchom projekt i dane startowe według [README](../../README.md). Otwórz
   frontend na `localhost:5173`, Swagger na `localhost:8080/docs/` i Mailpit na
   `localhost:8025`. Dane i hasła testowe po `make seed` są w lokalnym
   `.demo-accounts.json`. Używaj wyłącznie kont i adresów demonstracyjnych.
2. Przygotuj dwa okna z odrębnymi profilami przeglądarek. W pierwszym pokażesz
   rejestrację nowego klienta. Po wygenerowaniu planu zachowaj adres z `?id=`,
   aby wrócić do tego samego planu po czacie. W drugim oknie zaloguj administratora i zapisz jego
   profil żywieniowy przed demonstracją. Przygotuj autoryzację w Swaggerze przed
   rozpoczęciem nagrywania. Zapamiętaj nazwę kuriera do wyboru w panelu tras.
3. Wybierz poniedziałek oddalony co najmniej o 48 godzin. Dla próby płatności
   przygotuj testowy Stripe i listener, który kieruje webhooki do lokalnego API.
   Tryb `mailhog` kieruje wiadomości do dostarczonego Mailpita. Zewnętrzne wysyłki
   i rzeczywiste karty pozostają poza demonstracją.
4. Sprawdź odpowiedź czatu z Groq na syntetycznym profilu, jeśli integracja jest
   dostępna. Do geokodowania nowego adresu podczas pokazu potrzebny jest ORS.
   `ORS_MOCK=true` wylicza czasy przejazdu dla wcześniej zweryfikowanych
   współrzędnych. W próbie offline współrzędne fikcyjnego adresu zapewnia
   fixture. Otwórz slajdy i raport offline jako zakładki zastępcze.

## Przebieg

| Czas      | Co pokażesz                                                                                                                  | Punkt kontrolny                                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:45 | Cel projektu i slajd z architekturą                                                                                          | Użytkownik układa tygodniowy plan w ramach budżetu i ograniczeń.                                                                                                                               |
| 0:45–2:10 | Zarejestruj klienta, zaloguj się i przejdź cztery kroki profilu                                                              | Profil zapisany. Można podać syntetyczne dane z [próby E2E](../../testing/e2e/journeys.spec.ts).                                                                                               |
| 2:10–3:00 | Wygeneruj plan bez wskazywania algorytmu                                                                                     | Pokaż siedem dni, koszt, makro i algorytm zwrócony przez API. Domyślnie próbowany jest GA.                                                                                                     |
| 3:00–4:15 | W osobnym oknie Swagger wykonaj `POST /api/v1/meal-plans/generate` jako ADMIN                                                | Użyj autoryzacji JWT i wartości `algorithm: "milp"` z odpowiednio wybraną datą `weekStart`. Pokaż `algorithm` i pierwszą próbę w `inputSnapshot.optimizationAttempts`.                         |
| 4:15–5:05 | Wróć do klienta. Kliknij „Omów ten jadłospis z doradcą AI”, zaakceptuj informację i zapytaj „Dlaczego mam jeść tyle białka?” | AI wyjaśnia plan. Walidacja i zapis jadłospisu są osobną częścią aplikacji.                                                                                                                    |
| 5:05–6:55 | Zaakceptuj plan, wybierz lub dodaj testowy adres, utwórz zamówienie i opłać w Stripe testowym                                | Upewnij się, że po webhooku status płatności jest potwierdzony.                                                                                                                                |
| 6:55–8:20 | Otwórz wiadomość w Mailpit. W panelu `/admin/routes` wybierz datę dostawy i kuriera                                          | Wygenerowana trasa ma zapisane przystanki i ETA. Dla przyszłej daty użyj panelu administratora lub odczytu w Swaggerze przez właściciela trasy. Widok kuriera „dzisiaj” dotyczy bieżącej daty. |
| 8:20–9:00 | Wróć do slajdu wyników i wniosków                                                                                            | Wyjaśnij, czemu przewaga GA przy 4 s wystarczyła do wyboru. Przy 10 s metody miały taki sam odsetek poprawnych planów.                                                                         |

Jeśli MILP nie zwróci planu w budżecie na bieżącym katalogu, pokaż listę prób
w odpowiedzi i wyjaśnij fallback. Dobierz przed prezentacją konto i katalog
sprawdzone dla obu metod. Przejście na MILP jest parametrem jednego żądania.
Drugi proces aplikacji ani zmiana `.env` nie są potrzebne. [ADR-008](../adr/ADR-008-default-optimizer.md).

## Próba i plan awaryjny

Zmierz przebieg od pierwszego slajdu do wniosków w dwóch próbach. Odnotuj osobno
czas przygotowania środowiska i czas prezentacji. Dwie automatyczne próby
techniczne można uruchomić poleceniem `npm run test:e2e -- --rehearsal --build`.
Ich raport obejmuje rejestrację, GA i MILP, czat, płatność, Mailpit i trasę
tego samego zamówienia. Czas techniczny mierzy pracę przeglądarki i usług.

Zacznij pomiar po przygotowaniu okien i zalogowaniu administratora. Zatrzymaj go
po ostatnim wniosku. Wlicz czekanie na solver, płatność testową i powrót do
slajdów. Jeżeli w trakcie przełączysz się na nagranie, zapisz przyczynę i wykonaj
od nowa próbę prezentacji na żywo.

| Próba na żywo | Data | Czas od pierwszego slajdu do wniosków | Kroki pominięte lub przerwane |
| --- | --- | --- | --- |
| Pierwsza | | | |
| Druga | | | |

Dwie pełne próby zaliczają kryterium I-137, jeśli każda mieści się w przedziale
8–10 minut i pokazuje ścieżkę aż do trasy z ETA.

Przy braku sieci przełącz na slajdy i [nagranie offline](demo-offline.mp4).
Warstwa opisowa filmu wskazuje symulacje Stripe, Groq i ORS. Przy ponownym
nagrywaniu używaj kont testowych. Przed użyciem sprawdź odtwarzanie i usuń
z kadru tokeny, hasła, prywatne adresy oraz konfigurację.
