import { baseOptions, crudThresholds, journey } from './common.ts';
export { handleSummary } from './common.ts';
export const options = {
  ...baseOptions,
  vus: 1,
  duration: '1m',
  thresholds: { ...baseOptions.thresholds, ...crudThresholds },
};
export default journey;
