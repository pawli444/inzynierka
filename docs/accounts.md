# Konta użytkowników — I-010

Backend jest napisany w TypeScript. `src/auth/routes.ts` odpowiada za walidację
żądań i sesje, `prisma/schema.prisma` za modele, a `src/outbox.ts` za publikację
zdarzeń poza żądaniem HTTP. Kontrakt odpowiedzi opisuje plan §2.8.

## Uruchomienie

Wymagany Node 24, Docker i istniejący `.env` z lokalnymi sekretami.

```bash
npm ci
npm run db:generate --workspace=@nutriplan/users-service
docker compose up -d postgres redis
```

Ustaw `DATABASE_URL` na lokalną bazę **users**, z hasłem z `.env` i portem
PostgreSQL z konfiguracji Compose. Nie używaj bazy `postgres` ani testowej.
Hasło w URL musi być zakodowane jako składnik URL, jeżeli zawiera znaki specjalne.

```bash
# W swoim terminalu ustaw DATABASE_URL, nie zapisuj prawdziwego URL w Git.
npm run db:migrate --workspace=@nutriplan/users-service
docker compose up -d --build users-service api-gateway
```

Migrations są wykonywane jawnie, nie przy każdym starcie repliki serwisu.
SendGrid nie jest potrzebny. Konsument wysyłający powitanie powstanie w E08;
teraz zdarzenie trafia do trwałego outboxu i następnie Redis Streams.

## Przepływ

1. `POST /api/v1/auth/register` przyjmuje email, password, firstName, lastName.
   Zwraca 201 z publicznym użytkownikiem, bez zalogowania. Email jest przycinany
   i sprowadzany do małych liter. Nieznane pola (np. role) zwracają 400; konto ma
   rolę CLIENT. Rejestracja ma limit 3 prób/godzinę na IP w Redis (I-114).
2. Hasło ma minimum 10 znaków i maksimum 72 bajty UTF-8. Bcrypt ma domyślnie
   koszt 12; BCRYPT_ROUNDS dopuszcza 12–16. Błąd walidacji nie zwraca hasła.
3. Zapis użytkownika i pełnej koperty `user.registered` jest jedną transakcją.
   Worker próbuje XADD do `events:user.registered` co 2 sekundy, z ponowieniami
   i opóźnieniem. Pole strumienia `event` zawiera JSON koperty.
   Potwierdzenie XADD ustawia PUBLISHED. Możliwe duplikaty mają ten sam eventId.
   Publisher korzysta ze wspólnego EventBus.publishStored. Konsumenci nadal
   wymagają idempotencji; DLQ i pełny replay pozostają do domknięcia w I-057.
   Szczegóły limitu pięciu prób, retencji i metryk: outbox.md.
4. `POST /api/v1/auth/login` zwraca JWT (900 sekund) i publicznego użytkownika.
   Refresh token to losowe 256 bitów; baza przechowuje wyłącznie SHA-256.
   Domyślnie wygasa po 7 dniach (REFRESH_TOKEN_DAYS, zakres 1–30).
5. Refresh cookie ma HttpOnly, Path=/api/v1/auth, SameSite=Strict, Secure w
   produkcji i brak Domain. Cookie csrf_token ma Path=/, jest dostępne dla JS,
   podpisane HMAC i związane z rodziną sesji. Żądania z obcym Origin są odrzucane.
6. `GET /api/v1/users/me` wymaga Authorization: Bearer JWT. Kontakt wewnętrzny
   `GET /internal/users/:id/contact` wymaga X-Service-Token.
7. `POST /api/v1/auth/logout` wymaga cookies i X-CSRF-Token z cookie csrf_token.
   Unieważnia rodzinę sesji i usuwa oba cookies. Bez cookies zwraca również 204.
   Już wydany JWT pozostaje ważny do upływu swoich 15 minut.

## Testy

```bash
docker compose -f docker-compose.test.yml up -d
DATABASE_URL=postgresql://nutriplan:test-only-password@localhost:5433/nutriplan_test npm run db:migrate --workspace=@nutriplan/users-service
npm run test:integration
npm test
npm run typecheck
npm run lint
```

Testy używają oddzielnej bazy. Sprawdzają również rollback konta po błędzie
outboxu, brak utraty zdarzenia podczas awarii Redis, CSRF i publikację do Streams.

## Odświeżanie sesji — I-011

`POST /api/v1/auth/refresh` wymaga obu cookies z logowania oraz nagłówka
`X-CSRF-Token` z odkodowaną wartością cookie `csrf_token`. Access JWT nie jest
potrzebny. Odpowiedź 200 zawiera wyłącznie `data.accessToken` i `data.expiresIn`
(900 sekund), a nowe cookies zastępują poprzednie. Dane konta należy następnie
pobrać przez `/api/v1/users/me`.

Każdy refresh jest jednorazowy. Ponowne użycie starego tokenu zwraca 401,
unieważnia całą jego rodzinę i zapisuje ostrzeżenie bezpieczeństwa bez tokenów.
Unieważnienie zostaje zatwierdzone w bazie przed odpowiedzią błędu. Pozostałe
sesje użytkownika nadal działają. Niepoprawny CSRF zwraca 403 i nie zużywa sesji.
Niepoprawny lub wygasły refresh zwraca 401 i usuwa cookies.

Blokada wiersza użytkownika serializuje logowanie, refresh i logout również
między replikami serwisu. Dwa równoległe żądania z tym samym tokenem kończą się
200 i 401; wykrycie reuse unieważnia także właśnie wydanego następcę. Frontend
powinien wykonywać jedno odświeżenie naraz (single flight). Wielokrotne próby
z użyciem zużytego tokenu nie są bezpiecznym mechanizmem ponawiania.

Maksymalnie pięć rodzin sesji jest aktywnych jednocześnie. Kolejne logowanie
unieważnia najstarszą rodzinę według daty jej utworzenia; rotacja nie odmładza
sesji w tej kolejności. Każdy następca ma nowy termin ważności według
REFRESH_TOKEN_DAYS. Zadanie uruchamiane co godzinę usuwa wygasłe tokeny,
zachowując przodków, dopóki rodzina ma choć jeden niewygasły token. Pozwala to
nadal wykrywać reuse przodków. Już wydany JWT nadal ma granicę 15 minut.

Testy `refresh.integration.test.ts` obejmują m.in. równoległe odświeżenia,
zatwierdzenie unieważnienia rodziny, CSRF, limit sesji i czyszczenie tokenów.
Zmiana nie wymaga nowej migracji — używa modelu RefreshToken z I-010.

## Dalsza dokumentacja

Pozostałe endpointy epika E02, ochrona logowania i reset hasła są opisane
w [users-service.md](users-service.md). Formularze React należą do I-095/I-096.
