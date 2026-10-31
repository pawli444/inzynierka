# 09. Jak zacząć i jak wybierać następne zadanie

Ten dokument opisuje kolejność, nie obiecuje skończenia epiku w jeden dzień.
Daty i budżet są w [harmonogramie](05-plan-wdrozenia.md), a szczegóły w [epikach](epiki/README.md).
Jeżeli fundament już powstał, sprawdź nowe wymagania planu i przejdź do kolejnego
nieukończonego zadania. Nie inicjalizuj ponownie istniejącego repozytorium.

## 9.1. Narzędzia i język

- Node.js 24 LTS, npm, Git oraz Docker z Compose.
- TypeScript w trybie strict: `.ts` dla backendu, narzędzi i logiki; `.tsx` dla komponentów React.
- Dev backendu: `tsx watch`; produkcja: skompilowane pliki `dist/*.js` uruchamiane przez Node.
- Frontend: Vite, szablon `react-ts`. Narzędzia i ich wersje przypnij w lockfile.
- k6 ze wsparciem TypeScript (od v0.57) uruchamia skrypty `.ts`; typy sprawdzaj osobno przez `tsc`.

```bash
node --version   # v24.x
npm --version
docker --version
docker compose version
git --version
```

## 9.2. Konta zewnętrzne zdobywaj wtedy, gdy są potrzebne

| Usługa | Kiedy | Warunek zamknięcia integracji |
|---|---|---|
| Stripe, klucze testowe | przed fazą zamówień | rzeczywisty checkout testowy i podpisany webhook |
| Groq | przed doradcą AI | odpowiedź na żywo i zapis wybranego modelu/limitów |
| SendGrid | przed testem transportu e-mail | zweryfikowany nadawca i co najmniej jeden rzeczywisty e-mail |
| OpenRouteService | przed dostawami | geokodowanie i macierz z prawdziwego API |

Lokalnie używaj MailHog, a w CI i k6 mocków. Nie nazywaj integracji skończoną wyłącznie
na podstawie mocka. SendGrid oferuje okres próbny 60 dni ze 100 wiadomościami dziennie,
więc nie uruchamiaj go bez potrzeby wiele miesięcy wcześniej. Dostępność modeli Groq
oraz limity ORS sprawdź w dniu integracji i zapisz z datą w dokumentacji.
Klucze zapisuj w ignorowanym `.env`; `.env.example` ma tylko puste sekrety i bezpieczne
przykładowe ustawienia.

## 9.3. Fundament — E01 i początek E12

1. I-001: monorepo, TypeScript, skrypty typecheck/build/lint, `.gitignore`.
2. I-002/I-003: infrastruktura i szablon serwisu.
3. I-004: kontrakty błędów, paginacji i API.
4. I-005: wspólne middleware, Redis Streams i narzędzia idempotencji/outboxu.
5. I-006: gateway według mapy tras z dokumentu 02, bez wystawiania `/internal/*`.
6. I-007 i początek I-120: działające CI oraz podstawowe narzędzia testowe.
7. I-008: polecenia operacyjne, rozwijane razem z funkcjami, które wywołują.

Sprawdź health przez gateway lub z wnętrza kontenera. Port serwisu, np. 3001,
nie musi być wystawiony na hosta:

```bash
docker compose up -d
docker compose ps
curl http://localhost:8080/health
docker compose exec users-service wget -qO- http://localhost:3001/health
```

## 9.4. Najbliższy działający fragment — konto i logowanie

Po fundamencie:

1. I-010: User/RefreshToken, register 201 bez autologowania, login, logout i `/users/me` zgodnie z §2.8.
2. I-011: atomowa rotacja refresh, hash w bazie i wykrycie reuse; po refresh frontend pobiera `/users/me`.
3. I-017: podstawowa ochrona logowania przed próbami siłowymi.
4. I-095/I-096: aplikacja React, formularze, sesja odtwarzana po odświeżeniu strony.
5. Sprawdź cały przebieg w przeglądarce i testach, dopiero potem zamykaj zadania.

W I-010 przygotuj także model RefreshToken potrzebny do wydania i unieważnienia
sesji; I-011 uzupełnia endpoint odświeżania i jego reguły. Access token jest w pamięci
aplikacji, refresh w HttpOnly cookie. Rejestracja prowadzi do formularza logowania.
Zasady Secure dla lokalnego HTTP i produkcji określa §2.8. Wywołanie testowe kieruj przez gateway:

```bash
curl -i -X POST http://localhost:8080/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"test@example.com","password":"HasloTestowe123!","firstName":"Jan","lastName":"Kowalski"}'
```

Następnie I-012…I-015 i I-097: profil, kalkulator, ograniczenia i adres.
I-016 resetu hasła realizujesz po I-075, więc nie blokuje tego fragmentu.

## 9.5. Katalog i dane, zanim zaczniesz optymalizację

I-020 → I-021 → I-022 → I-023. Publiczne menu I-024 i ekran I-098 oraz panel I-105
możesz rozwijać po spełnieniu ich zależności. Projekt CSV przygotuj już w fazie 0.
Minimum to **160 pozycji**, docelowo 300:

| Kategoria | Minimum | Przykładowy zakres kalorii |
|---|---|---|
| BREAKFAST | 25 | 250–700 |
| SECOND_BREAKFAST | 25 | 150–450 |
| LUNCH | 40 | 400–950 |
| SNACK | 30 | 100–350 |
| DINNER | 40 | 300–800 |

```csv
name,category,calories,protein_g,carbs_g,fat_g,price_gr,allergens,diet_tags
Owsianka z bananem i masłem orzechowym,BREAKFAST,520,18.5,62.0,20.5,1290,PEANUTS;GLUTEN,VEGETARIAN
Jajecznica z pieczywem,BREAKFAST,430,24.0,28.0,24.0,1150,EGGS;GLUTEN;MILK,VEGETARIAN
Kurczak curry z ryżem,LUNCH,680,45.0,72.0,18.0,2290,,GLUTEN_FREE
Sałatka z fetą,DINNER,380,14.0,18.0,28.0,1690,MILK,VEGETARIAN;GLUTEN_FREE
```

To przykłady formatu, nie zweryfikowane przepisy. Docelowe wartości, skład i alergeny
muszą mieć źródła. Słownik 14 kategorii jest w §3.2 modelu danych. Ceny są w groszach;
przy minimum 8 zł i 35 posiłkach budżet musi wynosić co najmniej 280 zł.

Skrypt `scripts/validate-menu.ts` sprawdza makro, kategorie, ceny, alergeny, różnorodność
oraz wykonalność znanych przykładowych planów. Globalna liczba posiłków wegańskich
nie wystarcza — muszą pokrywać każdą kategorię. Dla planów badawczych przygotuj
oddzielne instancje tuning/evaluation zgodnie z dokumentem 04.

## 9.6. Rytm pracy

- Na tydzień wybieraj zadania o łącznej estymacie mniejszej od dostępnych godzin,
  zostawiając czas na naukę i diagnozowanie problemów. Nie zakładaj stałej liczby issues.
- Zapisuj faktyczny czas; co dwa tygodnie aktualizuj przewidywany termin.
- Rozwijaj odpowiadający ekran razem z API, aktualizuj kontrakty i testy.
- Prowadź `docs/journal.md`: decyzja, powód, pomiar i źródło.
- Surowe dane, konfiguracje i finalne raporty badania wersjonuj; tymczasowe wyniki
  robocze mogą być ignorowane. Negatywny wynik jest pełnoprawnym wynikiem.
- P2/P3 realizuj dopiero po potwierdzeniu czasu i sprawdzeniu zależności zakresu obowiązkowego.

Źródła: [SendGrid — okres próbny](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/upgrading-your-plan),
[k6 — TypeScript](https://grafana.com/docs/k6/latest/using-k6/javascript-typescript-compatibility-mode/).

## 9.7. Jakie ustawienia integracji przygotować

Rzeczywiste klucze: `STRIPE_SECRET_KEY` (testowy), `STRIPE_WEBHOOK_SECRET` (z lokalnego
listenera CLI), `GROQ_API_KEY`, `ORS_API_KEY`, `SENDGRID_API_KEY` oraz zweryfikowany
`EMAIL_FROM`. Lokalnie pozostaw `EMAIL_TRANSPORT=mailhog`; klucze integracji potrzebne
są dopiero przy pisaniu odpowiedniego serwisu. Lokalne POSTGRES_PASSWORD, REDIS_PASSWORD,
JWT_SECRET i SERVICE_TOKEN generujesz sam, zachowując już ustawione wartości.

Aktualny przykład: `GROQ_MODEL=openai/gpt-oss-120b`,
`ORS_BASE_URL=https://api.heigit.org/openrouteservice` i
`ORS_GEOCODING_BASE_URL=https://api.heigit.org/pelias/v1`. Pełne ustawienia i źródła
znajdziesz w [§8.6](08-devops-i-chmura.md). Klucze pozostają w backendzie, a nie w VITE_*.
