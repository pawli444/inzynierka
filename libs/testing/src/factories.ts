import { randomUUID } from 'node:crypto';
import type { Sex, ActivityLevel, NutritionGoal } from '@nutriplan/contracts';
import {
  MEAL_SLOTS,
  type CandidateMeal,
  type MealPlanCandidate,
} from '../../../services/recommendations-service/src/domain/types.ts';

export function userFactory(overrides: Partial<ReturnType<typeof userDefaults>> = {}) {
  return { ...userDefaults(), ...overrides };
}
function userDefaults() {
  const id: string = randomUUID();
  return {
    id,
    email: `${id}@example.test`,
    firstName: 'Jan',
    lastName: 'Testowy',
    role: 'CLIENT' as 'CLIENT' | 'ADMIN' | 'COURIER',
    emailVerified: false,
    isActive: true,
  };
}
export function profileFactory(overrides: Partial<ReturnType<typeof profileDefaults>> = {}) {
  return { ...profileDefaults(), ...overrides };
}
function profileDefaults() {
  return {
    userId: randomUUID() as string,
    sex: 'MALE' as Sex,
    birthDate: '1995-06-15',
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'MODERATE' as ActivityLevel,
    goal: 'MAINTENANCE' as NutritionGoal,
    targetCalories: 2000,
    targetProteinG: 100,
    targetCarbsG: 250,
    targetFatG: 50,
    weeklyBudgetPln: 70000,
    excludedAllergens: [] as string[],
  };
}
export function mealFactory(overrides: Partial<CandidateMeal> = {}): CandidateMeal {
  return {
    id: randomUUID() as string,
    name: 'Posiłek testowy',
    category: 'LUNCH',
    pricePln: 1000,
    calories: 400,
    proteinG: 20,
    carbsG: 50,
    fatG: 10,
    allergenCodes: [],
    dietTags: [],
    ingredientCodes: [],
    isAvailable: true,
    version: 1,
    ...overrides,
  };
}
/** Four meals per category, each used at most twice over seven days. */
export function planFactory(): MealPlanCandidate {
  const meals = MEAL_SLOTS.map((category) =>
    Array.from({ length: 4 }, () => mealFactory({ category })),
  );
  return {
    days: Array.from({ length: 7 }, (_, index) => ({
      day: index + 1,
      items: MEAL_SLOTS.map((slot, category) => ({
        slot,
        meal: structuredClone(meals[category][index % 4]),
      })),
    })),
  };
}
export function orderFactory(overrides: Partial<ReturnType<typeof orderDefaults>> = {}) {
  return { ...orderDefaults(), ...overrides };
}
function orderDefaults() {
  return {
    id: randomUUID() as string,
    orderNumber: `TEST-${randomUUID()}`,
    userId: randomUUID() as string,
    mealPlanId: randomUUID() as string,
    idempotencyKey: randomUUID() as string,
    requestHash: 'test-request',
    status: 'PENDING_PAYMENT' as const,
    subtotalPln: 35000,
    totalPln: 35000,
    currency: 'PLN',
    startDate: new Date('2030-01-07T00:00:00Z'),
    endDate: new Date('2030-01-13T00:00:00Z'),
    checkoutStartedAt: new Date('2030-01-01T00:00:00Z'),
    addressSnapshot: { street: 'Testowa 1', city: 'Warszawa', postalCode: '00-001' },
    offerSnapshot: { source: 'isolated-test' },
  };
}
