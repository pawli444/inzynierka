import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { productionApps } from '../security/production-compose.ts';

const exec = promisify(execFile);
export function startResourceSampling(project: string, output: string) {
  let stopped = false;
  const errors: string[] = [];
  const done = (async () => {
    while (!stopped) {
      try {
        const containers = (
          await exec(
            'docker',
            [
              'ps',
              '--filter',
              `label=com.docker.compose.project=${project}`,
              '--format',
              '{{.ID}}',
            ],
            { timeout: 4000 },
          )
        ).stdout
          .trim()
          .split('\n')
          .filter(Boolean);
        if (containers.length) {
          const result = await exec(
            'docker',
            ['stats', '--no-stream', '--no-trunc', '--format', '{{json .}}', ...containers],
            { timeout: 6000 },
          );
          const at = Date.now();
          const rows = result.stdout
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((row) => ({ at, ...JSON.parse(row) }));
          await appendFile(
            join(output, 'docker-stats.jsonl'),
            rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
          );
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Docker sampling failed');
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  })();
  return async () => {
    stopped = true;
    await done;
    return errors;
  };
}

type Sql = (database: string, query: string) => string;
export function prepareQuerySampling(sql: Sql) {
  sql('users', 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  sql('users', 'SELECT pg_stat_statements_reset()');
}
export async function finishQuerySampling(sql: Sql, output: string) {
  const rows = JSON.parse(
    sql(
      'users',
      `SELECT COALESCE(json_agg(s),'[]'::json) FROM (
SELECT d.datname,q.calls,q.total_exec_time,q.mean_exec_time,q.rows,q.shared_blks_hit,q.shared_blks_read,
q.temp_blks_written,q.wal_bytes::text,left(q.query,2500) AS query
FROM pg_stat_statements q JOIN pg_database d ON d.oid=q.dbid
WHERE q.calls>0 AND q.query NOT ILIKE '%pg_stat_statements%'
ORDER BY q.total_exec_time DESC LIMIT 50) s`,
    ),
  );
  await writeFile(join(output, 'postgres-statements.json'), JSON.stringify(rows, null, 2) + '\n');
}
export async function collectEventLoops(
  compose: (args: string[]) => string,
  output: string,
  start: number,
  end: number,
) {
  const rows = [];
  for (const service of productionApps) {
    const records = JSON.parse(
      compose([
        'exec',
        '-T',
        service,
        'node',
        '--input-type=module',
        '-e',
        `import{readdirSync,readFileSync}from'node:fs';console.log(JSON.stringify(readdirSync('/tmp').filter(f=>/^nutriplan-loop-.*\\.jsonl$/.test(f)).flatMap(f=>readFileSync('/tmp/'+f,'utf8').trim().split('\\n').filter(Boolean).map(line=>JSON.parse(line)))))`,
      ]),
    ) as { start: number; end: number; kind: string }[];
    rows.push({
      service,
      windows: records.filter(
        (row) => row.kind === 'application' && row.start >= start && row.end <= end,
      ),
    });
  }
  await writeFile(
    join(output, 'event-loops.json'),
    JSON.stringify(
      { scope: 'complete five-second windows during k6 only', start, end, rows },
      null,
      2,
    ) + '\n',
  );
}
