# I-132 - weryfikacja analizy kosztów

Data: 2026-11-23. Zakres: analiza i artefakty do pracy; bez wdrażania chmury.

## Dowody

- [Rozdział](../docs/thesis/chmura-vs-lokalnie.md) zawiera 3 scenariusze zasobów/ruchu,
  tabelę 16 kryteriów × 3 platformy, koszty z przypisanymi źródłami, rekomendację
  i ograniczenia dostępności oraz trafności.
- [Dane](../docs/thesis/data/i132/) zawierają oryginalne eksporty AWS Calculator A/B/C
  i pełne reprezentacje tych samych zapisanych wycen. Wynik przechowuje ich SHA-256.
  Nie edytowano eksportowanych kwot. Publiczne linki nie zawierają sekretów.
- [Mermaid](../docs/thesis/assets/aws-nutriplan.mmd) wyrenderowano przy użyciu
  Mermaid 11.12.0 do [SVG](../docs/thesis/assets/aws-nutriplan.svg), skontrolowano wizualnie.
  SVG jest wektorowy; nie ma wymogu przeliczania go na raster o arbitralnym DPI.

## Wykonane sprawdzenia

1. `npm run costs:check`: przechodzi offline dla A/B/C. Sprawdza region, czas,
   CPU/RAM i faktyczną liczbę zadań Fargate, stawki Fargate, klasy RDS/Redis,
   Multi-AZ, rozmiar bazy, sekrety, logi, alarmy, wejścia NAT/IPv4/transferu oraz
   zgodność sum eksportu z pełną reprezentacją estymatora i zapisanym wynikiem.
2. W izolowanej kopii skrypt i dane odtworzyły wynik. Trzy niezależne uszkodzenia
   zostały odrzucone przez AssertionError: niezgodna klasa RDS w A, inny transfer
   internetowy B oraz wyzerowanie ceny Fargate w pełnym eksporcie C. Kopię usunięto.
3. Niezależne obliczenie Python `decimal.Decimal`, ROUND_HALF_UP: zgodne dla
   składników Railway, sum AWS, energii, amortyzacji, kursu USD/PLN i analizy
   wrażliwości. Kontrola wykryła i poprawiono zaokrąglenie połowy centa w
   wrażliwości Railway A: 20,93/53,56 USD; skrypt liczy ten etap w centach.
4. `npx tsc --noEmit` i `npm run lint`: przechodzą.
5. Prettier dla nowego kodu/rozdziału i kontrola lokalnych odnośników: przechodzą.
   Oryginalne dane i wyniki serializatora są wyłączone z formatowania, aby
   narzędzia nie zmieniały dowodów i hashy.

Nie powtarzano testów serwisów wymagających baz: I-132 nie zmienia ich kodu,
obrazów ani konfiguracji działania. Poprzedni zestaw zmian I-125/I-126/I-127/I-130
zweryfikowano oddzielnie; nie przypisujemy jego testów nowym pomiarom chmury.

## Granice wniosku

To nie jest faktura, wynik testu chmurowego ani dowód SLA/RPO/wydajności.
Wycena AWS obejmuje zarządzane dane Multi-AZ również w demonstracyjnym A.
Railway A jest pojedynczą instancją danych; B/C obejmują koszty zarządzanych
klastrów HA, bez dowodu niezależnych stref. Model jednego lokalnego hosta nie
spełnia wymagania HA B/C. Zużycie CPU/RAM Railway, moc i koszt odtworzenia
komputera są jawnymi założeniami. URE dotyczy średniej historycznej za 2025 r.
Nie wykonano I-131, nie włączono workflow, nie aktywowano SendGrid.

Próba dodatkowej konsultacji z Astrą medium została zatrzymana przez limit
modelu przed audytem; nie oznaczono jej jako niezależnego zatwierdzenia.
Przegląd i powyższe kontrole wykonał główny agent.
