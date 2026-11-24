# ADR-006 — Refresh token w cookie HttpOnly

Refresh token jest w cookie `HttpOnly`. Krótkotrwały access token jest
stanem sesji klienta. Odświeżenie i wylogowanie korzystają z ochrony CSRF,
a rotacja pozwala unieważnić rodzinę tokenów po wykryciu powtórzenia.

Zapis tokenu odświeżania w Web Storage ułatwiłby dostęp skryptu do sesji.
Cookie ogranicza bezpośredni dostęp JavaScript. Wymaga ochrony żądań
przeglądarki, odpowiednich atrybutów i bezpiecznej konfiguracji originów.
[Kontrakt sesji](../accounts.md), [audyt uwierzytelnienia](../../security/authentication-audit.md).
