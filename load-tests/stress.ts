import { baseOptions, crud } from './common.ts';
export { handleSummary } from './common.ts';
export const options = {
  ...baseOptions,
  stages: [
    { duration: '1m', target: 50 },
    { duration: '1m', target: 100 },
    { duration: '1m', target: 200 },
    { duration: '1m', target: 500 },
    { duration: '2m', target: 500 },
    { duration: '1m', target: 0 },
  ],
};
export default crud;
