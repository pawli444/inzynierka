import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

type Allergen =
  | 'GLUTEN'
  | 'CRUSTACEANS'
  | 'EGGS'
  | 'FISH'
  | 'PEANUTS'
  | 'SOY'
  | 'MILK'
  | 'NUTS'
  | 'CELERY'
  | 'MUSTARD'
  | 'SESAME'
  | 'SULPHITES'
  | 'LUPIN'
  | 'MOLLUSCS';

interface Ingredient {
  code: string;
  name: string;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  flags: string;
  allergens: Allergen[];
}

interface Recipe {
  name: string;
  category: Category;
  ingredients: Array<[string, number]>;
  basePrice: number;
}

type Category = 'BREAKFAST' | 'SECOND_BREAKFAST' | 'LUNCH' | 'SNACK' | 'DINNER';

const ingredientLines = `
oats|Płatki owsiane|16.9|66.3|6.9|10.6|vnl|GLUTEN
wheat-bread|Chleb pszenny pełnoziarnisty|12.5|43.1|3.5|6.0|vnl|GLUTEN
rye-bread|Chleb żytni|8.5|48.3|3.3|5.8|vnl|GLUTEN
spelt-bread|Chleb orkiszowy|11.0|45.0|4.0|6.5|vnl|GLUTEN
wholegrain-pasta|Makaron pełnoziarnisty ugotowany|5.8|30.9|1.1|3.9|vnl|GLUTEN
wheat-pasta|Makaron pszenny ugotowany|5.8|30.7|0.9|1.8|vnl|GLUTEN
couscous|Kuskus ugotowany|3.8|23.2|0.2|1.4|vnl|GLUTEN
bulgur|Bulgur ugotowany|3.1|18.6|0.2|4.5|vnl|GLUTEN
barley|Kasza jęczmienna ugotowana|2.3|28.2|0.4|3.8|vnl|GLUTEN
seitan|Seitan|25.0|12.3|1.9|0.6|vnl|GLUTEN
wheat-tortilla|Tortilla pszenna|8.3|52.1|7.1|3.3|vnl|GLUTEN
breadcrumbs|Bułka tarta|13.4|71.0|5.3|4.5|vnl|GLUTEN
white-rice|Ryż biały ugotowany|2.7|28.2|0.3|0.4|vngl|
brown-rice|Ryż brązowy ugotowany|2.6|23.0|0.9|1.6|vngl|
basmati-rice|Ryż basmati ugotowany|3.5|25.2|0.4|0.4|vngl|
wild-rice|Ryż dziki ugotowany|4.0|21.3|0.3|1.8|vngl|
quinoa|Komosa ryżowa ugotowana|4.4|21.3|1.9|2.8|vngl|
buckwheat|Kasza gryczana ugotowana|3.4|19.9|0.6|2.7|vngl|
millet|Kasza jaglana ugotowana|3.5|23.7|1.0|1.3|vngl|
amaranth|Amarantus ugotowany|3.8|18.7|1.6|2.1|vngl|
cornmeal|Polenta ugotowana|1.8|14.7|0.2|0.7|vngl|
rice-noodles|Makaron ryżowy ugotowany|1.8|24.9|0.2|1.0|vngl|
rice-cakes|Wafle ryżowe|7.3|81.5|2.8|4.2|vngl|
corn-tortilla|Tortilla kukurydziana|5.7|44.6|2.9|6.3|vngl|
potato|Ziemniaki gotowane|1.9|20.1|0.1|1.8|vngl|
sweet-potato|Batat pieczony|2.0|20.7|0.2|3.3|vngl|
pumpkin|Dynia pieczona|1.0|6.5|0.1|0.5|vnglk|
chicken-breast|Pierś z kurczaka pieczona|31.0|0.0|3.6|0.0|glk|
chicken-thigh|Udko kurczaka pieczone|25.0|0.0|10.0|0.0|glk|
turkey-breast|Pierś z indyka pieczona|29.0|0.0|2.0|0.0|glk|
turkey-mince|Mielony indyk smażony|27.0|0.0|8.0|0.0|glk|
beef-lean|Wołowina chuda duszona|29.0|0.0|9.0|0.0|glk|
beef-mince|Wołowina mielona smażona|26.0|0.0|15.0|0.0|glk|
pork-loin|Schab pieczony|27.0|0.0|8.0|0.0|glk|
pork-tenderloin|Polędwiczka wieprzowa|26.0|0.0|4.0|0.0|glk|
bacon|Boczek pieczony|37.0|1.4|42.0|0.0|glk|
ham|Szynka gotowana|21.0|1.5|5.0|0.0|glk|
rabbit|Królik duszony|29.0|0.0|8.0|0.0|glk|
duck-breast|Pierś z kaczki pieczona|24.0|0.0|11.0|0.0|glk|
venison|Dziczyzna duszona|30.0|0.0|4.0|0.0|glk|
lamb|Jagnięcina pieczona|25.0|0.0|16.0|0.0|glk|
chicken-liver|Wątróbka drobiowa|24.5|1.1|6.5|0.0|glk|
salmon|Łosoś pieczony|25.4|0.0|13.4|0.0|glk|FISH
cod|Dorsz pieczony|23.0|0.0|0.9|0.0|glk|FISH
tuna|Tuńczyk w sosie własnym|25.5|0.0|1.0|0.0|glk|FISH
mackerel|Makrela pieczona|24.0|0.0|17.0|0.0|glk|FISH
trout|Pstrąg pieczony|26.0|0.0|8.0|0.0|glk|FISH
herring|Śledź|18.0|0.0|9.0|0.0|glk|FISH
sardines|Sardynki|25.0|0.0|11.0|0.0|glk|FISH
pollock|Mintaj pieczony|24.0|0.0|1.0|0.0|glk|FISH
shrimp|Krewetki gotowane|24.0|0.2|0.3|0.0|glk|CRUSTACEANS
crab|Mięso kraba|19.0|0.0|1.5|0.0|glk|CRUSTACEANS
mussels|Małże gotowane|24.0|7.4|4.5|0.0|glk|MOLLUSCS
squid|Kalmar gotowany|18.0|3.1|1.4|0.0|glk|MOLLUSCS
egg|Jajo kurze gotowane|12.6|1.1|10.6|0.0|vglk|EGGS
egg-white|Białko jaja|10.9|0.7|0.2|0.0|vglk|EGGS
milk-2|Mleko 2%|3.4|4.9|2.0|0.0|vg|MILK
milk-lactose-free|Mleko bez laktozy 2%|3.4|4.9|2.0|0.0|vgl|MILK
greek-yogurt|Jogurt grecki 2%|10.0|3.9|2.0|0.0|vgk|MILK
yogurt-natural|Jogurt naturalny|4.3|5.2|2.0|0.0|vg|MILK
yogurt-lactose-free|Jogurt bez laktozy|4.5|5.0|2.0|0.0|vgl|MILK
skyr|Skyr naturalny|11.0|3.8|0.2|0.0|vg|MILK
cottage-cheese|Serek wiejski|12.4|3.0|4.3|0.0|vgk|MILK
quark|Twaróg półtłusty|18.7|3.5|4.7|0.0|vgk|MILK
feta|Ser feta|14.2|4.1|21.3|0.0|vgk|MILK
mozzarella|Mozzarella|22.2|2.2|17.1|0.0|vgk|MILK
halloumi|Ser halloumi|22.0|2.0|26.0|0.0|vgk|MILK
cheddar|Ser cheddar|25.0|1.3|33.0|0.0|vgk|MILK
parmesan|Parmezan|35.8|3.2|25.8|0.0|vgk|MILK
ricotta|Ricotta|11.3|3.0|13.0|0.0|vgk|MILK
kefir|Kefir|3.5|4.7|2.0|0.0|vg|MILK
buttermilk|Maślanka|3.3|4.8|1.5|0.0|vg|MILK
cream|Śmietanka 18%|2.5|3.6|18.0|0.0|vgk|MILK
butter|Masło|0.9|0.1|81.1|0.0|vgk|MILK
soy-drink|Napój sojowy niesłodzony|3.3|0.7|1.8|0.6|vnglk|SOY
almond-drink|Napój migdałowy niesłodzony|0.6|0.3|1.2|0.2|vnglk|NUTS
oat-drink|Napój owsiany|1.0|6.7|1.5|0.8|vnl|GLUTEN
coconut-milk|Mleczko kokosowe|2.0|3.3|21.3|2.2|vnglk|
tofu|Tofu naturalne|17.3|2.8|8.7|2.3|vnglk|SOY
tempeh|Tempeh|19.9|7.6|11.4|3.8|vnglk|SOY
edamame|Edamame gotowane|11.9|8.9|5.2|5.2|vngl|SOY
soy-yogurt|Jogurt sojowy niesłodzony|4.0|2.0|2.3|0.8|vnglk|SOY
lentils|Soczewica gotowana|9.0|20.1|0.4|7.9|vngl|
red-lentils|Soczewica czerwona gotowana|9.0|20.0|0.4|7.5|vngl|
chickpeas|Ciecierzyca gotowana|8.9|27.4|2.6|7.6|vngl|
kidney-beans|Fasola czerwona gotowana|8.7|22.8|0.5|6.4|vngl|
white-beans|Fasola biała gotowana|8.3|25.1|0.6|6.3|vngl|
black-beans|Fasola czarna gotowana|8.9|23.7|0.5|8.7|vngl|
green-peas|Groszek zielony|5.4|15.6|0.4|5.5|vngl|
split-peas|Groch łuskany gotowany|8.3|21.1|0.4|8.3|vngl|
broad-beans|Bób gotowany|7.6|19.7|0.4|5.4|vngl|
hummus|Hummus|7.9|14.3|9.6|6.0|vngl|SESAME
peanut-butter|Masło orzechowe|25.1|20.0|50.4|6.0|vnglk|PEANUTS
almonds|Migdały|21.2|21.6|49.9|12.5|vnglk|NUTS
walnuts|Orzechy włoskie|15.2|13.7|65.2|6.7|vnglk|NUTS
cashews|Nerkowce|18.2|30.2|43.8|3.3|vngl|NUTS
hazelnuts|Orzechy laskowe|15.0|16.7|60.8|9.7|vnglk|NUTS
pistachios|Pistacje|20.2|27.2|45.3|10.6|vngl|NUTS
pecans|Orzechy pekan|9.2|13.9|72.0|9.6|vnglk|NUTS
brazil-nuts|Orzechy brazylijskie|14.3|11.7|67.1|7.5|vnglk|NUTS
macadamia|Orzechy makadamia|7.9|13.8|75.8|8.6|vnglk|NUTS
pine-nuts|Orzeszki piniowe|13.7|13.1|68.4|3.7|vnglk|NUTS
chia|Nasiona chia|16.5|42.1|30.7|34.4|vnglk|
flaxseed|Siemię lniane|18.3|28.9|42.2|27.3|vnglk|
sunflower-seeds|Pestki słonecznika|20.8|20.0|51.5|8.6|vnglk|
pumpkin-seeds|Pestki dyni|30.2|10.7|49.1|6.0|vnglk|
sesame|Sezam|17.7|23.4|49.7|11.8|vnglk|SESAME
poppy-seeds|Mak|18.0|28.1|41.6|19.5|vnglk|
hemp-seeds|Nasiona konopi|31.6|8.7|48.8|4.0|vnglk|
avocado|Awokado|2.0|8.5|14.7|6.7|vnglk|
olive-oil|Oliwa z oliwek|0.0|0.0|100.0|0.0|vnglk|
rapeseed-oil|Olej rzepakowy|0.0|0.0|100.0|0.0|vnglk|
sunflower-oil|Olej słonecznikowy|0.0|0.0|100.0|0.0|vnglk|
coconut-oil|Olej kokosowy|0.0|0.0|100.0|0.0|vnglk|
sesame-oil|Olej sezamowy|0.0|0.0|100.0|0.0|vnglk|SESAME
spinach|Szpinak|2.9|3.6|0.4|2.2|vnglk|
broccoli|Brokuł|2.8|6.6|0.4|2.6|vnglk|
cauliflower|Kalafior|1.9|5.0|0.3|2.0|vnglk|
zucchini|Cukinia|1.2|3.1|0.3|1.0|vnglk|
eggplant|Bakłażan|1.0|5.9|0.2|3.0|vnglk|
tomato|Pomidor|0.9|3.9|0.2|1.2|vnglk|
cherry-tomato|Pomidor koktajlowy|0.9|3.9|0.2|1.2|vnglk|
cucumber|Ogórek|0.7|3.6|0.1|0.5|vnglk|
bell-pepper|Papryka czerwona|1.0|6.0|0.3|2.1|vnglk|
green-pepper|Papryka zielona|0.9|4.6|0.2|1.7|vnglk|
carrot|Marchew|0.9|9.6|0.2|2.8|vngl|
beetroot|Burak|1.6|9.6|0.2|2.8|vngl|
celery|Seler korzeniowy|1.5|9.2|0.3|1.8|vnglk|CELERY
celery-stalk|Seler naciowy|0.7|3.0|0.2|1.6|vnglk|CELERY
onion|Cebula|1.1|9.3|0.1|1.7|vngl|
red-onion|Cebula czerwona|1.1|9.3|0.1|1.7|vngl|
garlic|Czosnek|6.4|33.1|0.5|2.1|vngl|
leek|Por|1.5|14.2|0.3|1.8|vngl|
cabbage|Kapusta biała|1.3|5.8|0.1|2.5|vnglk|
red-cabbage|Kapusta czerwona|1.4|7.4|0.2|2.1|vnglk|
sauerkraut|Kapusta kiszona|0.9|4.3|0.1|2.9|vnglk|
kale|Jarmuż|4.3|8.8|0.9|3.6|vnglk|
lettuce|Sałata|1.4|2.9|0.2|1.3|vnglk|
arugula|Rukola|2.6|3.7|0.7|1.6|vnglk|
asparagus|Szparagi|2.2|3.9|0.1|2.1|vnglk|
green-beans|Fasolka szparagowa|1.8|7.0|0.2|2.7|vnglk|
brussels-sprouts|Brukselka|3.4|9.0|0.3|3.8|vnglk|
mushrooms|Pieczarki|3.1|3.3|0.3|1.0|vnglk|
oyster-mushrooms|Boczniaki|3.3|6.1|0.4|2.3|vnglk|
porcini|Borowiki|3.7|5.1|1.7|2.5|vnglk|
radish|Rzodkiewka|0.7|3.4|0.1|1.6|vnglk|
turnip|Rzepa|0.9|6.4|0.1|1.8|vnglk|
fennel|Fenkuł|1.2|7.3|0.2|3.1|vnglk|
artichoke|Karczoch|3.3|10.5|0.2|5.4|vngl|
okra|Okra|1.9|7.5|0.2|3.2|vnglk|
corn|Kukurydza gotowana|3.4|21.0|1.5|2.4|vngl|
peas-sprouts|Kiełki grochu|3.0|5.0|0.5|2.0|vnglk|
bean-sprouts|Kiełki fasoli mung|3.0|5.9|0.2|1.8|vnglk|
seaweed|Wodorosty wakame|3.0|9.1|0.6|0.5|vnglk|
banana|Banan|1.1|22.8|0.3|2.6|vngl|
apple|Jabłko|0.3|13.8|0.2|2.4|vngl|
pear|Gruszka|0.4|15.2|0.1|3.1|vngl|
orange|Pomarańcza|0.9|11.8|0.1|2.4|vngl|
mandarin|Mandarynka|0.8|13.3|0.3|1.8|vngl|
grapefruit|Grejpfrut|0.8|10.7|0.1|1.6|vngl|
lemon|Cytryna|1.1|9.3|0.3|2.8|vnglk|
lime|Limonka|0.7|10.5|0.2|2.8|vnglk|
strawberries|Truskawki|0.7|7.7|0.3|2.0|vngl|
blueberries|Borówki|0.7|14.5|0.3|2.4|vngl|
raspberries|Maliny|1.2|11.9|0.7|6.5|vngl|
blackberries|Jeżyny|1.4|9.6|0.5|5.3|vngl|
cherries|Wiśnie|1.0|12.2|0.3|1.6|vngl|
plum|Śliwka|0.7|11.4|0.3|1.4|vngl|
peach|Brzoskwinia|0.9|9.5|0.3|1.5|vngl|
apricot|Morela|1.4|11.1|0.4|2.0|vngl|
nectarine|Nektarynka|1.1|10.6|0.3|1.7|vngl|
mango|Mango|0.8|15.0|0.4|1.6|vngl|
pineapple|Ananas|0.5|13.1|0.1|1.4|vngl|
kiwi|Kiwi|1.1|14.7|0.5|3.0|vngl|
grapes|Winogrona|0.7|18.1|0.2|0.9|vngl|
watermelon|Arbuz|0.6|7.6|0.2|0.4|vngl|
melon|Melon|0.8|8.2|0.2|0.9|vngl|
pomegranate|Granat|1.7|18.7|1.2|4.0|vngl|
fig|Figa|0.8|19.2|0.3|2.9|vngl|
dates|Daktyle suszone|2.5|75.0|0.4|8.0|vngl|
raisins|Rodzynki|3.1|79.2|0.5|3.7|vngl|SULPHITES
cranberries-dried|Żurawina suszona|0.1|82.4|1.4|5.3|vngl|SULPHITES
prunes|Śliwki suszone|2.2|63.9|0.4|7.1|vngl|SULPHITES
apricots-dried|Morele suszone|3.4|62.6|0.5|7.3|vngl|SULPHITES
cocoa|Kakao niesłodzone|19.6|57.9|13.7|37.0|vnglk|
dark-chocolate|Czekolada gorzka 85%|11.0|19.0|46.0|11.0|vnglk|
honey|Miód|0.3|82.4|0.0|0.2|vgl|
maple-syrup|Syrop klonowy|0.0|67.0|0.1|0.0|vngl|
tomato-passata|Passata pomidorowa|1.4|5.1|0.2|1.5|vnglk|
tomato-paste|Koncentrat pomidorowy|4.3|18.9|0.5|4.1|vngl|
mustard|Musztarda|4.4|5.8|4.0|3.3|vnglk|MUSTARD
soy-sauce|Sos sojowy|8.1|4.9|0.6|0.8|vnl|SOY;GLUTEN
tahini|Pasta tahini|17.0|21.0|54.0|9.3|vnglk|SESAME
pesto|Pesto bazyliowe|5.0|6.0|46.0|2.0|vglk|MILK;NUTS
vegetable-broth|Bulion warzywny|0.5|1.5|0.1|0.2|vnglk|CELERY
chicken-broth|Bulion drobiowy|1.5|0.5|0.5|0.0|glk|CELERY
coconut-yogurt|Jogurt kokosowy|1.5|5.0|9.0|1.0|vnglk|
nutritional-yeast|Płatki drożdżowe|45.0|35.0|5.0|20.0|vngl|
protein-pea|Białko grochu w proszku|80.0|7.0|5.0|3.0|vngl|
protein-whey|Białko serwatkowe|80.0|8.0|6.0|0.0|vglk|MILK
lupin-flour|Mąka łubinowa|40.0|14.0|10.0|28.0|vngl|LUPIN
chickpea-flour|Mąka z ciecierzycy|22.0|58.0|6.0|11.0|vngl|
rice-flour|Mąka ryżowa|6.0|80.0|1.4|2.4|vngl|
buckwheat-flour|Mąka gryczana|13.2|71.5|3.4|10.0|vngl|
corn-flour|Mąka kukurydziana|6.9|76.9|3.9|7.3|vngl|
coconut-flour|Mąka kokosowa|18.0|60.0|12.0|38.0|vngl|
almond-flour|Mąka migdałowa|21.0|20.0|50.0|11.0|vnglk|NUTS
basil|Bazylia świeża|3.2|2.7|0.6|1.6|vnglk|
parsley|Pietruszka natka|3.0|6.3|0.8|3.3|vnglk|
dill|Koperek|3.5|7.0|1.1|2.1|vnglk|
cilantro|Kolendra świeża|2.1|3.7|0.5|2.8|vnglk|
mint|Mięta świeża|3.8|14.9|0.9|8.0|vnglk|
ginger|Imbir|1.8|17.8|0.8|2.0|vnglk|
turmeric|Kurkuma|9.7|67.1|3.3|22.7|vnglk|
cinnamon|Cynamon|4.0|80.6|1.2|53.1|vnglk|
paprika-spice|Papryka mielona|14.1|54.0|12.9|34.9|vnglk|
cumin|Kmin rzymski|17.8|44.2|22.3|10.5|vnglk|
oregano|Oregano suszone|9.0|68.9|4.3|42.5|vnglk|
thyme|Tymianek suszony|9.1|63.9|7.4|37.0|vnglk|
rosemary|Rozmaryn świeży|3.3|20.7|5.9|14.1|vnglk|
black-pepper|Pieprz czarny|10.4|64.0|3.3|25.3|vnglk|
chili|Papryczka chili|1.9|8.8|0.4|1.5|vnglk|
capers|Kapary|2.4|4.9|0.9|3.2|vnglk|
olives|Oliwki|1.0|6.0|15.3|3.3|vnglk|
pickled-cucumber|Ogórek kiszony|0.5|2.4|0.2|1.2|vnglk|
kimchi|Kimchi|1.1|2.4|0.5|1.6|vnglk|
`.trim();

const ingredients = ingredientLines.split('\n').map((line): Ingredient => {
  const [code, name, protein, carbs, fat, fiber, flags, allergens = ''] = line.split('|');
  return {
    code,
    name,
    protein: Number(protein),
    carbs: Number(carbs),
    fat: Number(fat),
    fiber: Number(fiber),
    flags,
    allergens: allergens ? (allergens.split(';') as Allergen[]) : [],
  };
});

const recipes: Recipe[] = [
  {
    name: 'Owsianka bananowa z masłem orzechowym',
    category: 'BREAKFAST',
    ingredients: [
      ['oats', 60],
      ['milk-2', 180],
      ['banana', 100],
      ['peanut-butter', 15],
    ],
    basePrice: 1250,
  },
  {
    name: 'Jajka ze szpinakiem i awokado',
    category: 'BREAKFAST',
    ingredients: [
      ['egg', 120],
      ['spinach', 70],
      ['avocado', 80],
      ['olive-oil', 6],
    ],
    basePrice: 1550,
  },
  {
    name: 'Jogurt grecki z borówkami i migdałami',
    category: 'BREAKFAST',
    ingredients: [
      ['greek-yogurt', 220],
      ['blueberries', 100],
      ['almonds', 25],
      ['chia', 10],
    ],
    basePrice: 1450,
  },
  {
    name: 'Tofucznica z warzywami',
    category: 'BREAKFAST',
    ingredients: [
      ['tofu', 180],
      ['tomato', 100],
      ['spinach', 60],
      ['olive-oil', 8],
    ],
    basePrice: 1500,
  },
  {
    name: 'Gryczanka z jabłkiem i orzechami',
    category: 'BREAKFAST',
    ingredients: [
      ['buckwheat', 180],
      ['soy-drink', 150],
      ['apple', 100],
      ['walnuts', 20],
    ],
    basePrice: 1350,
  },
  {
    name: 'Ryżanka mleczna z mango',
    category: 'BREAKFAST',
    ingredients: [
      ['white-rice', 180],
      ['milk-2', 180],
      ['mango', 100],
      ['chia', 8],
    ],
    basePrice: 1250,
  },
  {
    name: 'Kanapki żytnie z twarożkiem',
    category: 'BREAKFAST',
    ingredients: [
      ['rye-bread', 100],
      ['quark', 100],
      ['tomato', 100],
      ['cucumber', 80],
    ],
    basePrice: 1400,
  },
  {
    name: 'Komosa kakaowa z bananem',
    category: 'BREAKFAST',
    ingredients: [
      ['quinoa', 180],
      ['soy-drink', 160],
      ['banana', 90],
      ['cocoa', 10],
      ['peanut-butter', 12],
    ],
    basePrice: 1450,
  },
  {
    name: 'Placek z ciecierzycy z hummusem',
    category: 'BREAKFAST',
    ingredients: [
      ['chickpea-flour', 70],
      ['hummus', 70],
      ['bell-pepper', 80],
      ['tomato', 80],
      ['olive-oil', 5],
    ],
    basePrice: 1450,
  },
  {
    name: 'Łosoś z jajkiem i awokado',
    category: 'BREAKFAST',
    ingredients: [
      ['salmon', 90],
      ['egg', 100],
      ['avocado', 70],
      ['arugula', 40],
    ],
    basePrice: 2100,
  },

  {
    name: 'Skyr z owocami leśnymi',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['skyr', 200],
      ['strawberries', 100],
      ['blueberries', 60],
      ['flaxseed', 10],
    ],
    basePrice: 1050,
  },
  {
    name: 'Hummus z marchewką i waflami',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['hummus', 90],
      ['carrot', 130],
      ['rice-cakes', 35],
    ],
    basePrice: 950,
  },
  {
    name: 'Kanapka z indykiem i warzywami',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['wheat-bread', 90],
      ['turkey-breast', 90],
      ['tomato', 70],
      ['lettuce', 30],
      ['mustard', 8],
    ],
    basePrice: 1350,
  },
  {
    name: 'Pudding chia kokosowy z malinami',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['chia', 30],
      ['coconut-milk', 100],
      ['raspberries', 100],
      ['soy-drink', 100],
    ],
    basePrice: 1250,
  },
  {
    name: 'Jajko z awokado i ogórkiem',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['egg', 100],
      ['avocado', 90],
      ['cucumber', 120],
      ['olive-oil', 5],
    ],
    basePrice: 1250,
  },
  {
    name: 'Serek wiejski z orzechami',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['cottage-cheese', 200],
      ['cucumber', 100],
      ['walnuts', 20],
      ['radish', 60],
    ],
    basePrice: 1250,
  },
  {
    name: 'Koktajl sojowy z bananem i owsem',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['soy-drink', 250],
      ['banana', 100],
      ['oats', 35],
      ['protein-pea', 15],
    ],
    basePrice: 1150,
  },
  {
    name: 'Sałatka z tuńczykiem i kukurydzą',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['tuna', 100],
      ['corn', 80],
      ['cucumber', 80],
      ['tomato', 80],
      ['olive-oil', 5],
    ],
    basePrice: 1550,
  },
  {
    name: 'Sałatka tofu z edamame',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['tofu', 100],
      ['edamame', 80],
      ['cucumber', 80],
      ['tomato', 80],
      ['sesame-oil', 5],
    ],
    basePrice: 1450,
  },
  {
    name: 'Jabłko z masłem orzechowym',
    category: 'SECOND_BREAKFAST',
    ingredients: [
      ['apple', 180],
      ['peanut-butter', 28],
      ['pumpkin-seeds', 12],
    ],
    basePrice: 850,
  },

  {
    name: 'Curry z soczewicy i ryżu',
    category: 'LUNCH',
    ingredients: [
      ['red-lentils', 180],
      ['basmati-rice', 180],
      ['tomato-passata', 120],
      ['coconut-milk', 45],
      ['spinach', 60],
    ],
    basePrice: 1750,
  },
  {
    name: 'Tofu z warzywami i komosą',
    category: 'LUNCH',
    ingredients: [
      ['tofu', 180],
      ['quinoa', 180],
      ['broccoli', 120],
      ['bell-pepper', 80],
      ['sesame-oil', 8],
    ],
    basePrice: 2050,
  },
  {
    name: 'Ciecierzyca pomidorowa z komosą',
    category: 'LUNCH',
    ingredients: [
      ['chickpeas', 180],
      ['quinoa', 160],
      ['tomato-passata', 130],
      ['zucchini', 100],
      ['olive-oil', 8],
    ],
    basePrice: 1750,
  },
  {
    name: 'Chili sin carne z kukurydzą',
    category: 'LUNCH',
    ingredients: [
      ['kidney-beans', 180],
      ['corn', 90],
      ['brown-rice', 160],
      ['tomato-passata', 150],
      ['bell-pepper', 80],
    ],
    basePrice: 1650,
  },
  {
    name: 'Halloumi z komosą i warzywami',
    category: 'LUNCH',
    ingredients: [
      ['halloumi', 110],
      ['quinoa', 180],
      ['zucchini', 100],
      ['tomato', 100],
      ['olive-oil', 6],
    ],
    basePrice: 2200,
  },
  {
    name: 'Makaron z soczewicy ze szpinakiem',
    category: 'LUNCH',
    ingredients: [
      ['red-lentils', 180],
      ['tomato-passata', 140],
      ['spinach', 100],
      ['feta', 60],
      ['olive-oil', 7],
    ],
    basePrice: 1850,
  },
  {
    name: 'Bakłażan z mozzarellą i ryżem',
    category: 'LUNCH',
    ingredients: [
      ['eggplant', 200],
      ['mozzarella', 100],
      ['brown-rice', 180],
      ['tomato-passata', 120],
      ['olive-oil', 8],
    ],
    basePrice: 1950,
  },
  {
    name: 'Tempeh z kaszą gryczaną',
    category: 'LUNCH',
    ingredients: [
      ['tempeh', 150],
      ['buckwheat', 200],
      ['broccoli', 120],
      ['mushrooms', 100],
      ['rapeseed-oil', 7],
    ],
    basePrice: 2050,
  },
  {
    name: 'Kurczak z ryżem i brokułem',
    category: 'LUNCH',
    ingredients: [
      ['chicken-breast', 170],
      ['basmati-rice', 200],
      ['broccoli', 160],
      ['olive-oil', 7],
    ],
    basePrice: 1950,
  },
  {
    name: 'Indyk z ziemniakami i fasolką',
    category: 'LUNCH',
    ingredients: [
      ['turkey-breast', 180],
      ['potato', 260],
      ['green-beans', 150],
      ['rapeseed-oil', 8],
    ],
    basePrice: 1950,
  },
  {
    name: 'Łosoś z komosą i szparagami',
    category: 'LUNCH',
    ingredients: [
      ['salmon', 160],
      ['quinoa', 190],
      ['asparagus', 150],
      ['olive-oil', 6],
    ],
    basePrice: 2650,
  },
  {
    name: 'Wołowina z kaszą gryczaną',
    category: 'LUNCH',
    ingredients: [
      ['beef-lean', 170],
      ['buckwheat', 210],
      ['beetroot', 130],
      ['rapeseed-oil', 7],
    ],
    basePrice: 2450,
  },
  {
    name: 'Krewetki z ryżem i warzywami',
    category: 'LUNCH',
    ingredients: [
      ['shrimp', 170],
      ['white-rice', 210],
      ['zucchini', 100],
      ['bell-pepper', 100],
      ['sesame-oil', 7],
    ],
    basePrice: 2550,
  },
  {
    name: 'Kurczak z kalafiorem i awokado',
    category: 'LUNCH',
    ingredients: [
      ['chicken-breast', 190],
      ['cauliflower', 250],
      ['avocado', 100],
      ['olive-oil', 12],
    ],
    basePrice: 2150,
  },
  {
    name: 'Dorsz z ziemniakami i kapustą',
    category: 'LUNCH',
    ingredients: [
      ['cod', 190],
      ['potato', 260],
      ['cabbage', 160],
      ['rapeseed-oil', 8],
    ],
    basePrice: 2250,
  },

  {
    name: 'Jogurt z truskawkami i nasionami',
    category: 'SNACK',
    ingredients: [
      ['yogurt-natural', 180],
      ['strawberries', 120],
      ['sunflower-seeds', 20],
    ],
    basePrice: 850,
  },
  {
    name: 'Kulki daktylowo-orzechowe',
    category: 'SNACK',
    ingredients: [
      ['dates', 55],
      ['almonds', 30],
      ['cocoa', 8],
      ['coconut-oil', 5],
    ],
    basePrice: 950,
  },
  {
    name: 'Warzywa z hummusem',
    category: 'SNACK',
    ingredients: [
      ['hummus', 90],
      ['carrot', 100],
      ['cucumber', 100],
      ['bell-pepper', 80],
    ],
    basePrice: 900,
  },
  {
    name: 'Koktajl jagodowy z białkiem grochu',
    category: 'SNACK',
    ingredients: [
      ['soy-drink', 220],
      ['blueberries', 110],
      ['banana', 70],
      ['protein-pea', 22],
    ],
    basePrice: 1150,
  },
  {
    name: 'Jajka z oliwkami i pomidorem',
    category: 'SNACK',
    ingredients: [
      ['egg', 100],
      ['olives', 35],
      ['tomato', 120],
      ['olive-oil', 4],
    ],
    basePrice: 1050,
  },
  {
    name: 'Skyr z pistacjami',
    category: 'SNACK',
    ingredients: [
      ['skyr', 200],
      ['pistachios', 25],
      ['raspberries', 80],
    ],
    basePrice: 1150,
  },
  {
    name: 'Pudding tofu czekoladowy',
    category: 'SNACK',
    ingredients: [
      ['tofu', 140],
      ['cocoa', 12],
      ['maple-syrup', 15],
      ['raspberries', 80],
    ],
    basePrice: 1100,
  },
  {
    name: 'Pieczona ciecierzyca z warzywami',
    category: 'SNACK',
    ingredients: [
      ['chickpeas', 130],
      ['carrot', 80],
      ['bell-pepper', 80],
      ['olive-oil', 6],
    ],
    basePrice: 950,
  },
  {
    name: 'Twarożek z rzodkiewką i pestkami',
    category: 'SNACK',
    ingredients: [
      ['quark', 150],
      ['radish', 80],
      ['pumpkin-seeds', 18],
      ['cucumber', 100],
    ],
    basePrice: 1050,
  },
  {
    name: 'Awokado z tofu i sezamem',
    category: 'SNACK',
    ingredients: [
      ['avocado', 100],
      ['tofu', 100],
      ['sesame', 12],
      ['cucumber', 100],
    ],
    basePrice: 1250,
  },

  {
    name: 'Sałatka z ciecierzycą i awokado',
    category: 'DINNER',
    ingredients: [
      ['chickpeas', 160],
      ['avocado', 90],
      ['tomato', 120],
      ['cucumber', 100],
      ['olive-oil', 7],
    ],
    basePrice: 1550,
  },
  {
    name: 'Tofu z brokułem i ryżem',
    category: 'DINNER',
    ingredients: [
      ['tofu', 170],
      ['broccoli', 160],
      ['brown-rice', 160],
      ['sesame-oil', 7],
    ],
    basePrice: 1750,
  },
  {
    name: 'Fasola z batatem i jarmużem',
    category: 'DINNER',
    ingredients: [
      ['black-beans', 160],
      ['sweet-potato', 190],
      ['kale', 100],
      ['olive-oil', 7],
    ],
    basePrice: 1550,
  },
  {
    name: 'Komosa z warzywami i tahini',
    category: 'DINNER',
    ingredients: [
      ['quinoa', 190],
      ['zucchini', 120],
      ['bell-pepper', 100],
      ['tahini', 28],
    ],
    basePrice: 1650,
  },
  {
    name: 'Omlet ze szpinakiem i fetą',
    category: 'DINNER',
    ingredients: [
      ['egg', 150],
      ['spinach', 100],
      ['feta', 60],
      ['tomato', 100],
      ['olive-oil', 5],
    ],
    basePrice: 1550,
  },
  {
    name: 'Halloumi z pieczonymi warzywami',
    category: 'DINNER',
    ingredients: [
      ['halloumi', 110],
      ['eggplant', 150],
      ['zucchini', 120],
      ['tomato', 100],
      ['olive-oil', 7],
    ],
    basePrice: 1850,
  },
  {
    name: 'Zupa soczewicowa z ryżem',
    category: 'DINNER',
    ingredients: [
      ['lentils', 190],
      ['basmati-rice', 130],
      ['carrot', 100],
      ['vegetable-broth', 250],
      ['olive-oil', 5],
    ],
    basePrice: 1350,
  },
  {
    name: 'Tempeh z warzywami i kaszą',
    category: 'DINNER',
    ingredients: [
      ['tempeh', 150],
      ['buckwheat', 170],
      ['mushrooms', 120],
      ['broccoli', 100],
      ['rapeseed-oil', 6],
    ],
    basePrice: 1850,
  },
  {
    name: 'Kurczak z warzywami i kaszą',
    category: 'DINNER',
    ingredients: [
      ['chicken-breast', 160],
      ['buckwheat', 170],
      ['zucchini', 120],
      ['bell-pepper', 100],
      ['olive-oil', 7],
    ],
    basePrice: 1850,
  },
  {
    name: 'Indyk z batatem i sałatą',
    category: 'DINNER',
    ingredients: [
      ['turkey-breast', 170],
      ['sweet-potato', 210],
      ['lettuce', 80],
      ['tomato', 100],
      ['olive-oil', 7],
    ],
    basePrice: 1850,
  },
  {
    name: 'Łosoś z cukinią i awokado',
    category: 'DINNER',
    ingredients: [
      ['salmon', 160],
      ['zucchini', 180],
      ['avocado', 90],
      ['olive-oil', 8],
    ],
    basePrice: 2450,
  },
  {
    name: 'Dorsz z ryżem i fasolką',
    category: 'DINNER',
    ingredients: [
      ['cod', 180],
      ['brown-rice', 180],
      ['green-beans', 150],
      ['olive-oil', 7],
    ],
    basePrice: 2050,
  },
  {
    name: 'Wołowina z warzywami i komosą',
    category: 'DINNER',
    ingredients: [
      ['beef-lean', 160],
      ['quinoa', 170],
      ['broccoli', 120],
      ['bell-pepper', 100],
      ['rapeseed-oil', 7],
    ],
    basePrice: 2250,
  },
  {
    name: 'Krewetki z cukinią i awokado',
    category: 'DINNER',
    ingredients: [
      ['shrimp', 170],
      ['zucchini', 180],
      ['avocado', 100],
      ['sesame-oil', 8],
    ],
    basePrice: 2350,
  },
  {
    name: 'Małże z ryżem i pomidorami',
    category: 'DINNER',
    ingredients: [
      ['mussels', 180],
      ['white-rice', 180],
      ['tomato-passata', 140],
      ['spinach', 80],
      ['olive-oil', 6],
    ],
    basePrice: 2350,
  },
];

const variants = [
  { suffix: 'lekka', scale: 0.65, priceScale: 0.8 },
  { suffix: 'klasyczna', scale: 1, priceScale: 1 },
  { suffix: 'sycąca', scale: 1.45, priceScale: 1.28 },
] as const;

const byCode = new Map(ingredients.map((ingredient) => [ingredient.code, ingredient]));
const round2 = (value: number) => Math.round(value * 100) / 100;
const slugify = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const quote = (value: unknown) => {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const caloriesOf = (ingredient: Ingredient) =>
  Math.round(4 * ingredient.protein + 4 * ingredient.carbs + 9 * ingredient.fat);

const mealRows = recipes.flatMap((recipe) =>
  variants.map((variant) => {
    const composition = recipe.ingredients.map(
      ([code, amount]) => [code, round2(amount * variant.scale)] as [string, number],
    );
    const nutrient = (field: 'protein' | 'carbs' | 'fat' | 'fiber') =>
      composition.reduce((sum, [code, amount]) => {
        const ingredient = byCode.get(code);
        if (!ingredient) throw new Error(`Unknown ingredient in recipe: ${code}`);
        return sum + (ingredient[field] * amount) / 100;
      }, 0);
    const proteinG = round2(nutrient('protein'));
    const carbsG = round2(nutrient('carbs'));
    const fatG = round2(nutrient('fat'));
    const fiberG = round2(nutrient('fiber'));
    // Keep the same order of rounding as the PostgreSQL denormalization trigger.
    const calories = Math.round(
      composition.reduce((sum, [code, amount]) => {
        const ingredient = byCode.get(code)!;
        return sum + (caloriesOf(ingredient) * amount) / 100;
      }, 0),
    );
    const recipeIngredients = composition.map(([code]) => byCode.get(code)!);
    const flags = (flag: string) =>
      recipeIngredients.every((ingredient) => ingredient.flags.includes(flag));
    const dietTags: string[] = [];
    if (flags('v')) dietTags.push('VEGETARIAN');
    if (flags('n')) dietTags.push('VEGAN');
    if (flags('g')) dietTags.push('GLUTEN_FREE');
    if (flags('l')) dietTags.push('LACTOSE_FREE');
    if (flags('k') && (carbsG * 4) / calories <= 0.2) dietTags.push('KETO');
    const allergens = [
      ...new Set(recipeIngredients.flatMap((ingredient) => ingredient.allergens)),
    ].sort();
    const weightG = Math.round(composition.reduce((sum, [, amount]) => sum + amount, 0));
    const name = `${recipe.name} - ${variant.suffix}`;
    return {
      slug: slugify(name),
      recipeKey: slugify(recipe.name),
      portionLabel: variant.suffix,
      name,
      description: `${recipe.name} w porcji ${variant.suffix}; wartości wyliczone ze składu i gramatury.`,
      category: recipe.category,
      pricePln: Math.max(800, Math.min(3500, Math.round(recipe.basePrice * variant.priceScale))),
      weightG,
      calories,
      proteinG,
      carbsG,
      fatG,
      fiberG,
      prepTimeMin: Math.round(10 + weightG / 25),
      dietTags,
      allergens,
      composition,
    };
  }),
);

if (ingredients.length < 190)
  throw new Error(`Expected about 200 ingredients, got ${ingredients.length}`);
if (mealRows.length < 160) throw new Error(`Expected at least 160 meals, got ${mealRows.length}`);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDirectory = path.join(root, 'data');
mkdirSync(dataDirectory, { recursive: true });

const ingredientHeader = [
  'code',
  'name',
  'caloriesPer100g',
  'proteinPer100g',
  'carbsPer100g',
  'fatPer100g',
  'fiberPer100g',
  'source',
  'sourceRef',
];
const ingredientCsv = [
  ingredientHeader.join(','),
  ...ingredients.map((ingredient) =>
    [
      ingredient.code,
      ingredient.name,
      caloriesOf(ingredient),
      ingredient.protein,
      ingredient.carbs,
      ingredient.fat,
      ingredient.fiber,
      'USDA FoodData Central - generic reference, normalized 4/4/9',
      `food search: ${ingredient.name}`,
    ]
      .map(quote)
      .join(','),
  ),
].join('\n');

const mealHeader = [
  'slug',
  'recipeKey',
  'portionLabel',
  'name',
  'description',
  'category',
  'pricePln',
  'weightG',
  'calories',
  'proteinG',
  'carbsG',
  'fatG',
  'fiberG',
  'prepTimeMin',
  'dietTags',
  'allergens',
  'ingredients',
  'source',
  'sourceUrl',
  'isAvailable',
];
const mealCsv = [
  mealHeader.join(','),
  ...mealRows.map((meal) =>
    [
      meal.slug,
      meal.recipeKey,
      meal.portionLabel,
      meal.name,
      meal.description,
      meal.category,
      meal.pricePln,
      meal.weightG,
      meal.calories,
      meal.proteinG,
      meal.carbsG,
      meal.fatG,
      meal.fiberG,
      meal.prepTimeMin,
      meal.dietTags.join(';'),
      meal.allergens.join(';'),
      meal.composition.map(([code, amount]) => `${code}:${amount}`).join('|'),
      'NutriPlan recipe; nutrients calculated from USDA FDC reference ingredients',
      'https://fdc.nal.usda.gov/data-documentation/',
      'true',
    ]
      .map(quote)
      .join(','),
  ),
].join('\n');

writeFileSync(path.join(dataDirectory, 'ingredients.csv'), `${ingredientCsv}\n`);
writeFileSync(path.join(dataDirectory, 'meals.csv'), `${mealCsv}\n`);

interface WitnessProfile {
  name: string;
  targetCalories: number;
  targetProteinG: number;
  targetFatG: number;
  weeklyBudgetPln: number;
  requiredDietTags: string[];
  excludedAllergens: Allergen[];
}

const witnessProfiles: WitnessProfile[] = [
  {
    name: 'redukcja_1800',
    targetCalories: 1800,
    targetProteinG: 105,
    targetFatG: 70,
    weeklyBudgetPln: 65_000,
    requiredDietTags: [],
    excludedAllergens: [],
  },
  {
    name: 'utrzymanie_2200',
    targetCalories: 2200,
    targetProteinG: 120,
    targetFatG: 85,
    weeklyBudgetPln: 75_000,
    requiredDietTags: [],
    excludedAllergens: [],
  },
  {
    name: 'masa_2900',
    targetCalories: 2900,
    targetProteinG: 145,
    targetFatG: 115,
    weeklyBudgetPln: 90_000,
    requiredDietTags: [],
    excludedAllergens: [],
  },
  {
    name: 'wegetarianski_2100',
    targetCalories: 2100,
    targetProteinG: 90,
    targetFatG: 90,
    weeklyBudgetPln: 75_000,
    requiredDietTags: ['VEGETARIAN'],
    excludedAllergens: [],
  },
  {
    name: 'weganski_bezglutenowy_2000',
    targetCalories: 2000,
    targetProteinG: 70,
    targetFatG: 90,
    weeklyBudgetPln: 75_000,
    requiredDietTags: ['VEGAN', 'GLUTEN_FREE'],
    excludedAllergens: ['GLUTEN', 'MILK', 'EGGS'],
  },
];

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function buildWitness(profile: WitnessProfile, profileIndex: number) {
  const eligible = mealRows.filter(
    (meal) =>
      profile.requiredDietTags.every((tag) => meal.dietTags.includes(tag)) &&
      profile.excludedAllergens.every((code) => !meal.allergens.includes(code)),
  );
  const categories: Category[] = ['BREAKFAST', 'SECOND_BREAKFAST', 'LUNCH', 'SNACK', 'DINNER'];

  for (let restart = 0; restart < 40; restart += 1) {
    const random = seededRandom(10_000 + profileIndex * 1_000 + restart);
    const uses = new Map<string, number>();
    const days: Array<{
      day: number;
      mealSlugs: string[];
      calories: number;
      proteinG: number;
      fatG: number;
      costPln: number;
    }> = [];
    let spent = 0;

    for (let day = 1; day <= 7; day += 1) {
      let best:
        | {
            meals: typeof mealRows;
            calories: number;
            proteinG: number;
            fatG: number;
            costPln: number;
            score: number;
          }
        | undefined;
      for (let attempt = 0; attempt < 40_000; attempt += 1) {
        const chosen = categories.map((category) => {
          const options = eligible.filter(
            (meal) => meal.category === category && (uses.get(meal.slug) ?? 0) < 2,
          );
          return options[Math.floor(random() * options.length)];
        });
        if (chosen.some((meal) => !meal)) continue;
        const calories = chosen.reduce((sum, meal) => sum + meal.calories, 0);
        const proteinG = round2(chosen.reduce((sum, meal) => sum + meal.proteinG, 0));
        const fatG = round2(chosen.reduce((sum, meal) => sum + meal.fatG, 0));
        const costPln = chosen.reduce((sum, meal) => sum + meal.pricePln, 0);
        if (calories < profile.targetCalories * 0.92 || calories > profile.targetCalories * 1.08)
          continue;
        if (proteinG < profile.targetProteinG * 0.85) continue;
        if (fatG > profile.targetFatG * 1.15) continue;
        if (spent + costPln > profile.weeklyBudgetPln) continue;
        const repeated = chosen.reduce((sum, meal) => sum + (uses.get(meal.slug) ?? 0), 0);
        const score =
          Math.abs(calories - profile.targetCalories) +
          (costPln / profile.weeklyBudgetPln) * 200 +
          repeated * 150;
        if (!best || score < best.score) {
          best = { meals: chosen, calories, proteinG, fatG, costPln, score };
        }
      }
      if (!best) break;
      for (const meal of best.meals) uses.set(meal.slug, (uses.get(meal.slug) ?? 0) + 1);
      spent += best.costPln;
      days.push({
        day,
        mealSlugs: best.meals.map((meal) => meal.slug),
        calories: best.calories,
        proteinG: best.proteinG,
        fatG: best.fatG,
        costPln: best.costPln,
      });
    }
    if (days.length === 7 && spent <= profile.weeklyBudgetPln) {
      return { ...profile, days, totalCostPln: spent };
    }
  }
  throw new Error(`Could not construct witness plan for ${profile.name}`);
}

const minimumMealPrice = Math.min(...mealRows.map(({ pricePln }) => pricePln));
const witnesses = {
  rules: {
    days: 7,
    slotsPerDay: 5,
    calorieCorridorPct: 8,
    minimumProteinFactor: 0.85,
    maximumFatFactor: 1.15,
    maximumMealRepeats: 2,
  },
  plans: witnessProfiles.map(buildWitness),
  infeasibleBudgetProof: {
    mealsRequired: 35,
    minimumMealPrice,
    lowerBoundPln: 35 * minimumMealPrice,
    exampleBudgetPln: 35 * minimumMealPrice - 1,
  },
};
writeFileSync(
  path.join(dataDirectory, 'witness-plans.json'),
  `${JSON.stringify(witnesses, null, 2)}\n`,
);

const summary = mealRows.reduce<Record<string, number>>((counts, meal) => {
  counts[meal.category] = (counts[meal.category] ?? 0) + 1;
  return counts;
}, {});
console.log(
  JSON.stringify(
    { ingredients: ingredients.length, meals: mealRows.length, categories: summary },
    null,
    2,
  ),
);
