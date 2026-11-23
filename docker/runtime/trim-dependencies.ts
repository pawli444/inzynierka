import { access, readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

// This script edits only the production dependency installation in a Docker build stage.
if (process.cwd() !== '/app') throw new Error('Run in the production image builder at /app.');
const modules = '/app/node_modules';
const prisma = join(modules, '@prisma/client');
const expectedCompilers = new Set([
  'query_compiler_fast_bg.postgresql.mjs',
  'query_compiler_fast_bg.postgresql.wasm-base64.mjs',
]);

async function trimPrismaCompilers() {
  let manifest;
  try {
    manifest = await readFile(join(prisma, 'package.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; // Gateway uses no Prisma client.
    throw error;
  }
  if (JSON.parse(manifest).version !== '7.10.1')
    throw new Error('Review retained PostgreSQL compiler files for the new Prisma version.');
  const runtime = join(prisma, 'runtime');
  await Promise.all([...expectedCompilers].map((file) => access(join(runtime, file))));
  for (const file of await readdir(runtime, { withFileTypes: true })) {
    if (
      file.isFile() &&
      file.name.startsWith('query_compiler_') &&
      !expectedCompilers.has(file.name)
    )
      await unlink(join(runtime, file.name));
  }
}

async function trimDevelopmentFiles(directory: string) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await trimDevelopmentFiles(path);
    else if (entry.isFile() && /(?:\.d\.[cm]?ts|\.[cm]?[jt]sx?\.map)$/.test(entry.name))
      await unlink(path);
  }
}

await trimPrismaCompilers();
await trimDevelopmentFiles(modules);
