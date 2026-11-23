import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { runBackup } from './production/backup.ts';

try {
  const { values, positionals } = parseArgs({
    options: {
      project: { type: 'string' },
      'env-file': { type: 'string' },
      directory: { type: 'string' },
    },
    allowPositionals: true,
  });
  const [action] = positionals;
  if (
    (action !== 'backup' && action !== 'restore') ||
    positionals.length !== 1 ||
    !values.project ||
    !values['env-file'] ||
    !values.directory
  )
    throw new Error(
      'Użycie: node scripts/production-backup.ts backup|restore --project NAZWA --env-file PLIK --directory KATALOG',
    );
  const result = await runBackup(action, {
    project: values.project,
    envFile: resolve(values['env-file']),
    directory: resolve(values.directory),
  });
  console.log(result);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Operacja nie powiodła się.');
  process.exitCode = 1;
}
