# I-118 — ograniczenia kontenerów

I-118 ukończono lokalnie 2026-11-16. [Kryteria i pełny test systemu](production/system-verification.md)
uzupełniają wcześniejszy test samych obrazów.

`docker-compose.hardening.yml` ustawia dla ośmiu aplikacji readonly,
`cap_drop: ALL`, `no-new-privileges`, zapisywalny `/tmp` w pamięci
(64 MiB, `noexec`, `nosuid`) oraz 512 MiB/1 CPU. Recommendations-service otrzymuje
1 GiB/2 CPU. Są to limity początkowe, nie wyniki benchmarku obciążeniowego.
Produkcja dziedziczy te ustawienia i dodaje prywatne bazy, limity infrastruktury,
migrator oraz wersjonowane obrazy. [Uruchomienie i HTTPS](production/README.md).

Wszystkie osiem aplikacyjnych Dockerfile, migrator oraz szablon nowego serwisu
mają `USER node`. Baza Node 24.22.3/Alpine 3.24 jest przypięta do digestu zarówno
w etapie budowania, jak i runtime. PostgreSQL, Redis i Nginx korzystają z własnych
kont systemowych; wymóg konta `node` dotyczy procesów aplikacji Node.

[Pierwsza próba obrazów](dependencies/runtime-hardened-2026-11-16.json)
sprawdzała importy, `EROFS`, zapisywalne `/tmp`, zerowe `CapEff` i `NoNewPrivs`
bez uruchamiania serwerów. [Pełna późniejsza próba](production/system-verified-2026-11-16.json)
uruchomiła rzeczywiste entrypointy i workery całego backendu: wszystkie osiem
usług było healthy, `whoami` zwróciło `node`, zapis do katalogu serwisu zakończył
się `EROFS`, a przepływy logowania, optymalizacji, zamówień i dostaw przeszły.
Raport potwierdza również limity oraz brak opublikowanych portów obu baz.

Sam overlay można zastosować lokalnie:

```sh
docker compose -f docker-compose.yml -f docker-compose.hardening.yml up -d --build
```

To wariant developerski z ograniczeniami procesów; prywatne porty baz i HTTPS
wymagają opisanych osobno nakładek produkcyjnej i TLS. Testy uruchamiano na
odrębnych, usuwanych projektach, bez zmiany danych środowiska użytkownika.
