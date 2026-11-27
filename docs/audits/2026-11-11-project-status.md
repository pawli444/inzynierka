# Sprawdzenie stanu projektu - 2026-11-11

Punkt startowy: czysty worktree, commit `31d8982` (I-038). Historia obejmuje
implementację I-036, I-037 i strojenie I-038. Audyt nie zamyka nowych zadań.

## Potwierdzony zakres

- Backend menu i dane: 180 posiłków, 226 składników, pięć poprawnych świadków;
  walidator nie zgłasza błędów ani ostrzeżeń.
- Ewaluator, greedy, filtrowanie, MILP, GA i rdzeń strategii istnieją.
- Harness I-036, raporty I-037 oraz zamrożona konfiguracja I-038 istnieją.
- Rozpakowano i sprawdzono SHA-256 dowodów I-038; odtworzono i oceniono ponownie
  1920 rekordów przez `summarizeTuningStudy`. Wybór pozostaje zgodny:
  `nutrition-standard`, GA `p300-c70-m3`.
- Początkowo przeszło 151 testów jednostkowych, lint i typecheck.
- Po poprawkach kaskady przeszły 154 testy jednostkowe i 45 integracyjnych
  (`make test`, izolowany PostgreSQL/Redis/MailHog).
- Nowe narzędzie I-039 sprawdzono czterema testami Python: znane dokładne p
  dla pięciu par, znak efektu, zera/za mała próba, niezależność instancji,
  pomijanie brakujących par oraz korekta Holma. Ponownie przeszedł lint/typecheck.
- Kontenery lokalnego środowiska są zdrowe. Workflow nadal ma rozszerzenie
  `.disabled`; lokalny transport poczty to MailHog.

## Znalezione i poprawione usterki

Kaskada ufała `evaluation.feasible` zwróconemu przez solvera. Teraz samodzielnie
ocenia plan i sprawdza zgodność posiłków z kanoniczną pulą. Testy wcześniejszej
wersji akceptowały pusty plan z fikcyjną pozytywną oceną; fixture zostało poprawione.
Dodano regresję dla takiej fałszywej deklaracji wykonalności.

Jeżeli Top-N już zawierało pełną pulę, wynik był nadal oznaczany TOP_N. Dowód
niewykonalności mógł więc uruchomić kolejne metody. Teraz taka pula ma etykietę FULL.
Dodano też obsługę rzuconego wyjątku solvera i odmowę przyjęcia spóźnionego wyniku.

Walidacja końcowego benchmarku dopuszczała Top-N lub zmienione parametry przy
bezpośrednim wywołaniu runnera. Teraz wymaga S1–S10, limitu 4/10 s i zamrożonych
parametrów również na poziomie biblioteki, poza CLI.

## Bieżące miejsce w planie

Kolejnym zadaniem jest I-039. Dodano narzędzie analizy parowanej i protokół;
pełne przebiegi evaluation, ich raporty i rozdział z wnioskami pozostają do wykonania.
I-039 nie jest ukończone. I-040 nie rozpoczęto.

Otwarte wcześniej punkty I-032–I-035 pozostają otwarte zgodnie z planem:
wpływ Top-N, pomiary S1–S7/S2, test równoległych żądań oraz trwały zapis
`MealPlan.algorithm`. Recommendations-service ma obecnie bibliotekę i narzędzia
badawcze; brak jeszcze kompletnego HTTP API generowania i zapisywania planów.
Audyt nie uznaje wcześniejszych checkboxów dotyczących odpowiedzi HTTP za dowód
istnienia endpointu. Czynności związane z przyszłymi epikami nie zostały przeniesione.
