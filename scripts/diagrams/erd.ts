import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';
import { consumerFailureSchemaSql } from '../../libs/common/src/stream-consumer.ts';

const root = resolve(import.meta.dirname, '../..');
const directory = join(root, 'docs/diagrams');
const names = [
  'users',
  'menu',
  'recommendations',
  'orders',
  'payments',
  'notifications',
  'delivery',
];
const ledger = new Set(['_prisma_migrations', 'NotificationMigration', 'DeliveryMigration']);
type Column = {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
};
type Constraint = {
  table_name: string;
  name: string;
  kind: string;
  referenced_table: string | null;
  columns: string[];
  referenced_columns: string[];
  definition: string;
};
type Index = {
  table_name: string;
  name: string;
  is_unique: boolean;
  is_primary: boolean;
  is_partial: boolean;
  columns: string[];
  definition: string;
};
type Catalog = { columns: Column[]; constraints: Constraint[]; indexes: Index[] };
type Snapshot = {
  sourceHashes: Record<string, string>;
  postgresVersion: string;
  imageId: string;
  databases: Record<string, Catalog>;
};
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
async function migrations(name: string): Promise<string[]> {
  const base = join(root, 'services', name + '-service');
  if (['notifications', 'delivery'].includes(name))
    return (await readdir(join(base, 'migrations')))
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => join(base, 'migrations', f));
  const path = join(base, 'prisma/migrations');
  return (await readdir(path, { withFileTypes: true }))
    .filter((f) => f.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => join(path, f.name, 'migration.sql'));
}
function mermaid(name: string, catalog: Catalog) {
  const lines = [
    'erDiagram',
    `  %% ${name}: generated from PostgreSQL catalogs, not cross-service logical references.`,
  ];
  const tables = [...new Set(catalog.columns.map((c) => c.table_name))]
    .filter((t) => !ledger.has(t))
    .sort();
  for (const table of tables) {
    assert.match(table, /^[A-Za-z][A-Za-z0-9_]*$/);
    const columns = catalog.columns.filter((c) => c.table_name === table);
    const constraints = catalog.constraints.filter((c) => c.table_name === table);
    const primary = constraints.filter((c) => c.kind === 'p').flatMap((c) => c.columns);
    const foreign = constraints.filter((c) => c.kind === 'f').flatMap((c) => c.columns);
    const unique = catalog.indexes
      .filter(
        (i) =>
          i.table_name === table &&
          i.is_unique &&
          !i.is_partial &&
          !i.is_primary &&
          i.columns.length === 1,
      )
      .flatMap((i) => i.columns);
    lines.push(`  ${table} {`);
    for (const column of columns) {
      assert.match(column.column_name, /^[A-Za-z][A-Za-z0-9_]*$/);
      const keys = [
        primary.includes(column.column_name) ? 'PK' : '',
        foreign.includes(column.column_name) ? 'FK' : '',
        unique.includes(column.column_name) ? 'UK' : '',
      ].filter(Boolean);
      const type = column.data_type === 'ARRAY' ? column.udt_name.slice(1) + '[]' : column.udt_name;
      lines.push(
        `    ${type} ${column.column_name}${keys.length ? ' ' + keys.join(',') : ''} "${column.is_nullable === 'YES' ? 'nullable' : 'not-null'}"`,
      );
    }
    lines.push('  }');
  }
  for (const c of catalog.constraints.filter((c) => c.kind === 'f')) {
    assert.ok(
      c.referenced_table && tables.includes(c.referenced_table) && tables.includes(c.table_name),
    );
    const optional = c.columns.some(
      (name) =>
        catalog.columns.find((a) => a.table_name === c.table_name && a.column_name === name)
          ?.is_nullable === 'YES',
    );
    const one = catalog.indexes.some(
      (i) =>
        i.table_name === c.table_name &&
        i.is_unique &&
        !i.is_partial &&
        i.columns.length > 0 &&
        i.columns.every((k) => c.columns.includes(k)),
    );
    const label = c.columns.join('_');
    lines.push(
      `  ${c.referenced_table} ${optional ? '|o' : '||'}--${one ? 'o|' : 'o{'} ${c.table_name} : "${label}"`,
    );
  }
  return lines.join('\n') + '\n';
}
const sourceFiles = [
  'scripts/diagrams/catalog.sql',
  'scripts/diagrams/erd.ts',
  'libs/common/src/stream-consumer.ts',
];
for (const name of names) {
  for (const path of await migrations(name)) sourceFiles.push(relative(root, path));
  if (!['notifications', 'delivery'].includes(name))
    sourceFiles.push(`services/${name}-service/prisma/schema.prisma`);
  else sourceFiles.push(`services/${name}-service/src/database.ts`);
}
const sourceHashes = Object.fromEntries(
  await Promise.all(
    sourceFiles.sort().map(async (file) => [file, sha(await readFile(join(root, file), 'utf8'))]),
  ),
);
if (!process.argv.includes('--generate')) {
  const snapshot: Snapshot = JSON.parse(
    await readFile(join(directory, 'database-catalog.json'), 'utf8'),
  );
  assert.deepEqual(
    snapshot.sourceHashes,
    sourceHashes,
    'Database sources changed; regenerate and review ERDs',
  );
  for (const name of names)
    assert.equal(
      await readFile(join(directory, `erd-${name}.mmd`), 'utf8'),
      mermaid(name, snapshot.databases[name]),
      `Stale ERD ${name}`,
    );
  console.log('I-134: source hashes and seven PostgreSQL ERDs verified offline.');
} else {
  const name = 'nutriplan-erd-' + randomUUID();
  const image = 'nutriplan-postgres:16-patched';
  let created = false;
  function docker(args: string[], input?: string) {
    const result = spawnSync('docker', args, {
      cwd: root,
      input,
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.status !== 0 || result.error)
      throw new Error(
        `ERD fixture docker ${args[0]} failed: ${(result.stderr || String(result.error)).slice(-1000)}`,
      );
    return result.stdout.trim();
  }
  function sql(db: string, query: string) {
    return docker(
      [
        'exec',
        '-i',
        name,
        'psql',
        '-X',
        '-qAt',
        '-U',
        'diagram',
        '-d',
        db,
        '-v',
        'ON_ERROR_STOP=1',
      ],
      query,
    );
  }
  try {
    const imageId = docker(['image', 'inspect', '--format', '{{.Id}}', image]);
    docker([
      'run',
      '-d',
      '--name',
      name,
      '--label',
      'nutriplan.diagram=' + name,
      '--network',
      'none',
      '--memory',
      '1g',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,size=512m',
      '-e',
      'POSTGRES_USER=diagram',
      '-e',
      'POSTGRES_PASSWORD=' + randomBytes(32).toString('hex'),
      image,
    ]);
    created = true;
    let ready = false;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      // The entrypoint uses a temporary Unix-socket-only server during initialization.
      // TCP becomes ready only for the final server, after that temporary process stops.
      const probe = spawnSync(
        'docker',
        ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'diagram'],
        {
          stdio: 'ignore',
          timeout: 3000,
        },
      );
      if (probe.status === 0) {
        ready = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    assert.ok(ready, 'Temporary PostgreSQL not ready');
    const databases: Record<string, Catalog> = {};
    for (const db of names) {
      sql('diagram', `CREATE DATABASE "${db}";`);
      for (const file of await migrations(db)) sql(db, await readFile(file, 'utf8'));
      if (['notifications', 'delivery'].includes(db)) sql(db, consumerFailureSchemaSql);
      databases[db] = JSON.parse(
        sql(db, await readFile(join(root, 'scripts/diagrams/catalog.sql'), 'utf8')),
      );
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, `erd-${db}.mmd`), mermaid(db, databases[db]));
      console.log(
        db,
        [...new Set(databases[db].columns.map((c) => c.table_name))].length,
        'tables',
      );
    }
    const snapshot: Snapshot = {
      sourceHashes,
      postgresVersion: sql('diagram', 'SHOW server_version;'),
      imageId,
      databases,
    };
    await writeFile(
      join(directory, 'database-catalog.json'),
      JSON.stringify(snapshot, null, 2) + '\n',
    );
  } finally {
    if (created) {
      assert.equal(
        docker(['inspect', '--format', '{{index .Config.Labels "nutriplan.diagram"}}', name]),
        name,
      );
      docker(['rm', '-f', name]);
    }
  }
}
