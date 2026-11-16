import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.argv.slice(2).some((arg) => arg !== '--images'))
  throw new Error('Usage: npm run security:dependencies -- [--images]');
const withImages = process.argv.includes('--images');
const output = resolve(
  process.env.NUTRIPLAN_DEPENDENCIES_OUTPUT ??
    `security/dependencies/run-${new Date().toISOString().replaceAll(':', '-')}.json`,
);
const temporary = await mkdtemp(join(tmpdir(), 'nutriplan-dependencies-'));
const toolDir = join(
  process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'),
  'nutriplan-security/bin',
);
const tool = (name: string) =>
  process.env[`${name.toUpperCase()}_BIN`] ??
  (existsSync(join(toolDir, name)) ? join(toolDir, name) : name);
function run(command: string, args: string[], allowed = [0]) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 600000,
  });
  if (result.error || !allowed.includes(result.status ?? -1))
    throw new Error(
      `Security command failed: ${command} (status ${result.status ?? 'unavailable'}). No scan success is recorded.`,
    );
  return { exitCode: result.status!, stdout: result.stdout };
}
async function json(path: string) {
  return JSON.parse(await readFile(path, 'utf8'));
}
try {
  if (run('git', ['rev-parse', '--is-shallow-repository']).stdout.trim() !== 'false')
    throw new Error('Full Git history is required; fetch missing history before scanning.');
  const head = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const workspaceDirty = run('git', ['status', '--porcelain']).stdout.trim().length > 0;
  const commits = Number(run('git', ['rev-list', '--count', '--all']).stdout.trim());
  const historicalFiles = run('git', ['log', '--all', '--format=', '--name-only']).stdout.split(
    '\n',
  );
  const envFiles = [
    ...new Set(
      historicalFiles.filter(
        (path) => /(^|\/)\.env(?:\..+)?$/.test(path) && !path.endsWith('.env.example'),
      ),
    ),
  ].sort();
  const leaksFile = join(temporary, 'gitleaks.json');
  const gitleaks = run(
    tool('gitleaks'),
    [
      'git',
      '.',
      '--log-opts=--all',
      '--redact=100',
      '--no-banner',
      '--no-color',
      '--report-format=json',
      `--report-path=${leaksFile}`,
    ],
    [0, 1],
  );
  const leakResults = await json(leaksFile);
  if (!Array.isArray(leakResults)) throw new Error('Invalid Gitleaks report');
  const leaks = leakResults.map((finding) => ({
    rule: finding.RuleID,
    file: finding.File,
    line: finding.StartLine,
    commit: finding.Commit,
    fingerprint: finding.Fingerprint,
  }));
  if ((gitleaks.exitCode === 0) !== (leaks.length === 0))
    throw new Error('Gitleaks exit code does not match findings');
  const npm = run('npm', ['audit', '--audit-level=high', '--json'], [0, 1]);
  const audit = JSON.parse(npm.stdout);
  if (audit.error || !audit.metadata?.vulnerabilities || !audit.vulnerabilities)
    throw new Error('npm audit returned no usable vulnerability report');
  const npmFindings = Object.values(audit.vulnerabilities).map((finding) => {
    const value = finding as { name: string; severity: string; range: string };
    return { package: value.name, severity: value.severity, range: value.range };
  });
  const images = [];
  if (withImages) {
    const targets: string[] = await json(resolve('security/dependencies/container-targets.json'));
    for (const [index, image] of targets.entries()) {
      // Pin the scan to the inspected ID even if a local tag is changed during execution.
      const imageId = run('docker', [
        'image',
        'inspect',
        image,
        '--format',
        '{{.Id}}',
      ]).stdout.trim();
      const reportPath = join(temporary, `image-${index}.json`);
      const scanned = run(
        tool('trivy'),
        [
          'image',
          '--scanners',
          'vuln',
          '--severity',
          'HIGH,CRITICAL',
          '--exit-code',
          '1',
          ...(index === 0 ? [] : ['--skip-db-update']),
          '--format',
          'json',
          '--output',
          reportPath,
          '--image-src',
          'docker',
          ...(process.env.TRIVY_CACHE_DIR ? ['--cache-dir', process.env.TRIVY_CACHE_DIR] : []),
          imageId,
        ],
        [0, 1],
      );
      const report = await json(reportPath);
      if (report.Metadata?.ImageID !== imageId || !Array.isArray(report.Results))
        throw new Error(`Trivy did not produce a complete report for ${image}`);
      const findings = report.Results.flatMap(
        (result: { Vulnerabilities?: Record<string, string>[] }) =>
          (result.Vulnerabilities ?? []).map((v) => ({
            id: v.VulnerabilityID,
            package: v.PkgName,
            path: v.PkgPath,
            installed: v.InstalledVersion,
            fixed: v.FixedVersion,
            severity: v.Severity,
          })),
      );
      if ((scanned.exitCode === 0) !== (findings.length === 0))
        throw new Error(`Trivy exit code does not match findings for ${image}`);
      images.push({ image, imageId, os: report.Metadata.OS, findings });
      console.log(JSON.stringify({ image, highCritical: findings.length }));
    }
  }
  const highCritical =
    audit.metadata.vulnerabilities.high + audit.metadata.vulnerabilities.critical;
  const passed =
    envFiles.length === 0 &&
    leaks.length === 0 &&
    highCritical === 0 &&
    images.every((image) => image.findings.length === 0);
  const report = {
    date: new Date().toISOString(),
    head,
    workspaceDirty,
    commits,
    tools: {
      gitleaks: run(tool('gitleaks'), ['version']).stdout.trim(),
      ...(withImages ? { trivy: run(tool('trivy'), ['--version']).stdout.trim() } : {}),
    },
    history: {
      shallow: false,
      envFiles,
      gitleaksExitCode: gitleaks.exitCode,
      unresolvedFindings: leaks,
    },
    npm: { exitCode: npm.exitCode, counts: audit.metadata.vulnerabilities, findings: npmFindings },
    imageScope: withImages
      ? 'All targets in container-targets.json, HIGH/CRITICAL only'
      : 'Not scanned in this run',
    images,
    passed,
  };
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ passed, output }));
  if (!passed) process.exitCode = 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
