# 01. Opis ogólny

## 1.1. Problem

Osoby realizujące cel żywieniowy (redukcja tkanki tłuszczowej, budowa masy mięśniowej,
utrzymanie wagi) mają dwa wyjścia: samodzielnie planować posiłki (czasochłonne, wymaga wiedzy)
albo kupić catering pudełkowy z gotowym, sztywnym wariantem kalorycznym (np. 1800 kcal),
który nie uwzględnia indywidualnego zapotrzebowania, alergii ani preferencji smakowych.

## 1.2. Rozwiązanie

Platforma, która:

1. wylicza indywidualne zapotrzebowanie energetyczne i rozkład makroskładników
   na podstawie danych antropometrycznych, poziomu aktywności i celu,
2. **automatycznie układa tygodniowy jadłospis** z dostępnego menu cateringu,
   rozwiązując zadanie optymalizacji z ograniczeniami (kalorie, makro, alergeny,
   preferencje, budżet, różnorodność),
3. pozwala zamówić i opłacić wygenerowany plan,
4. optymalizuje trasę dostawy do klientów,
5. udostępnia **doradcę AI**, który wyjaśnia zalecenia i odpowiada na pytania dietetyczne.

## 1.3. Cele projektu

### Cel inżynierski (produkt)
Działający, skonteneryzowany system mikroserwisowy realizujący pełną ścieżkę:
rejestracja → profil żywieniowy → wygenerowany plan → zamówienie → płatność → dostawa → powiadomienia.

### Cel badawczy (praca dyplomowa)
Analiza zagadnienia optymalizacji jadłospisu i **empiryczne porównanie co najmniej dwóch
algorytmów**: programowania liniowego całkowitoliczbowego (MILP) i algorytmu genetycznego (GA).
Kryteria porównania:

- **czas działania** (mediana, p95, skalowanie z rozmiarem menu),
- **jakość rozwiązania** — odchylenie od celu kalorycznego i makroskładnikowego, koszt,
  różnorodność diety, dopuszczalność (spełnienie ograniczeń twardych),
- **zgodność z wymaganiami użytkownika** — respektowanie alergii, wykluczeń, budżetu,
- **powtarzalność** wyników (GA jest stochastyczny, MILP deterministyczny),
- **skalowalność** i zachowanie przy braku rozwiązania dopuszczalnego.

Wynik badania determinuje, który solver zostaje wdrożony produkcyjnie w `recommendations-service`.
Szczegóły: [04-optymalizacja-badanie.md](04-optymalizacja-badanie.md).

## 1.4. Aktorzy

| Aktor | Opis |
|---|---|
| **Gość** | Osoba niezalogowana: przegląda menu; kalkulator gościa i cennik jako rozszerzenie |
| **Klient** | Zarejestrowany użytkownik: profil, plan diety, zamówienia, płatności, czat z AI |
| **Administrator** | Zarządza menu, posiłkami, składnikami, cenami, podgląd zamówień |
| **Kurier** | Odbiera zoptymalizowaną listę przystanków na dany dzień |
| **Systemy zewnętrzne** | Stripe, SendGrid, Groq API, OpenRouteService |

## 1.5. Przypadki użycia (skrót)

### Klient
- UC-01 Rejestracja i logowanie (JWT + refresh token)
- UC-02 Uzupełnienie profilu żywieniowego (wiek, płeć, waga, wzrost, aktywność, cel)
- UC-03 Wyliczenie BMR/TDEE i celów makro (Mifflin-St Jeor)
- UC-04 Zadeklarowanie alergii, nietolerancji i wykluczeń (np. wegetarianizm)
- UC-05 Wygenerowanie tygodniowego jadłospisu (silnik optymalizacji)
- UC-06 Podmiana pojedynczego posiłku w planie (rozszerzenie P2)
- UC-07 Złożenie zamówienia na wybrany plan i okres
- UC-08 Opłacenie zamówienia (Stripe Checkout, tryb testowy)
- UC-09 Śledzenie statusu zamówienia i dostawy
- UC-10 Rozmowa z doradcą AI (kontekst: profil + aktualny plan)
- UC-11 Otrzymywanie powiadomień e-mail (potwierdzenie, płatność, dostawa)

### Administrator
- UC-20 CRUD posiłków, składników, kategorii, alergenów, cen
- UC-21 Import menu z pliku CSV/JSON (seed danych)
- UC-22 Panel podglądu zamówień i ich statusów (rozszerzenie P2)
- UC-23 Panel podglądu benchmarków (rozszerzenie P3; raport badawczy obowiązkowy)

### Kurier / logistyka
- UC-30 Wygenerowanie zoptymalizowanej trasy dostaw na dany dzień
- UC-31 Oznaczenie przystanku jako zrealizowanego

## 1.6. Zakres MVP vs. rozszerzenia

### MVP (musi być gotowe do obrony)
Zakres obowiązkowy to `P0` + `P1` z backlogu, wraz z ich zależnościami.
`P0` daje podstawową demonstrację i rdzeń badawczy; `P1` uzupełnia wersję oddawaną.
Nie utożsamiaj samego `P0` z kompletnym zakresem pracy.

- users-service: rejestracja, logowanie, JWT + refresh, profil żywieniowy, BMR/TDEE
- menu-service: katalog posiłków z pełnym makro i alergenami, filtrowanie
- recommendations-service: content-based filtering + **oba solvery** + benchmark + doradca AI
- orders-service: koszyk/zamówienie planu, statusy
- payments-service: Stripe Checkout w trybie testowym + webhook
- notifications-service: e-mail transakcyjny przez SendGrid
- delivery-service: nearest neighbor + macierz odległości z ORS
- Frontend: pełna ścieżka klienta + prosty panel admina
- Docker Compose uruchamiający całość jednym poleceniem
- Testy: jednostkowe + integracyjne, raport k6, raport OWASP ZAP

Uproszczenia MVP: dorośli użytkownicy (18+), 7 dni × 5 posiłków, jeden kurier/trasa na dzień,
podstawowy panel administratora do menu, demonstracja lokalna w Docker Compose.
Wszystkie siedem mikroserwisów, integracje i doradca AI pozostają częścią zakresu.
Ograniczenia wieku i liczby posiłków są decyzją o zakresie prototypu, nie poradą medyczną.

### Rozszerzenia (jeśli wystarczy czasu)
- Subskrypcje cykliczne (Stripe Subscriptions)
- Logowanie przez OAuth (Google)
- Panel kuriera z mapą (Leaflet + OpenStreetMap)
- Eksport jadłospisu i listy zakupów do PDF
- Ulepszenie trasy algorytmem 2-opt / Or-opt i porównanie z nearest neighbor
- Metryki i obserwowalność (Prometheus + Grafana)
- Deployment na Railway.app / AWS ECS

## 1.7. Poza zakresem (świadome wykluczenia)

- Realna obsługa płatności produkcyjnych i zgodność PCI-DSS (tylko tryb testowy Stripe)
- Aplikacja mobilna natywna
- Integracja z systemem magazynowym/produkcyjnym kuchni
- Porady medyczne — system zawiera wyraźne zastrzeżenie, że nie zastępuje dietetyka/lekarza

## 1.8. Kryteria sukcesu projektu

| # | Kryterium | Miara |
|---|---|---|
| K1 | Pełna ścieżka klienta działa end-to-end | Demo bez ręcznej ingerencji w bazę |
| K2 | Uruchomienie całości | `docker compose up` — 1 polecenie, < 5 min |
| K3 | Jakość jadłospisu | Każdy zaakceptowany dzień mieści się w domyślnym korytarzu ±8%; raport pokazuje też faktyczne odchylenie |
| K4 | Zgodność z ograniczeniami twardymi | 100% planów dopuszczonych do zamówienia spełnia C1–C9, w tym wykluczenie alergenów |
| K5 | Wydajność CRUD | Cel p95 < 500 ms przy 100 VU w opisanym środowisku; stress 200+ VU raportuje granicę wydajności |
| K6 | Generowanie planu | Cel p95 < 3 s dla menu 300 i 1 równoległej generacji; limit całej operacji 8 s, osobny test współbieżności |
| K7 | Bezpieczeństwo | Brak podatności High/Critical w raporcie OWASP ZAP |
| K8 | Testy | Pokrycie logiki domenowej ≥ 70 % |
| K9 | Badanie | Raport porównawczy MILP vs. GA z danymi liczbowymi i wykresami |

K5–K6 są celami pomiarowymi, których spełnienie lub niespełnienie trzeba rzetelnie
zaraportować wraz z CPU/RAM, konfiguracją, danymi i obciążeniem (dokument 07).
Timeout i brak znalezionego planu nie mogą prowadzić do przyjęcia niepoprawnego jadłospisu.
