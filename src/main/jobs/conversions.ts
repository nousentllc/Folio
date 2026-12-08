import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import type { EngineCapability, JobReport, JobSpec } from '../../shared/models';
import { EngineError } from '../engine/errors';
import { commitFile, ensureOutputAvailable, writeTextOutput } from './files';
import { runProcess } from './processRunner';
import { PdfRasterDocument } from './rasterizer';

export interface JobExecutionContext {
  id: string;
  workDir: string;
  signal: AbortSignal;
  startedAt: number;
  progress: (phase: string, completed: number, total: number, message?: string) => Promise<void>;
}

function checkCanceled(signal: AbortSignal): void {
  if (signal.aborted) throw new EngineError('CANCELED', 'Job canceled.');
}

function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

function reportBase(ctx: JobExecutionContext, spec: JobSpec, outputs: string[]): JobReport {
  const inputs = 'inputPath' in spec ? [spec.inputPath] : spec.inputPaths;
  return {
    jobId: ctx.id,
    kind: spec.kind,
    startedAt: ctx.startedAt,
    finishedAt: Date.now(),
    inputs,
    outputs,
    warnings: [],
  };
}

export async function exportPdfText(
  spec: Extract<JobSpec, { kind: 'pdf-to-text' | 'pdf-to-markdown' | 'pdf-to-html' }>,
  ctx: JobExecutionContext,
): Promise<JobReport> {
  const doc = await PdfRasterDocument.open(spec.inputPath);
  try {
    const pages: string[] = [];
    for (let index = 0; index < doc.pageCount; index++) {
      checkCanceled(ctx.signal);
      const page = await doc.extractPage(index);
      pages.push(page.text);
      await ctx.progress('extracting', index + 1, doc.pageCount, `Page ${index + 1} of ${doc.pageCount}`);
    }
    let output: string;
    if (spec.kind === 'pdf-to-html') {
      output = `<!doctype html>\n<html><head><meta charset="utf-8"><title>${htmlEscape(path.basename(spec.inputPath))}</title></head><body>\n${pages.map((text, i) => `<section data-page="${i + 1}"><h2>Page ${i + 1}</h2><pre>${htmlEscape(text)}</pre></section>`).join('\n')}\n</body></html>\n`;
    } else if (spec.kind === 'pdf-to-markdown') {
      output = pages.map((text, i) => `## Page ${i + 1}\n\n${text}\n`).join('\n---\n\n');
    } else {
      output = pages.map((text, i) => `--- Page ${i + 1} ---\n${text}`).join('\n\f\n');
    }
    await writeTextOutput(spec.outputPath, output, spec.overwrite);
    return reportBase(ctx, spec, [spec.outputPath]);
  } finally {
    await doc.close();
  }
}

export async function exportPdfImages(
  spec: Extract<JobSpec, { kind: 'pdf-to-images' }>,
  ctx: JobExecutionContext,
): Promise<JobReport> {
  await fs.mkdir(spec.outputDir, { recursive: true });
  const doc = await PdfRasterDocument.open(spec.inputPath);
  const outputs: string[] = [];
  const stagedOutputs: { staged: string; target: string }[] = [];
  const base = path.basename(spec.inputPath, path.extname(spec.inputPath));
  try {
    for (let index = 0; index < doc.pageCount; index++) {
      checkCanceled(ctx.signal);
      const target = path.join(spec.outputDir, `${base}-page-${String(index + 1).padStart(4, '0')}.${spec.format === 'jpeg' ? 'jpg' : 'png'}`);
      await ensureOutputAvailable(target, spec.overwrite);
      const staged = path.join(ctx.workDir, `page-${index + 1}.${spec.format === 'jpeg' ? 'jpg' : 'png'}`);
      await doc.renderPage(index, { dpi: spec.dpi, format: spec.format, quality: spec.quality, outputPath: staged });
      stagedOutputs.push({ staged, target });
      await ctx.progress('rendering', index + 1, doc.pageCount, `Page ${index + 1} of ${doc.pageCount}`);
    }
    checkCanceled(ctx.signal);
    for (const item of stagedOutputs) {
      try {
        await commitFile(item.staged, item.target, spec.overwrite);
        outputs.push(item.target);
      } catch (error) {
        if (!spec.overwrite) await Promise.all(outputs.map((output) => fs.rm(output, { force: true })));
        throw error;
      }
    }
    return reportBase(ctx, spec, outputs);
  } finally {
    await doc.close();
  }
}

export async function imagesToPdf(
  spec: Extract<JobSpec, { kind: 'images-to-pdf' }>,
  ctx: JobExecutionContext,
): Promise<JobReport> {
  if (spec.inputPaths.length === 0) throw new EngineError('INVALID_OP', 'Choose at least one image.');
  const doc = await PDFDocument.create();
  for (let index = 0; index < spec.inputPaths.length; index++) {
    checkCanceled(ctx.signal);
    const input = spec.inputPaths[index]!;
    const image = await loadImage(input);
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext('2d').drawImage(image, 0, 0);
    const png = await canvas.encode('png');
    const embedded = await doc.embedPng(png);
    // Preserve image pixels at 96 DPI while staying within a sensible PDF page.
    const width = image.width * 0.75;
    const height = image.height * 0.75;
    const page = doc.addPage([width, height]);
    page.drawImage(embedded, { x: 0, y: 0, width, height });
    await ctx.progress('building-pdf', index + 1, spec.inputPaths.length, path.basename(input));
  }
  const staged = path.join(ctx.workDir, '__folio-images-staged.pdf');
  await fs.writeFile(staged, await doc.save({ useObjectStreams: false }));
  await commitFile(staged, spec.outputPath, spec.overwrite);
  return reportBase(ctx, spec, [spec.outputPath]);
}

const OFFICE_PATHS = process.platform === 'darwin'
  ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
  : process.platform === 'win32'
    ? ['C:\\Program Files\\LibreOffice\\program\\soffice.com', 'C:\\Program Files\\LibreOffice\\program\\soffice.exe']
    : ['/usr/bin/soffice', '/usr/local/bin/soffice'];

async function isExecutable(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findSoffice(): Promise<string | null> {
  const requested = process.env.FOLIO_SOFFICE_PATH;
  if (requested && await isExecutable(requested)) return requested;
  const pathCandidates = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
    .flatMap((dir) => [path.join(dir, process.platform === 'win32' ? 'soffice.com' : 'soffice'), path.join(dir, 'libreoffice')]);
  for (const candidate of [...OFFICE_PATHS, ...pathCandidates]) {
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

export async function probeLibreOffice(): Promise<EngineCapability> {
  const executable = await findSoffice();
  if (!executable) return { available: false, reason: 'LibreOffice was not found. Install it or set FOLIO_SOFFICE_PATH.' };
  try {
    const result = await runProcess(executable, ['--version']);
    return {
      available: result.exitCode === 0,
      path: executable,
      version: (result.stdout || result.stderr).trim().split(/\r?\n/)[0],
      reason: result.exitCode === 0 ? undefined : result.stderr.trim(),
    };
  } catch (error) {
    return { available: false, path: executable, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function officeToPdf(
  spec: Extract<JobSpec, { kind: 'office-to-pdf' }>,
  ctx: JobExecutionContext,
): Promise<JobReport> {
  const executable = await findSoffice();
  if (!executable) throw new EngineError('DEPENDENCY_MISSING', 'LibreOffice is required for Office-to-PDF conversion.');
  const outDir = path.join(ctx.workDir, 'office-output');
  const profileDir = path.join(ctx.workDir, 'libreoffice-profile');
  await fs.mkdir(outDir, { recursive: true });
  await fs.mkdir(profileDir, { recursive: true });
  await ctx.progress('converting', 0, 1, path.basename(spec.inputPath));
  const result = await runProcess(executable, [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless',
    '--nologo',
    '--nodefault',
    '--nolockcheck',
    '--norestore',
    '--convert-to',
    'pdf',
    '--outdir',
    outDir,
    spec.inputPath,
  ], { signal: ctx.signal, cwd: ctx.workDir });
  if (result.exitCode !== 0) {
    throw new EngineError('PROCESS_FAILED', `LibreOffice failed: ${(result.stderr || result.stdout).trim() || `exit ${result.exitCode}`}`);
  }
  const expected = path.join(outDir, `${path.basename(spec.inputPath, path.extname(spec.inputPath))}.pdf`);
  try {
    await fs.access(expected);
  } catch {
    throw new EngineError('PROCESS_FAILED', `LibreOffice did not create the expected PDF. ${result.stdout.trim()}`);
  }
  await commitFile(expected, spec.outputPath, spec.overwrite);
  await ctx.progress('converting', 1, 1, 'Complete');
  const report = reportBase(ctx, spec, [spec.outputPath]);
  report.engine = { name: 'LibreOffice' };
  report.warnings = result.stderr.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return report;
}
