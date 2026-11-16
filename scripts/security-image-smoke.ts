import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

if (process.argv.slice(2).some((arg) => arg !== '--hardened'))
  throw new Error('Usage: npm run security:images:smoke -- [--hardened]');
const hardened = process.argv.includes('--hardened');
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
      ...(hardened
        ? [
            '--read-only',
            '--cap-drop=ALL',
            '--security-opt=no-new-privileges',
            '--tmpfs',
            '/tmp:rw,noexec,nosuid,size=64m,mode=1777',
            '--memory=512m',
            '--cpus=1',
          ]
        : []),
      '--entrypoint',
      'node',
      imageId.stdout.trim(),
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `import { existsSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs';
       import { execFileSync } from 'node:child_process';
       if (process.getuid() === 0) throw Error('Runtime must not run as root');
       if (existsSync('/usr/local/lib/node_modules/npm') || existsSync('/usr/local/bin/npm') || existsSync('/usr/local/bin/npx')) throw Error('Global npm still present');
       await import(${JSON.stringify(`./services/${service}/src/app.ts`)});
       execFileSync('./node_modules/.bin/tsx', ['--version']);
       let restrictions;
       if (${hardened}) {
         const probe = ${JSON.stringify(`/app/services/${service}/.readonly-probe`)};
         let denied = false;
         try { writeFileSync(probe, 'probe'); unlinkSync(probe); }
         catch (error) { if (error.code !== 'EROFS') throw error; denied = true; }
         if (!denied) throw Error('Root filesystem is writable');
         writeFileSync('/tmp/runtime-smoke-probe', 'probe');
         unlinkSync('/tmp/runtime-smoke-probe');
         const status = readFileSync('/proc/self/status', 'utf8');
         if (!/^CapEff:\\s+0+$/m.test(status) || !/^NoNewPrivs:\\s+1$/m.test(status)) throw Error('Process restrictions missing');
         restrictions = {readOnlyVerified:true,tmpWritable:true,effectiveCapabilitiesZero:true,noNewPrivileges:true};
       }
       console.log(JSON.stringify({uid:process.getuid(),moduleImported:true,tsxExecutable:true,globalNpmAbsent:true,...restrictions}));`,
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
  JSON.stringify({ date: new Date().toISOString(), hardened, results }, null, 2) + '\n',
  {
    flag: 'wx',
  },
);
