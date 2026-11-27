# I-110 - konfiguracja HTTP

Wszystkie osiem usług API i szablon używają wspólnego apiSecurityHeaders/apiCors
z libs/common. API zwraca JSON, więc CSP blokuje skrypty, style, obrazy, połączenia,
ramki, formularze, obiekty i zmianę base URI. Frontend jest osobnym hostem Vite;
ta polityka dokumentu API nie zastępuje konfiguracji docelowego hostingu frontendu.
HSTS ma max-age=31536000 i includeSubDomains. Pozostałe nagłówki obejmują nosniff,
DENY dla ramek i no-referrer; X-Powered-By jest wyłączone.

CORS dopuszcza wyłącznie dokładne originy HTTP(S) z ALLOWED_ORIGINS. Wildcard,
null, ścieżka i dane logowania w konfiguracji powodują błąd startu. Obcy Origin
lub preflight dostaje 403 bez Access-Control-Allow-Origin, także dla podobnej
nazwy hosta. Żądania bez Origin są dozwolone; CORS nie zastępuje JWT, roli ani
tokenu serwisowego. Delivery i notifications otrzymują listę także z Compose.
CorrelationId i nagłówki ochronne są ustawiane przed CORS i parserami.

## Limity i proxy

Standardowe JSON-y mają limit 100 KiB; delivery ma ostrzejsze 10 KiB, a wybrane
akcje administracyjne notifications 1 KiB. Jawny wyjątek to import CSV/JSON menu
oraz podgląd importu: 1 MiB po obu stronach gatewaya. CSV jest parsowane jako tekst
tylko na trasie importu. UI nadal ogranicza plik do 256 KiB, a backend do 500 wierszy.

Webhook Stripe jest buforowany jako surowe bajty do 100 KiB już w gatewayu,
z ponownym limitem w payments-service. Gateway zapisuje ten sam Buffer do proxy,
z poprawną długością w bajtach; nie wykonuje JSON.stringify na podpisanym body.
CSV także zachowuje oryginalne bajty UTF-8. Błąd parsera ma 400, zbyt duży body 413.
Błędy produkcyjne nie zawierają stack trace ani nieoczekiwanej treści wyjątku.

W obecnym Compose publiczny jest gateway. Nie ufa przychodzącym nagłówkom proxy
(trust proxy=false); limiter używa adresu bezpośredniego klienta. Gateway nadpisuje
X-Forwarded-For i X-Forwarded-Proto, usuwa Forwarded, X-Forwarded-Host i X-Real-IP.
Usługi wewnętrzne ufają dokładnie jednemu hopowi, gatewayowi. Nie należy wystawiać
ich portów publicznie. Gdy powstanie zewnętrzny ingress/TLS, jego zaufane adresy
trzeba jawnie skonfigurować na granicy; dowolna liczba hopów nie jest zaufana.

## Weryfikacja

Pełny make test: 253 testy jednostkowe, 82 frontendu, 205 integracyjnych; wszystkie
przeszły. Osobno dodano i uruchomiono test zachowania CSV przez proxy, w tym
wielobajtowe znaki i odrzucenie pliku ponad 1 MiB. TypeScript i lint przechodzą;
make test wykonał także build frontendu. Nie zmieniono podpisu webhooka Stripe.

34 nowe testy hardeningu obejmują wszystkie fabryki aplikacji: nagłówki, dokładną
whitelistę, hostile preflight, 413 przed zależnościami i działanie po odrzuceniu.
Dodatkowe przypadki sprawdzają błędne ALLOWED_ORIGINS, parser produkcyjny bez
ujawniania danych, limit webhooka i rzeczywiste połączenie gateway → users-service:
sfałszowane IP nie zmienia klucza limitera ani adresu i protokołu widzianego za gatewayem.
Dotychczasowy test proxy sprawdza zachowanie każdego bajtu podpisanego JSON-a.

`curl -sSI http://127.0.0.1:18089/health` wykonano na lokalnej fabryce users-service,
bez uruchamiania usług biznesowych ani używania prywatnych kluczy. Wynik jest w
[http-headers.txt](http-headers.txt). Pozostałe fabryki sprawdzają testy HTTP.
To zamyka konfigurację I-110; audyt własności zasobów to następne I-111.
