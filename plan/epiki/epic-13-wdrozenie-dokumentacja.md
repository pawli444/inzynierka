# EPIC-13 - Wdrożenie i dokumentacja

**Faza:** 0–7 (dokumentacja ciągła, domknięcie w tyg. 41–44) · **Kamień milowy:** M6 · **Estymata:** ~50 h

**Cel epiku:** powtarzalne uruchomienie lokalne, kompletna dokumentacja techniczna
i materiały do obrony. Publiczne wdrożenie I-131 jest rozszerzeniem P2.

---

### I-130 - Konfiguracja produkcyjna Docker

**Etykiety:** `infra` `P1` · **Estymata:** 6 h · **Zależności:** I-118

**Status (2026-11-23): ukończone w zakresie lokalnym.** Zweryfikowano budowanie
i start z czystej kopii źródeł na świeżym systemie plików Linux oraz osobnym,
początkowo pustym silniku Docker. Test nie korzystał z zależności, sekretów ani
cache hosta; współdzielił jego jądro. Porównano wszystkie kolumny 54 publicznych
tabel po odtworzeniu siedmiu baz. [Zakres i wyniki](../../testing/production-I130.md).

**Zadania:**
- [x] `docker-compose.prod.yml`: bez bind mountów, bez wystawionych portów baz, `NODE_ENV=production`
- [x] Optymalizacja obrazów: build wieloetapowy, `--omit=dev`, `.dockerignore`
- [x] Limity zasobów per serwis (`mem_limit`, `cpus`)
- [x] Polityka restartu `unless-stopped`
- [x] nginx z TLS: lokalnie certyfikat developerski, publicznie Let's Encrypt/certbot dla własnej domeny
- [x] Wolumeny na dane trwałe + skrypt backupu (`pg_dump` z harmonogramem)

Kod i dane nie używają hostowych bind mountów. Nakładka TLS montuje wyłącznie
certyfikat do odczytu. Publiczny certyfikat opisano jako instrukcję operatora;
jego faktyczne wystawienie należy do opcjonalnego I-131. Harmonogram systemd
zweryfikowano, lecz nie instalowano go na komputerze autora.

**Kryteria akceptacji:**
- [x] Rozmiar obrazu serwisu < 200 MB
- [x] Uruchomienie konfiguracji produkcyjnej na czystej maszynie działa
- [x] HTTPS działa, HTTP przekierowuje na HTTPS
- [x] Backup i odtworzenie bazy przetestowane

---

### I-131 - Wdrożenie na Railway.app

**Etykiety:** `infra` `P2` · **Estymata:** 8 h · **Zależności:** I-130

**Cel:** publicznie dostępne środowisko demonstracyjne.

**Zadania:**
- [ ] Projekt Railway z serwisami z obrazów Docker
- [ ] PostgreSQL i Redis jako usługi zarządzane Railway
- [ ] Zmienne środowiskowe i sekrety w panelu (nie w repo)
- [ ] Migracje uruchamiane przy deployu
- [ ] Domena publiczna z HTTPS
- [ ] Seed danych demonstracyjnych + konto testowe do obrony
- [ ] Weryfikacja: pełna ścieżka użytkownika działa na produkcji

**Kryteria akceptacji:**
- [ ] Aplikacja dostępna pod publicznym adresem HTTPS
- [ ] Pełna ścieżka (rejestracja → plan → zamówienie → płatność testowa) działa online
- [ ] Sekrety nie występują w repozytorium
- [ ] Koszt miesięczny udokumentowany (do rozdziału o chmurze)

---

### I-132 - Analiza porównawcza: lokalnie vs. chmura

**Etykiety:** `docs` `research` `P0` · **Estymata:** 8 h · **Zależności:** I-125

**Cel:** rozdział pracy z konkretnymi liczbami, nie ogólnikami.

**Status (2026-11-23): ukończone - analiza modelowa, bez wdrożenia chmury.**
Zapisano trzy rzeczywiste wyceny AWS Pricing Calculator z pełnymi wejściami,
model Railway i lokalny, skrypt przeliczenia offline oraz diagram Mermaid/SVG.
[Rozdział](../../docs/thesis/chmura-vs-lokalnie.md) i
[weryfikacja](../../testing/cloud-I132.md) rozróżniają pomiary, wyceny i założenia;
pojedynczy host nie spełnia wymagania HA B/C, a strefy Railway nie są potwierdzone.
Opcjonalne I-131 pozostaje niewykonane.

**Zadania:**
- [x] Projekt architektury AWS: ALB → ECS Fargate → RDS Multi-AZ → ElastiCache, Secrets Manager, CloudWatch
- [x] **Wyliczenie kosztów z AWS Pricing Calculator** dla 3 wariantów z podanym CPU/RAM, replikami, ruchem RPS, bazą, transferem i regionem; liczba kont nie wystarcza do wyceny
- [x] Porównanie z wyceną Railway i kosztem sprzętu/energii lokalnej; koszt rzeczywisty Railway tylko jeśli wykonano opcjonalne I-131
- [x] Analiza wg kryteriów z [../08-devops-i-chmura.md §8.5](../08-devops-i-chmura.md): skalowalność, dostępność, bezpieczeństwo, TCO, vendor lock-in
- [x] Analiza kosztu siedmiu procesów/usług i ich replik; rozróżnienie mikroserwisu, kontenera i płatnej jednostki platformy
- [x] Rekomendacja z uzasadnieniem
- [x] Rozdział `docs/thesis/chmura-vs-lokalnie.md`

**Kryteria akceptacji:**
- [x] Każde stwierdzenie o kosztach poparte konkretną kwotą i źródłem
- [x] Osobne oznaczenie pomiarów lokalnych, rachunków rzeczywistych i wycen modelowych; data cen i założenia w raporcie
- [x] Tabela porównawcza min. 10 kryteriów × 3 warianty
- [x] Diagram architektury AWS gotowy do pracy

---

### I-133 - Dokumentacja API (OpenAPI)

**Etykiety:** `docs` `P0` · **Estymata:** 6 h · **Zależności:** I-004

**Status (2026-11-23): ukończone.** Uzupełniono wcześniejsze moduły kontraktów,
zweryfikowano 64/64 operacje, dodano Swagger UI do ośmiu aplikacji i agregację
na gatewayu, przykłady oraz kolekcję Postmana. Strukturę waliduje Swagger Parser,
a konkretne przykłady Ajv i sprawdzenia domenowe. Chromium sprawdził „Try it out”
z JWT, a czysty test Docker potwierdził `/docs` przez HTTPS i zdrowy start usług.
[Instrukcja](../../docs/api-documentation.md), [wyniki](../../testing/api-docs-I133.md).

**Zadania:**
- [x] Specyfikacja OpenAPI 3.0 dla każdego serwisu
- [x] Specyfikacja powstaje od pierwszego endpointu; ten issue obejmuje końcowe sprawdzenie kompletności i agregację
- [x] `swagger-ui-express` pod `/docs` w każdym serwisie
- [x] Agregacja specyfikacji na gatewayu (jedna dokumentacja całości)
- [x] Przykłady żądań i odpowiedzi dla każdego endpointu
- [x] Udokumentowane kody błędów i schemat autoryzacji
- [x] Kolekcja Postman/Insomnia wyeksportowana do repo

**Kryteria akceptacji:**
- [x] Każdy publiczny endpoint udokumentowany
- [x] Swagger UI pozwala wywołać endpoint z tokenem („Try it out” działa)
- [x] Specyfikacja waliduje się (`swagger-cli validate`)

---

### I-134 - Diagramy architektury (model C4)

**Etykiety:** `docs` `P0` · **Estymata:** 6 h · **Zależności:** I-006, I-035, I-058, I-087

**Zadania:**
- [x] Poziom 1 - kontekst systemu (użytkownicy, systemy zewnętrzne)
- [x] Poziom 2 - kontenery (mikroserwisy, bazy, frontend, komunikacja)
- [x] Poziom 3 - komponenty dla recommendations-service (najbardziej złożony)
- [x] Diagram ERD dla każdej bazy (katalogi PostgreSQL: pięć baz Prisma i dwie SQL)
- [x] Diagram sekwencji: saga zamówienie→płatność→dostawa
- [x] Diagram przepływu zdarzeń (producenci i konsumenci)
- [x] Diagram przepływu generowania planu (profil → CBF → solver → plan)
- [x] Format: Mermaid w repo + eksport PNG/SVG do pracy

**Kryteria akceptacji:**
- [x] Wszystkie diagramy w wysokiej rozdzielczości (druk)
- [x] Diagramy zgodne z rzeczywistą implementacją (weryfikacja z kodem)
- [x] Źródła diagramów wersjonowane w repo

**Realizacja i weryfikacja:** [13 diagramów Mermaid/SVG](../../docs/diagrams/README.md),
[katalogi i kontrola aktualności](../../scripts/diagrams/check.ts),
[raport I-134](../../testing/architecture-I134.md).

---

### I-135 - README i instrukcja uruchomienia

**Etykiety:** `docs` `P0` · **Estymata:** 4 h · **Zależności:** I-002, I-006, I-008

**Cel:** osoba trzecia uruchamia projekt bez pytań do autora - recenzent to sprawdzi.

**Zadania:**
- [x] Opis projektu, funkcje, zrzuty ekranu
- [x] Wymagania wstępne i lista kluczy API do zdobycia
- [x] Instrukcja krok po kroku: klon → `.env` → `make up` → `make seed` → adres
- [x] Konta demonstracyjne generowane tylko w środowisku dev/test; sposób ustawienia haseł bez publikowania rzeczywistych sekretów
- [x] Instrukcja uruchomienia testów, benchmarków, k6 i ZAP
- [x] Sekcja rozwiązywania problemów (typowe błędy: zajęty port, brak klucza API, limit ORS)
- [x] Opis struktury repozytorium
- [x] Licencja i informacja o źródłach danych żywieniowych

**Kryteria akceptacji:**
- [ ] **Weryfikacja na czystej maszynie:** klon → działający system w < 15 min
- [ ] Osoba nieznająca projektu przechodzi instrukcję bez pytań
- [ ] Wszystkie polecenia w README faktycznie działają

**Status: częściowe.** README, instrukcje i generator kont są przygotowane.
Automatyczna próba w pustym, odizolowanym silniku Dockera przeszła w 4 min 43 s.
Ponowna próba po migracjach subskrypcji trwała 7 min 10 s. Obie objęły start
frontendu, wygenerowanie planu i potwierdzenie zamówienia z lokalnym mockiem
płatności bez klucza Stripe.
Pozostają kryteria odbioru: cały start według nowej instrukcji na czystej
maszynie w <15 min, próba przez osobę nieznającą projektu i potwierdzenie
wszystkich poleceń. [Weryfikacja wykonanego zakresu](../../testing/onboarding-I135.md).

---

### I-136 - Materiały do pracy dyplomowej

**Etykiety:** `docs` `research` `P0` · **Estymata:** 8 h · **Zależności:** I-039, I-125, I-115, I-132, I-133, I-134

**Cel:** skompletowanie wszystkich wyników w formie gotowej do włączenia do pracy.

**Status: ukończone.** [Pakiet I-136](../../docs/thesis/README.md) łączy
rozdziały i dane źródłowe. Zweryfikowano zgodność liczb z wynikami, odsyłacze
i wykresy drukarskie. Rozdział bezpieczeństwa opisuje wykonaną część lokalną
I-115. Porównanie tras z 2-opt i zbiorczy koszt AI pozostają poza zakresem
dostępnych pomiarów.

**Zadania:**
- [x] Zestawienie wszystkich raportów (tabela w [../07-testy-i-wydajnosc.md §7.8](../07-testy-i-wydajnosc.md))
- [x] Rozdział o badaniu porównawczym algorytmów (z I-039)
- [x] Rozdział o bezpieczeństwie (raporty ZAP przed/po, pentest)
- [x] Rozdział o wydajności (k6 przed/po)
- [x] Rozdział o chmurze (z I-132)
- [x] Zbiór ADR jako uzasadnienie decyzji projektowych
- [x] Wykaz źródeł: publikacje o problemie diety, dokumentacja narzędzi, tabele żywieniowe
- [x] Wnioski i kierunki dalszego rozwoju
- [x] **Załączniki:** surowe dane `results.csv`, raporty HTML, zrzuty ekranu

**Kryteria akceptacji:**
- [x] Każda liczba w pracy ma pokrycie w surowych danych z repozytorium
- [x] Wykresy w jakości drukarskiej (≥ 300 dpi)
- [x] Bibliografia w jednolitym formacie
- [x] Opisane ograniczenia badania i zagrożenia trafności wyników

---

### I-137 - Przygotowanie demonstracji na obronę

**Etykiety:** `docs` `P1` · **Estymata:** 4 h · **Zależności:** I-135, I-136, I-089, I-102, I-103

Stan częściowy. [Materiały demonstracyjne](../../docs/defense/README.md) zawierają
scenariusz na 9 minut, slajdy, pytania i nagranie zapasowe ścieżki od rejestracji
do trasy. Dwie mierzone próby techniczne dały 6/6 testów z lokalnymi symulacjami
dostawców. Do odbioru pozostaje dwukrotny pomiar limitu 8–10 minut dla wystąpienia
na żywo. [Raport](../../testing/reports/i137-full-rehearsal.json).

**Zadania:**
- [x] Scenariusz demo (8–10 min): rejestracja → profil → generowanie planu → **przełączenie algorytmu na żywo** → czat AI → zamówienie → płatność → e-mail → trasa dostawy
- [x] Przygotowane konta i dane demonstracyjne (bez „pustego” systemu)
- [x] **Plan awaryjny: nagranie wideo całego demo** (na wypadek awarii sieci lub środowiska)
- [x] Slajdy: problem, architektura, badanie algorytmów, wyniki, wnioski
- [x] Lista przewidywanych pytań komisji z przygotowanymi odpowiedziami:
  - dlaczego mikroserwisy, a nie monolit?
  - dlaczego ten solver / te parametry GA?
  - jak zapewniono bezpieczeństwo danych zdrowotnych?
  - co dalej z projektem?
  - jakie są ograniczenia rozwiązania?
- [x] Próbne uruchomienie demo z pomiarem czasu

**Kryteria akceptacji:**
- [ ] Demo mieści się w limicie czasu (przetestowane co najmniej dwukrotnie)
- [x] Nagranie zapasowe gotowe i sprawdzone
- [x] Przełączenie algorytmu działa na żywo bez restartu środowiska
- [x] Slajdy spójne z treścią pracy
