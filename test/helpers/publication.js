import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const src = join(root, 'examples/source.jsonl'),
  rep = join(root, 'examples/replica.jsonl');

export function publicationTests(name, cli, module) {
  const run = (left, right, out) =>
    spawnSync(process.execPath, [join(root, cli), left, right, out], {
      encoding: 'utf8',
      timeout: 15000,
    });
  for (const stage of ['before_publish', 'after_publish']) {
    test(name + ' forced process exit at ' + stage, { timeout: 25000 }, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'manifest-publish-'));
      const output = join(dir, 'report');
      t.after(() => rm(dir, { recursive: true, force: true }));
      const child = fork(join(root, 'test/helpers/pause.js'), [src, rep, output, stage, module], {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      const exited = once(child, 'exit');
      try {
        const [msg] = await Promise.race([
          once(child, 'message'),
          exited.then(() => {
            throw new Error('child exited before checkpoint');
          }),
          new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error('checkpoint timeout')), 10000);
            timer.unref();
          }),
        ]);
        assert.equal(msg.phase, stage);
        child.kill('SIGKILL');
        await exited;
        const files = await readdir(dir);
        assert.equal(files.includes('report'), stage === 'after_publish');
        const reference = join(dir, 'reference');
        assert.equal(run(src, rep, reference).status, 3);
        const retry = run(src, rep, output);
        assert.equal(retry.status, stage === 'before_publish' ? 3 : 2, retry.stderr);
        assert.deepEqual(await readFile(output), await readFile(reference));
        assert.equal(run(src, src, join(dir, 'equal')).status, 0);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await exited;
        }
      }
    });
  }
}
