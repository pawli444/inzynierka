# Doradca AI — I-048

Serwis recommendations-service udostępnia API rozmów przez gateway:

- `GET /api/v1/ai/disclosure`: informacja o przekazaniu danych do Groq.
- `POST /api/v1/ai/conversations`: `{ "externalProcessingAccepted": true }`,
  opcjonalnie `mealPlanId` własnego planu. Akceptacja jest zapisywana z wersją informacji.
- `GET /api/v1/ai/conversations`: do 50 ostatnich własnych rozmów.
- `GET /api/v1/ai/conversations/:id`: własna rozmowa i do 100 ostatnich wiadomości.
- `POST /api/v1/ai/conversations/:id/messages`: `{ "content": "Dlaczego tyle białka?" }`.

Wymagane JWT. Cudza rozmowa/plan daje 403. Brak akceptacji zewnętrznego
przetwarzania daje 400. Wiadomości mają limit 2000 znaków, a do kontekstu
trafia dziesięć ostatnich wiadomości. Model jest konfigurowany przez GROQ_MODEL,
sekret przez GROQ_API_KEY, łączny limit dostawcy przez GROQ_TIMEOUT_MS (maks. 15 s).
Brak sekretu lub awaria Groq daje 503, bez blokowania API jadłospisów.
Gateway ma dla AI timeout 20 s. Po błędzie nie zapisujemy fikcyjnej odpowiedzi.
Równoległe odpowiedzi na tę samą rewizję rozmowy są odrzucane konfliktem 409.

Do Groq wysyłamy wyłącznie wybrane liczby z profilu, cel, słownikowe alergeny
i liczbowe podsumowanie planu. Nie wysyłamy imienia, e-maila, adresu, identyfikatora
konta, ID posiłków ani nazw posiłków. Treść i historia przechodzą redakcję typowych
e-maili, telefonów, PESEL, UUID, linków i prostych fraz z nazwiskiem/adresem.
W bazie wiadomości także przechowujemy po tej redakcji. Redakcja jest heurystyczna:
nie wykrywa wszystkich danych osobowych i nie zapewnia anonimowości swobodnego tekstu.
Ograniczenie to jest jawnie podane w informacji wymagającej akceptacji użytkownika.

AI nie ma narzędzi do generowania/zmieniania jadłospisów ani zamówień. Odpowiedzi
otrzymują klauzulę o niezastępowaniu porady lekarskiej. Szczegółowe filtry i testy
adversarialne to I-049; interfejs użytkownika powstanie w epiku frontendowym.
Streaming SSE jest opcjonalny i nie został włączony.

Zapisujemy model, total_tokens i latencyMs przy odpowiedzi. Testy sprawdzają
konfigurację modelu, najwyżej jedno ponowienie po 429/5xx, brak ponowienia po 401,
timeout, własność rozmów, redakcję kontekstu i atomowy zapis wiadomości/metryk.

Integracja wykorzystuje bezpośrednio udokumentowany endpoint HTTP oraz
`max_completion_tokens`, bez SDK OpenAI:
[Groq API Reference](https://console.groq.com/docs/api-reference#chat-create).
