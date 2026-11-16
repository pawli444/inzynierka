import { isPrivateEnvPath } from '../../../../scripts/security/private-env.ts';

it.each(['.env', '.env.production', 'frontend/.env.local', '.env.production.example.bak'])(
  'recognizes a private env file in history: %s',
  (path) => expect(isPrivateEnvPath(path)).toBe(true),
);
it.each(['.env.example', '.env.production.example', 'frontend/.env.example'])(
  'allows the approved placeholder template name: %s',
  (path) => expect(isPrivateEnvPath(path)).toBe(false),
);
