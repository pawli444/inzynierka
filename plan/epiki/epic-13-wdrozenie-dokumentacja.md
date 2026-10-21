# EPIC-13 — Wdrożenie i dokumentacja

**Faza:** 7 (tydzień 19–20) · **Kamień milowy:** M6 · **Estymata:** ~50 h

**Cel epiku:** system dostępny online, kompletna dokumentacja techniczna oraz materiały
do pracy dyplomowej i obrony.

---

### I-130 — Konfiguracja produkcyjna Docker

**Etykiety:** `infra` `P1` · **Estymata:** 6 h · **Zależności:** I-118

**Zadania:**
- [ ] `docker-compose.prod.yml`: bez bind mountów, bez wystawionych portów baz, `NODE_ENV=production`
- [ ] Optymalizacja obrazów: build wieloetapowy, `--omit=dev`, `.dockerignore`
- [ ] Limity zasobów per serwis (`mem_limit`, `cpus`)
- [ ] Polityka restartu `unless-stopped`
- [ ] nginx jako reverse proxy z TLS (Let's Encrypt / certbot)
- [ ] Wolumeny na dane trwałe + skrypt backupu (`pg_dump` z harmonogramem)

**Kryteria akceptacji:**
- [ ] Rozmiar obrazu serwisu < 200 MB
- [ ] Uruchomienie konfiguracji produkcyjnej na czystej maszynie działa
- [ ] HTTPS działa, HTTP przekierowuje na HTTPS
- [ ] Backup i odtworzenie bazy przetestowane

---

### I-131 — Wdrożenie na Railway.app

**Etykiety:** `infra` `P2` · **Estymata:** 8 h · **Zależności:** I-130

**Cel:** publicznie dostępne środowisko demonstracyjne.

**Zadania:**
- [ ] Projekt Railway z serwisami z obrazów Docker
- [ ] PostgreSQL i Redis jako usługi zarządzane Railway
- [ ] Zmienne środowiskowe i sekrety w panelu (nie w repo)
- [ ] Migracje uruchamiane przy deployu
- [ ] Domena publiczna z HTTPS
- [ ] Workflow `deploy.yml` wdrażający na tag `v*`
- [ ] Seed danych demonstracyjnych + konto testowe do obrony
- [ ] Weryfikacja: pełna ścieżka użytkownika działa na produkcji

**Kryteria akceptacji:**
- [ ] Aplikacja dostępna pod publicznym adresem HTTPS
- [ ] Pełna ścieżka (rejestracja → plan → zamówienie → płatność testowa) działa online
- [ ] Sekrety nie występują w repozytorium
- [ ] Koszt miesięczny udokumentowany (do rozdziału o chmurze)

---

### I-132 — Analiza porównawcza: lokalnie vs. chmura

**Etykiety:** `docs` `research` `P1` · **Estymata:** 8 h · **Zależności:** I-131

**Cel:** rozdział pracy z konkretnymi liczbami, nie ogólnikami.

**Zadania:**
- [ ] Projekt architektury AWS: ALB → ECS Fargate → RDS Multi-AZ → ElastiCache, Secrets Manager, CloudWatch
- [ ] **Wyliczenie kosztów z AWS Pricing Calculator** dla 3 wariantów obciążenia (100 / 1000 / 10000 użytkowników)
- [ ] Porównanie z rzeczywistym kosztem Railway i kosztem sprzętu lokalnego
- [ ] Analiza wg kryteriów z [../08-devops-i-chmura.md §8.5](../08-devops-i-chmura.md): skalowalność, dostępność, bezpieczeństwo, TCO, vendor lock-in
- [ ] **Analiza kosztu architektury mikroserwisowej** — 7 serwisów = 7 instancji; kiedy konsolidacja jest uzasadniona
- [ ] Rekomendacja z uzasadnieniem
- [ ] Rozdział `docs/thesis/chmura-vs-lokalnie.md`

**Kryteria akceptacji:**
- [ ] Każde stwierdzenie o kosztach poparte konkretną kwotą i źródłem
- [ ] Tabela porównawcza min. 10 kryteriów × 3 warianty
- [ ] Diagram architektury AWS gotowy do pracy

---

### I-133 — Dokumentacja API (OpenAPI)

**Etykiety:** `docs` `P1` · **Estymata:** 6 h · **Zależności:** wszystkie serwisy

**Zadania:**
- [ ] Specyfikacja OpenAPI 3.0 dla każdego serwisu
- [ ] `swagger-ui-express` pod `/docs` w każdym serwisie
- [ ] Agregacja specyfikacji na gatewayu (jedna dokumentacja całości)
- [ ] Przykłady żądań i odpowiedzi dla każdego endpointu
- [ ] Udokumentowane kody błędów i schemat autoryzacji
- [ ] Kolekcja Postman/Insomnia wyeksportowana do repo

**Kryteria akceptacji:**
- [ ] Każdy publiczny endpoint udokumentowany
- [ ] Swagger UI pozwala wywołać endpoint z tokenem („Try it out” działa)
- [ ] Specyfikacja waliduje się (`swagger-cli validate`)

---

### I-134 — Diagramy architektury (model C4)

**Etykiety:** `docs` `P1` · **Estymata:** 6 h · **Zależności:** wszystkie serwisy

**Zadania:**
- [ ] Poziom 1 — kontekst systemu (użytkownicy, systemy zewnętrzne)
- [ ] Poziom 2 — kontenery (mikroserwisy, bazy, frontend, komunikacja)
- [ ] Poziom 3 — komponenty dla recommendations-service (najbardziej złożony)
- [ ] Diagram ERD dla każdej bazy (`prisma-erd-generator`)
- [ ] Diagram sekwencji: saga zamówienie→płatność→dostawa
- [ ] Diagram przepływu zdarzeń (producenci i konsumenci)
- [ ] Diagram przepływu generowania planu (profil → CBF → solver → plan)
- [ ] Format: Mermaid w repo + eksport PNG/SVG do pracy

**Kryteria akceptacji:**
- [ ] Wszystkie diagramy w wysokiej rozdzielczości (druk)
- [ ] Diagramy zgodne z rzeczywistą implementacją (weryfikacja z kodem)
- [ ] Źródła diagramów wersjonowane w repo

---

### I-135 — README i instrukcja uruchomienia

**Etykiety:** `docs` `P0` · **Estymata:** 4 h · **Zależności:** I-130

**Cel:** osoba trzecia uruchamia projekt bez pytań do autora — recenzent to sprawdzi.

**Zadania:**
- [ ] Opis projektu, funkcje, zrzuty ekranu
- [ ] Wymagania wstępne i lista kluczy API do zdobycia
- [ ] Instrukcja krok po kroku: klon → `.env` → `make up` → `make seed` → adres
- [ ] Konta testowe (klient, admin, kurier) z hasłami
- [ ] Instrukcja uruchomienia testów, benchmarków, k6 i ZAP
- [ ] Sekcja rozwiązywania problemów (typowe błędy: zajęty port, brak klucza API, limit ORS)
- [ ] Opis struktury repozytorium
- [ ] Licencja i informacja o źródłach danych żywieniowych

**Kryteria akceptacji:**
- [ ] **Weryfikacja na czystej maszynie:** klon → działający system w < 15 min
- [ ] Osoba nieznająca projektu przechodzi instrukcję bez pytań
- [ ] Wszystkie polecenia w README faktycznie działają

---

### I-136 — Materiały do pracy dyplomowej

**Etykiety:** `docs` `research` `P0` · **Estymata:** 8 h · **Zależności:** I-039, I-125, I-115

**Cel:** skompletowanie wszystkich wyników w formie gotowej do włączenia do pracy.

**Zadania:**
- [ ] Zestawienie wszystkich raportów (tabela w [../07-testy-i-wydajnosc.md §7.8](../07-testy-i-wydajnosc.md))
- [ ] Rozdział o badaniu porównawczym algorytmów (z I-039)
- [ ] Rozdział o bezpieczeństwie (raporty ZAP przed/po, pentest)
- [ ] Rozdział o wydajności (k6 przed/po)
- [ ] Rozdział o chmurze (z I-132)
- [ ] Zbiór ADR jako uzasadnienie decyzji projektowych
- [ ] Wykaz źródeł: publikacje o problemie diety, dokumentacja narzędzi, tabele żywieniowe
- [ ] Wnioski i kierunki dalszego rozwoju
- [ ] **Załączniki:** surowe dane `results.csv`, raporty HTML, zrzuty ekranu

**Kryteria akceptacji:**
- [ ] Każda liczba w pracy ma pokrycie w surowych danych z repozytorium
- [ ] Wykresy w jakości drukarskiej (≥ 300 dpi)
- [ ] Bibliografia w jednolitym formacie
- [ ] Opisane ograniczenia badania i zagrożenia trafności wyników

---

### I-137 — Przygotowanie demonstracji na obronę

**Etykiety:** `docs` `P1` · **Estymata:** 4 h · **Zależności:** I-131, I-135

**Zadania:**
- [ ] Scenariusz demo (8–10 min): rejestracja → profil → generowanie planu → **przełączenie algorytmu na żywo** → czat AI → zamówienie → płatność → e-mail → trasa dostawy
- [ ] Przygotowane konta i dane demonstracyjne (bez „pustego” systemu)
- [ ] **Plan awaryjny: nagranie wideo całego demo** (na wypadek awarii sieci lub środowiska)
- [ ] Slajdy: problem, architektura, badanie algorytmów, wyniki, wnioski
- [ ] Lista przewidywanych pytań komisji z przygotowanymi odpowiedziami:
  - dlaczego mikroserwisy, a nie monolit?
  - dlaczego ten solver / te parametry GA?
  - jak zapewniono bezpieczeństwo danych zdrowotnych?
  - co dalej z projektem?
  - jakie są ograniczenia rozwiązania?
- [ ] Próbne uruchomienie demo z pomiarem czasu

**Kryteria akceptacji:**
- [ ] Demo mieści się w limicie czasu (przetestowane co najmniej dwukrotnie)
- [ ] Nagranie zapasowe gotowe i sprawdzone
- [ ] Przełączenie algorytmu działa na żywo bez restartu środowiska
- [ ] Slajdy spójne z treścią pracy
