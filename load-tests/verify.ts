/** Fixture/contract check only. Does not execute the requested stress or load profile. */
import { baseOptions, crud, generate } from './common.ts';
export { handleSummary } from './common.ts';
export { crud, generate };
export const options = {
  ...baseOptions,
  scenarios: {
    crud: {
      executor: 'shared-iterations' as const,
      vus: 1,
      iterations: 1,
      exec: 'crud',
      maxDuration: '30s',
    },
    generation: {
      executor: 'shared-iterations' as const,
      vus: 2,
      iterations: 2,
      exec: 'generate',
      maxDuration: '30s',
    },
  },
};
