import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const directory = new URL('../../docs/diagrams/', import.meta.url);
const files = (await readdir(directory)).filter((file) => file.endsWith('.mmd')).sort();
assert.equal(files.length, 13, 'Expected C4 x3, ERD x7 and three process diagrams');
const temporary = await mkdtemp(join(tmpdir(), 'nutriplan-diagrams-'));
const url = 'https://cdn.jsdelivr.net/npm/mermaid@11.12.0/dist/mermaid.min.js';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
let browser;
try {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, 'Mermaid download failed');
  const bundle = await response.text();
  assert.equal(
    sha(bundle),
    '07e37dfa97b337ccc85365d57eddf99b9706f09db3b59b260d0333b23b343c4b',
    'Unexpected Mermaid bundle checksum',
  );
  const script = join(temporary, 'mermaid.js');
  await writeFile(script, bundle);
  browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1800, height: 1000 } });
  await page.addScriptTag({ path: script });
  const diagrams = [];
  for (const file of files) {
    const source = await readFile(new URL(file, directory), 'utf8');
    const rendered = await page.evaluate(
      async ({ source, id }) => {
        const mermaid = (
          globalThis as unknown as {
            mermaid: {
              initialize: (config: unknown) => void;
              render: (id: string, source: string) => Promise<{ svg: string }>;
            };
          }
        ).mermaid;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'neutral',
          fontFamily: 'DejaVu Sans, Arial, sans-serif',
          htmlLabels: false,
          deterministicIds: true,
          deterministicIDSeed: id,
          flowchart: {
            htmlLabels: false,
            useMaxWidth: false,
            nodeSpacing: 45,
            rankSpacing: 65,
            wrappingWidth: 320,
          },
          er: { useMaxWidth: false },
        });
        const result = await mermaid.render(id, source);
        const container = globalThis.document.createElement('div');
        container.innerHTML = result.svg;
        const svg = container.querySelector('svg')!;
        const box = svg.getAttribute('viewBox')!.split(/\s+/).map(Number);
        svg.setAttribute('width', String(Math.ceil(box[2])));
        svg.setAttribute('height', String(Math.ceil(box[3])));
        svg.style.maxWidth = 'none';
        // Mermaid's neutral ER theme inherits the same grey for labels and their backgrounds.
        // Keep relationship labels readable in exported standalone SVGs.
        for (const label of svg.querySelectorAll<SVGElement>('.edgeLabel text, .edgeLabel tspan'))
          label.style.fill = '#222';
        for (const background of svg.querySelectorAll<SVGElement>('.edgeLabel rect.background'))
          background.style.fill = '#fff';
        return { svg: svg.outerHTML, width: Math.ceil(box[2]), height: Math.ceil(box[3]) };
      },
      { source, id: 'nutriplan-' + file.replace(/\W/g, '-') },
    );
    assert.ok(rendered.width > 100 && rendered.height > 50, `Invalid SVG dimensions ${file}`);
    const target = file.replace(/\.mmd$/, '.svg');
    await writeFile(new URL(target, directory), rendered.svg + '\n');
    if (process.env.NUTRIPLAN_DIAGRAM_PREVIEWS) {
      await mkdir(process.env.NUTRIPLAN_DIAGRAM_PREVIEWS, { recursive: true });
      await page.setContent(rendered.svg);
      await page.locator('svg').evaluate((element) => {
        const width = Number(element.getAttribute('width'));
        if (width > 2000) {
          element.setAttribute(
            'height',
            String((Number(element.getAttribute('height')) * 2000) / width),
          );
          element.setAttribute('width', '2000');
        }
      });
      await page.locator('svg').screenshot({
        path: join(process.env.NUTRIPLAN_DIAGRAM_PREVIEWS, file.replace(/\.mmd$/, '.png')),
      });
    }
    diagrams.push({
      source: file,
      svg: target,
      sourceSha256: sha(source),
      svgSha256: sha(rendered.svg + '\n'),
      width: rendered.width,
      height: rendered.height,
    });
    console.log('Rendered', file, `${rendered.width}x${rendered.height}`);
  }
  await writeFile(
    new URL('render-report.json', directory),
    JSON.stringify(
      {
        mermaidVersion: '11.12.0',
        mermaidUrl: url,
        mermaidBundleSha256: sha(bundle),
        rendererSha256: sha(await readFile(new URL('./render.ts', import.meta.url), 'utf8')),
        chromiumVersion: browser.version(),
        fontFamily: 'DejaVu Sans, Arial, sans-serif',
        format: 'Vector SVG; no raster DPI limit',
        diagrams,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  await browser?.close();
  await rm(temporary, { recursive: true, force: true });
}
