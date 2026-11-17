import { baseOptions, crudThresholds, crud } from './common.ts';
export { handleSummary } from './common.ts';
export const options = {
  ...baseOptions,
  stages: [
    { duration: '2m', target: 100 },
    { duration: '10m', target: 100 },
    { duration: '2m', target: 0 },
  ],
  thresholds: { ...baseOptions.thresholds, ...crudThresholds },
};
export default crud;
