import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, arch, platform, release, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const full = args[0] === '--full';
if (full) args.shift();
const destination = args.length === 2 && args[0] === '--output' ? resolve(args[1]) : null;
if (args.length && !destination)
  throw new Error('Usage: node scripts/verify.js [--full] [--output file]');
function node(argv, cwd = root) {
  const result = spawnSync(process.execPath, argv, { cwd, encoding: 'utf8', timeout: 120000 });
  if (result.error || result.status !== 0)
    throw new Error(result.error?.message || result.stdout + '\n' + result.stderr);
  return result.stdout;
}
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
async function generate(folder, n) {
  const source = join(folder, 'source'),
    replica = join(folder, 'replica');
  const a = await open(source, 'w'),
    b = await open(replica, 'w');
  const counts = { equal: 0, missing: 0, extra: 0, changed: 0 };
  try {
    for (let base = 0; base < n; base += 1000) {
      const left = [],
        right = [];
      for (let i = base; i < Math.min(base + 1000, n); i++) {
        const key = 'objects/' + String(i).padStart(10, '0');
        const size = String(i * 3),
          hash = digest(key);
        const row = JSON.stringify([key, size, hash]);
        if (i % 47 === 0) {
          right.push(row);
          counts.extra++;
        } else if (i % 31 === 0) {
          left.push(row);
          counts.missing++;
        } else if (i % 23 === 0) {
          left.push(row);
          right.push(JSON.stringify([key, size, digest('changed' + key)]));
          counts.changed++;
        } else {
          left.push(row);
          right.push(row);
          counts.equal++;
        }
      }
      await a.writeFile(left.join('\n') + '\n');
      await b.writeFile(right.join('\n') + '\n');
    }
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
  return { source, replica, counts };
}
async function negativeControl(folder) {
  const copy = join(folder, 'mutation');
  await mkdir(copy);
  for (const dir of ['src', 'test'])
    await cp(join(root, dir), join(copy, dir), { recursive: true });
  await cp(join(root, 'package.json'), join(copy, 'package.json'));
  const path = join(copy, 'src/compare.js');
  const code = await readFile(path, 'utf8');
  const guard = 'left.size === right.size && left.sha256 === right.sha256';
  assert.equal(code.split(guard).length, 2);
  await writeFile(path, code.replace(guard, 'left.size === right.size'));
  const result = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-name-pattern=32 seeded', 'test/compare.test.js'],
    { cwd: copy, encoding: 'utf8', timeout: 30000 },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /not ok .*32 seeded/);
  assert.match(result.stdout, /ERR_ASSERTION/);
  return { mutation: 'ignore digest when byte counts match', detected: true };
}
function median(values) {
  const v = [...values].sort((a, b) => a - b);
  return (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2;
}
function headline(report) {
  const last = report.workloads.at(-1);
  const peak = (mode) =>
    median(last.samples.filter((s) => s.mode === mode).map((s) => s.peakRssKiB)) / 1024;
  return `At ${last.keys.toLocaleString('en-US')} distinct keys, median peak RSS was ${peak('stream').toFixed(1)} MiB for the streaming merge and ${peak('reference').toFixed(1)} MiB for the in-memory reference.`;
}
const folder = await mkdtemp(join(tmpdir(), 'manifest-verify-'));
try {
  console.log(node(['--test', 'test/compare.test.js', 'test/publication.test.js']));
  const mutation = await negativeControl(folder);
  const report = {
    utc: new Date().toISOString(),
    node: process.version,
    system: platform(),
    release: release(),
    architecture: arch(),
    logicalCpus: availableParallelism(),
    mutation,
    workloads: [],
  };
  for (const n of full ? [10000, 150000] : [2000]) {
    const { source, replica, counts } = await generate(folder, n);
    const samples = [];
    let referenceHash;
    for (let repeat = 1; repeat <= (full ? 3 : 1); repeat++) {
      for (const mode of repeat % 2 ? ['stream', 'reference'] : ['reference', 'stream']) {
        const output = join(folder, `report-${n}-${repeat}-${mode}`);
        const observation = JSON.parse(node(['scripts/sample.js', mode, source, replica, output]));
        assert.deepEqual(observation.counts, counts);
        const raw = await readFile(output);
        const checksum = digest(raw);
        referenceHash ??= checksum;
        assert.equal(checksum, referenceHash, 'Report bytes differ between implementations');
        samples.push({ repeat, ...observation, reportSha256: checksum, reportBytes: raw.length });
      }
    }
    report.workloads.push({ keys: n, counts, samples });
  }
  const recordPath = join(root, 'results', 'local.json');
  let recorded;
  try {
    recorded = JSON.parse(await readFile(recordPath, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (recorded)
    assert.ok(
      (await readFile(join(root, 'README.md'), 'utf8')).split(/\r?\n/).includes(headline(recorded)),
      'README measurement differs from the raw record',
    );
  if (destination) {
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(headline(report));
} finally {
  await rm(folder, { recursive: true, force: true });
}
