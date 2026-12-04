import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { inventory } from './inventory.js';

function metadata(row) {
  return { size: row.size, sha256: row.sha256 };
}

async function merge(sourceFile, replicaFile, emit) {
  const source = { rows: 0 },
    replica = { rows: 0 };
  const counts = { equal: 0, missing: 0, extra: 0, changed: 0 };
  const a = inventory(sourceFile, 'source', source);
  const b = inventory(replicaFile, 'replica', replica);
  try {
    let left = (await a.next()).value;
    let right = (await b.next()).value;
    while (left || right) {
      const order = !right ? -1 : !left ? 1 : Buffer.compare(left.order, right.order);
      if (order < 0) {
        counts.missing++;
        await emit({ type: 'missing', key: left.key, source: metadata(left) });
        left = (await a.next()).value;
      } else if (order > 0) {
        counts.extra++;
        await emit({ type: 'extra', key: right.key, replica: metadata(right) });
        right = (await b.next()).value;
      } else {
        if (left.size === right.size && left.sha256 === right.sha256) {
          counts.equal++;
        } else {
          counts.changed++;
          await emit({
            type: 'changed',
            key: left.key,
            source: metadata(left),
            replica: metadata(right),
          });
        }
        left = (await a.next()).value;
        right = (await b.next()).value;
      }
    }
  } finally {
    await Promise.all([a.return(), b.return()]);
  }
  return { type: 'summary', version: 1, source, replica, counts };
}

// Same-directory hard linking provides atomic create-if-absent, including across processes.
// Tests can pause the real publication protocol at either side of its linearization point.
export async function compare({ source, replica, output }, checkpoint) {
  const temp = join(dirname(output), '.' + basename(output) + '.' + randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o600);
  let closed = false;
  let block = '';
  async function emit(record) {
    block += JSON.stringify(record) + '\n';
    if (block.length >= 65536) {
      await handle.writeFile(block);
      block = '';
    }
  }
  try {
    const summary = await merge(source, replica, emit);
    await emit(summary);
    if (block) await handle.writeFile(block);
    await handle.sync();
    await handle.close();
    closed = true;
    if (checkpoint) await checkpoint('before_publish');
    await link(temp, output);
    if (checkpoint) await checkpoint('after_publish');
    return summary;
  } finally {
    try {
      if (!closed) await handle.close();
    } finally {
      await unlink(temp);
    }
  }
}
