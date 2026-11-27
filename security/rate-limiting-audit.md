# I-114 - weryfikacja limitów żądań

Audyt z 14 listopada 2026. Uzupełniono brak limitu rejestracji: maksymalnie trzy
poprawne składniowo próby na godzinę na IP, przed bcrypt i zapisem konta.
Niepoprawne body odrzuca walidacja; takie żądania nadal zużywają globalny limit.
Rejestracja, logowanie i reset hasła zwracają 503 przy niedostępnym Redisie.
Rejestracja nie tworzy wtedy użytkownika ani zdarzenia.

| Operacja                                      | Limit        | Klucz Redis (przed SHA-256)           |
| --------------------------------------------- | ------------ | ------------------------------------- |
| Gateway, trasy publiczne i chronione API      | 100 / 15 min | IP bezpośredniego klienta             |
| Logowanie                                     | 5 / 15 min   | IP + przycięty e-mail małymi literami |
| Rejestracja                                   | 3 / godz.    | IP                                    |
| Żądanie resetu hasła                          | 3 / godz.    | Przycięty e-mail małymi literami      |
| Generowanie jadłospisu                        | 10 / godz.   | ID użytkownika z podpisanego JWT      |
| Wiadomości AI i opis narracyjny planu łącznie | 20 / godz.   | ID użytkownika z podpisanego JWT      |
| Stripe Checkout (dodatkowa ochrona)           | 10 / godz.   | ID użytkownika z podpisanego JWT      |

Liczniki tworzy atomowy skrypt Lua w Redis: INCR, PEXPIRE przy pierwszym
żądaniu, odczyt PTTL. To okno rozpoczynające się od pierwszego żądania,
a nie przesuwane przez kolejne próby. Zablokowana próba także zwiększa licznik,
ale nie wydłuża TTL. Sukces logowania usuwa licznik IP+email, zgodnie z I-017;
nie usuwa globalnego limitu ani blokady konta po dziesięciu błędach.
W kluczach nie zapisuje się jawnych e-maili/IP. Prefiksy oddzielają operacje;
opis narracyjny celowo współdzieli limit z czatem.

Odpowiedzi mają RateLimit-Limit, RateLimit-Remaining i RateLimit-Reset
(liczba sekund do końca okna). Odpowiedź 429 zawiera też Retry-After i kod
RATE_LIMITED. Limit operacji zwracany przez serwis zastępuje w odpowiedzi
nagłówki globalnego limitu gatewaya; oba liczniki są naliczane.

## Granica zaufania i awarie

Gateway ma trust proxy=false i używa adresu socketu. Nadpisuje X-Forwarded-For,
usuwając Forwarded/X-Real-IP; usługi wewnętrzne ufają jednemu hopowi i ich porty
nie są publiczne. Podmiana nagłówka przez klienta nie zmienia klucza w gatewayu
ani limiterach kont za nim. Zewnętrzny ingress/TLS wymaga osobnej jawnej
konfiguracji zaufanych adresów, zgodnie z audytem I-110.

Gateway, generowanie planu i AI zachowują przy awarii Redisa wcześniejszy,
przewidziany w I-047 tryb awaryjny w pamięci instancji. Nie jest on wspólny dla
replik ani trwały po restarcie procesu podczas awarii Redisa. Normalne działanie
wielu instancji i restart z dostępnym Redisem zachowują licznik. Checkout i
operacje kont nie mają takiego fallbacku. Utrata całego Redisa to osobne
zagadnienie konfiguracji trwałości; ten audyt nie obiecuje zachowania limitów
po usunięciu jego danych.

## Dowody

Osiem testów `libs/common/__tests__/security/rate-limits.integration.test.ts`
używa rzeczywistego Redisa i odrębnych połączeń z izolowanym prefiksem.
Sprawdzają wszystkie limity z tabeli, nagłówki i reset przez wygaśnięcie klucza.
Tworzą kilka instancji aplikacji i nowe routery/połączenia po wyczerpaniu limitu
(symulacja restartu), potwierdzając, że nowa instancja nadal zwraca 429.

Testy kont przechodzą rzeczywiste HTTP gateway → users-service → PostgreSQL.
Zmieniane X-Forwarded-For nie omija logowania ani rejestracji. Zmiana wielkości
liter e-maila nie daje nowego limitu logowania/resetu. Test globalny zmienia
również Forwarded i X-Real-IP. Dla planów, AI i płatności każda próba ma świeży
JWT i inne IP; użytkownik zachowuje wspólną kwotę. Zmiana rozmowy i przejście
na narracyjny opis nie omijają limitu AI. Inny użytkownik ma własny licznik.
Nie wywołuje się zewnętrznego AI, Stripe ani solvera w tym teście infrastruktury;
poprawne ścieżki biznesowe pokrywają osobne testy integracyjne usług.

64 równoległe żądania przez dwie instancje przy limicie 10 dają dokładnie
10 odpowiedzi 200 i 54 odpowiedzi 429, z licznikiem 64 i dodatnim TTL.
`services/users-service/__tests__/security.integration.test.ts` sprawdza również
blokady kont, reset po sukcesie logowania i 503 bez zapisu podczas awarii Redisa.
Dotychczasowy test jednostkowy limitera sprawdza lokalny fallback i odzyskanie
połączenia. Testy nie wykonują FLUSHDB ani nie kasują obcych kluczy.

Weryfikacja: pełne `make test` - 348 testów jednostkowych, 82 frontendu,
221 integracyjnych i build frontendu; TypeScript i ESLint również przeszły.
Dodatkowe asercje współdzielonej kwoty AI i awarii rejestracji sprawdzono osobnym
uruchomieniem dwóch zmienionych zestawów integracyjnych.
