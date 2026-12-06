import { createHash, type Hash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';

const MAX_LINE = 65536;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digestPattern = /^[0-9a-f]{64}$/;
const sizePattern = /^(0|[1-9][0-9]{0,19})$/;

export type Metadata = { size: string; sha256: string };
export type Snapshot = { rows: number; sha256: string };
type InventoryRow = Metadata & { key: string; order: Buffer };

function isRowTuple(value: unknown): value is [unknown, unknown, unknown] {
  return Array.isArray(value) && value.length === 3;
}

function parseLine(bytes: Buffer, label: string, line: number): InventoryRow {
  let row: unknown;
  try {
    row = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error(`${label} line ${line}: invalid UTF-8 or JSON`);
  }
  if (!isRowTuple(row)) {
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

async function* lines(handle: FileHandle, hash: Hash, label: string): AsyncGenerator<Buffer, void> {
  let pieces: Buffer[] = [],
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

export async function* inventory(
  file: string,
  label: 'source' | 'replica',
): AsyncGenerator<InventoryRow, Snapshot | undefined, void> {
  const handle = await open(file, 'r');
  const hash = createHash('sha256');
  let previous: Buffer | undefined;
  let rows = 0;
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error(`${label}: expected a regular snapshot file`);
    for await (const bytes of lines(handle, hash, label)) {
      const row = parseLine(bytes, label, rows + 1);
      if (previous && Buffer.compare(previous, row.order) >= 0) {
        throw new Error(`${label} line ${rows + 1}: duplicate or out-of-order key`);
      }
      previous = row.order;
      rows++;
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
    return { rows, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}
