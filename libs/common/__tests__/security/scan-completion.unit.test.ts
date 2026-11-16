import {
  completedActiveScan,
  scanRuleStates,
} from '../../../../scripts/security/scan-completion.ts';
const progress = [
  'http://127.0.0.1:1234',
  {
    HostProcess: [{ Plugin: ['SQL Injection', '40018', 'release', 'Complete', '1000', '40', '0'] }],
  },
];
const evidence = {
  scans: [{ progress: '100' }],
  progress,
  elapsedSeconds: 120,
  possiblyTimeLimited: false,
};
it('requires finished rule evidence, not only the overall 100% counter', () => {
  expect(completedActiveScan(evidence)).toBe(true);
  expect(scanRuleStates(progress)).toEqual([
    { name: 'SQL Injection', id: '40018', state: 'Complete', requests: 40 },
  ]);
  expect(completedActiveScan({ ...evidence, progress: [] })).toBe(false);
  expect(
    completedActiveScan({
      ...evidence,
      progress: [{ Plugin: ['SQL Injection', '40018', 'release', 'Stopped', '1000', '40', '0'] }],
    }),
  ).toBe(false);
});
it('rejects time-limited, nonnumeric and still-running results', () => {
  expect(completedActiveScan({ ...evidence, possiblyTimeLimited: true })).toBe(false);
  expect(completedActiveScan({ ...evidence, elapsedSeconds: 480 })).toBe(false);
  expect(completedActiveScan({ ...evidence, elapsedSeconds: NaN })).toBe(false);
  expect(completedActiveScan({ ...evidence, scans: [{ progress: '90' }] })).toBe(false);
});
