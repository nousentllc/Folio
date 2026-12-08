import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { EngineCapability, JobRecord, JobSpec, OcrCorrectionPatch, OcrCorrectionResult, OcrTokenCrop } from '../../shared/models';
import { EngineError, toErrorInfo } from '../engine/errors';
import { log } from '../logger';
import { probeLibreOffice } from './conversions';
import { executeJob } from './executor';
import { JobRepository } from './repository';
import { probeTesseract } from './tesseract';
import { commitFile } from './files';
import { writeCorrectedSearchablePdf } from './searchablePdf';
import { PdfRasterDocument } from './rasterizer';
import { ocrTokenCropBounds } from './ocrCrop';

type Listener = (jobs: JobRecord[]) => void;

export class JobManager {
  private readonly repository: JobRepository;
  private readonly aborters = new Map<string, AbortController>();
  private readonly listeners = new Set<Listener>();
  private pumping = false;

  constructor(journalDir: string, private readonly workRoot: string) {
    this.repository = new JobRepository(journalDir);
  }

  async init(): Promise<void> {
    await this.repository.init();
    await fs.mkdir(this.workRoot, { recursive: true });
    await this.repository.recoverRunning();
    await this.repository.prune();
    await this.emit();
    void this.pump();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async emit(): Promise<void> {
    const jobs = await this.repository.list();
    for (const listener of this.listeners) listener(jobs);
  }

  async list(): Promise<JobRecord[]> {
    return this.repository.list();
  }

  async enqueue(specs: JobSpec[]): Promise<JobRecord[]> {
    if (specs.length === 0) return [];
    const now = Date.now();
    const records: JobRecord[] = specs.map((spec, index) => ({
      id: randomUUID(),
      spec,
      state: 'queued',
      progress: { phase: 'queued', completed: 0, total: 1 },
      createdAt: now + index,
      updatedAt: now,
      outputs: [],
    }));
    for (const record of records) await this.repository.put(record);
    await this.emit();
    void this.pump();
    return records;
  }

  async cancel(id: string): Promise<JobRecord | null> {
    const job = await this.repository.get(id);
    if (!job || ['succeeded', 'failed', 'canceled'].includes(job.state)) return job;
    const aborter = this.aborters.get(id);
    if (aborter) {
      aborter.abort();
      return job;
    }
    const canceled: JobRecord = {
      ...job,
      state: 'canceled',
      finishedAt: Date.now(),
      updatedAt: Date.now(),
      error: { code: 'CANCELED', message: 'Job canceled.' },
      progress: { ...job.progress, phase: 'canceled' },
    };
    await this.repository.put(canceled);
    await this.emit();
    return canceled;
  }

  async retry(id: string): Promise<JobRecord | null> {
    const job = await this.repository.get(id);
    if (!job || !['failed', 'canceled', 'interrupted'].includes(job.state)) return job;
    const queued: JobRecord = {
      ...job,
      state: 'queued',
      progress: { phase: 'queued', completed: 0, total: 1 },
      updatedAt: Date.now(),
      startedAt: undefined,
      finishedAt: undefined,
      outputs: [],
      error: undefined,
      report: undefined,
    };
    await this.repository.put(queued);
    await this.emit();
    void this.pump();
    return queued;
  }

  async capabilities(): Promise<{ tesseract: EngineCapability; libreOffice: EngineCapability }> {
    const [tesseract, libreOffice] = await Promise.all([probeTesseract(), probeLibreOffice()]);
    return { tesseract, libreOffice };
  }

  async applyOcrCorrections(
    id: string,
    patches: OcrCorrectionPatch[],
    targetPath: string,
  ): Promise<OcrCorrectionResult> {
    const job = await this.repository.get(id);
    if (!job || job.state !== 'succeeded' || job.spec.kind !== 'ocr' || !job.report?.ocrReview) {
      throw new EngineError('INVALID_OP', 'This job has no reviewable OCR token data.');
    }
    if (!targetPath.trim()) throw new EngineError('INVALID_OP', 'Choose an output path for the corrected PDF.');
    const tokens = new Map(job.report.ocrReview.pages.flatMap((page) => page.tokens.map((token) => [token.id, token] as const)));
    const changes = new Map<string, string>();
    for (const patch of patches) {
      if (!tokens.has(patch.tokenId)) throw new EngineError('INVALID_OP', `OCR token ${patch.tokenId} is not part of this job.`);
      if (patch.text.length > 500) throw new EngineError('INVALID_OP', 'An OCR correction cannot exceed 500 characters.');
      changes.set(patch.tokenId, patch.text);
    }
    const changedTokens = [...changes].filter(([id, text]) => tokens.get(id)!.text !== text).length;
    if (changedTokens === 0) throw new EngineError('INVALID_OP', 'No OCR token changes were supplied.');

    const pages = job.report.ocrReview.pages.map((page) => ({
      ...page,
      tokens: page.tokens.map((token) => changes.has(token.id) ? { ...token, text: changes.get(token.id)! } : token),
    }));
    const workDir = path.join(this.workRoot, `correction-${randomUUID()}`);
    const staged = path.join(workDir, 'corrected.pdf');
    await fs.mkdir(workDir, { recursive: true });
    try {
      await writeCorrectedSearchablePdf(job.spec.inputPath, pages, staged);
      await commitFile(staged, targetPath, false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }

    const updated: JobRecord = {
      ...job,
      outputs: [...new Set([...job.outputs, targetPath])],
      updatedAt: Date.now(),
      report: {
        ...job.report,
        outputs: [...new Set([...job.report.outputs, targetPath])],
        ocrReview: { version: 1, pages },
        correctionOutputs: [...new Set([...(job.report.correctionOutputs ?? []), targetPath])],
      },
    };
    await this.repository.put(updated);
    await this.emit();
    log('info', 'job.ocr-corrected', { id, targetPath, changedTokens });
    return { path: targetPath, changedTokens };
  }

  async getOcrTokenCrop(id: string, tokenId: string): Promise<OcrTokenCrop> {
    const job = await this.repository.get(id);
    if (!job || job.state !== 'succeeded' || job.spec.kind !== 'ocr' || !job.report?.ocrReview) {
      throw new EngineError('INVALID_OP', 'This job has no reviewable OCR token data.');
    }
    let pageIndex = -1;
    let token = null as import('../../shared/models').OcrReviewToken | null;
    for (const page of job.report.ocrReview.pages) {
      const match = page.tokens.find((candidate) => candidate.id === tokenId);
      if (match) {
        pageIndex = page.pageIndex;
        token = match;
        break;
      }
    }
    if (!token || pageIndex < 0) throw new EngineError('NOT_FOUND', `OCR token ${tokenId} was not found.`);

    const document = await PdfRasterDocument.open(job.spec.inputPath);
    try {
      const metrics = await document.pageMetrics(pageIndex);
      const rect = ocrTokenCropBounds(token, metrics.width, metrics.height);
      const rendered = await document.renderRegion(pageIndex, {
        rect,
        dpi: 160,
        rotateDegrees: token.rotationDegrees,
      });
      return { tokenId, pageIndex, ...rendered };
    } finally {
      await document.close();
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const queued = (await this.repository.list())
          .filter((job) => job.state === 'queued')
          .sort((a, b) => a.createdAt - b.createdAt)[0];
        if (!queued) break;
        await this.run(queued);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async run(job: JobRecord): Promise<void> {
    const aborter = new AbortController();
    this.aborters.set(job.id, aborter);
    const workDir = path.join(this.workRoot, job.id);
    await fs.rm(workDir, { recursive: true, force: true });
    await fs.mkdir(workDir, { recursive: true });
    const startedAt = Date.now();
    let current: JobRecord = {
      ...job,
      state: 'running',
      startedAt,
      updatedAt: startedAt,
      error: undefined,
      progress: { phase: 'starting', completed: 0, total: 1 },
    };
    await this.repository.put(current);
    await this.emit();
    log('info', 'job.started', { id: job.id, kind: job.spec.kind });
    try {
      const report = await executeJob(job.spec, {
        id: job.id,
        workDir,
        signal: aborter.signal,
        startedAt,
        progress: async (phase, completed, total, message) => {
          current = {
            ...current,
            progress: { phase, completed, total, message },
            updatedAt: Date.now(),
          };
          await this.repository.put(current);
          await this.emit();
        },
      });
      current = {
        ...current,
        state: 'succeeded',
        progress: { phase: 'complete', completed: 1, total: 1 },
        outputs: report.outputs,
        report,
        finishedAt: Date.now(),
        updatedAt: Date.now(),
      };
      log('info', 'job.succeeded', { id: job.id, kind: job.spec.kind, outputs: report.outputs.length });
    } catch (error) {
      const canceled = aborter.signal.aborted;
      current = {
        ...current,
        state: canceled ? 'canceled' : 'failed',
        progress: { ...current.progress, phase: canceled ? 'canceled' : 'failed' },
        error: canceled ? { code: 'CANCELED', message: 'Job canceled.' } : toErrorInfo(error),
        finishedAt: Date.now(),
        updatedAt: Date.now(),
      };
      log(canceled ? 'info' : 'warn', canceled ? 'job.canceled' : 'job.failed', {
        id: job.id,
        kind: job.spec.kind,
        error: current.error?.message,
      });
    } finally {
      this.aborters.delete(job.id);
      await this.repository.put(current);
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      await this.emit();
    }
  }
}
