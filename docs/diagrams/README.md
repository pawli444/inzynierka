# Architektura NutriPlan — I-134

Stan implementacji 2026-11-25. Diagramy opisują lokalne wydanie
Docker Compose z TLS. Nie przedstawiają opcjonalnego wdrożenia AWS z I-131.

## Diagramy do przeglądania i do pracy dyplomowej

| Widok                                            | Źródło Mermaid                     | Eksport wektorowy              |
| ------------------------------------------------ | ---------------------------------- | ------------------------------ |
| C4: kontekst, osoby i systemy zewnętrzne         | [Mermaid](c4-context.mmd)          | [SVG](c4-context.svg)          |
| C4: kontenery, technologie i magazyny            | [Mermaid](c4-containers.mmd)       | [SVG](c4-containers.svg)       |
| C4: komponenty recommendations-service           | [Mermaid](c4-recommendations.mmd)  | [SVG](c4-recommendations.svg)  |
| ERD: users, 7 tabel                              | [Mermaid](erd-users.mmd)           | [SVG](erd-users.svg)           |
| ERD: menu, 8 tabel                               | [Mermaid](erd-menu.mmd)            | [SVG](erd-menu.svg)            |
| ERD: recommendations, 10 tabel                    | [Mermaid](erd-recommendations.mmd) | [SVG](erd-recommendations.svg) |
| ERD: orders, 8 tabel                             | [Mermaid](erd-orders.mmd)          | [SVG](erd-orders.svg)          |
| ERD: payments, 4 tabele                          | [Mermaid](erd-payments.mmd)        | [SVG](erd-payments.svg)        |
| ERD: notifications, 4 tabele                     | [Mermaid](erd-notifications.mmd)   | [SVG](erd-notifications.svg)   |
| ERD: delivery, 10 tabel                          | [Mermaid](erd-delivery.mmd)        | [SVG](erd-delivery.svg)        |
| Saga: zamówienie → płatność → siedem dostaw      | [Mermaid](order-saga.mmd)          | [SVG](order-saga.svg)          |
| Zdarzenia: producenci i pięć grup konsumentów    | [Mermaid](event-flow.mmd)          | [SVG](event-flow.svg)          |
| Generowanie: profil → CBF → solver → zapis planu | [Mermaid](plan-generation.mmd)     | [SVG](plan-generation.svg)     |

SVG zawiera tekst i geometrię wektorową, bez zależności od zewnętrznych obrazów
i bez limitu DPI. Wstawiaj SVG bezpośrednio do edytora pracy lub eksportuj PDF.
Dla dużych ERD, diagramu komponentów i pełnej sagi użyj strony poziomej A3,
załącznika albo podziału na strony; sprawdź rozmiar czcionki po umieszczeniu
w pracy. Sama wysoka rozdzielczość nie zapewnia czytelności po pomniejszeniu.
Jeżeli edytor wymaga PNG, eksportuj z SVG dla docelowego rozmiaru w ≥300 dpi.
PNG podglądowe z narzędzia służą tylko przeglądowi i nie są materiałem drukarskim.

## Jak czytać C4

Model C4 rozdziela kontekst systemu, kontenery i komponenty. Kontener oznacza
uruchamianą aplikację lub magazyn danych. Komponent jest częścią kodu wewnątrz
jednej aplikacji. Wszystkie trzy widoki używają Mermaid flowchart:
[C4 nie narzuca notacji](https://c4model.com/diagrams/notation).
Kolor niebieski oznacza aplikację/system na poziomach 1–2, komponent TypeScript
na poziomie 3; zielony oznacza magazyn danych, szary otoczenie.
Strzałki mają opis celu lub protokołu. Przerywane połączenia w L2 oznaczają
Redis lub jednorazową migrację DDL; w L3 Redis.

L2 pokazuje wejście przez nginx i gateway, siedem usług oraz ich główne
zależności infrastrukturalne. Bazy są osobne logicznie, ale działają w jednym
procesie PostgreSQL. Żadna usługa nie dostaje prawa do SQL w cudzej bazie.
Migrator jest procesem jednorazowym. Lokalna instalacja nie zapewnia HA.
Gateway czeka na odpowiedź usługi do 5 s w standardowych ścieżkach,
12 s przy generowaniu jadłospisu i 20 s dla AI, narracji oraz porównania
i przydzielania tras dostaw. Przeglądarka pobiera kafelki OpenStreetMap po
otwarciu mapy trasy.

Dla czytelności L2 nie zawiera wszystkich połączeń REST pomiędzy usługami.
Uzupełnia go poniższa tabela; scenariusze pokazują diagramy procesów.

| Wywołujący      | Usługa docelowa          | Cel                                                          |
| --------------- | ------------------------ | ------------------------------------------------------------ |
| api-gateway     | siedem usług biznesowych | Publiczne API, przekazanie zweryfikowanej tożsamości         |
| recommendations | users, menu              | Świeży profil, menu i wersje; ponowna kontrola przed zapisem |
| orders          | users, recommendations   | Adres, zaakceptowany i aktualny plan, snapshot zamówienia    |
| orders / saga   | payments                 | Dowód płatności i zapisanej zgody, zlecenie odnowienia        |
| payments        | orders                   | Właściciel, stan i kwota przed Checkout                      |
| delivery        | orders, users            | Snapshot zamówienia oraz weryfikacja kuriera                 |
| notifications   | users, orders            | Kontakt odbiorcy oraz kontekst dostawy lub subskrypcji        |

To wewnętrzny HTTP z tokenem usługi, korelacją i limitami czasu. Diagram sagi
pomija powtarzanie nginx/gateway przy każdym wywołaniu klienta. Orders weryfikuje
potwierdzenia doręczeń lokalnie, bez dodatkowego REST do delivery.

Wdrożenie przedstawione na diagramach korzysta ze Stripe Checkout w trybie
testowym. Lokalne testy API i k6 mogą użyć mocka w procesie payments-service.
Po symulacji sukcesu działa ten sam zapis transakcyjny płatności i saga.
Tryb produkcyjny odrzuca włączenie mocka przy starcie.
[Tryb testowy płatności](../payments-service.md#lokalne-testy-płatności).

Groq obsługuje czat/narrację po zgodzie
i nie wybiera posiłków. ORS ma jawny tryb mock w testach. E-mail działa przez
SMTP (Mailpit w dev, SendGrid po konfiguracji z STARTTLS), a lokalna produkcja
domyślnie używa `noop`. Diagram nie oznacza aktywowania SendGrid.

## ERD i pochodzenie danych

[Katalog PostgreSQL](database-catalog.json) obejmuje **48 tabel aplikacyjnych,
452 kolumny i 20 fizycznych kluczy obcych**. Powstał przez wykonanie wszystkich
migracji na tymczasowym PostgreSQL 16.16 i odczyt katalogów systemowych.
Uwzględnia także `ConsumerFailure` tworzone w runtime w dwóch usługach SQL.
Nie korzysta z prywatnej bazy ani z danych użytkownika.

Zamiast sugerowanego `prisma-erd-generator` używamy wspólnego generatora opartego
na rzeczywistym DDL: pięć usług ma Prisma, a notifications i delivery mają
migracje SQL. Dzięki temu wszystkie siedem diagramów ma to samo źródło prawdy.
Nie rysujemy siedmiu technicznych tabel historii migracji
(`_prisma_migrations`, `NotificationMigration`, `DeliveryMigration`). Stąd różnica
wobec 54 publicznych tabel w pełnej instalacji z raportu I-130/I-133.

`PK` to klucz główny, `FK` fizyczny klucz obcy, a `UK` pojedyncza kolumna
z pełnym indeksem unikalnym. Typ to nazwa typu PostgreSQL; `nullable` oznacza
dopuszczenie NULL. Relacje używają notacji crow's foot: `||` dokładnie jeden,
`o|`/`|o` zero lub jeden, `o{` zero lub wiele. Obowiązkowość rodzica wynika
z nullowalności FK; maksymalna liczba dzieci uwzględnia indeksy unikalne.

Wielokolumnowe i częściowe indeksy unikalne, CHECK, wartości domyślne, dokładna
precyzja typów i definicje FK są w katalogu JSON; skrócony ERD ich nie zastępuje.
Przykładowo `userId` w cudzej usłudze nie oznacza fizycznego FK do bazy users.
Snapshoty posiłków i zamówień również nie mają sztucznie dorysowanych FK między bazami.

## Zdarzenia i granice gwarancji

[Katalog zdarzeń](event-catalog.json) zawiera 19 typów z kontraktów i rzeczywiste
subskrypcje pięciu grup. Pełna macierz jest poniżej.

<!-- event-matrix:start -->

| Typ                           | Producent               | Grupy konsumentów                                                 |
| ----------------------------- | ----------------------- | ----------------------------------------------------------------- |
| user.registered               | users-service           | notifications-email                                               |
| user.password.reset.requested | users-service           | notifications-email                                               |
| user.password.changed         | users-service           | notifications-email                                               |
| user.account.locked           | users-service           | notifications-email                                               |
| user.profile.updated          | users-service           | recommendations-cache-v1                                          |
| order.created                 | orders-service          | notifications-email, recommendations-orders-v1                    |
| order.status.changed          | orders-service          | delivery-orders-v1                                                |
| payment.succeeded             | payments-service        | orders-saga-v1, notifications-email                               |
| payment.failed                | payments-service        | orders-saga-v1, notifications-email                               |
| payment.expired               | payments-service        | orders-saga-v1, notifications-email                               |
| payment.refunded              | payments-service        | orders-saga-v1, notifications-email                               |
| order.confirmed               | orders-service          | delivery-orders-v1                                                |
| order.cancelled               | orders-service          | payments-compensation-v1, delivery-orders-v1, notifications-email |
| subscription.renewal.reminder | orders-service          | notifications-email                                               |
| delivery.scheduled            | delivery-service        | notifications-email                                               |
| delivery.reminder             | delivery-service        | notifications-email                                               |
| delivery.completed            | delivery-service        | orders-saga-v1, notifications-email                               |
| mealplan.generated            | recommendations-service | notifications-email                                               |
| menu.updated                  | menu-service            | recommendations-cache-v1                                          |

<!-- event-matrix:end -->

Producent zapisuje dane i `OutboxEvent` w jednej transakcji PostgreSQL. Worker
publikuje `PENDING` przez XADD, dopiero potem oznacza `PUBLISHED`. Powtórzenie jest
możliwe. Saga, projekcja dostaw, projekcja planu i tworzenie zadania e-mail
zapisują efekt SQL oraz `ProcessedEvent` w jednej transakcji przed XACK.
Nie ma globalnej transakcji obejmującej usługi i Redis.

Invalidacja cache jest wyjątkiem: idempotentny Redis DEL, potem XACK, bez SQL inbox.
Poprawność generowania zabezpieczają świeży odczyt REST i kontrola wersji.
Wysyłka SMTP jest osobnym efektem zewnętrznym i może się powtórzyć przy awarii
między przyjęciem wiadomości przez serwer a zapisem lokalnego potwierdzenia.

Po utracie danych brokera odtworzenie wymaga zachowanego outboxa i
[procedury replay](../outbox.md). `PUBLISHED` nie jest potwierdzeniem obsługi
przez wszystkich konsumentów. Retencja outboxa/inboxa ogranicza okno odzyskiwania;
diagram nie obiecuje exactly-once ani samoczynnego odtworzenia dowolnie starej historii.
Retry i DLQ są opisane w [instrukcji obsługi zdarzeń](../outbox.md).

## Generowanie planu i saga

Wartości w diagramie generowania dotyczą HTTP, nie zamrożonych limitów badania.
Cała operacja ma deadline 8 s, w tym oczekiwanie w kolejce, REST i zapis.
750 ms to rezerwa budżetu dla końca operacji, nie gwarantowany czas zapisu.
Kolejka mieści 2 aktywne zadania i 8 oczekujących; oczekiwanie do 3 s zużywa
ten sam deadline. Próba assignment MILP dostaje do 2 s, GA do 4 s w pozostałym
budżecie. Wstępny MILP menu dziennych używa 8192 próbek, do 256 kolumn,
limitu solvera 400 ms i ściennego 1000 ms.

Domyślną strategią jest GA. Administrator może jawnie wybrać strategię.
GA korzysta z kaskady GA → MILP → Greedy. Kaskada dla MILP to
MILP → GA → Greedy. Strategia Greedy korzysta tylko z Greedy.
Przycięta pula ma zachowaną pełną pulę filtrów
twardych. Odrzucenie przyciętej puli lub próbkowanych menu nie dowodzi
niewykonalności całego problemu. Każdy kandydat przechodzi kontrolę oryginalnych
danych posiłków i niezależne `evaluatePlan` (C1–C9 i funkcja Z).
Repozytorium powtarza ocenę przed zapisem. Nie ma obietnicy, że fallback zawsze
znajdzie plan. 504 i 503 są możliwymi, jawnymi wynikami.

Saga pokazuje jeden opłacony tydzień, czyli **35 pozycji posiłków i 7 dat dostaw**.
Orders i Payments sprawdzają limit 5000 zł przed zapisaniem odpowiednio nowego
zamówienia i zamiaru płatności. Saga dostaje potwierdzenie po uzgodnieniu kwoty.
Samo zdarzenie `payment.failed` nie anuluje zamówienia. Potwierdzone wygaśnięcie
nieopłaconej sesji może je anulować; opłacony, przeterminowany termin wymaga
ręcznej weryfikacji. `DELIVERED` wymaga siedmiu różnych dat doręczenia oraz
odpowiedniego stanu zamówienia. Diagram pomija polling, reconciliation i część
obsługi błędów, które nie są dodatkowymi synchronicznymi krokami ścieżki sukcesu.

## Odtworzenie i kontrola aktualności

Wymagania: Node 24, `npm ci`. Zwykła kontrola nie wymaga Dockera, przeglądarki,
sieci, kluczy API ani uruchamiania usług:

```bash
npm run diagrams:check
```

Regeneracja ERD wymaga Dockera oraz istniejącego obrazu
`nutriplan-postgres:16-patched` (budowanego przez lokalną konfigurację Compose).
Uruchamia wyłącznie prywatny PostgreSQL z `--network none`, limitem pamięci
i tmpfs 512 MB; usuwa własny kontener w `finally`, bez modyfikacji wolumenów projektu.

```bash
npm run diagrams:erd -- --generate
npm run diagrams:events -- --generate
```

Po zmianie kodu przeczytaj wskazane w `source-review.json` pliki i popraw
diagramy, następnie zapisz przeprowadzony przegląd i odtwórz eksporty:

```bash
npm run diagrams:render
npm run diagrams:check -- --record-review
npm run diagrams:check
```

`--record-review` rejestruje sprawdzany stan; nie przeprowadza automatycznego
audytu znaczenia strzałek. Zwykły check porównuje hashe kodu, katalogów,
źródeł Mermaid i SVG. Ustawienie tego przełącznika bez przeglądu nie potwierdza
zgodności architektury.

Render wymaga Playwright Chromium (`npx playwright install chromium`, na Linuxie
także biblioteki systemowe) i pobiera przypięty Mermaid 11.12.0. SHA-256 pakietu
jest sprawdzany. Proces zamyka przeglądarkę i usuwa tymczasowy bundle.
Opcjonalne `NUTRIPLAN_DIAGRAM_PREVIEWS=/tmp/nutriplan-diagram-previews`
zapisuje podglądy PNG; po obejrzeniu usuń własny katalog podglądów.

[Raport renderowania](render-report.json), [przegląd kodu](source-review.json)
i [raport weryfikacji](../../testing/architecture-I134.md) stanowią ślad pochodzenia.
Hash wykrywa zmianę, ale nie dowodzi semantycznej poprawności. Diagramy należy
ponownie przejrzeć przy zmianie przepływów, konfiguracji lub modelu danych.

Źródła notacji: [model C4](https://c4model.com/diagrams),
[ERD Mermaid](https://mermaid.js.org/syntax/entityRelationshipDiagram.html),
[renderowanie Mermaid](https://mermaid.js.org/config/usage.html).
