#!/usr/bin/env node
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inputName = process.argv[2];
const port = Number(process.argv[3]);

if (!inputName || !Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('Usage: node scripts/create-service.ts <name> <port>');
  process.exit(2);
}

if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(inputName)) {
  console.error('Service name must be lowercase kebab-case and start with a letter.');
  process.exit(2);
}

const serviceName = inputName.endsWith('-service') ? inputName : `${inputName}-service`;
const servicePackage = `@nutriplan/${serviceName}`;
const destination = path.join(root, 'services', serviceName);
const template = path.join(root, 'templates', 'service');

try {
  await readdir(destination);
  console.error(`Target already exists: services/${serviceName}`);
  process.exit(1);
} catch (error) {
  if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
}

await mkdir(path.dirname(destination), { recursive: true });
await cp(template, destination, { recursive: true, errorOnExist: true });

const replacements = {
  '{{SERVICE_NAME}}': serviceName,
  '{{SERVICE_PACKAGE}}': servicePackage,
  '{{SERVICE_PORT}}': String(port),
  '{{SERVICE_DIRECTORY}}': serviceName,
};

async function renderDirectory(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await renderDirectory(entryPath);
      continue;
    }
    const original = await readFile(entryPath, 'utf8');
    const rendered = Object.entries(replacements).reduce(
      (contents, [placeholder, value]) => contents.replaceAll(placeholder, value),
      original,
    );
    await writeFile(entryPath, rendered);
  }
}

await renderDirectory(destination);
console.log(`Created services/${serviceName} on port ${port}.`);
console.log(`Run npm install, then npm run dev --workspace=${servicePackage} for development.`);
console.log(
  `For compiled JavaScript, run npm run build --workspace=${servicePackage}, then npm start --workspace=${servicePackage}.`,
);
