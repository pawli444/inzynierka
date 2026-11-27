# Wydajność frontendu - I-108

Strona główna i wspólna nawigacja są dostępne od pierwszego wczytania.
Kod pozostałych ekranów jest pobierany po przejściu na ich ścieżkę.
W trakcie pobierania widoczna jest nawigacja i komunikat w obszarze treści.
Wejście do strefy administratora sprawdza rolę przed pobraniem kodu panelu.
Mapę Leaflet aplikacja pobiera po wybraniu przycisku mapy lub porównania.

Karty menu pomijają ponowne renderowanie, gdy posiłek, ograniczenia profilu
i funkcja otwierania szczegółów się nie zmieniły. Obrazy posiłków wczytuje
przeglądarka z `loading="lazy"` i `decoding="async"`. Domyślnie React Query
uznaje odpowiedź za świeżą przez minutę i przechowuje nieużywany wpis przez
pięć minut. Odpytywanie dostaw i unieważnianie danych po zmianach mają własny cykl.

## Wynik lokalny 25 listopada 2026

| Pomiar | Wynik |
| --- | ---: |
| JS i CSS na wejściu na stronę główną z kontem klienta | 127 355 bajtów gzip |
| JS i CSS strony głównej przed zmianą | ok. 166 370 bajtów gzip |
| Żądania kodu lub API panelu przy wejściu klienta na `/admin/routes` | 0 |
| Lighthouse 13.6.0 Performance, nawigacja mobilna na `/` | 100/100 |
| LCP / TBT / CLS | 755 ms / 7 ms / 0 |

Test uruchomiono dla lokalnego buildu produkcyjnego Vite z symulowanym
ograniczeniem urządzenia i sieci w Lighthouse. Pomiar dotyczy strony głównej.
[Tryby audytu Lighthouse](https://developer.chrome.com/docs/devtools/lighthouse/).

## Powtórzenie pomiaru

```bash
NUTRIPLAN_BUNDLE_REPORT=/tmp/nutriplan-bundle.html npm run build --workspace=@nutriplan/frontend
npm run preview --workspace=@nutriplan/frontend
```

Po zainstalowaniu Chromium dla Playwright uruchom w drugim terminalu
`node --import tsx scripts/verify-frontend-entry.ts http://127.0.0.1:4173`.
W Chrome DevTools wykonaj audyt Lighthouse Performance w trybie Navigation
z profilem Mobile na stronie głównej. Mapa rozmiarów modułów jest w pliku
`/tmp/nutriplan-bundle.html`. [Rollup Plugin Visualizer](https://github.com/btd/rollup-plugin-visualizer).
