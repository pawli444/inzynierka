import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const targets: string[] = JSON.parse(
  await readFile('security/dependencies/container-targets.json', 'utf8'),
);
const results = [];
for (const image of targets.filter((target) =>
  /^nutriplan-(api-gateway|[a-z]+-service):/.test(target),
)) {
  const service = image.slice('nutriplan-'.length).split(':')[0];
  const imageId = spawnSync('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], {
    encoding: 'utf8',
  });
  if (imageId.status !== 0) throw new Error(`Missing image: ${image}`);
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--entrypoint',
      'node',
      imageId.stdout.trim(),
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `import { existsSync } from 'node:fs';
       import { execFileSync } from 'node:child_process';
       if (existsSync('/usr/local/lib/node_modules/npm') || existsSync('/usr/local/bin/npm') || existsSync('/usr/local/bin/npx')) throw Error('Global npm still present');
       await import(${JSON.stringify(`./services/${service}/src/app.ts`)});
       execFileSync('./node_modules/.bin/tsx', ['--version']);
       console.log(JSON.stringify({uid:process.getuid(),moduleImported:true,tsxExecutable:true,globalNpmAbsent:true}));`,
    ],
    { encoding: 'utf8', timeout: 30000 },
  );
  if (result.error || result.status !== 0)
    throw new Error(`Runtime smoke failed: ${image}, exit ${result.status}. ${result.stderr}`);
  results.push({ image, imageId: imageId.stdout.trim(), ...JSON.parse(result.stdout.trim()) });
  console.log(JSON.stringify({ image, passed: true }));
}
const output = resolve(
  process.env.NUTRIPLAN_IMAGE_SMOKE_OUTPUT ??
    `security/dependencies/runtime-${new Date().toISOString().replaceAll(':', '-')}.json`,
);
await mkdir(resolve(output, '..'), { recursive: true });
await writeFile(
  output,
  JSON.stringify({ date: new Date().toISOString(), results }, null, 2) + '\n',
  {
    flag: 'wx',
  },
);
