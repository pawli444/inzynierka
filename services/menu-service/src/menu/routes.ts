import { z } from 'zod';
import { timingSafeEqual } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import {
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  authenticate,
  allowBodyFields,
  requireRole,
} from '@nutriplan/common';
import { ALLERGENS, DIET_TYPES } from '@nutriplan/contracts';
import type { MenuConfig } from '../config/env.ts';
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';
import { getCachedMenuSnapshot, invalidateMenuCache } from './cache.ts';
import { createMeal, setMealAvailability, softDeleteMeal, updateMeal } from './catalog.ts';
import { importMealsCsv, previewMealsCsv } from './importer.ts';
import { getMenuVersion } from './snapshot.ts';
import { mealRelations, serializeMeal } from './serializer.ts';
import { MEAL_CATEGORIES } from './validation.ts';

const asyncHandler =
  (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    void handler(req, res).catch(next);
  };

function singleQueryValue(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new ValidationError(`${name} must be a single value`);
  return value;
}

function integerQuery(
  value: unknown,
  name: string,
  { min, max }: { min: number; max: number },
): number | undefined {
  const raw = singleQueryValue(value, name);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function numberQuery(value: unknown, name: string, min: number, max: number) {
  const raw = singleQueryValue(value, name);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${name} must be a number between ${min} and ${max}`);
  }
  return parsed;
}

function enumList<T extends string>(value: unknown, name: string, allowed: readonly T[]): T[] {
  const raw = singleQueryValue(value, name);
  if (!raw) return [];
  const parsed = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const allowedSet = new Set<string>(allowed);
  const invalid = parsed.filter((item) => !allowedSet.has(item));
  if (invalid.length) throw new ValidationError(`Invalid ${name}`, { values: invalid });
  return [...new Set(parsed)] as T[];
}

function serviceAuthentication(serviceToken: string): RequestHandler {
  return (req, _res, next) => {
    const supplied = req.get('X-Service-Token') ?? '';
    const expectedBuffer = Buffer.from(serviceToken);
    const suppliedBuffer = Buffer.from(supplied);
    if (
      expectedBuffer.length !== suppliedBuffer.length ||
      !timingSafeEqual(expectedBuffer, suppliedBuffer)
    ) {
      return next(new UnauthorizedError('Valid service token required'));
    }
    return next();
  };
}

function parseAvailable(value: unknown): boolean {
  const raw = singleQueryValue(value, 'available');
  if (raw === undefined || raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ValidationError('available must be true or false');
}

async function invalidate(redis: Redis, logger: Pick<Logger, 'warn'>) {
  await invalidateMenuCache(redis, logger);
}

export function createMenuRouter({
  db,
  redis,
  config,
  logger,
}: {
  db: PrismaClient;
  redis: Redis;
  config: Pick<MenuConfig, 'jwtSecret' | 'serviceToken' | 'snapshotTtlSeconds'>;
  logger: Pick<Logger, 'warn'>;
}): Router {
  const router = Router();
  const requireAdminToken = authenticate({ secret: config.jwtSecret });

  router.use('/api/v1/admin/meals', requireAdminToken, requireRole('ADMIN'));

  router.get(
    '/api/v1/admin/meals',
    asyncHandler(async (req, res) => {
      const page = integerQuery(req.query.page, 'page', { min: 1, max: 100000 }) ?? 1;
      const limit = integerQuery(req.query.limit, 'limit', { min: 1, max: 100 }) ?? 20;
      const q = singleQueryValue(req.query.q, 'q')?.trim();
      if (q && q.length > 100) throw new ValidationError('Search too long');
      const available = singleQueryValue(req.query.available, 'available');
      if (available !== undefined && !['true', 'false'].includes(available))
        throw new ValidationError('Invalid availability');
      const where: Prisma.MealWhereInput = {
        ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}),
        ...(available === undefined ? {} : { isAvailable: available === 'true' }),
      };
      const [meals, total] = await db.$transaction([
        db.meal.findMany({
          where,
          include: mealRelations,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
        db.meal.count({ where }),
      ]);
      res.json({
        data: meals.map(serializeMeal),
        meta: { page, total, totalPages: Math.ceil(total / limit) },
      });
    }),
  );
  router.get(
    '/api/v1/admin/meals/dictionaries',
    asyncHandler(async (_req, res) => {
      const [ingredients, allergens] = await Promise.all([
        db.ingredient.findMany({
          orderBy: { name: 'asc' },
          select: {
            code: true,
            name: true,
            caloriesPer100g: true,
            proteinPer100g: true,
            carbsPer100g: true,
            fatPer100g: true,
            fiberPer100g: true,
          },
        }),
        db.allergen.findMany({ orderBy: { code: 'asc' }, select: { code: true, name: true } }),
      ]);
      res.json({
        data: {
          ingredients: ingredients.map((item) => ({
            ...item,
            proteinPer100g: Number(item.proteinPer100g),
            carbsPer100g: Number(item.carbsPer100g),
            fatPer100g: Number(item.fatPer100g),
            fiberPer100g: Number(item.fiberPer100g ?? 0),
          })),
          allergens,
        },
      });
    }),
  );
  router.post(
    '/api/v1/admin/meals/import/preview',
    asyncHandler(async (req, res) => {
      const input = z
        .object({ csv: z.string().trim().min(1) })
        .strict()
        .safeParse(req.body);
      if (!input.success) throw new ValidationError('Podaj wyłącznie treść CSV.');
      const csv = input.data.csv;
      if (typeof csv !== 'string' || !csv.trim()) throw new ValidationError('Podaj plik CSV.');
      res.json(await previewMealsCsv(db, csv));
    }),
  );

  router.post(
    '/api/v1/admin/meals/import',
    asyncHandler(async (req, res) => {
      const input = z
        .union([z.string().min(1), z.object({ csv: z.string().min(1) }).strict()])
        .safeParse(req.body);
      if (!input.success)
        throw new ValidationError('Podaj CSV jako text/csv lub obiekt zawierający wyłącznie csv.');
      const csv = typeof input.data === 'string' ? input.data : input.data.csv;
      if (typeof csv !== 'string' || !csv.trim()) {
        throw new ValidationError('Send CSV as text/csv or as a JSON { csv } string');
      }
      const report = await importMealsCsv(db, csv);
      if (report.imported > 0) await invalidate(redis, logger);
      res.status(200).json(report);
    }),
  );

  router.patch(
    '/api/v1/admin/meals/availability',
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({ ids: z.array(z.uuid()).min(1).max(500), isAvailable: z.boolean() })
        .strict()
        .safeParse(req.body);
      if (!parsed.success)
        throw new ValidationError('Podaj 1–500 identyfikatorów UUID i isAvailable.');
      const body = parsed.data,
        ids = [...new Set(body.ids)];
      const result = await db.$transaction(async (tx) => {
        const found = await tx.meal.count({ where: { id: { in: ids } } });
        if (found !== ids.length) throw new NotFoundError('At least one meal was not found');
        return tx.meal.updateMany({
          where: { id: { in: ids } },
          data: { isAvailable: body.isAvailable as boolean },
        });
      });
      await invalidate(redis, logger);
      res.status(200).json({ updated: result.count });
    }),
  );

  router.post(
    '/api/v1/admin/meals',
    asyncHandler(async (req, res) => {
      const meal = await createMeal(db, req.body);
      await invalidate(redis, logger);
      res.status(201).json({ data: meal });
    }),
  );

  router.patch(
    '/api/v1/admin/meals/:id',
    asyncHandler(async (req, res) => {
      const meal = await updateMeal(db, req.params.id, req.body);
      await invalidate(redis, logger);
      res.status(200).json({ data: meal });
    }),
  );

  router.patch(
    '/api/v1/admin/meals/:id/availability',
    asyncHandler(async (req, res) => {
      if (!z.object({ isAvailable: z.boolean() }).strict().safeParse(req.body).success) {
        throw new ValidationError('isAvailable must be a boolean');
      }
      const meal = await setMealAvailability(db, req.params.id, req.body.isAvailable);
      await invalidate(redis, logger);
      res.status(200).json({ data: meal });
    }),
  );

  router.delete(
    '/api/v1/admin/meals/:id',
    allowBodyFields(),
    asyncHandler(async (req, res) => {
      await softDeleteMeal(db, req.params.id);
      await invalidate(redis, logger);
      res.status(204).send();
    }),
  );

  router.get(
    '/api/v1/meals/categories',
    asyncHandler(async (_req, res) => {
      res.status(200).json({ data: MEAL_CATEGORIES });
    }),
  );

  router.get(
    '/api/v1/meals/allergens',
    asyncHandler(async (_req, res) => {
      const allergens = await db.allergen.findMany({ orderBy: { code: 'asc' } });
      res.status(200).json({ data: allergens });
    }),
  );

  router.get(
    '/api/v1/meals/search',
    asyncHandler(async (req, res) => {
      const q = singleQueryValue(req.query.q, 'q')?.trim();
      if (!q || q.length < 2 || q.length > 100) {
        throw new ValidationError('q must contain between 2 and 100 characters');
      }
      const limit = integerQuery(req.query.limit, 'limit', { min: 1, max: 50 }) ?? 20;
      const matches = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        WITH search_query AS (
          SELECT plainto_tsquery('simple', ${q}) AS value
        )
        SELECT meal."id",
          ts_rank(
            to_tsvector('simple', coalesce(meal."name", '') || ' ' || coalesce(meal."description", '')),
            search_query.value
          ) + CASE WHEN EXISTS (
            SELECT 1
            FROM "MealIngredient" composition
            JOIN "Ingredient" ingredient ON ingredient."id" = composition."ingredientId"
            WHERE composition."mealId" = meal."id"
              AND to_tsvector('simple', ingredient."name") @@ search_query.value
          ) THEN 1 ELSE 0 END AS rank
        FROM "Meal" meal
        CROSS JOIN search_query
        WHERE meal."isAvailable" = true
          AND (
            to_tsvector('simple', coalesce(meal."name", '') || ' ' || coalesce(meal."description", '')) @@ search_query.value
            OR EXISTS (
              SELECT 1
              FROM "MealIngredient" composition
              JOIN "Ingredient" ingredient ON ingredient."id" = composition."ingredientId"
              WHERE composition."mealId" = meal."id"
                AND to_tsvector('simple', ingredient."name") @@ search_query.value
            )
          )
        ORDER BY rank DESC, meal."name" ASC
        LIMIT ${limit}
      `);
      if (!matches.length) return res.status(200).json({ data: [] });
      const meals = await db.meal.findMany({
        where: { id: { in: matches.map(({ id }) => id) } },
        include: mealRelations,
      });
      const position = new Map(matches.map(({ id }, index) => [id, index]));
      meals.sort((left, right) => position.get(left.id)! - position.get(right.id)!);
      return res.status(200).json({ data: meals.map(serializeMeal) });
    }),
  );

  router.get(
    '/api/v1/meals',
    asyncHandler(async (req, res) => {
      const page = integerQuery(req.query.page, 'page', { min: 1, max: 100_000 }) ?? 1;
      const limit = integerQuery(req.query.limit, 'limit', { min: 1, max: 100 }) ?? 20;
      const search = singleQueryValue(req.query.q, 'q')?.trim();
      if (search !== undefined && (!search.length || search.length > 100))
        throw new ValidationError('q must contain between 1 and 100 characters');
      const maxCalories = integerQuery(req.query.maxCalories, 'maxCalories', {
        min: 50,
        max: 1500,
      });
      const minProtein = numberQuery(req.query.minProtein, 'minProtein', 0, 999.99);
      const maxPrice = integerQuery(req.query.maxPrice, 'maxPrice', { min: 1, max: 1_000_000 });
      const categories = enumList(req.query.category, 'category', MEAL_CATEGORIES);
      if (categories.length > 1) throw new ValidationError('category accepts one value');
      const dietTags = enumList(req.query.dietTags, 'dietTags', DIET_TYPES);
      const excludedAllergens = enumList(req.query.excludeAllergens, 'excludeAllergens', ALLERGENS);
      const sort = singleQueryValue(req.query.sort, 'sort') ?? 'name';
      const order = singleQueryValue(req.query.order, 'order') ?? 'asc';
      const sortFields = { price: 'pricePln', calories: 'calories', name: 'name' } as const;
      if (!(sort in sortFields)) throw new ValidationError('sort must be price, calories, or name');
      if (order !== 'asc' && order !== 'desc')
        throw new ValidationError('order must be asc or desc');

      const where: Prisma.MealWhereInput = {
        isAvailable: true,
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
                {
                  ingredients: {
                    some: { ingredient: { name: { contains: search, mode: 'insensitive' } } },
                  },
                },
              ],
            }
          : {}),
        ...(categories[0] ? { category: categories[0] } : {}),
        ...(maxCalories === undefined ? {} : { calories: { lte: maxCalories } }),
        ...(minProtein === undefined ? {} : { proteinG: { gte: minProtein } }),
        ...(maxPrice === undefined ? {} : { pricePln: { lte: maxPrice } }),
        ...(dietTags.length ? { dietTags: { hasEvery: dietTags } } : {}),
        ...(excludedAllergens.length
          ? { allergens: { none: { allergen: { code: { in: excludedAllergens } } } } }
          : {}),
      };
      const groupBy = singleQueryValue(req.query.groupBy, 'groupBy');
      if (groupBy !== undefined && groupBy !== 'recipe')
        throw new ValidationError('groupBy must be recipe');
      const orderBy: Prisma.MealOrderByWithRelationInput[] = [
        { [sortFields[sort as keyof typeof sortFields]]: order },
        { id: 'asc' },
      ];
      if (groupBy === 'recipe') {
        const result = await db.$transaction(
          async (tx) => {
            // Page recipes after filtering portions. Load ingredient lists only for this page.
            const matches = await tx.meal.findMany({
              where,
              orderBy,
              select: { id: true, category: true, recipeKey: true },
            });
            const groups = new Map<string, string[]>();
            for (const meal of matches) {
              const key = meal.recipeKey ? meal.category + ':' + meal.recipeKey : meal.id;
              const group = groups.get(key);
              if (group) group.push(meal.id);
              else groups.set(key, [meal.id]);
            }
            const pageGroups = Array.from(groups).slice((page - 1) * limit, page * limit);
            const portions = await tx.meal.findMany({
              where: { id: { in: pageGroups.flatMap(([, ids]) => ids) } },
              include: mealRelations,
            });
            const byId = new Map(portions.map((meal) => [meal.id, serializeMeal(meal)]));
            return {
              data: pageGroups.map(([key, ids]) => ({
                key,
                portions: ids.map((id) => byId.get(id)!),
              })),
              meta: { page, limit, total: groups.size, totalPages: Math.ceil(groups.size / limit) },
            };
          },
          { isolationLevel: 'RepeatableRead' },
        );
        return res.status(200).json(result);
      }
      const [meals, total] = await db.$transaction([
        db.meal.findMany({
          where,
          include: mealRelations,
          orderBy,
          skip: (page - 1) * limit,
          take: limit,
        }),
        db.meal.count({ where }),
      ]);
      res.status(200).json({
        data: meals.map(serializeMeal),
        meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
      });
    }),
  );

  router.get(
    '/api/v1/meals/:id',
    asyncHandler(async (req, res) => {
      const meal = await db.meal.findFirst({
        where: { OR: [{ id: req.params.id }, { slug: req.params.id }], isAvailable: true },
        include: mealRelations,
      });
      if (!meal) throw new NotFoundError('Meal not found');
      res.status(200).json({ data: serializeMeal(meal) });
    }),
  );

  router.use('/internal/meals', serviceAuthentication(config.serviceToken));

  router.get(
    '/internal/meals/version',
    asyncHandler(async (_req, res) => {
      res.status(200).json({ menuVersion: await getMenuVersion(db) });
    }),
  );

  router.get(
    '/internal/meals',
    asyncHandler(async (req, res) => {
      const availableOnly = parseAvailable(req.query.available);
      const snapshot = await getCachedMenuSnapshot({
        db,
        redis,
        ttlSeconds: config.snapshotTtlSeconds,
        availableOnly,
        logger,
      });
      res.status(200).json(snapshot);
    }),
  );

  return router;
}
