import axios from 'axios';
import { z } from 'zod';
import { orderMealSlots } from '@nutriplan/contracts';
import { categoryLabels, pln } from '../api/meals';

const pool = z.object({
  minimumPerCategory: z.int().positive(),
  categories: z
    .array(z.object({ category: z.enum(orderMealSlots), available: z.int().nonnegative() }))
    .nonempty(),
});
const budget = z.object({
  minimumBudgetPln: z.int().nonnegative(),
  weeklyBudgetPln: z.int().nonnegative(),
});

export function planDiagnostic(error: unknown) {
  if (!axios.isAxiosError(error)) return;
  const failure = error.response?.data?.error;
  switch (failure?.code) {
    case 'INSUFFICIENT_MEALS': {
      const result = pool.safeParse(failure.details);
      if (!result.success)
        return 'W menu brakuje porcji zgodnych z profilem. Sprawdź dostępne dania.';
      const shortages = result.data.categories
        .map(
          ({ category, available }) =>
            `${categoryLabels[category]}: ${available} z ${result.data.minimumPerCategory}`,
        )
        .join(', ');
      return `Za mało różnych porcji, aby ułożyć siedem dni. Dostępne i wymagane: ${shortages}. Zachowaj wykluczenia alergenów.`;
    }
    case 'BUDGET_TOO_LOW': {
      const result = budget.safeParse(failure.details);
      if (!result.success) return 'Ceny dostępnych porcji przekraczają budżet tygodnia.';
      return `Budżet tygodnia wynosi ${pln(result.data.weeklyBudgetPln)}. Najtańsze dostępne porcje przy limicie powtórzeń kosztują co najmniej ${pln(result.data.minimumBudgetPln)}. Spełnienie pozostałych warunków może wymagać wyższej kwoty.`;
    }
    case 'CALORIE_TARGET_UNREACHABLE':
      return 'Przy obecnym menu nie można połączyć pięciu posiłków w dzień zgodny z zakresem energii zapisanym w profilu.';
    case 'PLAN_STALE':
      return 'Menu lub profil zmieniły się. Wygeneruj nowy plan i sprawdź aktualne porcje przed zamówieniem.';
    case 'OPTIMIZER_TIMEOUT':
      return 'Obliczenia trwały zbyt długo. Możesz ponowić próbę z tym samym wyborem.';
  }
}
