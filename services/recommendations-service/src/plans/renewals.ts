import { ConflictError, ValidationError } from '@nutriplan/common';
import { MAX_ORDER_TOTAL_PLN, MIN_PAYABLE_TOTAL_PLN } from '@nutriplan/contracts';
import { z } from 'zod';
import { generatePlan, type GenerateDependencies } from './generate.ts';
import { planStartDate } from './repository.ts';

export const renewalPlanBody = z
  .object({
    userId: z.uuid(),
    renewalId: z.uuid(),
    weekStart: z.iso.date(),
    maxTotalPln: z.int().min(MIN_PAYABLE_TOTAL_PLN).max(MAX_ORDER_TOTAL_PLN),
  })
  .strict();

export async function prepareRenewalPlan(
  dependencies: GenerateDependencies,
  input: z.infer<typeof renewalPlanBody>,
  correlationId?: string,
) {
  const { db } = dependencies;
  const start = planStartDate(input.weekStart);
  if (start.getUTCDay() !== 1 || start.getTime() < Date.now() + 48 * 3600_000)
    throw new ValidationError('Odnowienie wymaga poniedziałku i minimum 48 godzin do dostawy');
  const read = () =>
    db.renewalPlan.findUnique({
      where: { key: input.renewalId },
      include: {
        plan: {
          select: { id: true, userId: true, weekStart: true, totalCostPln: true, status: true },
        },
      },
    });
  const receipt = (
    plan: NonNullable<Awaited<ReturnType<typeof read>>>['plan'],
    maxTotalPln: number,
  ) => {
    if (
      plan.userId !== input.userId ||
      plan.weekStart.getTime() !== start.getTime() ||
      maxTotalPln !== input.maxTotalPln ||
      plan.totalCostPln > maxTotalPln ||
      !['ACCEPTED', 'ORDERED'].includes(plan.status)
    )
      throw new ConflictError('Identyfikator odnowienia jest przypisany do innego planu');
    return { id: plan.id, status: plan.status, totalCostPln: plan.totalCostPln };
  };
  const existing = await read();
  if (existing) return receipt(existing.plan, existing.maxTotalPln);
  try {
    return receipt(
      await generatePlan(dependencies, {
        userId: input.userId,
        role: 'CLIENT',
        weekStart: input.weekStart,
        correlationId,
        renewal: { key: input.renewalId, maxTotalPln: input.maxTotalPln },
      }),
      input.maxTotalPln,
    );
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      const saved = await read();
      if (saved) return receipt(saved.plan, saved.maxTotalPln);
    }
    throw error;
  }
}
