# I-118 - zamknięcie i dowody akceptacji

Ukończono 2026-11-16 zgodnie z lokalnym wariantem wdrożenia z
[§8.5 planu](../../plan/08-devops-i-chmura.md). Publiczna domena, zaufany publicznie
certyfikat i chmura należą do opcjonalnego I-131. Ten test nie realizuje zadań
I-130/I-131 i nie zmienia ich statusu.

## Kryteria

| Wymaganie I-118          | Wykonanie i dowód                                                                                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USER node`              | Osiem aplikacyjnych Dockerfile, migrator i szablon mają `USER node`. Rzeczywiste `docker exec ... whoami` zwróciło `node` we wszystkich ośmiu działających usługach. Infrastruktura używa swoich kont systemowych.                      |
| Readonly i capabilities  | Wszystkie osiem aplikacji miało `ReadonlyRootfs=true`, `CapDrop=[ALL]` i `no-new-privileges`. Próba zapisu w katalogu każdej aplikacji zwróciła `EROFS`.                                                                                |
| Prywatne bazy            | PostgreSQL i Redis nie mają powiązań portów hosta w działających kontenerach; gateway także ich nie publikuje w wariancie TLS.                                                                                                          |
| Limity zasobów           | Docker potwierdził 512 MiB/1 CPU aplikacji oraz 1 GiB/2 CPU rekomendacji. Konfiguracja nakłada też limity na migrator, bazy i Nginx.                                                                                                    |
| Konkretne wersje         | Bazowy Node 24.22.3/Alpine 3.24 i infrastruktura są przypięte do digestów. Własne obrazy produkcyjne używają konkretnego `NUTRIPLAN_RELEASE`. Runtime potwierdził Node 24.22.3 i zgodność warstw wszystkich aplikacji z przypiętą bazą. |
| Produkcyjny Compose      | Oddzielny projekt, wolumeny i sieci; aplikacje czekają na migracje siedmiu baz. Migracje powtórzono pomyślnie bez zwiększenia ich liczby.                                                                                               |
| Nginx i certyfikat TLS   | Rzeczywisty HTTPS z lokalnym certyfikatem sprawdzanym przez klienta, bez wyłączania walidacji. Osobny test transportu potwierdza TLS 1.2/1.3, HSTS, 308/421, nagłówki proxy i podpisy webhooka.                                         |
| System działa z readonly | Pełne przepływy biznesowe przeszły przy uruchomionych rzeczywistych entrypointach ośmiu usług i ich workerach.                                                                                                                          |

## Testy przepływów

[Raport całego stosu](system-verified-2026-11-16.json) zawiera 48 wywołań HTTPS:

- Rejestracja/logowanie klientów, administratora i kuriera, kontrola 401/403,
  ciasteczko Secure/HttpOnly oraz odświeżenie sesji przez HTTPS.
- Profil i adres klienta, preferencje dostaw, utworzenie 20 posiłków przez API,
  wygenerowanie i akceptacja dopuszczalnego planu na 7 dni po 5 posiłków.
- Zamówienie wycenione przez serwer, Checkout przez rzeczywisty Stripe SDK,
  podpisany webhook wysłany dwukrotnie, płatność `SUCCEEDED`, zamówienie
  `CONFIRMED` i projekcja 7 dostaw przez rzeczywiste workery zdarzeń.
- Wygenerowanie trasy, jej rozpoczęcie i zakończenie przez kuriera, saga
  przeprowadzająca zamówienie do `DELIVERED` i trasę do `COMPLETED`.
- Konsumpcja zdarzeń powitalnych przez notifications-service i obsługa `SKIPPED`
  w transporcie noop, bez SendGrid.

Test używa świeżych, prywatnych baz. SQL tworzy wyłącznie dane pomocnicze testu:
role kont, składnik oraz historyczne zamówienie z sześcioma wcześniejszymi
potwierdzeniami, potrzebne do sprawdzenia dzisiejszej dostawy bez obchodzenia
zakazu składania zamówień w przeszłości przez API. Ostatnia dostawa i aktualizacja
sagi odbywają się przez rzeczywisty endpoint kuriera i workery.

Stripe obsługuje izolowany serwer HTTPS z syntetycznym kluczem; test sprawdza
integrację SDK i podpisy, nie działanie zewnętrznego konta Stripe. ORS jest w
istniejącym trybie mock; Groq nie jest wywoływany, wiadomości nie są wysyłane.
Te ograniczenia nie zmieniają sprawdzenia hardeningu rzeczywistych procesów.
Nie przetestowano tu przeglądarkowego UI ani dostawców z prawdziwymi kluczami.

[Osobne odtworzenie z budową obrazów](system-build-2026-11-16.json) również
przeszło wszystkie te przepływy i zakończyło się sprzątaniem własnego stosu.
Skan poniżej dotyczy lokalnych obrazów użytych w raporcie `system-verified`;
ponowna budowa pod tagami odrębnego projektu ma osobne ID obrazów.

## Kontrole kodu

Przeszło 430 testów jednostkowych (47 zestawów), ESLint i TypeScript backendu
oraz frontendu. Walidator Compose ma 13 testów, w tym regresje kolejności
migracji i kolizji adresów proxy/gatewaya. Niepoprawny URL migratora został
odrzucony bez wypisania przekazanej wartości. Formatowanie zmienionych plików
przeszło Prettier.

## Pozostałe dowody

- [Lokalny certyfikat](local-certificate-check-2026-11-16.json): SAN localhost
  i 127.0.0.1, ważność ponad 6 dni, klucz 0640 czytelny dla Nginx i odmowa
  nadpisania istniejących plików.
- [TLS i proxy](tls-check-2026-11-16.json) oraz
  [sprzątanie po wymuszonym błędzie](tls-cleanup-check-2026-11-16.json).
- [Skan npm, historii i 14 obrazów](system-dependency-check-2026-11-16.json):
  zero High/Critical. npm nadal zgłasza 29 Moderate; wynik nie oznacza braku
  wszystkich podatności. Lokalne aliasy obrazów w raporcie są powiązane z ich ID;
  osiem ID zgadza się z pełnym testem runtime.

Test zakończył się pomyślnym usunięciem własnych kontenerów, wolumenów, sieci
i certyfikatów tymczasowych. Nie korzystał z danych ani kluczy użytkownika.
[Instrukcja odtworzenia](README.md#powtarzalny-test-całego-stosu).

I-112, I-115 i I-117 zachowują swoje osobne otwarte punkty. Ten raport ich nie
zamyka; workflow GitHub pozostają wyłączone zgodnie z poleceniem użytkownika.
