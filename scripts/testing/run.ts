import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { testDatabase } from '../../libs/testing/src/database.ts';
import { inventoryHttpRoutes } from '../audit-access-routes.ts';
import { publicApiRoutes } from '../audit-openapi.ts';

if (process.argv.includes('--api-coverage')) {
  await mkdir('/results/api', { recursive: true });
  await writeFile(
    '/results/api-inventory.json',
    JSON.stringify(publicApiRoutes(await inventoryHttpRoutes())),
  );
  process.env.NUTRIPLAN_HTTP_COVERAGE_DIR = '/results/api';
}

// The orchestrator creates a fresh tmpfs database for every run.
const db = testDatabase();
try {
  const connection = await db.connect();
  try {
    for (const [service, schema] of [
      ['users', 'public'],
      ['menu', 'menu'],
    ]) {
      await connection.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await connection.query(`SET search_path TO "${schema}", public`);
      const directory = `services/${service}-service/prisma/migrations`;
      for (const migration of (await readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name)))
        await connection.query(
          await readFile(`${directory}/${migration.name}/migration.sql`, 'utf8'),
        );
    }
  } finally {
    connection.release();
  }
} finally {
  await db.end();
}
const result = spawnSync(
  process.execPath,
  [
    '--experimental-vm-modules',
    'node_modules/jest/bin/jest.js',
    '--runInBand',
    '--randomize',
    '--showSeed',
    '--json',
    '--outputFile=/results/jest-results.json',
    ...process.argv.slice(2).filter((arg) => arg !== '--api-coverage'),
    ...(process.argv.includes('--coverage') ? ['--coverageDirectory=/results/coverage'] : []),
  ],
  { stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;
