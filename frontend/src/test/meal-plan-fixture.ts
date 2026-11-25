import { orderMealSlots } from '@nutriplan/contracts';
import type { PlanBundle } from '../api/meal-plans';
export function mealPlanFixture(): PlanBundle {
  const weekStart = '2030-01-15T00:00:00.000Z';
  return {
    plan: {
      id: '00000000-0000-4000-8000-000000000010',
      status: 'DRAFT',
      editRevision: 0,
      weekStart,
      feasible: true,
      targetCalories: 2000,
      totalCostPln: 35000,
      days: Array.from({ length: 7 }, (_, day) => ({
        dayOfWeek: day + 1,
        date: new Date(Date.parse(weekStart) + day * 86400000).toISOString(),
        calories: 2000,
        proteinG: 125,
        carbsG: 250,
        fatG: 55,
        items: orderMealSlots.map((slot, index) => ({
          id: `00000000-0000-4000-8000-${String(day * 5 + index + 300).padStart(12, '0')}`,
          isLocked: false,
          slot,
          mealId: `00000000-0000-4000-8000-${String(day * 5 + index + 100).padStart(12, '0')}`,
          mealName: `Posiłek ${day + 1}-${index + 1}`,
          pricePln: 1000,
          calories: 400,
          proteinG: 25,
          carbsG: 50,
          fatG: 11,
        })),
      })),
    },
    explanation: {
      feasible: true,
      constraintViolations: [],
      targets: { calories: 2000, proteinG: 125, carbsG: 250, fatG: 55 },
      totalCostPln: 35000,
      weeklyBudgetPln: 70000,
      uniqueMeals: 35,
      days: Array.from({ length: 7 }, (_, i) => ({
        day: i + 1,
        costPln: 5000,
        calories: 2000,
        proteinG: 125,
        carbsG: 250,
        fatG: 55,
      })),
    },
  };
}
