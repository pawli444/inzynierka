# Pytania komisji

## Dlaczego mikroserwisy?

Podział odpowiada poszczególnym domenom: konta, katalog, rekomendacje,
zamówienia, płatności, powiadomienia i dostawy. Pozwala osobno testować
awarie i odtwarzać zdarzenia. Utrzymanie obejmuje więcej kontraktów,
obserwowalność i spójność ostateczną. Dla mniejszego zespołu monolit modułowy
byłby prostszy w obsłudze. [Architektura](../diagrams/README.md), [ADR-002](../adr/ADR-002-redis-streams-outbox.md).

## Dlaczego GA i skąd jego parametry?

Parametry zamrożono po strojeniu na odrębnym zbiorze. Przy 4 s GA znalazł
1350/1350 dopuszczalnych planów, a MILP 1199/1350. To pierwsze ustalone
kryterium wyboru. Przy 10 s obie metody znalazły komplet. MILP uzyskał
większą obserwowaną różnorodność. [Strojenie](../../benchmarks/tuning/report.md), [wyniki](../thesis/badanie-porownawcze.md).

## Jak chronisz dane powiązane z profilem żywieniowym?

Serwisy sprawdzają role i własność zasobu. Sesja wykorzystuje rotację
tokenu odświeżającego w cookie `HttpOnly`, kontrolę CSRF i TLS w profilu
produkcyjnym. Dane wysyłane do AI są ograniczone i poprzedzone akceptacją.
Redakcja swobodnego tekstu ma ograniczenia. Skan i próby dotyczyły lokalnej
konfiguracji opisanej w raporcie. [Bezpieczeństwo](../thesis/bezpieczenstwo.md), [zakres AI](../ai-advisor.md).

## Co się dzieje, jeśli płatność wróci dwa razy?

Serwer weryfikuje autentyczność zdarzenia i potwierdza stan u dostawcy,
a proces obsługi chroni tożsamość płatności i zdarzenia. Powtórzenie nie
powinno ponownie utworzyć zamówienia. Outbox i lokalna deduplikacja
ograniczają skutki powtórzeń pomiędzy usługami. [Płatności](../payments-service.md), [ADR-002](../adr/ADR-002-redis-streams-outbox.md).

## Jakie są ograniczenia i następne kroki?

Badanie korzysta z syntetycznych menu oraz pięciu niezależnych instancji
na scenariusz. Skok ruchu w pomiarze k6 nadal przekraczał progi. Wycena
chmury jest modelem kosztu, a dane żywieniowe prototypu wymagają fachowej
weryfikacji przed użyciem klinicznym. Rozszerzyłbym zbiór instancji,
powtórzył k6 dla domyślnego GA i przeprowadził próbę środowiska
docelowego. [Wnioski i dalsze prace](../thesis/wnioski.md).
