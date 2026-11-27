# Dane katalogu NutriPlan

Zbiór jest deterministycznym zbiorem badawczym MVP, a nie bazą kliniczną ani zestawem
etykiet konkretnych producentów. `ingredients.csv` zawiera 226 popularnych składników,
a `meals.csv` 180 receptur w pięciu kategoriach. Kwoty `pricePln` są zapisane w groszach.

Wartości białka, węglowodanów, tłuszczu i błonnika są zaokrąglonymi wartościami
referencyjnymi na 100 g, opracowanymi na podstawie ogólnych rekordów USDA FoodData
Central. Energia została świadomie ujednolicona wzorem Atwatera `4·B + 4·W + 9·T`,
aby zbiór spełniał jedną, jawną regułę używaną przez walidator i optymalizatory.
Makro każdego posiłku jest następnie liczone z gramatur jego składników.

Źródła i założenia:

- [USDA FoodData Central - dokumentacja danych](https://fdc.nal.usda.gov/data-documentation/)
- [USDA FoodData Central - zbiory do pobrania](https://fdc.nal.usda.gov/download-datasets/)
- [Komisja Europejska - 14 kategorii alergenów](https://food.ec.europa.eu/food-safety/campaign-2026/allergies_en)
- ceny są syntetycznymi cenami cateringowymi do badań, mieszczącymi się w zakresie
  8–35 zł; nie reprezentują bieżącego cennika rynkowego;
- tag `GLUTEN_FREE` opisuje recepturę według składników w zbiorze. W realnej kuchni
  potrzebna jest jeszcze kontrola śladowych zanieczyszczeń i certyfikacji;
- dane nie powinny być używane do diagnozowania, leczenia ani samodzielnego układania
  diety medycznej.

Pliki są generowane przez `npx tsx scripts/generate-menu-data.ts`. Generator jest
wersjonowany, dlatego wynik można odtworzyć i prześledzić. Po zmianie generatora należy
uruchomić `npm run validate:menu`, a następnie `make seed`.
