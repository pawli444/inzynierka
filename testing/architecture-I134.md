# I-134 — diagramy rzeczywistej architektury

Data: 2026-11-23. [Indeks 13 diagramów](../docs/diagrams/README.md).
Zakres: trzy poziomy C4, ERD siedmiu baz i trzy diagramy procesów.
Źródła Mermaid oraz samodzielne, wektorowe SVG są wersjonowane.

## Zgodność z implementacją

- ERD wygenerowano z migracji wykonanych na prywatnym PostgreSQL 16.16:
  **47 tabel, 445 kolumn, 20 FK**. Pięć baz używa Prisma, dwie migracji SQL;
  uwzględniono runtime `ConsumerFailure`. Nie odczytywano bazy użytkownika.
  Techniczne ledgery migracji są wyłączone z rysunków. Pełne definicje
  indeksów i ograniczeń są w [katalogu](../docs/diagrams/database-catalog.json).
- [Katalog zdarzeń](../docs/diagrams/event-catalog.json) i tabela w indeksie
  pochodzą z kontraktów i aktywnych subskrypcji: **17 typów / 5 grup**.
  `order.status.changed` i `payment.refunded` nie mają aktywnego konsumenta
  domenowego. Invalidacja cache nie została przedstawiona jako SQL inbox.
- Sześć diagramów C4/procesów zestawiono z kodem; [manifest przeglądu](../docs/diagrams/source-review.json)
  wskazuje 39 plików i ich SHA-256. Przejrzano politykę generowania, wywołania
  REST, kaskadę i niezależną ocenę, transakcje zapisu, webhook Stripe,
  weryfikację sagi, projekcje i granice potwierdzania wiadomości.
- Saga rozdziela dowód płatności, potwierdzenie zamówienia oraz siedem dat
  doręczenia. Nie dodaje nieistniejącego wywołania REST orders → delivery.
  Planowanie/rozpoczęcie trasy jest krokiem powtarzanym dla konkretnego dnia.
- Generowanie pokazuje wspólny deadline HTTP, odrębną rezerwę zapisu, kolejkę,
  rozszerzenie puli, kaskadę i aktualizację wersji. Timeout i awaria zależności
  nie są przedstawione jako dowód niewykonalności. Groq jest osobną ścieżką.

Przegląd i hashe nie są formalnym dowodem poprawności systemu. Zmiana hasha
ma wymusić ponowne przeczytanie zmienionego kodu, a nie automatyczne zatwierdzenie.
Nie realizowano przy okazji zadań kolejnych epików.

## Weryfikacja narzędzi i eksportów

- `npm run diagrams:erd -- --generate` — wykonanie wszystkich migracji siedmiu
  baz i odczyt katalogów: **PASS**. Kontener bez sieci i bez trwałego wolumenu,
  tmpfs 512 MB, usuwany w `finally`.
- Podczas ponownej próby wykryto wyścig gotowości: `pg_isready` na gnieździe Unix
  akceptował tymczasowy serwer entrypointa przed jego restartem. Zmieniono
  sprawdzenie na TCP loopback, dostępny dopiero dla serwera docelowego.
  Próba po poprawce przeszła; nie pozostał kontener po nieudanej próbie.
- `npm run diagrams:events -- --generate` oraz zwykła kontrola — **PASS**.
- `npm run diagrams:render` — **13/13 PASS**, przypięty Mermaid 11.12.0
  z weryfikacją SHA-256; [raport](../docs/diagrams/render-report.json) zawiera
  rozmiary, hashe źródeł/eksportów, wersję Chromium i hash renderera.
- Obejrzano podglądy wszystkich 13 diagramów. Uproszczono nakładające się
  etykiety i granice C4, poprawiono kontrast etykiet FK motywu Mermaid oraz
  zawijanie notatek sekwencji. Notacja flowchart zachowuje poziomy modelu C4.
- `npm run diagrams:check` — **PASS**: źródła ERD/zdarzeń, tabela zdarzeń,
  manifest przeglądu oraz komplet 13 par Mermaid/SVG.
- `npm run lint`, `npm run typecheck` — **PASS**.

Nie powtarzano pełnego badania solverów, pentestu ani ścieżki zamówienia:
zmiany dotyczą dokumentacji i narzędzi generujących diagramy. Poprzednie
wyniki nie zostały przypisane temu zadaniu jako nowe pomiary.

## Użycie i ograniczenia

SVG zachowuje jakość przy powiększaniu. Ostateczny skład pracy wymaga doboru
formatu strony i czytelnej czcionki; rozbudowane diagramy mogą wymagać A3 lub
podziału w załączniku. L2 uzupełnia tabela wewnętrznych REST w indeksie;
rysunek celowo nie jest pełnym grafem wszystkich wywołań.

SendGrid pozostaje nieaktywny. Nie dodano usług chmurowych ani workflow.
Kontener fixture, przeglądarka i bundle renderera są zamykane/usuwane przez
narzędzia; podglądy oraz współdzielona z I-133 tymczasowa instalacja przeglądarki
są usuwane po zakończeniu weryfikacji. Oryginalne wolumeny projektu pozostają.
