# 09. Jak zacząć — konkretne pierwsze kroki

Dokument operacyjny: co zrobić dzisiaj, jutro i w pierwszym tygodniu.
Zero teorii, same działania.

---

## Krok 0 — Zanim napiszesz linijkę kodu (2–3 h)

### 0.1. Załóż konta i klucze API (rób to teraz — weryfikacja bywa wolna)

| Usługa | Co potrzebujesz | Uwagi |
|---|---|---|
| [Stripe](https://dashboard.stripe.com/register) | `sk_test_`, `pk_test_`, `whsec_` | Tryb testowy działa bez weryfikacji firmy |
| [Groq Cloud](https://console.groq.com) | `GROQ_API_KEY` | Darmowy tier, natychmiastowy |
| [SendGrid](https://signup.sendgrid.com) | `SENDGRID_API_KEY` | **Weryfikacja nadawcy potrafi trwać 1–2 dni** — załóż od razu |
| [OpenRouteService](https://openrouteservice.org/dev/#/signup) | `ORS_API_KEY` | Darmowy, limity dzienne |

Zapisz klucze **od razu** w lokalnym `.env` (jeszcze przed utworzeniem repo)
i upewnij się, że `.gitignore` zawiera `.env` **przed pierwszym commitem**.

### 0.2. Sprawdź narzędzia

```bash
node --version      # wymagane >= 20
docker --version
docker compose version
git --version
```

### 0.3. Utwórz repozytorium

```bash
mkdir nutriplan && cd nutriplan
git init
printf '.env\nnode_modules/\ncoverage/\ndist/\n*.log\nbenchmarks/results*.csv\n' > .gitignore
git add .gitignore && git commit -m "chore: initial commit"
```

Repo na GitHubie ustaw jako **prywatne** do czasu weryfikacji, że nie ma w nim sekretów.

---

## Dzień 1 — Szkielet monorepo (4–6 h)

```bash
npm init -y
npm pkg set workspaces[0]="services/*" workspaces[1]="libs/*" workspaces[2]="frontend"
mkdir -p services libs/common libs/contracts docs/adr scripts benchmarks load-tests security
npm i -D eslint prettier eslint-config-prettier jest supertest nodemon
npx eslint --init
```

**Postaw infrastrukturę i sprawdź, że działa:**

```bash
# docker-compose.yml z samym postgres + redis + adminer + mailhog
docker compose up -d
docker compose ps                 # wszystkie kontenery: healthy
docker compose exec postgres psql -U nutriplan -l    # widać bazy
```

**Rezultat dnia 1:** działający Postgres i Redis, pusty monorepo z lintem, pierwszy commit.

---

## Dzień 2 — Pierwszy mikroserwis end-to-end (6–8 h)

Zbuduj `users-service` **do momentu, w którym rejestracja działa przez HTTP**.
Nie dodawaj niczego więcej.

```bash
mkdir -p services/users-service/src/{routes,controllers,services,repositories,middleware,config}
cd services/users-service
npm init -y
npm i express helmet cors express-validator express-rate-limit bcrypt jsonwebtoken \
      @prisma/client ioredis pino pino-http
npm i -D prisma
npx prisma init
```

**Kolejność implementacji (nie zmieniaj jej):**

1. `prisma/schema.prisma` — model `User` (na razie bez profilu) → `npx prisma migrate dev --name init`
2. `src/config/env.js` — wczytanie i **walidacja** zmiennych środowiskowych (fail-fast przy braku)
3. `src/app.js` — Express + helmet + cors + `GET /health`
4. `src/index.js` — start serwera
5. Sprawdź: `curl localhost:3001/health` → `{"status":"ok"}`
6. `POST /api/v1/auth/register` — walidacja → bcrypt → zapis → 201
7. `POST /api/v1/auth/login` — porównanie hasha → JWT + refresh cookie
8. `GET /api/v1/users/me` — middleware `authenticate`
9. Dockerfile + wpis w `docker-compose.yml`
10. `docker compose up --build users-service` → rejestracja działa z kontenera

**Test weryfikujący (uruchom ręcznie):**

```bash
curl -X POST localhost:3001/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"test@test.pl","password":"BardzoTajne123","firstName":"Jan","lastName":"Kowalski"}'

docker compose exec postgres psql -U nutriplan -d users \
  -c 'select email, substring("passwordHash",1,7) from "User";'
# musi pokazać $2b$12$ — hasło zahashowane właściwą liczbą rund
```

**Rezultat dnia 2:** pierwszy serwis żyje w Dockerze i przyjmuje rejestracje.
To jest szablon, z którego skopiujesz sześć kolejnych serwisów.

---

## Dni 3–5 — Wspólna biblioteka i gateway

1. Wyciągnij do `libs/common`: logger, `AppError` + globalny error handler, middleware
   `requestId`, `authenticate`, `requireRole`, klient Redis, `EventBus` (publish/subscribe).
2. Przepnij `users-service` na `libs/common` — sprawdź, że nadal działa.
3. Zbuduj `api-gateway` (`http-proxy-middleware`): routing `/api/v1/users/*` → users-service,
   globalny rate limit, CORS, weryfikacja JWT, przekazywanie `X-User-Id`.
4. Sprawdź: `curl localhost:8080/api/v1/auth/register` działa przez gateway.
5. Napisz pierwszy test integracyjny (Supertest) i uruchom CI na GitHubie.

**Rezultat tygodnia 1 = kamień milowy M0.**

---

## Tydzień 2 — Dane, bez których nic nie zadziała

To jest zadanie, które **wszyscy odkładają i wszyscy tego żałują**.

### Przygotuj `data/meals.csv` — minimum 150 pozycji

```csv
name,category,calories,protein_g,carbs_g,fat_g,price_gr,allergens,diet_tags
Owsianka z bananem i masłem orzechowym,BREAKFAST,520,18.5,62.0,20.5,1290,NUTS;GLUTEN,VEGETARIAN
Jajecznica z 3 jaj na maśle z pieczywem,BREAKFAST,430,24.0,28.0,24.0,1150,EGGS;GLUTEN;LACTOSE,VEGETARIAN
Kurczak curry z ryżem basmati,LUNCH,680,45.0,72.0,18.0,2290,,GLUTEN_FREE
Sałatka grecka z fetą,DINNER,380,14.0,18.0,28.0,1690,LACTOSE,VEGETARIAN;GLUTEN_FREE
...
```

### Wymagania jakościowe zbioru (sprawdź je skryptem!)

| Kategoria | Min. liczba pozycji | Wymagany rozrzut kaloryczny |
|---|---|---|
| BREAKFAST | 25 | 250–700 kcal |
| SECOND_BREAKFAST | 25 | 150–450 kcal |
| LUNCH | 40 | 400–950 kcal |
| SNACK | 30 | 100–350 kcal |
| DINNER | 40 | 300–800 kcal |

**Dlaczego to krytyczne:** jeśli wszystkie obiady mają 600 ± 30 kcal, to solver nie ma
przestrzeni decyzyjnej. MILP i GA zwrócą praktycznie identyczne wyniki, badanie
porównawcze nie wykaże żadnych różnic, a cała praca dyplomowa straci swój rdzeń.
**Rozrzut kaloryczny w obrębie kategorii to najważniejsza właściwość danych w tym projekcie.**

### Skrypt walidujący dane (napisz go — zajmie 30 min, oszczędzi tygodnie)

```js
// scripts/validate-menu.js
// sprawdza per kategoria: liczbę pozycji, min/max/odchylenie std. kalorii,
// czy suma makro × kaloryczność zgadza się z deklarowanymi kcal (±10%),
// czy alergeny należą do słownika 8 alergenów UE
```

Uruchamiaj przed każdym seedem. Niespójne dane (np. posiłek 200 kcal z 40 g białka
i 30 g tłuszczu) zepsują wyniki optymalizacji i będą bardzo trudne do zdiagnozowania później.

---

## Pierwsze 5 issues do zrobienia (w tej kolejności)

| # | Issue | Dlaczego teraz |
|---|---|---|
| 1 | `I-001` Inicjalizacja monorepo | Bez tego nic nie ruszy |
| 2 | `I-002` Docker Compose: Postgres + Redis | Fundament dla wszystkich serwisów |
| 3 | `I-005` Biblioteka `libs/common` | Uniknięcie duplikacji w 7 serwisach |
| 4 | `I-010` users-service: rejestracja i logowanie | Pionowy plaster nr 1 |
| 5 | `I-022` Seed menu 150+ posiłków | Najczęściej odkładane, blokuje całą fazę 2 |

Pełny backlog: [issues/README.md](issues/README.md)

---

## Rytm pracy (rekomendacja)

- **Tygodniowe iteracje.** W poniedziałek wybierz 3–5 issues, w niedzielę podsumuj.
- **Commituj codziennie**, nawet drobiazgi. Historia gita to dowód systematycznej pracy
  i materiał do rozdziału o metodyce.
- **Taguj kamienie milowe:** `git tag -a m1 -m "Milestone 1: auth + profil + menu"`.
- **Prowadź dziennik projektu** (`docs/journal.md`): data, co zrobione, co nie wyszło,
  jaka decyzja i dlaczego. Przy pisaniu pracy to złoto — odtworzenie uzasadnień decyzji
  po trzech miesiącach jest praktycznie niemożliwe bez notatek.
- **Zapisuj każde niepowodzenie.** „Próbowałem `javascript-lp-solver`, ale nie radził sobie
  z 2000 zmiennych binarnych, więc przeszedłem na `glpk.js`” — to jest treść rozdziału
  o doborze narzędzi, a nie porażka.

---

## Trzy najczęstsze błędy w tego typu projektach

1. **Budowanie wszystkich serwisów naraz.** Efekt: w 15. tygodniu siedem serwisów w 40 %
   i zero działających ścieżek. Lekarstwo: pionowe plastry.
2. **Odkładanie danych menu na koniec.** Efekt: faza optymalizacji zaczyna się z 20 posiłkami,
   wyniki badania są bezwartościowe. Lekarstwo: dane w tygodniu 2.
3. **Traktowanie badania algorytmów jako dodatku.** Efekt: działająca aplikacja i trzy strony
   o algorytmach — praca inżynierska bez części badawczej. Lekarstwo: faza 2 jest
   najdłuższa i nietykalna, a benchmark uruchamiasz wielokrotnie w trakcie, nie raz na końcu.
