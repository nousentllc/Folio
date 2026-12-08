import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RecoveryEntry } from '../shared/models';

export class RecoveryJournal {
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly directory: string) {}

  async init(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
  }

  private file(sessionId: string): string {
    return path.join(this.directory, `${sessionId}.json`);
  }

  private enqueue<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.tails.set(sessionId, next);
    const cleanup = () => {
      if (this.tails.get(sessionId) === next) this.tails.delete(sessionId);
    };
    void next.then(cleanup, cleanup);
    return next;
  }

  put(entry: RecoveryEntry): Promise<void> {
    return this.enqueue(entry.sessionId, async () => {
      await this.init();
      const target = this.file(entry.sessionId);
      const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(entry, null, 2), 'utf8');
      try {
        await fs.rename(tmp, target);
      } catch (error) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
    });
  }

  remove(sessionId: string): Promise<void> {
    return this.enqueue(sessionId, () => fs.rm(this.file(sessionId), { force: true }));
  }

  async get(sessionId: string): Promise<RecoveryEntry | null> {
    await this.tails.get(sessionId)?.catch(() => undefined);
    try {
      return JSON.parse(await fs.readFile(this.file(sessionId), 'utf8')) as RecoveryEntry;
    } catch {
      return null;
    }
  }

  async list(): Promise<RecoveryEntry[]> {
    await Promise.all([...this.tails.values()].map((pending) => pending.catch(() => undefined)));
    await this.init();
    const entries = await fs.readdir(this.directory);
    const out: RecoveryEntry[] = [];
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      try {
        const item = JSON.parse(await fs.readFile(path.join(this.directory, name), 'utf8')) as RecoveryEntry;
        if (item?.sessionId && item.sourcePath) out.push(item);
      } catch {
        // Keep healthy recovery entries available if another entry is malformed.
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
}
