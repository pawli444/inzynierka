# Składanie zamówienia — I-055

Serwis działa w Docker Compose na wewnętrznym porcie 3003. Publiczne API jest
dostępne przez gateway na 8080. Migracje: `npm run db:migrate:orders`.

```http
POST /api/v1/orders
Authorization: Bearer <access-token>
Idempotency-Key: <nowy UUID dla nowego checkoutu>
Content-Type: application/json

{"mealPlanId":"<UUID zaakceptowanego planu>"}
```

Nowe zamówienie zwraca 201. Ponowienie tego samego klucza i treści zwraca 200,
oryginalne zamówienie i `Idempotency-Replayed: true`. Ten sam klucz z innym
planem daje 409. Przed nowymi wywołaniami zależności odczytywany jest klucz
z lokalnej bazy. Hash obejmuje wyłącznie znormalizowane żądanie klienta.
Powtórka działa także po ORDERED, zmianie oferty i podczas awarii zależności.

Nowy checkout wywołuje `validate-order` w recommendations oraz pobiera domyślny
adres z users. Recommendations ponownie pobiera aktualne menu/profil, sprawdza
ceny, dostępność i ograniczenia. Orders sprawdza właściciela, pełne 7 dni × 5
różnych slotów, zgodność sum pozycji i potwierdzonej kwoty oraz termin ≥48 h od
rozpoczęcia żądania. Daty są datami UTC, bez zmiany zakresu podczas checkoutu.
Kwoty są w groszach; klient nie może przesłać ceny, pozycji ani daty.

Zapis zamówienia, 35 pozycji, początkowej historii i outboxu odbywa się w jednej
transakcji PostgreSQL. Migawki zawierają zweryfikowaną ofertę i adres; kolejne
zmiany źródeł nie zmieniają zamówienia. UNIQUE(mealPlanId) chroni przed drugim
zakupem również przed przetworzeniem `order.created`. Numer zamówienia korzysta
z sekwencji PostgreSQL; luki w numeracji po rollbacku są normalne.

Worker co 2 s publikuje zachowaną kopertę zdarzenia przez XADD. Awaria Redis
pozostawia zapisane zamówienie i zdarzenie PENDING z wykładniczym opóźnieniem.
Po odzyskaniu Redis trafia do strumienia to samo eventId. Recommendations
aktualizuje ORDERED niezależnie, jako idempotentną projekcję zdarzenia.

Ten etap nie uruchamia płatności. Ponowna kontrola 48 h przed sesją Stripe
pozostaje do podłączenia w I-065. I-055 pozostaje częściowe do tego sprawdzenia.
Zaawansowane DEAD, retencja, DLQ i replay należą do I-057; obecny worker
nie jest jeszcze pełną realizacją tego zadania. Historia/lista zamówień
i zmiany statusów będą realizowane w I-056/I-059.

Testy integracyjne korzystają z prawdziwego PostgreSQL i Redis oraz prawdziwego
HTTP routera walidacji recommendations. Zewnętrzne odpowiedzi menu/profilu/adresu
są kontrolowanymi danymi testowymi. Sprawdzają wyścigi kluczy, idempotencję po
ORDERED i awarii, integralność migawki, brak zaufania do cen klienta, rollback
całej transakcji i wznowienie publikacji po awarii Redis.
