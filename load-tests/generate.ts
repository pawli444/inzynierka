import { baseOptions, generationThresholds, generate } from './common.ts';
export { handleSummary } from './common.ts';
const vus = Number(__ENV.GENERATION_VUS ?? '1');
if (![1, 2, 4].includes(vus)) throw new Error('GENERATION_VUS must be 1, 2, or 4');
export const options = {
  ...baseOptions,
  vus,
  duration: '3m',
  thresholds: { ...baseOptions.thresholds, ...(vus === 1 ? generationThresholds : {}) },
};
export default generate;
