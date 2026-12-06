// One independent process per observation. The reference accepts valid benchmark fixtures only.
import { createHash } from 'node:crypto';
import { readFile, writeFile, open, link, unlink } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const [mode, source, replica, output] = process.argv.slice(2);
if (!['stream', 'typescript', 'reference'].includes(mode)) throw new Error('Unknown sample mode');
const compare = mode === 'reference'
  ? undefined
  : (await import(mode === 'stream' ? '../src/compare.js' : '../dist/compare.js')).compare;
const start = performance.now();
const cpuStart = process.cpuUsage();
async function indexed(file) {
  const raw = await readFile(file);
  const map = new Map();
  for (const line of raw.toString('utf8').trimEnd().split('\n')) {
    const [key, size, sha256] = JSON.parse(line);
    map.set(key, { size, sha256 });
  }
  return { map, info: { rows: map.size, sha256: createHash('sha256').update(raw).digest('hex') } };
}
async function reference() {
  const a = await indexed(source),
    b = await indexed(replica);
  const counts = { equal: 0, missing: 0, extra: 0, changed: 0 };
  const out = [];
  // Generated keys have fixed-width ASCII suffixes; default string order is correct for this workload.
  for (const key of [...new Set([...a.map.keys(), ...b.map.keys()])].sort()) {
    const left = a.map.get(key),
      right = b.map.get(key);
    if (!right) {
      counts.missing++;
      out.push({ type: 'missing', key, source: left });
    } else if (!left) {
      counts.extra++;
      out.push({ type: 'extra', key, replica: right });
    } else if (left.size !== right.size || left.sha256 !== right.sha256) {
      counts.changed++;
      out.push({ type: 'changed', key, source: left, replica: right });
    } else counts.equal++;
  }
  const summary = { type: 'summary', version: 1, source: a.info, replica: b.info, counts };
  out.push(summary);
  const temp = output + '.partial';
  await writeFile(temp, out.map((row) => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' });
  const fd = await open(temp, 'r+');
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
  await link(temp, output);
  await unlink(temp);
  return summary;
}
const summary = compare ? await compare({ source, replica, output }) : await reference();
const seconds = (performance.now() - start) / 1000;
const cpu = process.cpuUsage(cpuStart);
console.log(
  JSON.stringify({
    mode,
    seconds,
    cpuSeconds: (cpu.user + cpu.system) / 1e6,
    peakRssKiB: process.resourceUsage().maxRSS,
    counts: summary.counts,
  }),
);
