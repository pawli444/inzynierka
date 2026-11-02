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
   i sprowadzany do małych liter. Rola z wejścia jest ignorowana (konto CLIENT).
2. Hasło ma minimum 10 znaków i maksimum 72 bajty UTF-8. Bcrypt ma domyślnie
   koszt 12; BCRYPT_ROUNDS dopuszcza 12–16. Błąd walidacji nie zwraca hasła.
3. Zapis użytkownika i pełnej koperty `user.registered` jest jedną transakcją.
   Worker próbuje XADD do `events:user.registered` co sekundę, z ponowieniami
   i opóźnieniem. Pole strumienia `event` zawiera JSON koperty.
   Potwierdzenie XADD ustawia PUBLISHED. Możliwe duplikaty mają ten sam eventId.
   Konsument będzie wymagał idempotencji; obecny wspólny EventBus Pub/Sub nie
   służy do odbioru tych zdarzeń. Ogólny adapter Streams pozostaje pracą E01.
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

## Następne zadania

I-011 doda endpoint refresh, atomową rotację, wykrywanie reuse, limit sesji
i czyszczenie tokenów. I-017 doda ochronę przed brute force. I-095/I-096 dodadzą
formularze React i obsługę sesji. Obecny etap nie zamyka całego epika E02.
Nie udostępniaj logowania publicznie przed wdrożeniem I-017.
