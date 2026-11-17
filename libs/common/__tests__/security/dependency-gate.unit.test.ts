import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

it.each(['missing-report', 'inconsistent-exit', 'invalid-npm-report'])(
  'fails closed for a scanner failure: %s',
  (mode) => {
    const temporary = mkdtempSync(join(tmpdir(), 'dependency-gate-test-'));
    const gitleaks = join(temporary, 'gitleaks');
    const output = join(temporary, 'result.json');
    try {
      writeFileSync(
        gitleaks,
        `#!${process.execPath}\n` +
          `const fs=require('node:fs');\n` +
          (mode === 'missing-report'
            ? 'process.exit(0);\n'
            : `fs.writeFileSync(process.argv.find(arg=>arg.startsWith('--report-path=')).slice(14),'[]');\nprocess.exit(${mode === 'inconsistent-exit' ? 1 : 0});\n`),
        { mode: 0o755 },
      );
      writeFileSync(join(temporary, 'npm'), `#!${process.execPath}\nconsole.log('{}');\n`, {
        mode: 0o755,
      });
      for (const args of [
        ['init', '--quiet'],
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.test',
          'commit',
          '--allow-empty',
          '--quiet',
          '-m',
          'fixture',
        ],
      ]) {
        const git = spawnSync('git', args, { cwd: temporary, encoding: 'utf8' });
        if (git.status !== 0) throw new Error('Cannot initialize isolated scanner fixture');
      }
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          createRequire(import.meta.url).resolve('tsx'),
          resolve('scripts/security-dependencies.ts'),
        ],
        {
          cwd: temporary,
          encoding: 'utf8',
          env: {
            ...process.env,
            GITLEAKS_BIN: gitleaks,
            NUTRIPLAN_DEPENDENCIES_OUTPUT: output,
            PATH: temporary + ':' + process.env.PATH,
          },
          timeout: 15000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        mode === 'missing-report'
          ? /ENOENT/
          : mode === 'inconsistent-exit'
            ? /exit code does not match/
            : /no usable vulnerability report/,
      );
      expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
