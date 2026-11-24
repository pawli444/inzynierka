# Bezpieczeństwo aplikacji NutriPlan

System rozróżnia uwierzytelnienie, rolę oraz własność zasobu. Serwisy sprawdzają
uprawnienia w kontekście operacji. Refresh token jest chroniony przez `HttpOnly`,
rotację i kontrolę CSRF. Dla płatności kwotę ustala serwer, a zmianę stanu po
płatności poprzedza weryfikacja podpisanego zdarzenia. Operacje wymagające
ponowienia wykorzystują idempotencję i zapis zdarzenia razem ze zmianą domenową.
[Audyt uwierzytelnienia](../../security/authentication-audit.md), [macierz dostępu](../../security/access-control-audit.md), [płatności](../payments-service.md), [ADR-002](../adr/ADR-002-redis-streams-outbox.md).

## Skan API przed poprawkami i po nich

Aktywny skan ZAP uruchomiono na odseparowanym środowisku z danymi testowymi.
Import potwierdził 63 operacje ze specyfikacji po wyłączeniu wylogowania.
Logowanie i generowanie planu były także wyłączone z aktywnej fazy. Chronione
odczyty sprawdzano niezależnie dla CLIENT, ADMIN i COURIER. Integracje działały
w trybie kontrolowanym, a w środowisku skanu podniesiono budżet limitera.
[Metoda i zakres skanu](../../security/zap/active-scan.md#metoda-i-zakres), [bibl. 12](bibliografia.md#dokumentacja-i-dane).

| Przebieg        | Żądania aktywne | High | Medium | Low | Info |
| --------------- | --------------: | ---: | -----: | --: | ---: |
| Pilot CLIENT    |            7674 |    0 |      0 |   1 |    2 |
| Końcowy CLIENT  |            7660 |    0 |      0 |   0 |    2 |
| Końcowy ADMIN   |            7646 |    0 |      0 |   0 |    2 |
| Końcowy COURIER |            7594 |    0 |      0 |   0 |    2 |

Suma końcowa wyniosła 22 900 żądań aktywnych. Alert Low z pilota dotyczył
konfiguracji testowego webhooka. Po dodaniu testowego sekretu odpowiedź dla
niepodpisanego komunikatu to 400. Oddzielne próby protokołu ujawniły odpowiedzi
500 przy błędnym kodowaniu danych. Po korekcie wspólnej obsługi błędów odpowiedzi
tych przypadków to 415 lub 400. Raporty rozróżniają wynik skanu i tych prób.
[Wartości źródłowe](../../security/zap/active-comparison.json), [raporty HTML](../../security/zap/active-scan.md#artefakty), [porównanie obsługi kodowania](../../security/zap/request-encoding-comparison.json).

## Próby logiki biznesowej

Oddzielny zestaw prób sprawdził, czy serwer odrzuca zmianę ceny, niedozwolony
dostęp do danych innego konta i próbę zmiany stanu płatności bez potwierdzenia.
Sprawdzono również rotację sesji, ograniczanie kosztu generowania, powtórzenie
żądania zamówienia oraz ochronę przed utworzeniem dwóch zamówień z tego samego
planu. Oceniano odpowiedzi HTTP i stan zapisanych danych. Testy w opisanym
zakresie nie wykazały nowych podatności.
[Zakres i wyniki](../../security/manual-pentest.md), [zapis prób](../../security/manual-2026-11-16T14-37-45.243Z.json).

## Ograniczenia

Wyniki odnoszą się do wersji i konfiguracji zapisanych w raportach. Skan
obejmował określoną politykę reguł i zakres tras. Produkcyjne limity ruchu,
TLS i odtwarzanie danych mają odrębne próby. Wynik lokalnej polityki AI
nie mierzy odporności zewnętrznego modelu. Wdrożenie na publicznej infrastrukturze
wymaga osobnego odbioru. Automatyczny skan w CI pozostaje otwartą częścią I-115.
[Limity ruchu](../../security/rate-limiting-audit.md), [próba stosu produkcyjnego](../../testing/production-I130.md).
