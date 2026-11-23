/** HTTP runtime policy; frozen optimizer/research parameters remain separate. */
export const GENERATION_POLICY = Object.freeze({
  deadlineMs: 8_000,
  persistenceReserveMs: 750,
  milpAttemptMs: 2_000,
  dayMenuMilp: Object.freeze({
    modelVariant: 'SAMPLED_DAY_MENUS_V1',
    samples: 8192,
    maxColumns: 256,
    solverLimitMs: 400,
    wallLimitMs: 1000,
  }),
  concurrency: 2,
  maxQueued: 8,
  maxQueueWaitMs: 3_000,
});
