# I-051 — akceptacja i walidacja oferty

`PATCH /api/v1/meal-plans/:id/accept` wymaga JWT właściciela i statusu DRAFT.
Ponownie ocenia plan z zapisanymi regułami, pobiera aktualny profil/restrykcje
i ofertę, sprawdza wersje, ceny, dostępność, alergeny oraz makro. Niepełny lub
uszkodzony snapshot daje 422 INVALID_MEAL_PLAN. Nieaktualna oferta/profil lub
przeszły pierwszy dzień daje 409 PLAN_STALE. Awaria zależności daje 503.
Nie zmieniamy cen ani posiłków; użytkownik musi wygenerować nowy plan.

`POST /internal/meal-plans/:id/validate-order` wymaga X-Service-Token oraz
`{"userId":"..."}`. Dopuszcza tylko ACCEPTED i zwraca zweryfikowany snapshot
planu, aktualne wersje i ponownie obliczone metryki. Cena pochodzi ze snapshotu
porównanego z aktualną ofertą, nie z klienta. Orders-service musi nadal pilnować
UNIQUE(mealPlanId), idempotencji checkoutu i terminów dostawy (I-055).

`order.created` wymaga mealPlanId, userId i orderId. Konsument Streams zapisuje
ORDERED i ProcessedEvent w jednej transakcji, a dopiero potem XACK. Powtórki nie
powielają efektu; pending jest ponawiane, osierocone wpisy przejmowane po 60 s.
Błędne zdarzenia pozostają pending i są logowane. Zdarzenie nie ustawia statusu
na DRAFT ani nie reaktywuje ARCHIVED.

`GET /api/v1/meal-plans/current` zwraca aktywny ACCEPTED/ORDERED z zakresem
zawierającym dzisiejszą datę UTC lub 404. Usuwanie dotyczy tylko DRAFT.
Archiwizator co godzinę oznacza plany starsze niż 56 dni jako ARCHIVED,
zachowując wszystkie pozycje i metryki. Pierwsze sprawdzenie następuje w ciągu
minuty od uruchomienia serwisu.

Testy HTTP pokrywają akceptację, nielegalne ponowienie, zmianę profilu/ceny,
brak cichej zmiany snapshotu, current, uszkodzony plan, walidację checkoutu,
Streams, idempotencję projekcji, archiwizację i blokadę usuwania ORDERED.

## Edycja szkicu

Właściciel szkicu może zablokować pozycje kłódką, przeliczyć wskazany dzień
lub wybrać inną potrawę. Podgląd pokazuje koszt i wartości odżywcze przed i po
zmianie oraz wszystkie posiłki, które solver zamienił tego dnia. Zapis i cofnięcie
od razu odświeżają podsumowanie na otwartej stronie. Po akceptacji kolejna zmiana
wymaga wygenerowania osobnego szkicu i jego ponownej akceptacji.

| Operacja publiczna | Dane i działanie |
| --- | --- |
| `GET /api/v1/meal-plans/:id/items/:itemId/alternatives` | Do 20 dostępnych potraw z tej samej kategorii, po filtrach profilu i w kolejności dopasowania CBF. |
| `POST /api/v1/meal-plans/:id/reoptimize` | `expectedRevision`, pełna lista `lockedItemIds` i opcjonalny `day` od 1 do 7. Z podanym dniem pozostałe posiłki są stałe. |
| `POST /api/v1/meal-plans/:id/items/:itemId/swap` | `mealId`, `expectedRevision` i opcjonalna lista blokad. `preview: true` zwraca porównanie i `previewFingerprint` bez zapisu. Przy zapisie `expectedPreview` potwierdza dokładnie ten wynik. |
| `POST /api/v1/meal-plans/:id/undo` | `expectedRevision`. Przywraca jadłospis i blokady sprzed ostatniego zapisu. |

Każdy zapis sprawdza bieżący profil, wersję menu, reguły całego tygodnia i
rewizję planu. Transakcja aktualizuje pozycje, dzienne sumy, metryki tygodnia
i kopię do cofnięcia. Wyścig z akceptacją albo drugą edycją kończy się błędem
409. Zmiana wyniku względem podglądu wymaga ponownego wyświetlenia porównania.
Gdy wszystkie pozycje są zablokowane, serwis zapisuje blokady i zachowuje
posiłki oraz obliczone wartości.

Przeliczenie dnia używa modelu MILP z jedną dopuszczalną zmienną dla każdego
stałego miejsca. Przeliczenie całego tygodnia korzysta z GA, który zachowuje
zablokowane geny podczas tworzenia, krzyżowania i mutacji. Niezależny ewaluator
sprawdza końcowy plan, w tym limit powtórzeń, alergeny i budżet całego tygodnia.

Test integracyjny z odizolowanym PostgreSQL i Redis potwierdza odpowiedź HTTP
poniżej 1 s dla podmiany dnia na kontrolowanym katalogu. Sprawdza także
uprawnienia, nieaktualną rewizję, rozbieżny podgląd, cofnięcie i blokadę
edycji po akceptacji. [Dokumentacja API](api-documentation.md).
