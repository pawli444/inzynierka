# ADR-001 - Monorepo z npm workspaces

Usługi, frontend i współdzielone biblioteki mają osobne pakiety w jednym
repozytorium. Jeden lockfile pozwala zastosować zmianę kontraktu i konsumentów
w tym samym commicie. Usługi nadal mają osobne obrazy wdrożeniowe.

Rozważano oddzielne repozytoria i wersjonowane pakiety kontraktów. Przy skali
prototypu zwiększyłoby to liczbę synchronizowanych publikacji. Kosztem monorepo
są wspólna aktualizacja zależności i potrzeba pilnowania kierunku importów.
[Workspaces](../../package.json), [struktura repozytorium](../../README.md#struktura-repozytorium).
