import {
  checkStudyMeasurement,
  runStudyCommand,
  type StudyMeasurement,
} from '../../../scripts/final-study.ts';

const manifest: StudyMeasurement = {
  state: 'complete',
  config: { purpose: 'final', split: 'evaluation', timeLimitMs: 4000 },
  summary: { measured: 4500, errors: 0 },
  environment: { sourceHash: 'frozen-source', codeCommit: 'commit' },
};

it('accepts a complete final session and rejects partial, erroneous or changed-source results', () => {
  expect(() => checkStudyMeasurement(manifest, 4000, 'frozen-source')).not.toThrow();
  for (const invalid of [
    { ...manifest, state: 'interrupted' },
    { ...manifest, summary: { measured: 4499, errors: 0 } },
    { ...manifest, summary: { measured: 4500, errors: 1 } },
    { ...manifest, config: { ...manifest.config, split: 'tuning' } },
    { ...manifest, config: { ...manifest.config, timeLimitMs: 10000 } },
    { ...manifest, environment: { ...manifest.environment, sourceHash: 'changed' } },
  ])
    expect(() => checkStudyMeasurement(invalid, 4000, 'frozen-source')).toThrow();
});

it('propagates a failed subprocess instead of proceeding as if its stage succeeded', async () => {
  await expect(runStudyCommand('scripts/nonexistent-study-script.ts', [])).rejects.toThrow(
    'failed',
  );
});
