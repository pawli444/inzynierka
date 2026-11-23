import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Offline analysis: never contacts a provider or reads application credentials.
const directory = fileURLToPath(new URL('../docs/thesis/data/i132/', import.meta.url));
async function read<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(directory + name, 'utf8')) as T;
}
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const sum = (values: number[]) => money(values.reduce((total, value) => total + value, 0));
type Component = { value: string | Record<string, Component>[]; unit?: string };
type Service = {
  serviceCode: string;
  region: string;
  calculationComponents?: Record<string, Component>;
  subServices?: Service[];
  serviceCost: { monthly: number; upfront?: number };
};
type Estimate = { services: Record<string, Service>; totalCost: { monthly: number } };
type Export = {
  'Total Cost': { monthly: string };
  Metadata: { 'Share Url': string; Currency: string; 'Created On': string };
  Groups: { Services: { 'Service Cost': { monthly: string }; Region: string }[] };
};
type Scenario = {
  id: string;
  hours: number;
  regionAws: string;
  avgRps: number;
  peakRps: number;
  generationFraction: number;
  requestBytes: number;
  responseBytes: number;
  replicasPerAppService: number;
  rds: { class: string; storageGiB: number; logicalDatabases: number; deployment: string };
  redis: { class: string; nodes: number };
  logsIngestGiB: number;
  internetEgressGiB: number;
  interAzTransferGiB: number;
  regionalNatGateways: number;
  natAzCount: number;
  natProcessedGiB: number;
  publicIpv4Count: number;
  secrets: number;
  secretApiCalls: number;
  standardAlarms: number;
  ecrGiB: number;
  local: { watts: number; assumedReplacementPln: number; amortizationMonths: number };
};
type Workload = {
  appMeanCpuPerReplicaSet: number;
  appMeanRamGbPerReplicaSet: number;
  pgNodes: number;
  pgMeanCpuPerNode: number;
  pgMeanRamGbPerNode: number;
  redisNodes: number;
  redisMeanCpuPerNode: number;
  redisMeanRamGbPerNode: number;
  redisVolumeGbPerNode: number;
  etcdNodes: number;
  etcdMeanCpuPerNode: number;
  etcdMeanRamGbPerNode: number;
  proxyNodes: number;
  proxyMeanCpuPerNode: number;
  proxyMeanRamGbPerNode: number;
};
const rates = await read<{
  date: string;
  railway: {
    ramGbSecond: number;
    cpuVcpuSecond: number;
    volumeGbSecond: number;
    egressGb: number;
    proMinimumMonthly: number;
  };
  awsAdditional: {
    cloudMapResourceMonth: number;
    route53HostedZoneMonth: number;
    ecrGbMonth: number;
    publicZoneCount: number;
    privateZoneCount: number;
  };
  local: { energyNetPlnKwh: number };
  railwayWorkload: Record<string, Workload>;
}>('rates-and-assumptions.json');
const exchange = await read<{ rates: { mid: number; effectiveDate: string }[] }>('nbp-usd.json');
const fargate = await read<{
  selectedRates: Record<string, { price: string }>;
}>('fargate-rates.json');
const cpuRate = Number(fargate.selectedRates['perCPU per hour'].price);
const ramRate = Number(fargate.selectedRates['perGB per hour'].price);
const fx = exchange.rates[0].mid;
assert.equal(exchange.rates[0].effectiveDate, rates.date);

function scalar(components: Record<string, Component> | undefined, key: string): string {
  const value = components?.[key]?.value;
  assert.equal(typeof value, 'string', `Missing scalar: ${key}`);
  return value as string;
}
function row(service: Service): Record<string, Component> {
  const rows = service.calculationComponents?.columnFormIPM?.value;
  assert.ok(Array.isArray(rows) && rows.length === 1, 'Expected one instance shape');
  return rows[0];
}
function service(estimate: Estimate, code: string): Service {
  const selected = Object.values(estimate.services).filter((entry) => entry.serviceCode === code);
  assert.equal(selected.length, 1, `Expected one service: ${code}`);
  return selected[0];
}
const results = [];
const hashes: Record<string, string> = {};
for (const id of ['a', 'b', 'c']) {
  const scenario = await read<Scenario>(`scenario-${id}.json`);
  const quote = await read<Export>(`aws-${id}.json`);
  const native = await read<Estimate>(`aws-${id}-native.json`);
  const replica = scenario.replicasPerAppService;
  const seconds = scenario.hours * 3600;
  assert.equal(scenario.hours, 730);
  assert.equal(quote.Metadata.Currency, 'USD');
  assert.equal(quote.Metadata['Created On'], '11/23/2026');
  assert.equal(scenario.rds.logicalDatabases, 7);
  assert.equal(
    scenario.internetEgressGiB,
    Math.ceil(
      (scenario.avgRps * seconds * scenario.responseBytes) / 2 ** 30 + scenario.natProcessedGiB / 2,
    ),
  );
  assert.ok(scenario.avgRps <= scenario.peakRps);
  for (const entry of Object.values(native.services))
    assert.equal(entry.region, scenario.regionAws);
  const compute = Object.values(native.services).filter(
    (entry) => entry.serviceCode === 'awsFargate',
  );
  assert.equal(compute.length, 3);
  const shapes = [
    [7 * replica, 1, 2],
    [replica, 2, 4],
    [replica, 0.25, 0.5],
  ];
  compute.forEach((entry, index) => {
    const [tasks, cpu, ram] = shapes[index];
    assert.equal(Number(scalar(entry.calculationComponents, 'numberOfTasks')), tasks);
    assert.equal(Number(scalar(entry.calculationComponents, 'vcpuPerTask')), cpu);
    assert.equal(
      Number(
        scalar(
          entry.calculationComponents,
          cpu === 0.25 ? 'smallMemory' : 'memoryStandardFargateOnDemand',
        ),
      ),
      ram,
    );
    assert.equal(Number(scalar(entry.calculationComponents, 'taskDuration')), scenario.hours);
    assert.equal(entry.calculationComponents?.numberOfTasks?.unit, 'perMonth');
    const expected = sum([
      money(tasks * cpu * scenario.hours * cpuRate),
      money(tasks * ram * scenario.hours * ramRate),
    ]);
    assert.equal(entry.serviceCost.monthly, expected, 'Fargate cost or requested shape differs');
  });
  const db = service(native, 'amazonRDSPostgreSQLDB');
  assert.equal(scalar(row(db), 'Instance Type'), scenario.rds.class);
  assert.equal(scalar(row(db), 'Deployment Option'), 'Multi-AZ');
  assert.equal(scalar(row(db), 'Number of Nodes'), '1');
  assert.equal(Number(scalar(db.calculationComponents, 'storageAmount')), scenario.rds.storageGiB);
  for (const key of ['createRDSProxy', 'DatabaseInsightsSelected', 'addRDSExtendedSupport'])
    assert.equal(scalar(db.calculationComponents, key), '0');
  const cache = service(native, 'amazonElastiCache');
  assert.equal(scalar(row(cache), 'Instance Type'), scenario.redis.class);
  assert.equal(Number(scalar(row(cache), 'Number of Nodes')), scenario.redis.nodes);
  const alb = service(native, 'elasticLoadBalancing').subServices?.[0];
  assert.ok(alb);
  assert.equal(
    Number(
      scalar(alb.calculationComponents, 'sizeOfDataProcessedForEC2InstanceAndIPAddressTargets'),
    ),
    ((scenario.requestBytes + scenario.responseBytes) * scenario.avgRps * 3600) / 2 ** 30,
  );
  const watch = service(native, 'amazonCloudWatch');
  assert.equal(
    Number(scalar(watch.calculationComponents, 'sizeOfStandardLogsDataIngested')),
    scenario.logsIngestGiB,
  );
  assert.equal(scalar(watch.calculationComponents, 'logStorageOption'), '1');
  assert.equal(
    Number(scalar(watch.calculationComponents, 'numberOfStandardAlarms')),
    scenario.standardAlarms,
  );
  const secret = service(native, 'awsSecretsManager');
  assert.equal(Number(scalar(secret.calculationComponents, 'NumberOfSecrets')), scenario.secrets);
  assert.equal(
    Number(scalar(secret.calculationComponents, 'numberOfAPIs')),
    scenario.secretApiCalls,
  );
  assert.equal(secret.calculationComponents?.numberOfAPIs.unit, 'perMonth');
  const network = service(native, 'amazonVirtualPrivateCloud').subServices!;
  const nat = network.find(
    (entry) => entry.serviceCode === 'networkAddressTranslationNatGatewayVpc',
  )!;
  assert.equal(
    Number(scalar(nat.calculationComponents, 'regionalNatGatewayCount')),
    scenario.regionalNatGateways,
  );
  assert.equal(
    Number(scalar(nat.calculationComponents, 'regionalNatGatewayAzCount')),
    scenario.natAzCount,
  );
  assert.equal(
    Number(scalar(nat.calculationComponents, 'regionalNatGatewayDataProcessed')),
    scenario.natProcessedGiB,
  );
  assert.equal(scalar(nat.calculationComponents, 'numberOfGateways'), '0');
  const ip = network.find((entry) => entry.serviceCode === 'publicIpv4Address')!;
  assert.equal(
    Number(scalar(ip.calculationComponents, 'numberOfInusepublicipv4address')),
    scenario.publicIpv4Count,
  );
  const transfer = network.find((entry) => entry.serviceCode === 'dataTransferVpc')!;
  const transferRows = transfer.calculationComponents?.dataTransfer.value;
  assert.ok(Array.isArray(transferRows));
  // VPC's row fields use a different structure than instance selectors.
  const transfers = transferRows as unknown as {
    entryType: string;
    value: string;
    unit: string;
    toRegion?: string;
  }[];
  assert.equal(
    Number(transfers.find((entry) => entry.entryType === 'OUTBOUND')?.value),
    scenario.internetEgressGiB,
  );
  assert.equal(transfers.find((entry) => entry.entryType === 'OUTBOUND')?.toRegion, 'External');
  assert.equal(
    Number(transfers.find((entry) => entry.entryType === 'INTRA_REGION')?.value),
    scenario.interAzTransferGiB,
  );
  assert.ok(transfers.every((entry) => entry.unit === 'gb_month'));
  const exportedTotal = Number(quote['Total Cost'].monthly);
  assert.equal(
    sum(quote.Groups.Services.map((entry) => Number(entry['Service Cost'].monthly))),
    exportedTotal,
  );
  assert.equal(
    sum(Object.values(native.services).map((entry) => entry.serviceCost.monthly)),
    exportedTotal,
  );
  const additional = rates.awsAdditional;
  const cloudMapResources = 8 * replica; // Gateway + seven business services, no frontend discovery.
  const awsExtras = {
    cloudMap: money(cloudMapResources * additional.cloudMapResourceMonth),
    dns: money(
      (additional.publicZoneCount + additional.privateZoneCount) *
        additional.route53HostedZoneMonth,
    ),
    ecr: money(scenario.ecrGiB * additional.ecrGbMonth),
  };
  const awsUsd = sum([exportedTotal, ...Object.values(awsExtras)]);
  const workload = rates.railwayWorkload[scenario.id];
  const infraCpu =
    workload.pgNodes * workload.pgMeanCpuPerNode +
    workload.redisNodes * workload.redisMeanCpuPerNode +
    workload.etcdNodes * workload.etcdMeanCpuPerNode +
    workload.proxyNodes * workload.proxyMeanCpuPerNode;
  const infraRam =
    workload.pgNodes * workload.pgMeanRamGbPerNode +
    workload.redisNodes * workload.redisMeanRamGbPerNode +
    workload.etcdNodes * workload.etcdMeanRamGbPerNode +
    workload.proxyNodes * workload.proxyMeanRamGbPerNode;
  const railwayMeanCpu = replica * workload.appMeanCpuPerReplicaSet + infraCpu;
  const railwayMeanRamGb = replica * workload.appMeanRamGbPerReplicaSet + infraRam;
  const railwayVolumeGb =
    workload.pgNodes * scenario.rds.storageGiB +
    workload.redisNodes * workload.redisVolumeGbPerNode +
    workload.etcdNodes;
  const railwayVolumeCount = workload.pgNodes + workload.redisNodes + workload.etcdNodes;
  const railwayContainers =
    replica * 9 + workload.pgNodes + workload.redisNodes + workload.etcdNodes + workload.proxyNodes;
  const railwayServices =
    9 + workload.pgNodes + workload.redisNodes + workload.etcdNodes + workload.proxyNodes;
  assert.ok(railwayVolumeCount <= 20 && railwayServices <= 100);
  const railwayItems = {
    cpu: money(railwayMeanCpu * seconds * rates.railway.cpuVcpuSecond),
    ram: money(railwayMeanRamGb * seconds * rates.railway.ramGbSecond),
    volumes: money(railwayVolumeGb * seconds * rates.railway.volumeGbSecond),
    egress: money(scenario.internetEgressGiB * rates.railway.egressGb),
  };
  const railwayUsd = Math.max(rates.railway.proMinimumMonthly, sum(Object.values(railwayItems)));
  // Work in cents: e.g. A's half-usage case is exactly 2092.5 cents.
  // Binary floating-point dollars could incorrectly round that to USD 20.92.
  const cpuRamCents = Math.round(railwayItems.cpu * 100) + Math.round(railwayItems.ram * 100);
  const fixedCents = Math.round(railwayItems.volumes * 100) + Math.round(railwayItems.egress * 100);
  const railwaySensitivity = [0.5, 1.5].map(
    (factor) =>
      Math.max(
        rates.railway.proMinimumMonthly * 100,
        Math.round(cpuRamCents * factor + fixedCents),
      ) / 100,
  );
  const localKwh = (scenario.local.watts / 1000) * scenario.hours;
  const localEnergyPln = money(localKwh * rates.local.energyNetPlnKwh);
  const localDepreciationPln = money(
    scenario.local.assumedReplacementPln / scenario.local.amortizationMonths,
  );
  results.push({
    scenario: scenario.id,
    avgRps: scenario.avgRps,
    peakRps: scenario.peakRps,
    appTasks: 9 * replica,
    fargateVcpu: 9.25 * replica,
    fargateMemoryGiB: 18.5 * replica,
    awsCalculatorUsd: exportedTotal,
    awsExtras,
    awsUsd,
    awsPln: money(awsUsd * fx),
    awsShareUrl: quote.Metadata['Share Url'],
    railwayMeanCpu,
    railwayMeanRamGb,
    railwayVolumeGb,
    railwayVolumeCount,
    railwayContainers,
    railwayServices,
    railwayItems,
    railwayUsd,
    railwayPln: money(railwayUsd * fx),
    railwaySensitivityUsd: railwaySensitivity,
    localKwh: money(localKwh),
    localEnergyPln,
    localDepreciationPln,
    localModelPln: sum([localEnergyPln, localDepreciationPln]),
  });
}
// These witness files are immutable exports, independent of our arithmetic.
for (const id of ['a', 'b', 'c'])
  for (const suffix of ['', '-native']) {
    const file = `aws-${id}${suffix}.json`;
    hashes[file] = createHash('sha256')
      .update(await readFile(directory + file))
      .digest('hex');
  }
const output = {
  date: rates.date,
  hours: 730,
  usdPln: fx,
  kind: 'model, not bills or cloud capacity measurements',
  hashes,
  results,
};
const json = JSON.stringify(output, null, 2) + '\n';
const columns = [
  'scenario',
  'avgRps',
  'peakRps',
  'appTasks',
  'awsCalculatorUsd',
  'awsUsd',
  'awsPln',
  'railwayUsd',
  'railwayPln',
  'localEnergyPln',
  'localDepreciationPln',
  'localModelPln',
] as const;
const csv =
  [columns.join(','), ...results.map((result) => columns.map((key) => result[key]).join(','))].join(
    '\n',
  ) + '\n';
const markdown =
  [
    '| Wariant | Zadania aplikacji | AWS Calculator USD | AWS z dodatkami USD | AWS PLN | Railway USD | Railway PLN | Energia PLN | Amortyzacja PLN | Lokalnie model PLN |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...results.map(
      (result) =>
        `| ${result.scenario} | ${result.appTasks} | ${result.awsCalculatorUsd.toFixed(2)} | ${result.awsUsd.toFixed(2)} | ${result.awsPln.toFixed(2)} | ${result.railwayUsd.toFixed(2)} | ${result.railwayPln.toFixed(2)} | ${result.localEnergyPln.toFixed(2)} | ${result.localDepreciationPln.toFixed(2)} | ${result.localModelPln.toFixed(2)} |`,
    ),
  ].join('\n') + '\n';
if (process.argv.includes('--write')) {
  await writeFile(directory + 'results.json', json);
  await writeFile(directory + 'results.csv', csv);
  await writeFile(directory + 'costs.md', markdown);
} else {
  assert.equal(
    await readFile(directory + 'results.json', 'utf8'),
    json,
    'Stale results.json; run --write',
  );
  assert.equal(
    await readFile(directory + 'results.csv', 'utf8'),
    csv,
    'Stale results.csv; run --write',
  );
  assert.equal(
    await readFile(directory + 'costs.md', 'utf8'),
    markdown,
    'Stale costs.md; run --write',
  );
}
console.log(markdown);
console.log('I-132: 3 official estimates, requested shapes, totals and frozen results verified.');
