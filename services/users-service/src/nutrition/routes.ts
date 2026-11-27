import { Router } from 'express';
import { body, param, query } from 'express-validator';
import {
  authenticate,
  allowBodyFields,
  ConflictError,
  NotFoundError,
  requireRole,
  UnauthorizedError,
  ValidationError,
} from '@nutriplan/common';
import { ALLERGENS, DIET_TYPES, ACTIVITY_FACTORS, MAX_FAVORITE_MEALS } from '@nutriplan/contracts';
import type { Logger } from 'pino';
import type { PrismaClient, Prisma, Sex, Goal, ActivityLevel } from '../generated/prisma/client.ts';
import type { UsersConfig } from '../config/env.ts';
import { asyncRoute, internalGuard, validate } from '../http.ts';
import { appendUserEvent, lockUser } from '../events.ts';
import { ageOn, calculateNutrition, type BmrFormula } from './calculator.ts';

export function createProfileRouter(
  db: PrismaClient,
  config: UsersConfig,
  logger: Pick<Logger, 'info'>,
) {
  const router = Router();
  router.use((req, _res, next) => {
    if (
      ['POST', 'PUT', 'PATCH'].includes(req.method) &&
      (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
    )
      return next(new ValidationError('Expected a JSON object'));
    next();
  });
  const profile = async (userId: string, includeFavoriteMeals = false) =>
    db.$transaction(
      async (tx) => {
        const data = await tx.nutritionProfile.findUnique({ where: { userId } });
        if (!data) throw new NotFoundError('Nutrition profile not found');
        return {
          ...data,
          weightKg: Number(data.weightKg),
          ...(includeFavoriteMeals && {
            preferredMealIds: (
              await tx.user.findUniqueOrThrow({
                where: { id: userId },
                select: { favoriteMealIds: true },
              })
            ).favoriteMealIds,
          }),
          restrictions: await tx.userRestriction.findMany({
            where: { userId },
            select: { type: true, value: true },
            orderBy: [{ type: 'asc' }, { value: 'asc' }],
          }),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  router.get(
    '/internal/users/:id/nutrition-profile',
    internalGuard(config.serviceToken),
    param('id').isUUID(),
    validate,
    asyncRoute(async (req, res) => {
      const data = await profile(req.params.id, true);
      res.json({ data: { ...data, profileVersion: data.version } });
    }),
  );
  router.get(
    '/internal/users/:id/address',
    internalGuard(config.serviceToken),
    param('id').isUUID(),
    query('addressId').optional().isUUID(),
    validate,
    asyncRoute(async (req, res) => {
      const data = await db.address.findFirst({
        where: {
          userId: req.params.id,
          ...(typeof req.query.addressId === 'string'
            ? { id: req.query.addressId }
            : { isDefault: true }),
        },
      });
      if (!data) throw new NotFoundError('Default address not found');
      res.json({ data });
    }),
  );
  router.get('/api/v1/users/nutrition-config', (_req, res) => {
    res.json({ data: { bmrFormula: config.bmrFormula ?? 'MIFFLIN_ST_JEOR' } });
  });
  router.use(
    '/api/v1',
    authenticate({ secret: config.jwtSecret }),
    asyncRoute(async (req, _res, next) => {
      const user = await db.user.findUnique({
        where: { id: req.user!.id },
        select: { isActive: true },
      });
      if (!user?.isActive) throw new UnauthorizedError();
      next();
    }),
  );
  const profileFields = (partial: boolean) => {
    const field = (name: string) => (partial ? body(name).optional() : body(name));
    return [
      field('sex').isIn(['MALE', 'FEMALE']),
      field('birthDate')
        .isString()
        .bail()
        .matches(/^\d{4}-\d{2}-\d{2}$/)
        .isISO8601({ strict: true })
        .custom((value) => {
          const age = ageOn(new Date(value));
          return age >= 18 && age <= 120;
        }),
      field('heightCm').isInt({ min: 100, max: 250 }).toInt(),
      field('weightKg').isFloat({ min: 30, max: 300 }).toFloat(),
      field('activityLevel').isIn(Object.keys(ACTIVITY_FACTORS)),
      field('goal').isIn(['WEIGHT_LOSS', 'MAINTENANCE', 'MUSCLE_GAIN']),
      body('mealsPerDay').optional().equals('5').toInt(),
      body('weeklyBudgetPln').optional().isInt({ min: 1, max: 10000000 }).toInt(),
    ];
  };
  router.get(
    '/api/v1/users/me/favorite-meals',
    asyncRoute(async (req, res) => {
      const { favoriteMealIds } = await db.user.findUniqueOrThrow({
        where: { id: req.user!.id },
        select: { favoriteMealIds: true },
      });
      res.set('Cache-Control', 'no-store').json({ data: favoriteMealIds });
    }),
  );
  router.put(
    '/api/v1/users/me/favorite-meals',
    allowBodyFields('mealId', 'favorite'),
    body('mealId').isString().bail().isUUID(),
    body('favorite').custom((value) => typeof value === 'boolean'),
    validate,
    asyncRoute(async (req, res) => {
      const userId = req.user!.id;
      const mealId = req.body.mealId.toLowerCase();
      const favorite = req.body.favorite;
      const ids = await db.$transaction(async (tx) => {
        await lockUser(tx, userId);
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        if (!user.isActive) throw new UnauthorizedError();
        const previous = user.favoriteMealIds;
        if (previous.includes(mealId) === favorite) return previous;
        if (favorite && previous.length >= MAX_FAVORITE_MEALS)
          throw new ConflictError(
            `Możesz zapisać maksymalnie ${MAX_FAVORITE_MEALS} ulubionych dań.`,
          );
        const next = favorite ? [...previous, mealId] : previous.filter((id) => id !== mealId);
        await tx.user.update({ where: { id: userId }, data: { favoriteMealIds: next } });
        return next;
      });
      res.set('Cache-Control', 'no-store').json({ data: ids });
    }),
  );
  router.get('/api/v1/users/me/profile/config', (_req, res) => {
    res.json({
      data: {
        bmrFormula: config.bmrFormula ?? 'MIFFLIN_ST_JEOR',
        mealsPerDay: 5,
        defaultWeeklyBudgetPln: 70000,
      },
    });
  });
  for (const method of ['post', 'patch'] as const)
    router[method](
      '/api/v1/users/me/profile',
      allowBodyFields(
        'sex',
        'birthDate',
        'heightCm',
        'weightKg',
        'activityLevel',
        'goal',
        'mealsPerDay',
        'weeklyBudgetPln',
      ),
      ...profileFields(method === 'patch'),
      validate,
      asyncRoute(async (req, res) => {
        const userId = req.user!.id;
        await db.$transaction(async (tx) => {
          await lockUser(tx, userId);
          const previous = await tx.nutritionProfile.findUnique({ where: { userId } });
          if (method === 'post' && previous) throw new ConflictError('Profile already exists');
          if (method === 'patch' && !previous) throw new NotFoundError('Profile not found');
          const fields = [
            'sex',
            'birthDate',
            'heightCm',
            'weightKg',
            'activityLevel',
            'goal',
            'mealsPerDay',
            'weeklyBudgetPln',
          ] as const;
          const merged = {
            ...(previous ?? {}),
            ...Object.fromEntries(
              fields
                .filter((key) => req.body[key] !== undefined)
                .map((key) => [key, req.body[key]]),
            ),
          } as {
            sex: Sex;
            birthDate: string | Date;
            heightCm: number;
            weightKg: unknown;
            activityLevel: ActivityLevel;
            goal: Goal;
            weeklyBudgetPln?: number;
          };
          const birthDate = new Date(merged.birthDate);
          const input = {
            sex: merged.sex,
            birthDate,
            heightCm: merged.heightCm,
            weightKg: Number(merged.weightKg),
            activityLevel: merged.activityLevel,
            goal: merged.goal,
            mealsPerDay: 5,
            weeklyBudgetPln: merged.weeklyBudgetPln ?? 70000,
          };
          const targets = calculateNutrition(
            { ...input, age: ageOn(birthDate) },
            config.bmrFormula ?? ('MIFFLIN_ST_JEOR' as BmrFormula),
          );
          const saved = await tx.nutritionProfile.upsert({
            where: { userId },
            create: { ...input, ...targets, userId },
            update: { ...input, ...targets, version: { increment: 1 } },
          });
          await appendUserEvent(
            tx,
            userId,
            'user.profile.updated',
            { userId, profileVersion: saved.version },
            req.correlationId!,
          );
        });
        res.status(method === 'post' ? 201 : 200).json({ data: await profile(userId) });
      }),
    );
  router.get(
    '/api/v1/users/me/profile',
    asyncRoute(async (req, res) => {
      res.json({ data: await profile(req.user!.id) });
    }),
  );
  router.put(
    '/api/v1/users/me/restrictions',
    allowBodyFields('restrictions'),
    body('restrictions').isArray({ max: 200 }),
    body('restrictions.*').custom(
      (value) =>
        !!value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).every((key) => ['type', 'value'].includes(key)),
    ),
    body('restrictions.*.type').isIn(['ALLERGEN', 'DIET_TYPE', 'DISLIKED_INGREDIENT']),
    body('restrictions.*.value').isString().bail().trim().isLength({ min: 1, max: 100 }),
    body('restrictions').custom((values) => {
      if (!Array.isArray(values)) return false;
      return values.every(
        (item) =>
          item &&
          (item.type === 'ALLERGEN'
            ? ALLERGENS.includes(item.value)
            : item.type === 'DIET_TYPE'
              ? DIET_TYPES.includes(item.value)
              : item.type === 'DISLIKED_INGREDIENT'),
      );
    }),
    validate,
    asyncRoute(async (req, res) => {
      const userId = req.user!.id;
      await db.$transaction(async (tx) => {
        await lockUser(tx, userId);
        if (!(await tx.nutritionProfile.findUnique({ where: { userId } })))
          throw new NotFoundError('Profile not found');
        await tx.userRestriction.deleteMany({ where: { userId } });
        await tx.userRestriction.createMany({
          data: req.body.restrictions.map(
            (item: { type: 'ALLERGEN' | 'DIET_TYPE' | 'DISLIKED_INGREDIENT'; value: string }) => ({
              userId,
              type: item.type,
              value:
                item.type === 'DISLIKED_INGREDIENT'
                  ? item.value.trim().toLocaleLowerCase('pl')
                  : item.value,
            }),
          ),
          skipDuplicates: true,
        });
        const saved = await tx.nutritionProfile.update({
          where: { userId },
          data: { version: { increment: 1 } },
        });
        await appendUserEvent(
          tx,
          userId,
          'user.profile.updated',
          { userId, profileVersion: saved.version },
          req.correlationId!,
        );
      });
      res.json({ data: await profile(userId) });
    }),
  );
  const addressFields = (partial: boolean) => {
    const field = (name: string) => (partial ? body(name).optional() : body(name));
    return [
      body('label').optional().isString().bail().trim().isLength({ min: 1, max: 100 }),
      field('street').isString().bail().trim().isLength({ min: 1, max: 200 }),
      field('city').isString().bail().trim().isLength({ min: 1, max: 100 }),
      field('postalCode')
        .isString()
        .bail()
        .matches(/^\d{2}-\d{3}$/),
      body('latitude').optional({ nullable: true }).isFloat({ min: -90, max: 90 }).toFloat(),
      body('longitude').optional({ nullable: true }).isFloat({ min: -180, max: 180 }).toFloat(),
      body('isDefault').optional().isBoolean({ strict: true }),
    ];
  };
  router.get(
    '/api/v1/users/me/addresses',
    asyncRoute(async (req, res) => {
      res.json({
        data: await db.address.findMany({
          where: { userId: req.user!.id },
          orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
        }),
      });
    }),
  );
  for (const method of ['post', 'patch'] as const)
    router[method](
      `/api/v1/users/me/addresses${method === 'patch' ? '/:id' : ''}`,
      allowBodyFields(
        'label',
        'street',
        'city',
        'postalCode',
        'latitude',
        'longitude',
        'isDefault',
      ),
      ...(method === 'patch' ? [param('id').isUUID()] : []),
      ...addressFields(method === 'patch'),
      validate,
      asyncRoute(async (req, res) => {
        const userId = req.user!.id;
        const data = await db.$transaction(async (tx) => {
          await lockUser(tx, userId);
          const old =
            method === 'patch'
              ? await tx.address.findFirst({ where: { id: req.params.id, userId } })
              : null;
          if (method === 'patch' && !old) throw new NotFoundError();
          const count = await tx.address.count({ where: { userId } });
          // An existing default stays default unless another address explicitly replaces it.
          const isDefault = count === 0 || req.body.isDefault === true || old?.isDefault === true;
          if (isDefault)
            await tx.address.updateMany({
              where: { userId, isDefault: true },
              data: { isDefault: false },
            });
          const fields = ['label', 'street', 'city', 'postalCode', 'latitude', 'longitude'];
          const input = Object.fromEntries(
            fields.filter((key) => req.body[key] !== undefined).map((key) => [key, req.body[key]]),
          );
          const changesLocation = ['street', 'city', 'postalCode', 'latitude', 'longitude'].some(
            (key) => req.body[key] !== undefined,
          );
          const change = {
            ...input,
            isDefault,
            ...(changesLocation
              ? {
                  verificationStatus: 'PENDING',
                  ...(req.body.latitude === undefined ? { latitude: null } : {}),
                  ...(req.body.longitude === undefined ? { longitude: null } : {}),
                }
              : {}),
          };
          return old
            ? tx.address.update({ where: { id: old.id }, data: change })
            : tx.address.create({
                data: {
                  ...change,
                  userId,
                  street: req.body.street,
                  city: req.body.city,
                  postalCode: req.body.postalCode,
                },
              });
        });
        res.status(method === 'post' ? 201 : 200).json({ data });
      }),
    );
  router.delete(
    '/api/v1/users/me/addresses/:id',
    allowBodyFields(),
    param('id').isUUID(),
    validate,
    asyncRoute(async (req, res) => {
      await db.$transaction(async (tx) => {
        const userId = req.user!.id;
        await lockUser(tx, userId);
        const old = await tx.address.findFirst({ where: { id: req.params.id, userId } });
        if (!old) throw new NotFoundError();
        await tx.address.delete({ where: { id: old.id } });
        if (old.isDefault) {
          const next = await tx.address.findFirst({ where: { userId }, orderBy: { id: 'asc' } });
          if (next) await tx.address.update({ where: { id: next.id }, data: { isDefault: true } });
        }
      });
      res.status(204).end();
    }),
  );
  router.use('/api/v1/admin/users', requireRole('ADMIN'));
  const publicSelect = {
    id: true,
    email: true,
    firstName: true,
    lastName: true,
    role: true,
    emailVerified: true,
    isActive: true,
  } as const;
  router.get(
    '/api/v1/admin/users',
    query('page').optional().isInt({ min: 1, max: 1000000 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('role').optional().isIn(['CLIENT', 'ADMIN', 'COURIER']),
    query('isActive').optional().isIn(['true', 'false']),
    validate,
    asyncRoute(async (req, res) => {
      const page = Number(req.query.page ?? 1),
        limit = Number(req.query.limit ?? 20);
      const where: Prisma.UserWhereInput = {
        ...(req.query.role ? { role: req.query.role as 'CLIENT' | 'ADMIN' | 'COURIER' } : {}),
        ...(req.query.isActive !== undefined ? { isActive: req.query.isActive === 'true' } : {}),
      };
      const [users, total] = await db.$transaction([
        db.user.findMany({
          where,
          select: publicSelect,
          orderBy: { id: 'asc' },
          take: limit,
          skip: (page - 1) * limit,
        }),
        db.user.count({ where }),
      ]);
      logger.info(
        { adminId: req.user!.id, correlationId: req.correlationId },
        'Admin listed users',
      );
      res.json({ data: users, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } });
    }),
  );
  router.patch(
    '/api/v1/admin/users/:id',
    allowBodyFields('isActive'),
    param('id').isUUID(),
    body('isActive').isBoolean({ strict: true }),
    validate,
    asyncRoute(async (req, res) => {
      const data = await db.$transaction(async (tx) => {
        await lockUser(tx, req.params.id);
        if (!req.body.isActive)
          await tx.refreshToken.updateMany({
            where: { userId: req.params.id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        return tx.user.update({
          where: { id: req.params.id },
          data: { isActive: req.body.isActive },
          select: publicSelect,
        });
      });
      logger.info(
        {
          adminId: req.user!.id,
          userId: req.params.id,
          isActive: data.isActive,
          correlationId: req.correlationId,
        },
        'Admin changed account status',
      );
      res.json({ data });
    }),
  );
  return router;
}
