import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { BenchmarkEnvironment } from './types.ts';

const researchDirectories = ['libs', 'services', 'scripts', 'templates'];
const researchFiles = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'eslint.config.js',
  'jest.config.ts',
  '.nvmrc',
];

async function sourceFiles(root: string, relative: string): Promise<string[]> {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (['generated', 'node_modules', 'dist', 'coverage'].includes(entry.name)) continue;
    const filename = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(root, filename)));
    else if (entry.isFile() && /\.(ts|js|json|prisma|sql)$/.test(entry.name)) files.push(filename);
  }
  return files;
}

async function readGitCommit(root: string) {
  try {
    let directory = path.join(root, '.git');
    if ((await stat(directory)).isFile()) {
      const pointer = await readFile(directory, 'utf8');
      directory = path.resolve(root, pointer.replace(/^gitdir:\s*/, '').trim());
    }
    const head = (await readFile(path.join(directory, 'HEAD'), 'utf8')).trim();
    if (/^[a-f0-9]{40,64}$/.test(head)) return head;
    const ref = head.replace(/^ref:\s*/, '');
    if (!/^refs\/[a-zA-Z0-9_./-]+$/.test(ref) || ref.includes('..')) return 'unavailable';
    try {
      return (await readFile(path.join(directory, ref), 'utf8')).trim();
    } catch {
      const packed = await readFile(path.join(directory, 'packed-refs'), 'utf8');
      return (
        packed
          .split('\n')
          .find((line) => line.endsWith(` ${ref}`))
          ?.split(' ')[0] ?? 'unavailable'
      );
    }
  } catch {
    return 'unavailable';
  }
}

export async function benchmarkEnvironment(
  root: string,
  scope: 'research' | 'runtime' = 'research',
): Promise<BenchmarkEnvironment> {
  const directories =
    scope === 'runtime'
      ? ['libs/common', 'libs/contracts', 'services/recommendations-service/src']
      : researchDirectories;
  const files = (
    await Promise.all(directories.map((directory) => sourceFiles(root, directory)))
  ).flat();
  files.push(...(scope === 'runtime' ? ['package.json'] : researchFiles));
  const hash = createHash('sha256');
  for (const file of files.sort())
    hash
      .update(file)
      .update('\0')
      .update(await readFile(path.join(root, file)))
      .update('\0');
  let codeDirty: boolean | null = null;
  try {
    if (scope === 'research')
      codeDirty =
        execFileSync('git', ['status', '--porcelain'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim() !== '';
  } catch {
    /* Restricted environments may prohibit child processes; the source hash remains exact. */
  }
  const cpus = os.cpus();
  return {
    codeCommit: await readGitCommit(root),
    codeDirty,
    sourceHash: hash.digest('hex'),
    nodeVersion: process.version,
    platform: os.platform(),
    architecture: os.arch(),
    osRelease: os.release(),
    cpuModel: cpus[0]?.model ?? 'unknown',
    logicalCpus: cpus.length,
    totalMemoryBytes: os.totalmem(),
  };
}
