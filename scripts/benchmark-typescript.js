import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { arch, availableParallelism, cpus, platform, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { generate } from './workload.js';

const { values } = parseArgs({ options: { compact: { type: 'boolean' }, output: { type: 'string' } } });
const worker = fileURLToPath(new URL('./sample.js', import.meta.url));
const workloadSizes = values.compact ? [2000] : [10000, 150000];
const repetitions = values.compact ? 1 : 6;
const report = {
  recipe: 1,
  utc: new Date().toISOString(),
  node: process.version,
  system: platform(),
  release: release(),
  architecture: arch(),
  cpu: cpus()[0]?.model,
  logicalCpus: availableParallelism(),
  repetitions,
  workloads: [],
};

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}

const folder = await mkdtemp(join(tmpdir(), 'manifest-ts-bench-'));
try {
  for (const keys of workloadSizes) {
    const { source, replica, counts } = await generate(folder, keys);
    const inputBytes = { source: (await stat(source)).size, replica: (await stat(replica)).size };
    const output = join(folder, 'report');
    const samples = [];
    let expectedHash;
    for (let repeat = 1; repeat <= repetitions; repeat++) {
      const modes = repeat % 2 ? ['stream', 'typescript'] : ['typescript', 'stream'];
      for (const mode of modes) {
        const child = spawnSync(process.execPath, [worker, mode, source, replica, output], {
          encoding: 'utf8', timeout: 120000,
        });
        assert.ifError(child.error);
        assert.equal(child.status, 0, child.stderr);
        const sample = JSON.parse(child.stdout);
        assert.equal(sample.mode, mode);
        assert.deepEqual(sample.counts, counts);
        const reportSha256 = await hashFile(output);
        expectedHash ??= reportSha256;
        assert.equal(reportSha256, expectedHash, 'Report bytes differ');
        samples.push({ repeat, ...sample, reportSha256, reportBytes: (await stat(output)).size });
        await rm(output);
      }
    }
    report.workloads.push({ keys, inputBytes, counts, samples });
  }
  const json = JSON.stringify(report, null, 2) + '\n';
  if (values.output) await writeFile(values.output, json);
  else process.stdout.write(json);
} finally {
  await rm(folder, { recursive: true, force: true });
}
