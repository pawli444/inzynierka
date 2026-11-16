interface RuleState {
  name: string;
  id: string;
  state: string;
  requests: number;
}
export function scanRuleStates(progress: unknown): RuleState[] {
  if (Array.isArray(progress)) return progress.flatMap(scanRuleStates);
  if (!progress || typeof progress !== 'object') return [];
  const result: RuleState[] = [];
  for (const [key, value] of Object.entries(progress)) {
    if (key === 'Plugin' && Array.isArray(value) && value.length >= 6) {
      result.push({
        name: String(value[0]),
        id: String(value[1]),
        state: String(value[3]),
        requests: Number(value[5]),
      });
    } else result.push(...scanRuleStates(value));
  }
  return result;
}
export function completedActiveScan(evidence: {
  scans: { progress: string | number }[];
  progress: unknown;
  elapsedSeconds: number;
  possiblyTimeLimited: boolean;
}) {
  const rules = scanRuleStates(evidence.progress);
  return (
    evidence.scans.some((scan) => String(scan.progress) === '100') &&
    Number.isFinite(evidence.elapsedSeconds) &&
    evidence.elapsedSeconds > 0 &&
    evidence.elapsedSeconds < 470 &&
    !evidence.possiblyTimeLimited &&
    rules.length > 0 &&
    rules.every((rule) => rule.state === 'Complete')
  );
}
