# NutriPlan — catering dietetyczny z doradcą AI

Dokumentacja planistyczna projektu inżynierskiego: aplikacja webowa do zamawiania
cateringowego jadłospisu dopasowanego do celu żywieniowego użytkownika
(redukcja / masa / utrzymanie), zbudowana w architekturze mikroserwisów,
z modułem optymalizacji diety oraz doradcą AI.

> **Rdzeń naukowy pracy:** porównanie dwóch algorytmów optymalizacji jadłospisu —
> **programowania liniowego całkowitoliczbowego (MILP)** oraz **algorytmu genetycznego (GA)** —
> pod kątem czasu działania, jakości rozwiązania i zgodności z wymaganiami użytkownika.
> W systemie produkcyjnie zostaje wdrożony algorytm, który wypadnie lepiej.

---

## Spis dokumentów

| Plik | Zawartość |
|---|---|
| [01-opis-ogolny.md](01-opis-ogolny.md) | Wizja, zakres, aktorzy, przypadki użycia, MVP vs. rozszerzenia |
| [02-architektura.md](02-architektura.md) | Mikroserwisy, komunikacja, porty, struktura repozytorium, zdarzenia |
| [03-model-danych.md](03-model-danych.md) | Schematy baz per serwis (Prisma), kluczowe encje i relacje |
| [04-optymalizacja-badanie.md](04-optymalizacja-badanie.md) | Model matematyczny MILP, projekt GA, metodyka i metryki porównania |
| [05-plan-wdrozenia.md](05-plan-wdrozenia.md) | Fazy, harmonogram 20 tygodni, kamienie milowe, ryzyka |
| [06-bezpieczenstwo.md](06-bezpieczenstwo.md) | JWT + refresh, OWASP Top 10, sekrety, hardening |
| [07-testy-i-wydajnosc.md](07-testy-i-wydajnosc.md) | Jest/Supertest, k6, OWASP ZAP, progi akceptacji |
| [08-devops-i-chmura.md](08-devops-i-chmura.md) | Docker Compose, CI/CD, porównanie lokalnie vs. chmura |
| [09-jak-zaczac.md](09-jak-zaczac.md) | Konkretne pierwsze kroki — dzień 1, dzień 2, tydzień 1 |
| [issues/README.md](issues/README.md) | **Backlog: pełna lista zadań (epiki + issues)** |

---

## Jak czytać ten plan

1. Zacznij od [09-jak-zaczac.md](09-jak-zaczac.md) — to instrukcja „co zrobić dzisiaj”.
2. Przejrzyj [05-plan-wdrozenia.md](05-plan-wdrozenia.md), żeby zobaczyć kolejność faz.
3. Backlog w [issues/](issues/) jest gotowy do wklejenia do GitHub Issues — każdy issue ma
   cel, listę zadań, kryteria akceptacji (DoD), etykiety, estymatę i zależności.

## Zasada nadrzędna

**Buduj wertykalnie, nie horyzontalnie.** Nie pisz siedmiu pustych mikroserwisów naraz.
Doprowadź jedną ścieżkę end-to-end (rejestracja → profil → wygenerowany jadłospis → zamówienie
→ płatność testowa → e-mail) do działania, a dopiero potem rozbudowuj wszerz.
Dzięki temu w każdym momencie masz działającą demonstrację do obrony pracy.

## Stos technologiczny (skrót)

- **Frontend:** React 18 (Vite), React Query, Tailwind CSS, React Router
- **Backend:** Node.js 20 + Express 4, REST + Redis Pub/Sub
- **Dane:** PostgreSQL 16 (baza per serwis), Redis 7 (cache, sesje, pub/sub)
- **ORM:** Prisma
- **Auth:** JWT (access) + refresh token w httpOnly cookie, bcrypt (≥12 rund)
- **Optymalizacja:** `glpk.js` (MILP) + autorska implementacja GA
- **AI:** Groq API, model Llama 3 (doradca dietetyczny)
- **Płatności:** Stripe (tryb testowy)
- **Mapy:** OpenRouteService API
- **E-mail:** SendGrid
- **Testy:** Jest + Supertest, k6, OWASP ZAP
- **Konteneryzacja:** Docker + Docker Compose
