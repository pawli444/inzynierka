# Doradca AI - I-048

Po zalogowaniu przycisk w prawym dolnym rogu otwiera panel rozmowy. „Historia
rozmów” pokazuje zapisane wątki. Zamknięcie panelu zachowuje bieżący wątek
i szkic wiadomości podczas nawigacji po aplikacji. Link z jadłospisu otwiera
formularz nowej rozmowy z kontekstem wybranego tygodnia. Starsze linki
`/advisor` nadal otwierają odpowiadający im widok.

Pole wiadomości jest dostępne od razu. Informacja o Groq jest widoczna
przy pierwszej wiadomości i zawiera rozwijane szczegóły. Wysłanie przyciskiem
lub klawiszem Enter zakłada
rozmowę, zapisuje wersję informacji i wysyła pytanie. Po awarii dostawcy
wpisana wiadomość może zostać ponowiona w tej samej rozmowie.

Serwis recommendations-service udostępnia API rozmów przez gateway:

- `GET /api/v1/ai/disclosure`: informacja o przekazaniu danych do Groq.
- `POST /api/v1/ai/conversations`: `{ "externalProcessingAccepted": true }`,
  opcjonalnie `mealPlanId` własnego planu. Akceptacja jest zapisywana z wersją informacji.
- `GET /api/v1/ai/conversations`: do 50 ostatnich własnych rozmów.
- `GET /api/v1/ai/conversations/:id`: własna rozmowa i do 100 ostatnich wiadomości.
- `POST /api/v1/ai/conversations/:id/messages`: `{ "content": "Dlaczego tyle białka?" }`.

Wymagane JWT. Cudza rozmowa/plan daje 403. Brak akceptacji zewnętrznego
przetwarzania daje 400. Wiadomości mają limit 2000 znaków. Model otrzymuje do
pięciu ostatnich par pytanie–odpowiedź z otwartej rozmowy, od najstarszej do
najnowszej. Lokalne odmowy i ich pytania pozostają widoczne w historii czatu.
Pomijamy je w kontekście modelu. Ten sam mechanizm działa po ponownym otwarciu
rozmowy. Nowy czat ma osobną historię. Model jest konfigurowany przez GROQ_MODEL,
sekret przez GROQ_API_KEY, łączny limit dostawcy przez GROQ_TIMEOUT_MS (maks. 15 s).
Brak sekretu lub awaria Groq daje wynik 503, bez blokowania API jadłospisów.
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
adversarialne to I-049; interfejs I-102 opisuje [advisor-ui.md](advisor-ui.md).

## Odpowiedź przez SSE

Ten sam POST obsługuje `Accept: text/event-stream`. Po sprawdzeniu uprawnień,
treści i kontekstu otwiera strumień HTTP 200 i od razu wysyła zdarzenie
`processing`. Bez tego nagłówka odpowiedź zachowuje format JSON i kod 201.

Każda ramka `data:` zawiera JSON. Po otrzymaniu całej odpowiedzi serwis
sprawdza ją, redaguje dane, dopisuje klauzulę i zapisuje obie wiadomości
w transakcji. Dopiero wtedy publikuje kolejne `delta` z tekstem i kończy
zdarzeniem `message` z zapisaną wiadomością. Tokeny bezpośrednio z Groq
nie trafiają do użytkownika.

Przed otwarciem strumienia błędy mają zwykły status HTTP i JSON. Gdy strumień
już trwa, ostatnie zdarzenie `error` zawiera logiczny `status` i `code`.
W tym przypadku status HTTP 200 oznacza otwarcie strumienia. Brak końcowego
zdarzenia oznacza niepewny wynik dla klienta, więc przed ponowieniem odczytaj
historię rozmowy. Gateway przekazuje ramki w trakcie połączenia, a odpowiedź
wysyła nagłówek `X-Accel-Buffering: no` dla Nginx.

I-049: backend ma heurystyczny filtr wejścia (temat, porady medyczne i typowe
próby zmiany instrukcji), a także sprawdzenie odpowiedzi dostawcy pod kątem
tych ostatnich dwóch kategorii. Lokalna odmowa nie wywołuje Groq i ma
tokensUsed=0 oraz model=local-policy. Próby injection logują powód i correlationId,
bez treści wiadomości. Limit 20 prób/h jest współdzielony między rozmowami.
Filtry mogą dać fałszywą odmowę lub pominąć obfuskację; nie są pełnym systemem
moderacji medycznej. Klauzula UI i jawna akceptacja informacji są wdrożone w I-102.

I-138: nazwa produktu wystarczy jako pytanie. Doradca przyjmuje także krótkie
dopytania typu „jogurty? rozwiń”. Przy samym „rozwiń” w nowej rozmowie prosi
o temat. Proste pytania rozpoznane jako niezwiązane nadal otrzymują lokalną
odmowę. Model interpretuje zakres pozostałych pytań według instrukcji doradcy.

Dla gotowych pytań o białko, nabiał i błonnik serwis ma krótkie odpowiedzi
informacyjne na wypadek nieuzasadnionej odmowy modelu. Czat pokazuje akapity,
nagłówki, listy i wyróżnienia w odpowiedziach. Surowy HTML jest wyświetlany
jako tekst. Klauzula w interfejsie jest nad rozmową, a API zachowuje ją w zapisie.

Kontrola rzeczywistego API 2026-11-11: stary domyślny model zwracał 404
model_not_found. Lista `/models` dla dostępnego klucza zawierała
`openai/gpt-oss-20b`; ustawiono go jako nowy domyślny, z reasoning_effort=low
i max_completion_tokens=700. Jedno pytanie o rolę białka, z syntetycznym
profilem MUSCLE_GAIN, zwróciło odpowiedź: 993 tokeny łącznie z wejściem,
6009 ms. Nie wysłano danych rzeczywistego użytkownika. Model można zmienić
przez GROQ_MODEL. [Dokumentacja modelu u dostawcy](https://console.groq.com/docs/model/openai/gpt-oss-20b).

Zapisujemy model, total_tokens i latencyMs przy odpowiedzi. Testy sprawdzają
konfigurację modelu, najwyżej jedno ponowienie po 429/5xx, brak ponowienia po 401,
timeout, własność rozmów, redakcję kontekstu i atomowy zapis wiadomości/metryk.

Integracja wykorzystuje bezpośrednio udokumentowany endpoint HTTP oraz
`max_completion_tokens`, bez SDK OpenAI:
[Groq API Reference](https://console.groq.com/docs/api-reference#chat-create).
