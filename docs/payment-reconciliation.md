# Uzgadnianie zaległych płatności - I-071

Payments wykonuje przebieg po uruchomieniu procesu, potem co 15 minut.
Jedna instancja nie uruchamia dwóch przebiegów równocześnie. Wiele instancji
może odczytać tę samą płatność; wspólna transakcja z webhookiem chroni efekt.

Sprawdzane są CREATED/PROCESSING bez requiresReview, gdy minął sessionExpiresAt
lub od utworzenia zamiaru minęło 15 minut. Brak ID sesji jest sprawdzany już
po minucie, aby nie kolidować z nowym żądaniem Checkout. Zapytania używają
porcji po 50 i kolejnego id; stare otwarte sesje nie blokują następnych porcji.

Znane ID jest odczytywane w Stripe. Zegar lokalny nie ustawia EXPIRED.
Potwierdzone paid/complete lub expired/unpaid jest przekazywane do tej samej
funkcji, która obsługuje webhook. Sprawdzane są kwoty, metadane i powiązanie
sesji. Bieżący stan jest ponownie sprawdzany przed transakcją. Stały identyfikator
obserwacji oraz strażnicy statusu zapobiegają duplikatom również podczas wyścigu
z webhookiem. Payment, ProcessedWebhook i outbox są zapisywane atomowo.

Brakujące ID jest odzyskiwane przez istniejący checkout: identyczny klucz,
wersja API, parametry i expires_at. Nadal obowiązuje kontrola zamówienia oraz
48 h. Przed odzyskiwaniem sprawdzamy creationRetryUntil. Po tym oknie zapisujemy
requiresReview i kod CHECKOUT_CREATION_RETRY_WINDOW_ENDED, bez wywołania Stripe,
nowego klucza i przesuwania dat. Podpisany webhook nadal może później uzupełnić
ID i potwierdzić zgodną sesję; wyszukuje płatność także przez
client_reference_id/orderId, gdy brakuje paymentId w metadanych. Nadal sprawdza
właściciela, kwotę, walutę i powiązanie sesji. Job nie ponawia automatycznie
wpisów w review.

Przejściowy błąd Stripe lub orders pozostawia płatność do kolejnego przebiegu;
nie anuluje zamówienia. Niezgodna sesja trafia do requiresReview. Logi zawierają
identyfikatory, correlationId, status i liczniki przebiegu, bez kluczy,
parametrów sesji, adresów URL ani błędów SDK. Przy potwierdzaniu wygaśnięcia
expiredAt oznacza czas obserwacji przez job, także przy wcześniejszym ręcznym
wygaszeniu sesji w Stripe. paidAt korzysta z czasu rozwiniętego Charge,
gdy jest dostępny, w przeciwnym razie z czasu obserwacji.

Testy używają rzeczywistego PostgreSQL, HTTP orders i SDK Stripe z kontrolowanym
lokalnym API. Sprawdzają utracony webhook, wyścig z webhookiem, kolejne przebiegi,
brak anulowania przez sam zegar, odzyskanie ID po awarii zapisu, okno 25 minut,
awarie zależności oraz kwarantannę niezgodnej kwoty. Zegar testowy wywołuje
przebieg na granicy 15 minut bez oczekiwania 15 minut czasu rzeczywistego.

Zmiana statusu zamówienia jest podłączona w [Sadze I-058](order-saga.md).
Test integracyjny sprawdza także utracony webhook → I-071 → outbox → Streams
→ CONFIRMED, z rzeczywistymi bazami i HTTP serwisów.
