import { config } from 'dotenv';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import bcrypt from 'bcrypt';

config({ path: process.env.DOTENV_CONFIG_PATH ?? '.env', quiet: true });
if (!['development', 'test'].includes(process.env.NODE_ENV ?? ''))
  throw new Error('Demo accounts are allowed only in development/test');
const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) throw new Error('Use make seed or provide the local users DATABASE_URL');
let database: URL;
try {
  database = new URL(rawUrl);
} catch {
  throw new Error('Invalid local database URL; credentials are omitted');
}
assert.ok(['postgres:', 'postgresql:'].includes(database.protocol));
assert.ok(
  ['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname),
  'Only local demo databases are allowed',
);
assert.ok(
  ['/users', '/users_test'].includes(database.pathname),
  'Only a local users database is allowed',
);
assert.ok(!database.search && !database.hash);
const accounts = [
  {
    id: 'd1350000-0000-4000-8000-000000000001',
    email: 'demo-client@nutriplan.local',
    role: 'CLIENT',
  },
  {
    id: 'd1350000-0000-4000-8000-000000000002',
    email: 'demo-admin@nutriplan.local',
    role: 'ADMIN',
  },
  {
    id: 'd1350000-0000-4000-8000-000000000003',
    email: 'demo-courier@nutriplan.local',
    role: 'COURIER',
  },
] as const;
type Credentials = {
  accounts: Array<{ id: string; email: string; role: string; password: string }>;
};
const path = resolve(process.env.NUTRIPLAN_DEMO_ACCOUNTS_FILE ?? '.demo-accounts.json');
const generated: Credentials = {
  accounts: accounts.map((account) => ({
    ...account,
    password: randomBytes(24).toString('base64url') + 'Aa1!',
  })),
};
try {
  await writeFile(path, JSON.stringify(generated, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
}
await chmod(path, 0o600);
const credentials: Credentials = JSON.parse(await readFile(path, 'utf8'));
assert.equal(credentials.accounts.length, accounts.length);
for (const [index, account] of accounts.entries()) {
  const saved = credentials.accounts[index];
  assert.deepEqual(
    { id: saved.id, email: saved.email, role: saved.role },
    account,
    'Unexpected demo credentials file',
  );
  assert.ok(typeof saved.password === 'string' && saved.password.length >= 16);
}
// Import only after checking mode and destination. Never connect to an external database.
const { createUsersDatabase } = await import('../services/users-service/src/database.ts');
const db = createUsersDatabase(database.toString());
try {
  await db.$transaction(
    async (tx) => {
      for (const [index, account] of accounts.entries()) {
        const existing = await tx.user.findUnique({ where: { email: account.email } });
        const password = credentials.accounts[index].password;
        if (existing) {
          assert.equal(existing.id, account.id, 'Refusing to replace a pre-existing account');
          assert.equal(
            existing.role,
            account.role,
            'Existing demo role changed; review it manually',
          );
          assert.ok(
            await bcrypt.compare(password, existing.passwordHash),
            'Demo password was changed; no password was overwritten',
          );
        } else {
          await tx.user.create({
            data: {
              ...account,
              passwordHash: await bcrypt.hash(password, 12),
              firstName: 'Demo',
              lastName: account.role,
              emailVerified: true,
            },
          });
        }
      }
    },
    { timeout: 30_000 },
  );
  console.log(`Three local demo accounts are ready. Credentials: ${path} (private, mode 600).`);
} finally {
  await db.$disconnect();
}
