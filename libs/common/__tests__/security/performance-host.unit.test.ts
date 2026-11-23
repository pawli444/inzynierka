import { assessHostLoad } from '../../../../scripts/performance-host.ts';

it('admits a low-load host and preserves raw samples for auditing', () => {
  expect(assessHostLoad([5, 10, 15], 'windows-host')).toEqual({
    source: 'windows-host',
    samplesPercent: [5, 10, 15],
    averagePercent: 10,
    limitPercent: 30,
    quiet: true,
  });
});
it('refuses a busy host and the boundary before expensive benchmarks start', () => {
  expect(assessHostLoad([43, 40, 46], 'windows-host').quiet).toBe(false);
  expect(assessHostLoad([30], 'native-host').quiet).toBe(false);
});
it.each([{ samples: [] }, { samples: [NaN] }, { samples: [-1] }, { samples: [101] }])(
  'does not treat missing or invalid CPU counters as idle: %j',
  ({ samples }) => {
    expect(() => assessHostLoad(samples, 'windows-host')).toThrow('Invalid host CPU measurement');
  },
);
