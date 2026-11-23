import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeArgs, docker, runBackup } from './backup.ts';
import type { SystemHarness } from '../security/system-scenarios.ts';
import { productionApps } from '../security/production-compose.ts';

/** Exercise the operator CLI against the completed, real seven-database business journey. */
export async function verifyBusinessBackup(options: {
  project: string;
  envFile: string;
  sql: SystemHarness['sql'];
}) {
  const tables: Record<string, string[]> = {};
  const fingerprintQuery = (table: string) =>
    `SELECT count(*) || ':' || md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb)::text) FROM "${table}" AS t`;
  const target = 'nutriplan-restore-' + randomUUID();
  const directory = await mkdtemp(join(tmpdir(), 'nutriplan-business-backup-'));
  const compose = composeArgs(target, options.envFile);
  const before: Record<string, Record<string, string>> = {};
  const after: Record<string, Record<string, string>> = {};
  let targetCreated = false;
  try {
    const snapshot = await runBackup('backup', {
      ...options,
      directory,
      onApplicationsStopped: () => {
        for (const database of [
          'users',
          'menu',
          'recommendations',
          'orders',
          'payments',
          'notifications',
          'delivery',
        ]) {
          const names = options
            .sql(
              database,
              "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
            )
            .split('\n')
            .filter(Boolean);
          if (!names.length || names.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
            throw new Error('Missing or invalid fixture table names in ' + database);
          tables[database] = names;
          before[database] = {};
          for (const table of names)
            before[database][table] = options.sql(database, fingerprintQuery(table));
        }
      },
    });
    await runBackup('restore', {
      project: target,
      envFile: options.envFile,
      directory: snapshot,
      onTargetCreated: () => {
        targetCreated = true;
      },
    });
    for (const [database, names] of Object.entries(tables)) {
      after[database] = {};
      for (const table of names) {
        const query = fingerprintQuery(table);
        after[database][table] = await docker(
          [
            ...compose,
            'exec',
            '-T',
            'postgres',
            'psql',
            '-XqAt',
            '-U',
            'nutriplan',
            '-d',
            database,
            '-c',
            query,
          ],
          'Weryfikacja odtworzonego ' + table,
        );
      }
    }
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new Error(
        'Restored tables differ from the quiesced source: ' +
          JSON.stringify(
            Object.entries(before).flatMap(([database, entries]) =>
              Object.entries(entries)
                .filter(([table, value]) => after[database][table] !== value)
                .map(([table, expected]) => ({
                  database,
                  table,
                  expected,
                  restored: after[database][table],
                })),
            ),
          ),
      );
    const deadline = performance.now() + 60000;
    let resumed = false;
    while (performance.now() < deadline) {
      const ids = await docker(
        ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + options.project],
        'Stan aplikacji po backupie',
      );
      const containers: {
        Config: { Labels: Record<string, string> };
        State: { Running: boolean; Health?: { Status: string } };
      }[] = JSON.parse(
        await docker(['inspect', ...ids.split('\n')], 'Gotowość aplikacji po backupie'),
      );
      resumed = productionApps.every((name) =>
        containers.some(
          (container) =>
            container.Config.Labels['com.docker.compose.service'] === name &&
            container.State.Running &&
            container.State.Health?.Status === 'healthy',
        ),
      );
      if (resumed) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!resumed) throw new Error('Source applications did not become healthy after backup');
    return {
      databasesRestored: 7,
      businessTableFingerprints: before,
      restoredFingerprints: after,
      sourceApplicationsQuiesced: true,
      referenceCapturedWhileApplicationsStopped: true,
      tablesCompared: Object.values(tables).reduce((sum, names) => sum + names.length, 0),
      excludedColumns: [],
      sourceApplicationsResumedHealthy: 8,
      targetProject: target,
    };
  } finally {
    // Only remove resources once the restore verified ownership of both new stores.
    if (targetCreated)
      await docker(
        [...compose, 'down', '--volumes', '--remove-orphans', '--timeout', '5'],
        'Sprzątanie własnego środowiska restore',
      );
    await rm(directory, { recursive: true, force: true });
  }
}
