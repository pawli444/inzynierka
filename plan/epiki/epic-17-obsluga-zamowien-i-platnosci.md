# E17. Płatności subskrypcje i obsługa zamówień

Źródłem zakresu jest [audyt interfejsu w przeglądzie NutriPlan](../../docs/thesis/przeglad-aplikacji-nutriplan.md#8-audyt-dostępności-funkcji-w-interfejsie). Ścieżki w wykazie zaczynają się od `/api/v1`. Numery zadań wyznaczają kolejność. Odbiór każdego zadania wymaga przejścia rzeczywistej ścieżki użytkownika, sprawdzenia komunikatów błędów i zachowania kontroli ról oraz własności zasobów.

### I-155 - Historia własnych płatności

- [x] Dodać listę statusów, kwot i odsyłacze do własnych zamówień wraz z paginacją.

- `GET /payments`

### I-156 - Zarządzanie subskrypcją

- [x] Wyświetlić własne subskrypcje, limit i następny termin. Wstrzymanie i zakończenie wymagają potwierdzenia. Zakładanie subskrypcji w kasie to dodatkowy wariant endpointu spoza listy 26.

- `GET /subscriptions`
- `POST /subscriptions/{id}/pause`
- `POST /subscriptions/{id}/cancel`

### I-157 - Anulowanie i zwroty administracyjne

- [x] Udostępnić anulowanie i zwroty wyłącznie administratorowi. Pokazywać stan w toku, odróżnić zwrot częściowy od pełnego i zachować klucz idempotencji przy ponowieniu. Zweryfikować na testowym Stripe.

Panel pobiera saldo i ostatnie zwroty przez osobny odczyt
`GET /admin/payments/orders/{orderId}`. Historia zamówienia pokazuje stan
anulowania administratorowi. Oba odczyty działają po odświeżeniu panelu.

- `POST /admin/orders/{id}/cancel`
- `POST /admin/payments/{id}/refund`

### I-158 - Administracja rabatami

- [x] Lista użyć, szczegóły, tworzenie i edycja warunków oraz wyłączenie kodu z potwierdzeniem.

- `GET /admin/orders/discounts`
- `POST /admin/orders/discounts`
- `GET /admin/orders/discounts/{id}`
- `PUT /admin/orders/discounts/{id}`
- `DELETE /admin/orders/discounts/{id}`

## Weryfikacja I-155 i I-156

Chromium z kontrolowanymi odpowiedziami sprawdził listę płatności, filtr i link
do zamówienia oraz potwierdzenie wstrzymania i zakończenia subskrypcji. Ścieżki
API sprawdzono w integracji Orders i Payments na testowym PostgreSQL i Redis.

## Weryfikacja I-157 i I-158

Chromium przy szerokości 390 px sprawdził oba rodzaje zwrotu, ponowienie z tym
samym kluczem po przeładowaniu strony, stan anulowania oraz utworzenie,
odczyt, edycję i wyłączenie rabatu. Testy API potwierdziły kontrolę ról,
status anulowania i rozliczenia. W środowisku testowym Stripe zwrócono
2 zł z transakcji testowej, ponowiono żądanie i zwrócono pozostałe 8 zł.
Stripe odnotował dwa zwroty.
