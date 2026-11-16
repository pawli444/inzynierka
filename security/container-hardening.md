# I-118 — podstawy ograniczeń kontenerów (częściowo)

Opcjonalny `docker-compose.hardening.yml` ustawia dla ośmiu serwisów aplikacji:
system plików tylko do odczytu, `cap_drop: ALL`, `no-new-privileges`, zapisywalny
`/tmp` w pamięci (64 MiB, `noexec`, `nosuid`) oraz limit 512 MiB i 1 CPU.
Recommendations-service ma w konfiguracji 1 GiB i 2 CPU jako wartości początkowe,
wymagające późniejszych pomiarów.

Weryfikacja 2026-11-16: sprawdzono scaloną konfigurację wszystkich ośmiu serwisów
bez wypisywania env oraz uruchomiono `npm run security:images:smoke -- --hardened`.
[Dowody](dependencies/runtime-hardened-2026-11-16.json) potwierdzają UID inny niż
root, działanie tsx, import modułu aplikacji, odmowę zapisu `EROFS` w katalogu
serwisu, zapisywalny `/tmp`, zerowy `CapEff` i aktywne `NoNewPrivs`.
Przeszły także lint i TypeScript.

Próba używa 512 MiB i 1 CPU dla każdego obrazu, bez sieci i uruchamiania serwera.
Nie sprawdza pełnych przepływów HTTP, optymalizatora, baz ani dostawców.

Po przygotowaniu środowiska można zastosować ograniczenia lokalnie:

```sh
docker compose -f docker-compose.yml -f docker-compose.hardening.yml up -d --build
```

Nie uruchomiono tego polecenia na środowisku użytkownika. Zwykły Compose nadal
korzysta z konfiguracji deweloperskiej.

**I-118 pozostaje otwarte.** Dodano osobną konfigurację produkcyjną z izolacją
portów baz, rozdzieleniem projektu i tagami obrazów — [zakres i weryfikacja](production/README.md).
Nadal potrzebne są pełny test systemu z ograniczeniami, przegląd wersji obrazów
bazowych i TLS z certyfikatem wdrożeniowym. Nie zmieniono checkboxów akceptacji
na podstawie audytu istniejących Dockerfile ani samego importu modułów.
