# Kalkulator żywieniowy prototypu

Wspólna implementacja backendu i podglądu frontendu: `libs/contracts/src/nutrition-calculator.ts`.
`services/users-service/src/nutrition/calculator.ts` zachowuje dotychczasowy re-eksport.
Przyjmujemy masę w kg, wzrost w cm i pełne lata obliczone na datę zapisu w UTC.
Profil przyjmuje osoby 18–120 lat, 30–300 kg, 100–250 cm. Wynik jest szacunkiem
projektowym dla dorosłych, a nie diagnozą ani indywidualną rekomendacją medyczną.
W dokumentacji API używamy nazwy BMR, choć Mifflin szacuje resting energy expenditure.

## Wzory

Domyślnie `BMR_FORMULA=MIFFLIN_ST_JEOR`:

- M: `10*w + 6.25*h - 5*age + 5`.
- K: `10*w + 6.25*h - 5*age - 161`.

Źródło: Mifflin MD, St Jeor ST i wsp. (1990), _A new predictive equation for
resting energy expenditure in healthy individuals_, AJCN 51(2):241–247,
[doi:10.1093/ajcn/51.2.241](https://pubmed.ncbi.nlm.nih.gov/2305711/).

Wariant `BMR_FORMULA=HARRIS_BENEDICT` używa rewizji Roza–Shizgal (1984):

- M: `88.362 + 13.397*w + 4.799*h - 5.677*age`.
- K: `447.593 + 9.247*w + 3.098*h - 4.330*age`.

Źródło: Roza AM, Shizgal HM (1984), _The Harris Benedict equation reevaluated:
resting energy requirements and the body cell mass_, AJCN 40(1):168–182,
[doi:10.1093/ajcn/40.1.168](https://pubmed.ncbi.nlm.nih.gov/6741850/).
Nie przypisujemy wariantowi automatycznie większej dokładności dla każdego użytkownika.

## Reguły projektu

Mnożniki aktywności to przyjęte w planie uproszczenie, niezależne od oryginalnych
badań nad równaniami REE: SEDENTARY 1.2, LIGHT 1.375, MODERATE 1.55, ACTIVE 1.725,
VERY_ACTIVE 1.9. TDEE obliczamy od niezaokrąglonego BMR.

| Cel         | Mnożnik TDEE | Białko / węglowodany / tłuszcz |
| ----------- | ------------ | ------------------------------ |
| WEIGHT_LOSS | 0.8          | 30 / 40 / 30 %                 |
| MAINTENANCE | 1.0          | 25 / 45 / 30 %                 |
| MUSCLE_GAIN | 1.15         | 30 / 45 / 25 %                 |

Końcowy cel to `ceil(max(TDEE * mnożnik celu, BMR, minimum))`; minimum wynosi
1500 kcal dla M i 1200 kcal dla K. To reguła prototypu, nie gwarancja bezpieczeństwa.
Procenty i podłogi są decyzjami planu, nie wnioskami z cytowanych prac.

Białko i węglowodany przeliczamy po 4 kcal/g, tłuszcz po 9 kcal/g.
Białko i tłuszcz zaokrąglamy do pełnych gramów. Węglowodany wyznaczamy z pozostałej
energii i zaokrąglamy do grama, co utrzymuje bilans w granicy 2 kcal od celu.
Prezentacyjne BMR i TDEE są zaokrąglane do całych kcal, po obliczeniu celu.

Wyniki zostają zapisane przy utworzeniu/zmianie profilu. Nie przeliczamy ich przy GET,
żeby optymalizator otrzymywał zamrożone cele. Zmiana formuły w konfiguracji dotyczy
kolejnych zapisów; wcześniejsze cele pozostają ważne dla zapisanej wersji profilu.
