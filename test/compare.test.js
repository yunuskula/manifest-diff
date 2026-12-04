import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compare } from '../src/compare.js';
import { inventory } from '../src/inventory.js';

const H = '0'.repeat(64);
const J = '1'.repeat(64);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const asText = (rows) =>
  rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');

async function space(t) {
  const dir = await mkdtemp(join(tmpdir(), 'manifest-diff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    dir,
    source: join(dir, 'source'),
    replica: join(dir, 'replica'),
    output: join(dir, 'report'),
  };
}

test('bytewise Unicode order, exact sizes, CRLF, and unterminated last line', async (t) => {
  const p = await space(t);
  const left = asText([
    ['a', '9007199254740992', H],
    ['\uE000', '1', H],
    ['😀', '0', H],
  ]).replaceAll('\n', '\r\n');
  const right = asText([
    ['a', '9007199254740993', H],
    ['😀', '0', H],
  ]).trimEnd();
  await writeFile(p.source, left);
  await writeFile(p.replica, right);
  const summary = await compare(p);
  assert.deepEqual(summary.counts, { equal: 1, missing: 1, extra: 0, changed: 1 });
  assert.equal(summary.source.sha256, hash(left));
  assert.equal(summary.replica.sha256, hash(right));
  const records = (await readFile(p.output, 'utf8')).trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(records[0], {
    type: 'changed',
    key: 'a',
    source: { size: '9007199254740992', sha256: H },
    replica: { size: '9007199254740993', sha256: H },
  });
  assert.deepEqual(records[1], {
    type: 'missing',
    key: '\uE000',
    source: { size: '1', sha256: H },
  });
  assert.deepEqual(records[2], summary);
});

test('rejects malformed, duplicate or unsorted rows even after staging differences', async (t) => {
  const p = await space(t);
  await writeFile(p.replica, '');
  const first = asText([['b', '1', H]]);
  for (const bad of [
    asText([['b', '1', H]]),
    asText([['a', '1', H]]),
    '\n',
    '{',
    '[0,0,0]',
    asText([['\ud800', '1', H]]),
    asText([['c', '01', H]]),
    asText([['c', 1, H]]),
    asText([['c', '18446744073709551616', H]]),
    asText([['c', '1', 'x'.repeat(64)]]),
    Buffer.from([0xc3, 0x28]),
    'x'.repeat(65537),
  ]) {
    await writeFile(p.source, Buffer.concat([Buffer.from(first), Buffer.from(bad)]));
    await assert.rejects(compare(p), /source line 2/);
    assert.deepEqual((await readdir(p.dir)).sort(), ['replica', 'source']);
  }
});

test('accepts exactly the byte limit across a chunk boundary', async (t) => {
  const p = await space(t);
  const make = (key) => JSON.stringify([key, '0', H]);
  const key = 'z'.repeat(65536 - make('').length);
  const data = make('a') + '\n' + make(key) + '\n';
  await writeFile(p.source, data);
  await writeFile(p.replica, '');
  assert.equal((await compare(p)).counts.missing, 2);
});

test('detects a modified open snapshot before reporting success', async (t) => {
  const p = await space(t);
  await writeFile(p.source, asText([['a', '0', H]]));
  const iter = inventory(p.source, 'source', { rows: 0 });
  assert.equal((await iter.next()).value.key, 'a');
  await writeFile(p.source, '');
  await assert.rejects(iter.next(), /changed during the scan/);
});

test('two concurrent publishers leave exactly one complete report', async (t) => {
  const p = await space(t);
  await writeFile(p.source, '');
  await writeFile(p.replica, '');
  const results = await Promise.allSettled([compare(p), compare(p)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'EEXIST');
  assert.equal(JSON.parse(await readFile(p.output, 'utf8')).type, 'summary');
  assert.deepEqual((await readdir(p.dir)).sort(), ['replica', 'report', 'source']);
});

test('32 seeded pairs agree with an independent Map-based oracle, including either tail', async (t) => {
  const p = await space(t);
  for (let seed = 1; seed <= 32; seed++) {
    let state = seed;
    const draw = (limit) => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return (state >>> 8) % limit;
    };
    const makeMap = () => {
      const map = new Map();
      for (let i = 0; i < 60; i++)
        if (draw(4))
          map.set('item-' + String(i).padStart(3, '0'), [String(draw(3)), draw(4) ? H : J]);
      return map;
    };
    const left = makeMap(),
      right = makeMap();
    const expected = [];
    const counts = { equal: 0, missing: 0, extra: 0, changed: 0 };
    const meta = ([size, sha256]) => ({ size, sha256 });
    for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
      const l = left.get(key),
        r = right.get(key);
      if (!r) {
        counts.missing++;
        expected.push({ type: 'missing', key, source: meta(l) });
      } else if (!l) {
        counts.extra++;
        expected.push({ type: 'extra', key, replica: meta(r) });
      } else if (l[0] !== r[0] || l[1] !== r[1]) {
        counts.changed++;
        expected.push({ type: 'changed', key, source: meta(l), replica: meta(r) });
      } else counts.equal++;
    }
    for (const [path, map] of [
      [p.source, left],
      [p.replica, right],
    ]) {
      await writeFile(path, asText([...map].map(([key, v]) => [key, ...v])));
    }
    const output = p.output + seed;
    const summary = await compare({ ...p, output });
    const rows = (await readFile(output, 'utf8')).trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(rows.slice(0, -1), expected, 'seed ' + seed);
    assert.deepEqual(rows.at(-1), summary);
    assert.deepEqual(summary.counts, counts);
  }
});
