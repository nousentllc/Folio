// Atomic file writes: write to a temp file in the target directory, then
// rename over the destination. A crash mid-write never corrupts an existing
// file. Pure Node — usable from vitest.
import fs from 'node:fs/promises';
import path from 'node:path';
import { EngineError } from './errors';

export async function writeFileAtomic(target: string, bytes: Uint8Array): Promise<void> {
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(tmp, bytes);
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    const msg = e instanceof Error ? e.message : String(e);
    throw new EngineError('IO_ERROR', `Could not write ${target}: ${msg}`);
  }
}

export async function readFileBytes(p: string): Promise<Uint8Array> {
  try {
    const buf = await fs.readFile(p);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new EngineError('NOT_FOUND', `Could not read ${p}: ${msg}`);
  }
}
