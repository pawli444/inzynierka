import { execFile } from 'node:child_process';
import { cpus } from 'node:os';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';

const exec = promisify(execFile);
export const HOST_CPU_LIMIT_PERCENT = 30;

export function assessHostLoad(samples: number[], source: 'windows-host' | 'native-host') {
  if (
    !samples.length ||
    samples.some((sample) => !Number.isFinite(sample) || sample < 0 || sample > 100)
  )
    throw new Error('Invalid host CPU measurement');
  const averagePercent = samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
  return {
    source,
    samplesPercent: samples,
    averagePercent,
    limitPercent: HOST_CPU_LIMIT_PERCENT,
    quiet: averagePercent < HOST_CPU_LIMIT_PERCENT,
  };
}

/** Admission only, before starting the SUT; WSL CPU counters omit Windows workloads. */
export async function readHostLoad() {
  if (process.env.WSL_DISTRO_NAME) {
    const command = `$ErrorActionPreference = 'Stop'; $samples = @(); for ($i=0; $i -lt 3; $i++) {
      $counter = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'";
      if ($null -eq $counter.PercentProcessorTime) { throw 'Missing host CPU counter' }
      $samples += [double]$counter.PercentProcessorTime;
      if ($i -lt 2) { Start-Sleep -Seconds 1 }
    }; ConvertTo-Json -Compress -InputObject $samples`;
    const result = await exec(
      '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { timeout: 20000 },
    );
    const samples: unknown = JSON.parse(result.stdout.trim());
    if (
      !Array.isArray(samples) ||
      samples.length !== 3 ||
      samples.some((sample) => typeof sample !== 'number')
    )
      throw new Error('Windows host CPU measurement unavailable');
    return assessHostLoad(samples, 'windows-host');
  }
  const snapshot = () =>
    cpus().reduce(
      (sum, { times }) => ({
        idle: sum.idle + times.idle,
        total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
      }),
      { idle: 0, total: 0 },
    );
  const start = snapshot();
  await setTimeout(1000);
  const end = snapshot(),
    elapsed = end.total - start.total;
  if (elapsed <= 0) throw new Error('Host CPU measurement unavailable');
  return assessHostLoad(
    [Math.max(0, Math.min(100, 100 * (1 - (end.idle - start.idle) / elapsed)))],
    'native-host',
  );
}
