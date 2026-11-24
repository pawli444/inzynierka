# ADR-007 — OpenRouteService jako źródło macierzy drogowej

OpenRouteService dostarcza macierze czasu i dystansu oraz dane geokodowania.
Heurystyka działa w serwisie dostaw i oblicza kolejność punktów nad wyliczoną macierzą.

Rozważano zewnętrzną macierz Google. Wybór ORS wpisuje się w projekt oparty
na otwartych danych mapowych. Dostępność, limity i jakość dostawcy nadal
wpływają na trafność wyceny przejazdu. Wariant zastępczy jest jawnie oznaczany
w migawce trasy, co pozwala odróżnić symulację od macierzy drogowej.
[Integracja ORS](../openrouteservice.md), [planowanie trasy](../route-planning.md), [bibl. 17](../thesis/bibliografia.md#dokumentacja-i-dane).
