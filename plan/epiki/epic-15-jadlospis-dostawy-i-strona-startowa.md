# E15. Jadłospis, elastyczne dostawy i strona startowa

## Inspiracje z innych cateringów

- Kuchnia Vikinga pokazuje menu w rozpisce dziennej i pozwala przesuwać dostawy w kalendarzu. Na stronie startowej prowadzi od prezentacji dań do wyboru oferty. [FAQ](https://kuchniavikinga.pl/faq/) · [Strona główna](https://kuchniavikinga.pl/)
- Nice To Fit You pokazuje, do kiedy można zmienić konkretną dostawę. Rozdziela wybór dni dostawy od wyboru posiłków i informuje o rozliczeniu przy anulowaniu. [Aplikacja](https://ntfy.pl/aplikacja-mobilna) · [Zasady zmian dostaw](https://ntfy.pl/miasto/katowice-40-001)

NutriPlan wykorzysta przełączanie dni, termin widoczny przy dostawie i wejście do publicznego menu z hero. Projekt graficzny, treść i fotografia mają własną kompozycję.

### I-141 — Kalendarz jadłospisu i wybór okresu

- [x] Planowanie na 7, 14 lub 28 dni od wybranej daty, z podglądem tygodni, dni i kosztów.
- [x] Dłuższy okres wykorzystuje osobno sprawdzane tygodnie. Klient może przełączać tygodnie, wrócić do ostatniego okresu po odświeżeniu i ponowić generowanie brakujących tygodni.
- [x] Akceptacja i zakup dotyczą wybranego tygodnia. Widok jasno to pokazuje i zachowuje podmiany oraz blokady posiłków.

### I-142 — Przeniesienie pojedynczego dnia dostawy

- [x] Klient może przenieść własną zaplanowaną dostawę na inny dzień. Widzi termin zmiany i potwierdzenie nowej daty.
- [x] Zmiana jest możliwa co najmniej 48 godzin przed dostawą i przed przypisaniem do trasy. Nowy termin obejmuje maksymalnie 30 dni od pierwotnej daty. W ramach zamówienia jedna dostawa przypada na jeden dzień.
- [x] Przeniesienie zachowuje kupione posiłki i cenę, pomija pierwotny dzień w planowaniu tras i przypomnieniach, a potwierdzenie dostawy nadal rozlicza pierwotną pozycję zamówienia.

### I-143 — Doradca w panelu czatu

- [x] Przycisk otwiera czat w prawym dolnym rogu. Na telefonie panel dopasowuje się do ekranu.
- [x] Panel zachowuje zgodę, historię, bieżącą rozmowę oraz możliwość rozpoczęcia rozmowy o wybranym jadłospisie.

### I-144 — Strona główna cateringu

- [x] Własne zdjęcie w hero, wyraźne przejście do menu, wejście do planowania, czytelna prezentacja okresów i responsywny układ.

### I-145 — Pierwsza wiadomość bez etapu przygotowania rozmowy

- [x] Wyświetlić pole wiadomości od razu. Pierwsze wysłanie zakłada rozmowę po pokazaniu informacji o Groq.
- [x] Zachować kontekst tygodnia i szkic przy ponawianiu pierwszej wiadomości.

### I-146 — Przywrócenie podglądu tygodnia pod hero

- [x] Pod nowym hero pokazać wcześniejszy podgląd tygodnia, linki informacyjne i sekcję o preferencjach oraz budżecie.

### I-147 — Ulubione dania i wybór posiłku na dzień

- [x] Zapisywać ulubione dania na koncie z widokiem osobnej listy i możliwością usunięcia pozycji.
- [x] Przekazywać ulubione do rankingu puli kandydatów. Zachować warunki dostępności, alergenów i pozostałe ograniczenia solvera.
- [x] Z karty dania otwierać szkic, wybór dnia i podgląd podmiany przed zapisem.

Konto może przechowywać 20 pozycji niezależnie od profilu żywieniowego.
Rekomendacje uwzględniają tylko dania, które przeszły filtry twarde. Wektor
cech ulubionych stanowi 30% wektora do rankingu, a dostępne ulubione mają
pierwszeństwo w części puli wybieranej po podobieństwie w swojej kategorii.
Ostateczny przydział zależy od wyniku optymalizacji. Wybranie konkretnego
dania z menu korzysta z podglądu i zapisu podmiany w szkicu.

## Weryfikacja pierwszej wersji

- Chromium z danymi testowymi. Hero na szerokości 375 i 1440 px, wybór dnia i tygodnia, cztery tygodnie po odświeżeniu, powrót do zapisanego okresu, czat z kontekstem jadłospisu i zmiana terminu dostawy.
- Integracja z PostgreSQL i Redis. Generowanie 28 kolejnych dat, blokady zmian terminu, nowe daty tras i przypomnień oraz potwierdzenie dostawy i rozliczenie dnia.
- 94 testy frontendu, 70 testów integracyjnych z obszarów zmiany, build frontendu, lint, TypeScript i walidacja OpenAPI.

## Weryfikacja I-145–I-147

- Chromium z danymi testowymi. Podgląd tygodnia pod hero na 375 i 1440 px, pierwsza wiadomość bez checkboxa, ulubiony obiad po odświeżeniu i podgląd jego podmiany w wybranym dniu.
- Testy PostgreSQL, Redis i API sprawdzają własność ulubionych, ich wpływ na ranking i odświeżanie puli po zmianie listy.

### I-148 — Kompaktowy interfejs czatu

- [x] Pokazać krótkie powitanie, dymki i pole wiadomości przypięte pod historią.
- [x] Przenieść historię i nowy wątek do ikon. Zostawić krótką informację o Groq przy pierwszej wiadomości.
- [x] Sprawdzić pierwsze wysłanie, przewijanie długiej rozmowy i zachowanie szkicu w Chromium na telefonie i desktopie.

### I-149 — Przegląd aplikacji na potrzeby pracy inżynierskiej

- [x] Zebrać architekturę, przepływy, algorytmy, wyniki i słownik operacji HTTP w jednym pliku.
- [x] Porównać wywołania w React z działającymi kontraktami i zapisać pominięte akcje wraz ze źródłami. [Przegląd NutriPlan](../../docs/thesis/przeglad-aplikacji-nutriplan.md)
