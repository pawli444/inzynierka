import {
  assertFaultTarget,
  createResilienceControl,
} from '../../../../scripts/resilience/control.ts';

it.each([
  ['nutriplan', 'stop', 'redis'],
  ['nutriplan-prod', 'restart', 'postgres'],
  ['nutriplan-chaos-not-a-uuid', 'stop', 'redis'],
  ['nutriplan-chaos-1234abcd', 'rm', 'redis'],
  ['nutriplan-chaos-1234abcd', 'stop', 'users-service'],
  ['nutriplan-chaos-1234abcd', 'stop', 'postgres'],
])('rejects unsafe fault injection %s / %s / %s', (project, action, target) => {
  expect(() => assertFaultTarget(project, action, target)).toThrow('restricted');
});

it('checks actual container ownership before any stop command', () => {
  const calls: string[][] = [];
  const control = createResilienceControl({
    project: 'nutriplan-chaos-1234abcd',
    compose: (args) => {
      calls.push(args);
      return 'container-id';
    },
    inspect: () => [
      {
        Id: 'container-id',
        Config: {
          Labels: {
            'com.docker.compose.project': 'nutriplan',
            'com.docker.compose.service': 'redis',
          },
        },
        State: { StartedAt: '' },
        RestartCount: 0,
      },
    ],
    record: () => {},
  });
  expect(() => control.change('stop', 'redis')).toThrow('does not belong');
  expect(calls).toEqual([['ps', '-a', '-q', 'redis']]);
});

it('stops only the requested service in an owned chaos fixture', () => {
  const calls: string[][] = [];
  const control = createResilienceControl({
    project: 'nutriplan-chaos-1234abcd',
    compose: (args) => {
      calls.push(args);
      return 'container-id';
    },
    inspect: () => [
      {
        Id: 'container-id',
        Config: {
          Labels: {
            'com.docker.compose.project': 'nutriplan-chaos-1234abcd',
            'com.docker.compose.service': 'redis',
          },
        },
        State: { StartedAt: '' },
        RestartCount: 0,
      },
    ],
    record: () => {},
  });
  control.change('stop', 'redis');
  expect(calls).toEqual([
    ['ps', '-a', '-q', 'redis'],
    ['stop', '--timeout', '1', 'redis'],
  ]);
});
