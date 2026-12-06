import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare as reference } from '../src/compare.js';
import { compare } from '../dist/compare.js';
import { inventory } from '../dist/inventory.js';
import { publicationTests } from './helpers/publication.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const digest = 'a'.repeat(64);
const row = (key, size = '0', sha256 = digest) => JSON.stringify([key, size, sha256]);
const line = (...args) => row(...args) + '\n';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'manifest-ts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, source: join(dir, 'source'), replica: join(dir, 'replica'), output: join(dir, 'report') };
}

function cli(entry, args) {
  const { error, signal, status, stdout, stderr } = spawnSync(
    process.execPath, [join(root, entry), ...args], { timeout: 10000 },
  );
  assert.ifError(error);
  assert.equal(signal, null);
  return { status, stdout, stderr };
}

test('both CLIs agree on usage, differences, equality and occupied output', async (t) => {
  const p = await fixture(t);
  const base = join(p.dir, 'reference');
  for (const args of [[], ['--help']]) {
    assert.deepEqual(cli('dist/cli.js', args), cli('cli.js', args));
  }
  const large = 'z'.repeat(65536 - row('').length);
  const left = line('a', '18446744073709551615') + line('b') + line(large) + row('\uE000');
  const right = line('a', '9007199254740993').replace('\n', '\r\n') +
    line('b', '0', 'b'.repeat(64)) + row('😀');
  await writeFile(p.source, left);
  await writeFile(p.replica, right);
  for (const [replica, status] of [[p.replica, 3], [p.source, 0]]) {
    const expected = cli('cli.js', [p.source, replica, base]);
    assert.equal(expected.status, status);
    assert.deepEqual(cli('dist/cli.js', [p.source, replica, p.output]), expected);
    assert.deepEqual(await readFile(p.output), await readFile(base));
    const collision = cli('cli.js', [p.source, replica, base]);
    assert.equal(collision.status, 2);
    assert.deepEqual(cli('dist/cli.js', [p.source, replica, p.output]), collision);
    assert.deepEqual(await readFile(p.output), await readFile(base));
    await Promise.all([rm(p.output), rm(base)]);
  }
});

test('seeded inventory pairs emit identical report bytes in both directions', async (t) => {
  const p = await fixture(t);
  const keys = ['a', 'a\u0000', 'e\u0301', 'é', '\uE000', '😀'];
  for (let seed = 0; seed < 24; seed++) {
    let state = seed;
    function makeInventory() {
      const data = [];
      for (const key of keys) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        if ((state >>> 16) % 4 !== 0) {
          data.push(line(key, String((state >>> 8) % 3), ((state >>> 23) & 1 ? 'a' : 'b').repeat(64)));
        }
      }
      return data.join('');
    }
    const left = seed === 0 ? '' : makeInventory();
    const right = seed === 1 ? '' : makeInventory();
    await Promise.all([writeFile(p.source, left), writeFile(p.replica, right)]);
    for (const [source, replica] of [[p.source, p.replica], [p.replica, p.source]]) {
      const base = join(p.dir, 'reference');
      const expected = await reference({ source, replica, output: base });
      assert.deepEqual(await compare({ source, replica, output: p.output }), expected);
      assert.deepEqual(await readFile(p.output), await readFile(base), 'seed ' + seed);
      await Promise.all([rm(p.output), rm(base)]);
    }
  }
});

test('both implementations reject late invalid inputs and leave no staged files', async (t) => {
  const p = await fixture(t);
  const prefix = Buffer.from(Array.from({ length: 800 }, (_, i) => line('a' + String(i).padStart(3, '0'))).join(''));
  const invalid = [
    line('a799'), line('a001'), '\n', '{', '[0,0,0]', line('\ud800'),
    line('z', '01'), row('z', 1), line('z', '18446744073709551616'),
    line('z', '1', 'A'.repeat(64)), '\uFEFF' + line('z'), 'x'.repeat(65537), Buffer.from([0xc3, 0x28]),
  ];
  for (const [badPath, otherPath] of [[p.source, p.replica], [p.replica, p.source]]) {
    await writeFile(otherPath, '');
    for (const data of invalid) {
      await writeFile(badPath, Buffer.concat([prefix, Buffer.from(data)]));
      const errors = [];
      for (const implementation of [reference, compare]) {
        await assert.rejects(implementation(p), (error) => {
          errors.push(error.message);
          return /line 801/.test(error.message);
        });
        assert.deepEqual((await readdir(p.dir)).sort(), ['replica', 'source']);
      }
      assert.equal(errors[0], errors[1]);
    }
  }
});

test('TypeScript detects a modified open input before returning its digest', async (t) => {
  const p = await fixture(t);
  await writeFile(p.source, line('a'));
  const reader = inventory(p.source, 'source');
  assert.equal((await reader.next()).value.key, 'a');
  await writeFile(p.source, '');
  await assert.rejects(reader.next(), /changed during the scan/);
});

test('two CLI processes racing to publish leave one complete report', async (t) => {
  const p = await fixture(t);
  await writeFile(p.source, line('a'));
  await writeFile(p.replica, line('b'));
  const expected = join(p.dir, 'expected');
  await reference({ ...p, output: expected });
  const statuses = await Promise.all(['cli.js', 'dist/cli.js'].map(async (entry) => {
    const child = spawn(process.execPath, [join(root, entry), p.source, p.replica, p.output], {
      stdio: 'ignore',
      timeout: 10000,
    });
    const [status, signal] = await once(child, 'close');
    assert.equal(signal, null);
    return status;
  }));
  assert.deepEqual(statuses.sort(), [2, 3]);
  assert.deepEqual(await readFile(p.output), await readFile(expected));
  assert.deepEqual((await readdir(p.dir)).sort(), ['expected', 'replica', 'report', 'source']);
});

publicationTests('TypeScript', 'dist/cli.js', '../../dist/compare.js');
