import { baseOptions, crud } from './common.ts';
export { handleSummary } from './common.ts';
export const options = {
  ...baseOptions,
  stages: [
    { duration: '30s', target: 10 },
    { duration: '30s', target: 1000 },
    { duration: '30s', target: 1000 },
    { duration: '30s', target: 0 },
  ],
};
export default crud;
