import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
export async function generate(folder, n) {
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
