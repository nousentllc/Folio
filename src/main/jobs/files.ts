import fs from 'node:fs/promises';
import path from 'node:path';
import { EngineError } from '../engine/errors';

export async function ensureOutputAvailable(target: string, overwrite = false): Promise<void> {
  try {
    await fs.access(target);
    if (!overwrite) throw new EngineError('OUTPUT_EXISTS', `Output already exists: ${target}`);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw error;
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
}

export async function commitFile(staged: string, target: string, overwrite = false): Promise<void> {
  await ensureOutputAvailable(target, overwrite);
  const sibling = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  let backup: string | null = null;
  try {
    await fs.copyFile(staged, sibling);
    if (overwrite) {
      try {
        await fs.access(target);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        backup = path.join(path.dirname(target), `${path.basename(target)}.folio-backup-${stamp}`);
        await fs.copyFile(target, backup);
        await fs.rm(target, { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    await fs.rename(sibling, target);
  } catch (error) {
    await fs.rm(sibling, { force: true }).catch(() => undefined);
    if (backup) await fs.copyFile(backup, target).catch(() => undefined);
    throw new EngineError('IO_ERROR', `Could not commit ${target}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function writeTextOutput(target: string, text: string, overwrite = false): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const staged = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.text-stage`);
  try {
    await fs.writeFile(staged, text, 'utf8');
    await commitFile(staged, target, overwrite);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError('IO_ERROR', `Could not write ${target}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await fs.rm(staged, { force: true }).catch(() => undefined);
  }
}
