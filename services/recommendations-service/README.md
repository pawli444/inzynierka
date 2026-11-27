# API jadłospisów

Serwis działa w Docker Compose na porcie wewnętrznym 3004. Publiczny dostęp
prowadzi przez gateway `http://localhost:8080/api/v1/meal-plans`.

```sh
npm run db:migrate:recommendations
docker compose up -d --build recommendations-service api-gateway
```

Wymagany jest token dostępu otrzymany przez logowanie. Generacja:

```http
POST /api/v1/meal-plans/generate
Authorization: Bearer <access-token>
Content-Type: application/json

{"weekStart":"2026-12-28"}
```

Pierwsza data jest jawna; plan obejmuje tę datę i sześć kolejnych dni.
Endpoint pobiera profil i restrykcje z users-service, aktualną ofertę z
menu-service, filtruje posiłki, uruchamia optymalizację i zapisuje wynik.
ADMIN może podać dodatkowo `algorithm`: `milp`, `genetic` lub `greedy`.
Limit wynosi 10 prób generowania na godzinę per użytkownik.

- `GET /api/v1/meal-plans?page=1&limit=20`: własne plany i paginacja.
- `GET /api/v1/meal-plans/:id`: siedem dni, snapshoty posiłków i metryki.
- `DELETE /api/v1/meal-plans/:id`: usunięcie wyłącznie własnego DRAFT.
- `GET /internal/meal-plans/:id`: pełny plan; wymaga X-Service-Token.

Odpowiedź generacji ma status 201 i pole `data`. Kwoty są w groszach.
Snapshot zawiera profil, restrykcje, wagi, ograniczenia, wersje, seed i
konfigurację. Każdy plan przechodzi niezależny evaluatePlan przed zapisem.
Zdarzenie mealplan.generated jest zapisywane atomowo z planem w PostgreSQL,
a worker publikuje je do Redis Streams z ponowieniami po awarii.

Brak profilu daje 422, cudzy plan 403, zmiana profilu/menu podczas generowania
409 PLAN_STALE, awaria usługi zależnej 503, a brak wyniku w limicie 504.
Generacja ma budżet 8 sekund, gateway 12 sekund. Algorytm otrzymuje czas
pozostały po pobraniu danych, z rezerwą na sprawdzenie wersji i zapis.
Akceptacja planu i checkout należą do kolejnych zadań; obecnie generacja tworzy DRAFT.

Diagnostyka przed solverem zwraca 422 z kodem `INSUFFICIENT_MEALS`,
`CALORIE_TARGET_UNREACHABLE` lub `BUDGET_TOO_LOW` i konkretną sugestią w `details`.
`minimumBudgetPln` jest w groszach i stanowi dolną granicę - poprawne makro może
wymagać większej kwoty. System nie zmienia sam celu, alergii, budżetu ani tolerancji.

## Własny tydzień

`POST /api/v1/meal-plans/generate` przyjmuje również `selections` zamiast
`algorithm`. To tablica siedmiu dni od `weekStart`. Każdy dzień zawiera do pięciu
par kategoria i UUID dania. W częściowym tygodniu solver uzupełnia puste
miejsca, a serwer zachowuje pozycje klienta i oznacza je jako zablokowane. Serwer pobiera ceny i parametry z menu i sprawdza
dostępność oraz ograniczenia z profilu. Ocena C1–C9 decyduje o przyjęciu
dokładnego wyboru. Serwer zapisuje poprawny plan jako szkic. Metoda `MANUAL` oznacza w pełni
ręczny wybór. W przypadku uzupełnienia zapisuje metodę użytego solvera. Akceptacja i zakup ponownie sprawdzają aktualność danych.
