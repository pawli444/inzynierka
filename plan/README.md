# NutriPlan — catering dietetyczny z doradcą AI

Dokumentacja planistyczna projektu inżynierskiego: aplikacja webowa do zamawiania
cateringowego jadłospisu dopasowanego do celu żywieniowego użytkownika
(redukcja / masa / utrzymanie), zbudowana w architekturze mikroserwisów,
z modułem optymalizacji diety oraz doradcą AI.

> **Rdzeń naukowy pracy:** porównanie dwóch algorytmów optymalizacji jadłospisu —
> **programowania liniowego całkowitoliczbowego (MILP)** oraz **algorytmu genetycznego (GA)** —
> pod kątem czasu działania, jakości rozwiązania i zgodności z wymaganiami użytkownika.
> W systemie produkcyjnie zostaje wdrożony algorytm, który wypadnie lepiej.

**Aktualizacja planu: 2026-10-31.** Dokumenty opisują stan docelowy, nie audyt wykonania.
Pierwotne wymagania są zachowane w `opisy-ogolne.txt`; bieżące decyzje techniczne
wynikają z dokumentów 01–09 i backlogu. Nie zmniejszamy zakresu siedmiu serwisów,
AI ani badania bez uzgodnienia wymagań pracy.

---

## Spis dokumentów

| Plik | Zawartość |
|---|---|
| [01-opis-ogolny.md](01-opis-ogolny.md) | Wizja, zakres, aktorzy, przypadki użycia, MVP vs. rozszerzenia |
| [02-architektura.md](02-architektura.md) | Mikroserwisy, komunikacja, porty, struktura repozytorium, zdarzenia |
| [03-model-danych.md](03-model-danych.md) | Schematy baz per serwis (Prisma), kluczowe encje i relacje |
| [04-optymalizacja-badanie.md](04-optymalizacja-badanie.md) | Model matematyczny MILP, projekt GA, metodyka i metryki porównania |
| [05-plan-wdrozenia.md](05-plan-wdrozenia.md) | Fazy, harmonogram 44 tygodni przy 18 h/tydzień, rezerwa i ryzyka |
| [06-bezpieczenstwo.md](06-bezpieczenstwo.md) | JWT + refresh, OWASP Top 10, sekrety, hardening |
| [07-testy-i-wydajnosc.md](07-testy-i-wydajnosc.md) | Jest/Supertest, k6, OWASP ZAP, progi akceptacji |
| [08-devops-i-chmura.md](08-devops-i-chmura.md) | Docker Compose, CI/CD, porównanie lokalnie vs. chmura |
| [09-jak-zaczac.md](09-jak-zaczac.md) | Kolejność pierwszych zadań i praktyczny sposób pracy |
| [epiki/README.md](epiki/README.md) | **Backlog: pełna lista zadań (epiki + issues)** |

---

## Jak czytać ten plan

1. Zacznij od [09-jak-zaczac.md](09-jak-zaczac.md) — to instrukcja „co zrobić dzisiaj”.
2. Przejrzyj [05-plan-wdrozenia.md](05-plan-wdrozenia.md), żeby zobaczyć kolejność faz.
3. Backlog w [epiki/](epiki/) jest gotowy do wklejenia do GitHub Issues — każdy issue ma
   cel, listę zadań, kryteria akceptacji (DoD), etykiety, estymatę i zależności.

## Zasada nadrzędna

**Buduj działającymi fragmentami:** konto i ekran logowania, potem profil i jego ekran,
menu, generowanie planu, zamówienie, płatność, e-mail i dostawy. Wybieraj zadania według
zależności; numeracja epików nie nakazuje kończenia całego E02 przed pierwszym zadaniem E10.
Testy, bezpieczeństwo i OpenAPI rozwijaj razem z funkcjami. P0 + P1 to zakres obowiązkowy;
P2/P3 są rozszerzeniami. Estymaty i ich sumy opisuje backlog.

## Stos technologiczny (skrót)

- **Język:** TypeScript strict; `.ts` w backendzie/logice, `.tsx` w komponentach React
- **Frontend:** React 18 (Vite `react-ts`), React Query, Tailwind CSS, React Router
- **Backend:** Node.js 24 LTS + Express 4, REST + Redis Streams + outbox
- **Dane:** PostgreSQL 16 (baza per serwis), Redis 7 (cache, sesje, trwałe strumienie)
- **ORM:** Prisma
- **Auth:** JWT (access) + refresh token w httpOnly cookie, bcrypt (≥12 rund)
- **Optymalizacja:** `glpk.js` (MILP) + autorska implementacja GA
- **AI:** Groq API, model z GROQ_MODEL (doradca dietetyczny)
- **Płatności:** Stripe (tryb testowy)
- **Mapy:** OpenRouteService API
- **E-mail:** SendGrid
- **Testy:** Jest + Supertest, k6, OWASP ZAP
- **Konteneryzacja:** Docker + Docker Compose

## Stałe reguły MVP

- Profile 18+, plan 7 dni × 5 posiłków; wspólne C1–C9 i funkcja Z w dokumencie 04.
- Jadłospis zamawialny musi spełniać wszystkie ograniczenia twarde; domyślny korytarz kcal ±8%.
- Pełne badanie MILP/GA i baseline, osobne dane strojenia i oceny, raportowanie także niepowodzeń.
- Lokalna demonstracja jest obowiązkowa; deployment online to rozszerzenie.
- Sekrety są puste w `.env.example`; bezpieczne przykłady ustawień mogą mieć wartości.

## Założenia wymagające aktualizacji podczas integracji

Node.js 24 jest wybraną linią LTS; [status wydań](https://nodejs.org/en/about/previous-releases)
sprawdzamy przed aktualizacją stosu. Kategorie alergenów pochodzą z
[listy 14 kategorii UE](https://food.ec.europa.eu/food-safety/campaign-2026/allergies_en).
SendGrid nie jest bezterminowo darmowym transportem: [okres próbny](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/upgrading-your-plan)
trwa 60 dni, lokalny rozwój korzysta z MailHog. Ceny chmury, limity ORS i dostępność
modeli Groq zapisujemy z datą przy integracji, zamiast traktować je jako stałe wymagania.

Końcowy przegląd architektury doprecyzował strojenie wag, zróżnicowaną pulę posiłków,
natywny limit solvera i replay zdarzeń. Reguły zakupowe MVP: jeden zaakceptowany plan
na jedno zamówienie, brak ręcznego anulowania aktywnej płatności, aktualna walidacja
oferty przed zamówieniem i potwierdzanie wygaśnięcia sesji przez Stripe.
