import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const MAX_LINE = 65536;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digestPattern = /^[0-9a-f]{64}$/;
const sizePattern = /^(0|[1-9][0-9]{0,19})$/;

function parseLine(bytes, label, line) {
  let row;
  try {
    row = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error(`${label} line ${line}: invalid UTF-8 or JSON`);
  }
  if (!Array.isArray(row) || row.length !== 3) {
    throw new Error(`${label} line ${line}: expected [key,size,sha256]`);
  }
  const [key, size, sha256] = row;
  if (typeof key !== 'string' || !key.length || !key.isWellFormed()) {
    throw new Error(`${label} line ${line}: expected a nonempty Unicode key`);
  }
  if (typeof size !== 'string' || !sizePattern.test(size) || BigInt(size) > 18446744073709551615n) {
    throw new Error(`${label} line ${line}: invalid unsigned decimal byte count`);
  }
  if (typeof sha256 !== 'string' || !digestPattern.test(sha256)) {
    throw new Error(`${label} line ${line}: invalid SHA-256`);
  }
  return { key, order: Buffer.from(key), size, sha256 };
}

async function* lines(handle, hash, label) {
  let pieces = [],
    size = 0,
    line = 1;
  for (;;) {
    const buffer = Buffer.allocUnsafe(65536);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead === 0) break;
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      const piece = chunk.subarray(start, end);
      size += piece.length;
      if (size > MAX_LINE) throw new Error(`${label} line ${line}: exceeds ${MAX_LINE} bytes`);
      pieces.push(piece);
      if (lf < 0) break;
      yield pieces.length === 1 ? piece : Buffer.concat(pieces, size);
      pieces = [];
      size = 0;
      line++;
      start = lf + 1;
    }
  }
  if (pieces.length) yield Buffer.concat(pieces, size);
}

export async function* inventory(file, label, stats) {
  const handle = await open(file, 'r');
  const hash = createHash('sha256');
  let previous;
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error(`${label}: expected a regular snapshot file`);
    for await (const bytes of lines(handle, hash, label)) {
      const row = parseLine(bytes, label, stats.rows + 1);
      if (previous && Buffer.compare(previous, row.order) >= 0) {
        throw new Error(`${label} line ${stats.rows + 1}: duplicate or out-of-order key`);
      }
      previous = row.order;
      stats.rows++;
      yield row;
    }
    const after = await handle.stat({ bigint: true });
    if (
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error(`${label}: inventory changed during the scan`);
    }
    stats.sha256 = hash.digest('hex');
  } finally {
    await handle.close();
  }
}
