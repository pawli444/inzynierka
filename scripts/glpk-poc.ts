import GLPK, { type LP } from 'glpk.js/node';

const glpk = await GLPK();
const meals = [
  { id: 'small', calories: 400, cost: 5 },
  { id: 'medium', calories: 600, cost: 7 },
  { id: 'large', calories: 900, cost: 14 },
];
const days = [1, 2];
const variable = (mealId: string, day: number) => `x_${mealId}_${day}`;

const problem: LP = {
  name: 'three_meals_two_days_poc',
  objective: {
    direction: glpk.GLP_MIN,
    name: 'cost',
    vars: days.flatMap((day) =>
      meals.map((meal) => ({ name: variable(meal.id, day), coef: meal.cost })),
    ),
  },
  subjectTo: days.flatMap((day) => [
    {
      name: `one_meal_day_${day}`,
      vars: meals.map((meal) => ({ name: variable(meal.id, day), coef: 1 })),
      bnds: { type: glpk.GLP_FX, lb: 1, ub: 1 },
    },
    {
      name: `minimum_calories_day_${day}`,
      vars: meals.map((meal) => ({
        name: variable(meal.id, day),
        coef: meal.calories,
      })),
      bnds: { type: glpk.GLP_LO, lb: 500, ub: 0 },
    },
  ]),
  binaries: days.flatMap((day) => meals.map((meal) => variable(meal.id, day))),
};

const solved = await glpk.solve(problem, {
  msglev: glpk.GLP_MSG_OFF,
  presol: true,
  tmlim: 2,
});
if (solved.result.status !== glpk.GLP_OPT || solved.result.z !== 14) {
  throw new Error(`Unexpected POC result: ${JSON.stringify(solved.result)}`);
}
const selected = Object.entries(solved.result.vars)
  .filter(([, value]) => value > 0.5)
  .map(([name]) => name);
console.log(
  JSON.stringify(
    {
      glpkVersion: glpk.version,
      status: 'OPTIMAL',
      objective: solved.result.z,
      selected,
    },
    null,
    2,
  ),
);
