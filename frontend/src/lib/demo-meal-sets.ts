import type { orderMealSlots } from '@nutriplan/contracts';

type MealSlot = (typeof orderMealSlots)[number];

interface DemoMealSet {
  slug: string;
  name: string;
  tone: 'tomato' | 'sun' | 'mint';
  summary: string;
  image: string;
  dayPricePln?: number;
  catalogDay?: Record<MealSlot, string>;
  menu: string;
  meals: Record<MealSlot, string>;
}

export const demoMealSets: readonly DemoMealSet[] = [
  {
    slug: 'keto-fusion',
    name: 'Keto Fusion',
    tone: 'tomato',
    summary: 'Imbir, sezam i sos miso. Zestaw dla fanów wyrazistych smaków.',
    image: '/images/set-fusion.webp',
    dayPricePln: 4990,
    menu: '/menu?category=LUNCH&dietTags=KETO',
    meals: {
      BREAKFAST: 'Omlet z pieczarkami i szczypiorkiem',
      SECOND_BREAKFAST: 'Pasta jajeczna z ogórkiem i koperkiem',
      LUNCH: 'Łosoś miso z kalafiorowym ryżem i sezamem',
      SNACK: 'Krem kakaowy z malinami',
      DINNER: 'Kurczak imbirowy z pieczonymi warzywami',
    },
  },
  {
    slug: 'ladies-vibes',
    name: 'Ladies Vibes',
    tone: 'sun',
    summary: 'Owocowy poranek, cytrynowy obiad i deser z jagodami.',
    image: '/images/set-vibes.webp',
    dayPricePln: 4590,
    menu: '/menu?category=SNACK',
    meals: {
      BREAKFAST: 'Owsianka z pieczonym jabłkiem i cynamonem',
      SECOND_BREAKFAST: 'Wrap z hummusem i chrupiącymi warzywami',
      LUNCH: 'Cytrynowy kurczak z kaszą bulgur',
      SNACK: 'Jogurt z jagodami i pistacjami',
      DINNER: 'Sałatka z gruszką, fetą i orzechami',
    },
  },
  {
    slug: 'types-of-vege',
    name: 'Types of Vege',
    tone: 'mint',
    summary: 'Wegetariański dzień z bakłażanem, hummusem i zupą z soczewicy.',
    image: '/images/set-vege.webp',
    catalogDay: {
      BREAKFAST: 'gryczanka-z-jab-kiem-i-orzechami-lekka',
      SECOND_BREAKFAST: 'jab-ko-z-mas-em-orzechowym-klasyczna',
      LUNCH: 'bak-azan-z-mozzarella-i-ryzem-lekka',
      SNACK: 'warzywa-z-hummusem-sycaca',
      DINNER: 'zupa-soczewicowa-z-ryzem-sycaca',
    },
    menu: '/menu?dietTags=VEGETARIAN',
    meals: {
      BREAKFAST: 'Gryczanka z jabłkiem i orzechami',
      SECOND_BREAKFAST: 'Jabłko z masłem orzechowym',
      LUNCH: 'Bakłażan z mozzarellą i ryżem',
      SNACK: 'Warzywa z hummusem',
      DINNER: 'Zupa soczewicowa z ryżem',
    },
  },
];
