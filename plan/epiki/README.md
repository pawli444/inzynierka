# Backlog - epiki i issues

Kompletna lista zadań gotowa do przeniesienia do GitHub Issues.
Każdy issue zawiera cel, listę zadań, kryteria akceptacji, etykiety, estymatę i zależności.

---

## Epiki

| Epik | Plik | Faza | Issues | Estymata |
|---|---|---|---|---|
| **E01** Fundament i infrastruktura | [epic-01-fundament.md](epic-01-fundament.md) | 0 | I-001…I-008 (8) | 54 h |
| **E02** users-service | [epic-02-users-service.md](epic-02-users-service.md) | 1 | I-010…I-018 (9) | 53 h |
| **E03** menu-service | [epic-03-menu-service.md](epic-03-menu-service.md) | 1 | I-020…I-026 (7) | 46 h |
| **E04** ⭐ Optymalizacja i badanie | [epic-04-optymalizacja.md](epic-04-optymalizacja.md) | 2 | I-030…I-042 (13) | 128 h |
| **E05** Rekomendacje i doradca AI | [epic-05-rekomendacje-ai.md](epic-05-rekomendacje-ai.md) | 2 | I-045…I-052 (8) | 48 h |
| **E06** orders-service | [epic-06-orders-service.md](epic-06-orders-service.md) | 3 | I-055…I-062 (8) | 65 h |
| **E07** payments-service | [epic-07-payments-service.md](epic-07-payments-service.md) | 3 | I-065…I-071 (7) | 46 h |
| **E08** notifications-service | [epic-08-notifications-service.md](epic-08-notifications-service.md) | 3 | I-075…I-080 (6) | 28 h |
| **E09** delivery-service | [epic-09-delivery-service.md](epic-09-delivery-service.md) | 4 | I-085…I-092 (8) | 50 h |
| **E10** Frontend | [epic-10-frontend.md](epic-10-frontend.md) | 1–5 | I-095…I-108 (14) | 96 h |
| **E11** Bezpieczeństwo | [epic-11-bezpieczenstwo.md](epic-11-bezpieczenstwo.md) | 0–6 | I-110…I-118 (9) | 50 h |
| **E12** Testy i wydajność | [epic-12-testy-wydajnosc.md](epic-12-testy-wydajnosc.md) | 0–6 | I-120…I-127 (8) | 60 h |
| **E13** Wdrożenie i dokumentacja | [epic-13-wdrozenie-dokumentacja.md](epic-13-wdrozenie-dokumentacja.md) | 0–7 | I-130…I-137 (8) | 50 h |
| **E14** Poprawki po próbach aplikacji | [epic-14-poprawki-uzytkowe.md](epic-14-poprawki-uzytkowe.md) | Po MVP | I-138…I-140 (3) | 8 h |
| **E15** Jadłospis, dostawy i strona startowa | [epic-15-jadlospis-dostawy-i-strona-startowa.md](epic-15-jadlospis-dostawy-i-strona-startowa.md) | Po MVP | I-141…I-149 (9) | - |
| **E16** Konto, dostawy i zapisane plany | [epic-16-domkniecie-konta.md](epic-16-domkniecie-konta.md) | Po E15 | I-150…I-154 (5) | - |
| **E17** Zamówienia, płatności i subskrypcje | [epic-17-obsluga-zamowien-i-platnosci.md](epic-17-obsluga-zamowien-i-platnosci.md) | Po E16 | I-155…I-158 (4) | - |
| **E18** Panel operacyjny | [epic-18-panel-operacyjny.md](epic-18-panel-operacyjny.md) | Po E17 | I-159…I-162 (4) | - |
| **E19** Przepływ zamawiania | [epic-19-przeplyw-zamawiania.md](epic-19-przeplyw-zamawiania.md) | Po E18 | I-163…I-167 (5) | - |
| **E20** Oferty i wygląd | [epic-20-oferty-i-wyglad.md](epic-20-oferty-i-wyglad.md) | Po E19 | I-168…I-171 (4) | - |
| **E21** Przegląd UX i widoki klienta | [epic-21-przeglad-ux.md](epic-21-przeglad-ux.md) | Po E20 | I-172…I-179 (8) | - |
| **E22** Od wyboru dania do kolejnej dostawy | [epic-22-menu-i-ciaglosc-zamowienia.md](epic-22-menu-i-ciaglosc-zamowienia.md) | Po E21 | I-180…I-186 (7) | 10-19 dni |

**Pierwotny zakres: 113 issues, 774 h.** I-007 (5 h) jest poza aktualnym zakresem.
Pierwotny plan bez I-007 obejmuje 112 zadań. E14 dodaje 3 zadania i 8 h prac, a E15 dodaje 9 zadań.
Epiki E16–E18 dodają 13 zadań obejmujących 26 operacji API z audytu. E16 pokrywa 9 operacji, E17 pokrywa 11, a E18 pokrywa 6.
Pozycje obejmujące CI rozliczamy według ich lokalnych kryteriów. Poniższe
estymaty zachowują pierwotny punkt odniesienia.

### Budżet czasu a priorytety

Estymaty obejmują cały plan od początku, niezależnie od obecnego postępu kodu.
Do planowania terminu dodaj minimum 20% na naukę, integrację i poprawki.

| Zakres | Estymata | Z rezerwą 20% | Tygodnie przy 18 h (z rezerwą) |
|---|---|---|---|
| P0 - podstawowe funkcje, badanie i zabezpieczenia | **600 h** | 720 h | ~40 |
| P0 + P1 - pełny zakres obowiązkowy | **641 h** | 770 h | ~43 |
| P0 + P1 + P2 | **719 h** | 863 h | ~48 |
| Wszystko | **774 h** | 929 h | ~52 |

Zależności są domknięte: P0 nie wymaga P1/P2/P3, a P0+P1 nie wymaga rozszerzeń.
P0 nie oznacza „wykonaj wszystkie P0 przed jakimkolwiek P1”; kolejność wyznaczają
zależności i działający fragment aplikacji. P1 także należy do wersji oddawanej.

Harmonogram roboczy to **44 tygodnie × 18 h = 792 h**, obejmujące zakres P0+P1
i rezerwę. P2/P3 nie mieszczą się automatycznie w tej samej obietnicy.
Patrz [harmonogram i zasady ograniczania zakresu](../05-plan-wdrozenia.md).

Rozkład: 79 × `P0`, 8 × `P1`, 14 × `P2`, 12 × `P3`.

---

## Legenda etykiet

| Etykieta | Znaczenie |
|---|---|
| `P0` | Podstawowe funkcje, rdzeń badawczy i wymagane zabezpieczenia |
| `P1` | Wymagane domknięcie jakości/UX/konfiguracji przed oddaniem |
| `P2` | Ważne, ale możliwe do wycięcia |
| `P3` | Rozszerzenie / nice-to-have |
| `infra` | Infrastruktura, Docker, CI |
| `backend` | Kod mikroserwisu |
| `frontend` | React |
| `research` | Część badawcza pracy dyplomowej |
| `security` | Bezpieczeństwo |
| `testing` | Testy |
| `docs` | Dokumentacja / praca dyplomowa |
| `data` | Dane, seed, migracje |

---

## Kolejność pracy

1. Fundament E01 oraz początek I-120; projekt danych CSV powstaje równolegle.
2. I-010/I-011/I-017 + I-095/I-096 → działające konto i ekran logowania.
3. I-012…I-015 + I-097; katalog I-020…I-024 + I-098/I-105.
4. I-030 → I-031/I-032 → I-033/I-034 → I-035: wspólne reguły i trzy metody.
5. I-045/I-046/I-051 + I-100: plan, obsługa błędów i akceptacja.
6. I-036: narzędzie/pilot → I-038: tuning → I-039: finalne badanie i analiza,
   z generatorem raportów I-037 → I-040: wybór metody. AI: I-048/I-049 + I-102.
7. I-055/I-056/I-057 → I-065/I-066/I-067/I-071 → I-058; I-075…I-078 + I-103/I-104.
8. I-085…I-089 bez opcjonalnego I-088 → dostawy i prosty widok kuriera.
9. Końcowy przegląd E11/E12, dokumentacji i demo; prace te zaczynają się wcześniej.

To opis głównego przepływu, nie zastępstwo pól Zależności. Przykładowo I-016
czeka na I-075, ale nie blokuje profilu. Panel benchmarków I-052 i kupony I-060
nie blokują podstawowego panelu administratora ani checkoutu.

## Kamienie milowe

| Milestone | Zakres | Termin roboczy |
|---|---|---|
| M0 Fundament | E01, początek I-120 | tydzień 3 |
| M1 Konto i katalog | E02/E03, podstawowe ekrany E10 | tydzień 11 |
| M2 Optymalizacja i AI | obowiązkowe E04/E05, plan i czat w E10 | tydzień 23 |
| M3 Zamówienia | obowiązkowe E06/E07/E08, checkout i historia w E10 | tydzień 32 |
| M4 Dostawy | I-085/I-086/I-087/I-089 | tydzień 35 |
| M5 Jakość | domknięcie E11/E12 i podstawowego UX | tydzień 40 |
| M6 Dokumentacja i demo | obowiązkowe E13; online opcjonalnie | tydzień 44 |

Milestone obejmuje tylko wybrane zadania P0/P1, a nie automatycznie wszystkie
rozszerzenia danego epiku. Dokumentacja jest aktualizowana przy każdej funkcji.

---

## Szablon issue (do wklejenia w GitHub)

```markdown
## Cel
<jedno zdanie: co ma działać po zamknięciu issue>

## Zadania
- [ ] ...

## Kryteria akceptacji
- [ ] ...

## Zależności
Blokowane przez: #

## Uwagi techniczne
...
```

## Automatyczny import do GitHuba

```bash
# przykład dla pojedynczego issue
gh issue create \
  --title "I-001 Inicjalizacja monorepo (npm workspaces)" \
  --body-file <(sed -n '/### I-001/,/### I-002/p' epiki/epic-01-fundament.md) \
  --label "infra,P0" \
  --milestone "M0 Fundament"
```
