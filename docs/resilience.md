# I-127 - odporność na awarie

Ukończono 2026-11-18. [Końcowy raport](../testing/reports/resilience-I127-281a1ffb.json)
zaliczył wszystkie pięć scenariuszy. Przeszło też 66 testów celowanych
w siedmiu zestawach, TypeScript i lint. Zweryfikowano powrót zdarzeń po
awarii Redis oraz zgodność danych siedmiu baz po restarcie PostgreSQL,
bez restartowania procesów aplikacji. Środowisko testowe zostało usunięte.

Test uruchamia osiem rzeczywistych aplikacji z konfiguracją produkcyjną,
osobnymi bazami i Redis. Żądania przechodzą przez HTTPS i Nginx. Płatności
i AI używają prawdziwych klientów HTTP oraz lokalnych dostawców HTTPS.
Nie są potrzebne klucze Stripe/Groq/SendGrid; poczta działa jako `noop`.

## Uruchomienie

```sh
npm run test:resilience
# Gdy potrzebujesz zbudować tymczasowe obrazy dla bieżących źródeł:
npm run test:resilience -- --build
```

Skrót bez `--build` sprawdza zgodność źródeł istniejących obrazów aplikacji.
Opcja `--build` tworzy obrazy wydania na potrzeby testu i usuwa je po nim.
Raport powstaje w `testing/reports/resilience-I127-<id>.json`, również po
niepowodzeniu. Nie ma automatycznych powtórek poprawiających wynik.

Kontenery, sieci, wolumeny, certyfikaty i klucze są tworzone dla nowego
projektu `nutriplan-chaos-<id>`. Orkiestrator przed zatrzymaniem kontenera
sprawdza nazwę projektu, dozwoloną usługę i rzeczywiste etykiety właściciela.
Bazy nie publikują portów; wejście HTTPS jest dostępne wyłącznie przez
losowy port loopback. Sprzątanie dotyczy tego projektu i jest wykonywane
także po błędzie. Zatrzymane usługi są podnoszone w `finally` każdego scenariusza.

## Oczekiwane zachowanie

| Awaria | W trakcie | Po przywróceniu |
|---|---|---|
| menu-service | generacja 503, dane użytkownika i zamówienia 200; brak częściowo zapisanego planu | generacja 201 |
| Redis | logowanie i Checkout 503; generator pomija cache; AI i generator korzystają z lokalnych limitów awaryjnych | publikacja outboxa i obsługa zdarzeń są wznawiane |
| recommendations-service | katalog i odczyty zapisanych zamówień 200, generacja 503 | generacja 201 |
| Groq | czat 503, brak częściowego zapisu wiadomości; katalog, zamówienia i generator dostępne | czat zapisuje jedną parę USER/ASSISTANT |
| restart PostgreSQL | czasowa niedostępność wspólnej infrastruktury bazowej | pule odzyskują połączenia, dane pozostają zgodne, działają kolejne odczyty i zapisy |

Dostępność zapisanych zamówień nie gwarantuje możliwości utworzenia nowego
zamówienia, gdy nie da się sprawdzić aktualnego planu w recommendations-service.
Lokalne limity awaryjne obowiązują pojedynczą instancję; nie zastępują
wspólnych liczników Redis w wielu replikach. Test sprawdza w AI zarówno
`RateLimit-Policy: local-emergency`, jak i limit 20, odróżniając go od
globalnego limitu gatewaya. Szczegóły są w planie bezpieczeństwa §6.

## Dane i zdarzenia

Podczas wyłączenia Redis rzeczywisty, podpisany webhook Stripe zapisuje
płatność `SUCCEEDED` oraz zdarzenie `PENDING` w PostgreSQL. Po powrocie Redis
worker publikuje to samo zdarzenie. Konsumenci potwierdzają zamówienie
i tworzą siedem dostaw. Ponowienie webhooka nie może utworzyć drugiego
zdarzenia płatności ani drugiego przejścia do `CONFIRMED`.

Przed restartem PostgreSQL test czeka na publikację outboxów i obsługę
odpowiednich zdarzeń powiadomień. Porównuje liczby rekordów i deterministyczne
skróty wybranych tabel biznesowych wszystkich siedmiu baz. Pomija hash hasła,
`updatedAt` oraz zmieniające się w tle dane geokodowania. Sprawdza również,
że nie zmieniły się procesy aplikacji, a następnie wykonuje nowe generowanie
planu i wiadomość czatu. To kontrola danych fixture, a nie test backupu/PITR.

## Poprawki wykryte podczas pracy

- `users-service` otrzymał `enableOfflineQueue: false` i `commandTimeout: 250`
  dla Redis. Niedostępny licznik może szybko zakończyć żądanie 503, zamiast
  czekać w kolejce na kolejne połączenia.
- Pule `pg` w notifications i delivery obsługują zdarzenia `error` bezczynnych
  klientów. `pg-pool` usuwa uszkodzonego klienta; obsługa zdarzenia pozwala
  procesowi dalej działać i utworzyć kolejne połączenie.
- Testy mają nazwane timeouty HTTP, limit 3 s dla odmowy logowania/Checkout
  oraz osobne czasy monotoniczne i zegarowe scenariuszy.

## Zachowane niezaliczone próby

[Pierwsza próba](../testing/reports/resilience-I127-80622b7e.json) zaliczyła
awarię menu, ale skończyła się timeoutem w scenariuszu Redis. Zawiera około
82 min odstępu przy limicie HTTP 25 s. Raport nie pozwala określić przyczyny
tej różnicy ani przypisać jej konkretnej operacji; nie traktujemy jej jako
pomiaru czasu odzyskiwania aplikacji.

[Druga próba](../testing/reports/resilience-I127-461efbb2.json) została
przerwana przez błędną asercję testu: oczekiwała wewnętrznego komunikatu,
który produkcyjny handler celowo maskuje dla odpowiedzi 5xx. Poprawiono test,
zachowując produkcyjne ustawienia ochrony szczegółów błędów.

Scenariusze obejmują kontrolowane krótkie wyłączenia i restart. Nie usuwają
danych Redis ani wolumenu PostgreSQL. Wspólny kontener PostgreSQL pozostaje
pojedynczym punktem awarii infrastruktury; ta weryfikacja nie zapewnia HA.
