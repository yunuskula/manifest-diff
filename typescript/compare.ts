import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { inventory, type Metadata, type Snapshot } from './inventory.js';

type Difference =
  | { type: 'missing'; key: string; source: Metadata }
  | { type: 'extra'; key: string; replica: Metadata }
  | { type: 'changed'; key: string; source: Metadata; replica: Metadata };

type Summary = {
  type: 'summary';
  version: 1;
  source: Snapshot;
  replica: Snapshot;
  counts: Record<'equal' | Difference['type'], number>;
};

type Paths = { source: string; replica: string; output: string };
type Checkpoint = (phase: 'before_publish' | 'after_publish') => void | Promise<void>;

function metadata({ size, sha256 }: Metadata): Metadata {
  return { size, sha256 };
}

async function merge(
  sourceFile: string,
  replicaFile: string,
  emit: (record: Difference) => Promise<void>,
): Promise<Summary> {
  const counts = { equal: 0, missing: 0, extra: 0, changed: 0 };
  const source = inventory(sourceFile, 'source');
  const replica = inventory(replicaFile, 'replica');
  try {
    let left = await source.next();
    let right = await replica.next();
    while (!left.done && !right.done) {
      const order = Buffer.compare(left.value.order, right.value.order);
      if (order < 0) {
        counts.missing++;
        await emit({ type: 'missing', key: left.value.key, source: metadata(left.value) });
        left = await source.next();
      } else if (order > 0) {
        counts.extra++;
        await emit({ type: 'extra', key: right.value.key, replica: metadata(right.value) });
        right = await replica.next();
      } else {
        const a = left.value;
        const b = right.value;
        if (a.size === b.size && a.sha256 === b.sha256) {
          counts.equal++;
        } else {
          counts.changed++;
          await emit({ type: 'changed', key: a.key, source: metadata(a), replica: metadata(b) });
        }
        left = await source.next();
        right = await replica.next();
      }
    }
    while (!left.done) {
      counts.missing++;
      await emit({ type: 'missing', key: left.value.key, source: metadata(left.value) });
      left = await source.next();
    }
    while (!right.done) {
      counts.extra++;
      await emit({ type: 'extra', key: right.value.key, replica: metadata(right.value) });
      right = await replica.next();
    }
    if (!left.value || !right.value) {
      throw new Error('An inventory closed before its input digest was available');
    }
    return { type: 'summary', version: 1, source: left.value, replica: right.value, counts };
  } finally {
    await Promise.all([source.return(undefined), replica.return(undefined)]);
  }
}

export async function compare({ source, replica, output }: Paths, checkpoint?: Checkpoint) {
  const temp = join(dirname(output), '.' + basename(output) + '.' + randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o600);
  let closed = false;
  let block = '';
  async function emit(record: Difference | Summary) {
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
    // The same-directory link publishes the completed file only if the target is absent.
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
