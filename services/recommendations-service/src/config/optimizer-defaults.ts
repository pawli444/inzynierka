/** I-038: selected exclusively on tuning; evidence and rationale in benchmarks/tuning/report.md. */
export const OPTIMIZER_DEFAULTS = {
  configurationId: 'i038-4e1e081836dd',
  frozen: true,
  split: 'tuning',
  selectedAt: '2026-11-10T21:19:01.523Z',
  evidenceSha256: '4e1e081836dd073bbc42d6c17c961d4f992a6b78d0ad58fd80ee5dcf4eadab9c',
  protocolHash: 'f122cd29d59f79223caf2cd2691b60213ebeed617b26be6906c5715440b75d5f',
  weights: {
    calories: 0.45,
    cost: 0.1,
    macros: 0.45,
  },
  rules: {
    calorieTolerance: 0.08,
    minimumProteinFactor: 0.85,
    maximumFatFactor: 1.15,
    maximumMealRepeats: 2,
  },
  genetic: {
    populationSize: 300,
    maxGenerations: 500,
    crossoverRate: 0.7,
    mutationRate: 0.03,
    targetedMutationRate: 0.2,
    eliteCount: 3,
    tournamentSize: 3,
    stagnationGenerations: 60,
    penaltyWeight: 10,
    seed: 'nutriplan-ga',
  },
} as const;
