# Backlog — epiki i issues

Kompletna lista zadań gotowa do przeniesienia do GitHub Issues.
Każdy issue zawiera cel, listę zadań, kryteria akceptacji, etykiety, estymatę i zależności.

---

## Epiki

| Epik | Plik | Faza | Issues | Estymata |
|---|---|---|---|---|
| **E01** Fundament i infrastruktura | [epic-01-fundament.md](epic-01-fundament.md) | 0 | I-001…I-008 (8) | 44 h |
| **E02** users-service | [epic-02-users-service.md](epic-02-users-service.md) | 1 | I-010…I-018 (9) | 49 h |
| **E03** menu-service | [epic-03-menu-service.md](epic-03-menu-service.md) | 1 | I-020…I-026 (7) | 40 h |
| **E04** ⭐ Optymalizacja i badanie | [epic-04-optymalizacja.md](epic-04-optymalizacja.md) | 2 | I-030…I-042 (13) | 118 h |
| **E05** Rekomendacje i doradca AI | [epic-05-rekomendacje-ai.md](epic-05-rekomendacje-ai.md) | 2 | I-045…I-052 (8) | 48 h |
| **E06** orders-service | [epic-06-orders-service.md](epic-06-orders-service.md) | 3 | I-055…I-062 (8) | 48 h |
| **E07** payments-service | [epic-07-payments-service.md](epic-07-payments-service.md) | 3 | I-065…I-071 (7) | 38 h |
| **E08** notifications-service | [epic-08-notifications-service.md](epic-08-notifications-service.md) | 3 | I-075…I-080 (6) | 28 h |
| **E09** delivery-service | [epic-09-delivery-service.md](epic-09-delivery-service.md) | 4 | I-085…I-092 (8) | 46 h |
| **E10** Frontend | [epic-10-frontend.md](epic-10-frontend.md) | 1–5 | I-095…I-108 (14) | 96 h |
| **E11** Bezpieczeństwo | [epic-11-bezpieczenstwo.md](epic-11-bezpieczenstwo.md) | 6 | I-110…I-118 (9) | 50 h |
| **E12** Testy i wydajność | [epic-12-testy-wydajnosc.md](epic-12-testy-wydajnosc.md) | 6 | I-120…I-127 (8) | 60 h |
| **E13** Wdrożenie i dokumentacja | [epic-13-wdrozenie-dokumentacja.md](epic-13-wdrozenie-dokumentacja.md) | 7 | I-130…I-137 (8) | 50 h |

**Razem: 113 issues, 715 h.**

### Budżet czasu a priorytety

| Zakres | Estymata | Tygodnie przy 18 h/tydz. |
|---|---|---|
| Tylko `P0` (ścieżka krytyczna, minimalna praca do obrony) | **322 h** | ~18 |
| `P0` + `P1` (pełne MVP) | **543 h** | ~30 |
| `P0` + `P1` + `P2` | 657 h | ~36 |
| Wszystko (z rozszerzeniami `P3`) | 715 h | ~40 |

**Plan jest celowo przeszacowany względem 20 tygodni.** Zakres `P0` (322 h) mieści się
w semestrze z zapasem. Etykiety `P2` i `P3` to bufor — patrz kolejność cięć
w [05-plan-wdrozenia.md §5.7](../05-plan-wdrozenia.md).

Rozkład: 42 × `P0`, 37 × `P1`, 21 × `P2`, 13 × `P3`.

---

## Legenda etykiet

| Etykieta | Znaczenie |
|---|---|
| `P0` | Blokuje wszystko inne — rób najpierw |
| `P1` | MVP — musi być w wersji na obronę |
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

## Ścieżka krytyczna

```
I-001 → I-002 → I-005 → I-006
                  ↓
        ┌─────────┴─────────┐
     I-010..I-013         I-020..I-022
     (auth+profil)        (menu + SEED DANYCH)
        └─────────┬─────────┘
                  ↓
              I-030  ← ewaluator planu (pisz PRZED solverami!)
                  ↓
        I-031 → I-032 → I-033 → I-034
      (greedy) (CBF)   (MILP)   (GA)
                  ↓
              I-036 → I-038 → I-039 → I-040
           (benchmark)(tuning)(analiza)(wybór)
                  ↓
              I-045 (API planów)
                  ↓
        I-055 → I-065 → I-075
      (orders)(payments)(mail)
```

**Największe ryzyko harmonogramowe:** `I-022` (seed danych). Blokuje cały epik E04,
a jest zadaniem żmudnym i chętnie odkładanym. **Zrób je w tygodniu 2.**

---

## Sugerowane milestone'y w GitHubie

| Milestone | Issues | Termin |
|---|---|---|
| M0 Fundament | I-001…I-008 | tydzień 2 |
| M1 Auth + Menu | I-010…I-026, I-095…I-099 | tydzień 5 |
| M2 Optymalizacja | I-030…I-052, I-100…I-102 | tydzień 10 |
| M3 Zamówienia | I-055…I-080, I-103…I-105 | tydzień 13 |
| M4 Dostawy | I-085…I-092 | tydzień 14 |
| M5 Jakość | I-110…I-127 | tydzień 18 |
| M6 Wdrożenie | I-130…I-137 | tydzień 20 |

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
  --body-file <(sed -n '/### I-001/,/### I-002/p' issues/epic-01-fundament.md) \
  --label "infra,P0" \
  --milestone "M0 Fundament"
```
