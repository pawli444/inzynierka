import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';

export interface MenuSnapshot {
  menuVersion: number;
  meals: Array<Record<string, unknown>>;
}

export async function loadMenuSnapshot(
  db: PrismaClient,
  availableOnly = true,
): Promise<MenuSnapshot> {
  const rows = await db.$queryRaw<Array<{ snapshot: MenuSnapshot }>>(Prisma.sql`
    SELECT jsonb_build_object(
      'menuVersion', state."version",
      'meals', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', meal."id",
            'slug', meal."slug",
            'name', meal."name",
            'description', meal."description",
            'category', meal."category",
            'pricePln', meal."pricePln",
            'weightG', meal."weightG",
            'calories', meal."calories",
            'proteinG', meal."proteinG",
            'carbsG', meal."carbsG",
            'fatG', meal."fatG",
            'fiberG', meal."fiberG",
            'isAvailable', meal."isAvailable",
            'version', meal."version",
            'prepTimeMin', meal."prepTimeMin",
            'dietTags', meal."dietTags",
            'ingredients', COALESCE((
              SELECT jsonb_agg(
                jsonb_build_object(
                  'id', ingredient."id",
                  'code', ingredient."code",
                  'name', ingredient."name",
                  'amountG', composition."amountG"
                ) ORDER BY ingredient."name"
              )
              FROM "MealIngredient" composition
              JOIN "Ingredient" ingredient ON ingredient."id" = composition."ingredientId"
              WHERE composition."mealId" = meal."id"
            ), '[]'::jsonb),
            'allergens', COALESCE((
              SELECT jsonb_agg(allergen."code" ORDER BY allergen."code")
              FROM "MealAllergen" relation
              JOIN "Allergen" allergen ON allergen."id" = relation."allergenId"
              WHERE relation."mealId" = meal."id"
            ), '[]'::jsonb)
          ) ORDER BY meal."category", meal."name"
        )
        FROM "Meal" meal
        WHERE (${availableOnly}::boolean = false OR meal."isAvailable" = true)
      ), '[]'::jsonb)
    ) AS snapshot
    FROM "MenuState" state
    WHERE state."id" = 1
  `);
  const snapshot = rows[0]?.snapshot;
  if (!snapshot) throw new Error('MenuState singleton is missing');
  return snapshot;
}

export async function getMenuVersion(db: PrismaClient): Promise<number> {
  const state = await db.menuState.findUnique({ where: { id: 1 }, select: { version: true } });
  if (!state) throw new Error('MenuState singleton is missing');
  return state.version;
}
