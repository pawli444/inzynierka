import ts from 'typescript';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
export interface ResourceRoute {
  method: string;
  path: string;
  file: string;
  line: number;
}
const rootDirectory = fileURLToPath(new URL('../', import.meta.url));
function value(
  node: ts.Expression,
  bindings: Record<string, string>,
): string | boolean | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isIdentifier(node)) return bindings[node.text];
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node))
    return value(node.expression, bindings);
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
  )
    return value(node.left, bindings) === value(node.right, bindings);
  if (ts.isConditionalExpression(node)) {
    const condition = value(node.condition, bindings);
    return typeof condition === 'boolean'
      ? value(condition ? node.whenTrue : node.whenFalse, bindings)
      : undefined;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      const resolved = value(span.expression, bindings);
      if (typeof resolved !== 'string') return undefined;
      text += resolved + span.literal.text;
    }
    return text;
  }
  return undefined;
}
async function sources(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'generated' || entry.name === '__tests__' || entry.name === 'node_modules')
      continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sources(path)));
    else if (path.endsWith('.ts') && path.includes('/src/')) files.push(path);
  }
  return files;
}
export async function inventoryHttpRoutes(root = rootDirectory): Promise<ResourceRoute[]> {
  const routes: ResourceRoute[] = [];
  for (const file of (await sources(join(root, 'services'))).sort()) {
    const source = ts.createSourceFile(
      file,
      await readFile(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const walk = (node: ts.Node, bindings: Record<string, string>) => {
      if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
        const name = node.initializer.declarations[0]?.name;
        let list = node.expression;
        if (ts.isAsExpression(list)) list = list.expression;
        if (name && ts.isIdentifier(name) && ts.isArrayLiteralExpression(list)) {
          const items = list.elements.map((item) => value(item as ts.Expression, bindings));
          if (items.every((item) => typeof item === 'string')) {
            for (const item of items)
              walk(node.statement, { ...bindings, [name.text]: item as string });
            return;
          }
        }
      }
      if (ts.isCallExpression(node) && node.arguments[0]) {
        const target = node.expression;
        const receiver =
          ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)
            ? target.expression
            : undefined;
        if (receiver && ts.isIdentifier(receiver) && ['app', 'router'].includes(receiver.text)) {
          const method = ts.isPropertyAccessExpression(target)
            ? target.name.text
            : ts.isElementAccessExpression(target)
              ? value(target.argumentExpression, bindings)
              : undefined;
          if (ts.isElementAccessExpression(target) && typeof method !== 'string')
            throw new Error(`Unresolved HTTP method in ${file}`);
          const path = value(node.arguments[0], bindings);
          if (
            typeof method === 'string' &&
            ['get', 'post', 'patch', 'put', 'delete'].includes(method) &&
            typeof path !== 'string'
          )
            throw new Error(`Unresolved HTTP path in ${file}`);
          if (
            typeof method === 'string' &&
            ['get', 'post', 'patch', 'put', 'delete'].includes(method) &&
            typeof path === 'string'
          ) {
            routes.push({
              method: method.toUpperCase(),
              path,
              file: relative(root, file),
              line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
            });
          }
        }
      }
      ts.forEachChild(node, (child) => walk(child, bindings));
    };
    walk(source, {});
  }
  return routes.sort((a, b) =>
    `${a.file}:${a.path}:${a.method}`.localeCompare(`${b.file}:${b.path}:${b.method}`),
  );
}
export async function inventoryResourceRoutes(root = rootDirectory) {
  return (await inventoryHttpRoutes(root)).filter((route) => route.path.includes('/:'));
}
export async function inventoryModifyingRoutes(root = rootDirectory) {
  return (await inventoryHttpRoutes(root)).filter((route) =>
    ['POST', 'PATCH', 'PUT', 'DELETE'].includes(route.method),
  );
}
if (process.argv.includes('--mutations'))
  console.log(JSON.stringify(await inventoryModifyingRoutes(), null, 2));
if (process.argv.includes('--print'))
  console.log(JSON.stringify(await inventoryResourceRoutes(), null, 2));
