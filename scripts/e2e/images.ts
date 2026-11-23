import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { productionApps } from '../security/production-compose.ts';

export function sessionImages(release: string) {
  return [
    ...productionApps.map((name) => `nutriplan-${name}:${release}`),
    `nutriplan-migrations:${release}`,
    `nutriplan-postgres:16-${release}`,
    `nutriplan-tls-proxy:1.30.6-${release}`,
  ];
}

/** Reuse app images only when handwritten runtime sources match this checkout. */
export async function verifyApplicationSources(imageTag = 'latest') {
  async function files(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    return (
      await Promise.all(
        entries
          .filter(
            (entry) =>
              !['node_modules', 'generated', '__tests__', '__fixtures__'].includes(entry.name),
          )
          .map((entry) => {
            const path = directory + '/' + entry.name;
            return entry.isDirectory()
              ? files(path)
              : Promise.resolve(
                  /\.(ts|json|sql)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)
                    ? [path]
                    : [],
                );
          }),
      )
    ).flat();
  }
  const libraries = [
    ...(await files('libs/common/src')),
    ...(await files('libs/contracts/src')),
    'libs/common/package.json',
    'libs/contracts/package.json',
  ];
  const evidence: { service: string; filesChecked: number }[] = [];
  for (const service of productionApps) {
    const paths = [...libraries, ...(await files(`services/${service}`))].sort();
    const expected = Object.fromEntries(
      await Promise.all(
        paths.map(async (path) => [
          path,
          createHash('sha256')
            .update(await readFile(path))
            .digest('hex'),
        ]),
      ),
    );
    const script = `const fs=require('node:fs'),crypto=require('node:crypto');const paths=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify(Object.fromEntries(paths.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync('/app/'+p)).digest('hex')]))));`;
    const result = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--pull',
        'never',
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges:true',
        '--entrypoint',
        'node',
        '-i',
        `nutriplan-${service}:${imageTag}`,
        '-e',
        script,
      ],
      {
        input: JSON.stringify(paths),
        encoding: 'utf8',
        timeout: 30000,
      },
    );
    if (result.status !== 0 || result.error)
      throw new Error(`Missing or outdated ${service} image. Use npm run test:e2e -- --build`);
    const actual: Record<string, string> = JSON.parse(result.stdout);
    if (paths.some((path) => actual[path] !== expected[path]))
      throw new Error(`Runtime sources differ in ${service}. Use npm run test:e2e -- --build`);
    evidence.push({ service, filesChecked: paths.length });
  }
  return evidence;
}
