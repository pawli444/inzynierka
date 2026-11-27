# ADR-004 - GLPK z WebAssembly w workerze Node.js

Model MILP korzysta z `glpk.js`. Worker oddziela koszt solvera od pętli HTTP.
Wspólny stos TypeScript ułatwia przekazywanie tej samej puli do wszystkich
metod i walidację planu wspólnym ewaluatorem.

Rozważano osobną usługę z solverem w Pythonie. Dodałaby niezależne wdrożenie
oraz koszt podziału kontraktu i obsługi błędów. Wybrany port ma własne limity
i potrzeby pamięci. Odpowiedź z kandydatem i dowód optimum mają odrębne statusy.
[Kod MILP](../../services/recommendations-service/src/optimizers/milp.ts), [bibl. 8–9](../thesis/bibliografia.md#dokumentacja-i-dane).
