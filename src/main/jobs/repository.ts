import fs from 'node:fs/promises';
import path from 'node:path';
import type { JobRecord, JobState } from '../../shared/models';

const TERMINAL = new Set<JobState>(['succeeded', 'failed', 'canceled']);

export class JobRepository {
  constructor(private readonly directory: string) {}

  async init(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
  }

  private file(id: string): string {
    return path.join(this.directory, `${id}.json`);
  }

  async put(record: JobRecord): Promise<void> {
    await this.init();
    const target = this.file(record.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(record, null, 2), 'utf8');
    await fs.rename(tmp, target);
  }

  async get(id: string): Promise<JobRecord | null> {
    try {
      return JSON.parse(await fs.readFile(this.file(id), 'utf8')) as JobRecord;
    } catch {
      return null;
    }
  }

  async list(): Promise<JobRecord[]> {
    await this.init();
    const entries = await fs.readdir(this.directory);
    const jobs: JobRecord[] = [];
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(this.directory, name), 'utf8')) as JobRecord;
        if (parsed && typeof parsed.id === 'string') jobs.push(parsed);
      } catch {
        // A malformed individual journal entry must not prevent other jobs loading.
      }
    }
    return jobs.sort((a, b) => b.createdAt - a.createdAt);
  }

  async recoverRunning(): Promise<JobRecord[]> {
    const jobs = await this.list();
    const recovered: JobRecord[] = [];
    for (const job of jobs) {
      if (job.state !== 'running') continue;
      const next: JobRecord = {
        ...job,
        state: 'interrupted',
        updatedAt: Date.now(),
        error: { code: 'PROCESS_FAILED', message: 'Folio closed while this job was running. Retry is available.' },
      };
      await this.put(next);
      recovered.push(next);
    }
    return recovered;
  }

  async prune(maxTerminal = 100): Promise<void> {
    const jobs = await this.list();
    const stale = jobs.filter((j) => TERMINAL.has(j.state)).slice(maxTerminal);
    await Promise.all(stale.map((job) => fs.rm(this.file(job.id), { force: true })));
  }
}
