import fs from 'node:fs/promises';
import path from 'node:path';
import type { JobReport, JobSpec } from '../../shared/models';
import { EngineError } from '../engine/errors';
import { commitFile } from './files';
import {
  exportPdfImages,
  exportPdfText,
  imagesToPdf,
  officeToPdf,
  type JobExecutionContext,
} from './conversions';
import { PdfRasterDocument } from './rasterizer';
import { composeSearchablePdf, type OcrOverlay } from './searchablePdf';
import { probeTesseract, recognizePage } from './tesseract';
import { BundledOcrSession } from './tesseractWasm';
import { rotateSourceWords } from './ocrWords';

async function executeOcr(
  spec: Extract<JobSpec, { kind: 'ocr' }>,
  ctx: JobExecutionContext,
): Promise<JobReport> {
  const capability = await probeTesseract();
  if (!capability.available) {
    throw new EngineError('DEPENDENCY_MISSING', capability.reason ?? 'Tesseract is unavailable.');
  }
  if (capability.languages && !capability.languages.includes(spec.language)) {
    throw new EngineError('DEPENDENCY_MISSING', `Tesseract language “${spec.language}” is not installed.`);
  }
  if (!Number.isFinite(spec.dpi) || spec.dpi < 72 || spec.dpi > 600) {
    throw new EngineError('INVALID_OP', 'OCR resolution must be between 72 and 600 DPI.');
  }

  const doc = await PdfRasterDocument.open(spec.inputPath);
  const selected = spec.pages ?? Array.from({ length: doc.pageCount }, (_, index) => index);
  const pages = [...new Set(selected)].sort((a, b) => a - b);
  if (pages.some((page) => !Number.isInteger(page) || page < 0 || page >= doc.pageCount)) {
    await doc.close();
    throw new EngineError('INVALID_OP', 'An OCR page selection is outside the document.');
  }

  const report: JobReport = {
    jobId: ctx.id,
    kind: spec.kind,
    startedAt: ctx.startedAt,
    finishedAt: 0,
    inputs: [spec.inputPath],
    outputs: [],
    engine: { name: capability.path ? 'Tesseract (native)' : 'Tesseract.js (bundled)', version: capability.version },
    pages: [],
    warnings: [],
  };
  const overlays: OcrOverlay[] = [];
  const autoOrient = spec.autoOrient ?? true;
  const deskew = spec.deskew ?? true;
  let bundled: BundledOcrSession | null = null;
  try {
    if (!capability.path) {
      bundled = await BundledOcrSession.create({
        language: spec.language,
        dpi: spec.dpi,
        autoOrient,
        signal: ctx.signal,
      });
    }
    for (let position = 0; position < pages.length; position++) {
      if (ctx.signal.aborted) throw new EngineError('CANCELED', 'OCR canceled.');
      const pageIndex = pages[position]!;
      const extracted = await doc.extractPage(pageIndex);
      if (spec.skipTextPages && extracted.text.replace(/\s/g, '').length >= 20) {
        report.pages!.push({ page: pageIndex + 1, status: 'skipped', reason: 'Page already contains usable text.' });
        await ctx.progress('ocr', position + 1, pages.length, `Skipped page ${pageIndex + 1}: existing text`);
        continue;
      }
      const imagePath = path.join(ctx.workDir, `page-${String(pageIndex + 1).padStart(5, '0')}.png`);
      const raster = await doc.renderPage(pageIndex, { dpi: spec.dpi, format: 'png', outputPath: imagePath });
      const outputBase = path.join(ctx.workDir, `ocr-${String(pageIndex + 1).padStart(5, '0')}`);
      const result = capability.path
        ? await recognizePage(capability.path, imagePath, outputBase, {
            language: spec.language,
            dpi: spec.dpi,
            signal: ctx.signal,
            autoOrient,
            deskew,
            supportsOsd: capability.languages?.includes('osd') ?? false,
          })
        : await bundled!.recognizePage(imagePath, { deskew, signal: ctx.signal });
      const geometry = {
        imageWidth: raster.width,
        imageHeight: raster.height,
        appliedRotationDegrees: result.appliedRotationDegrees,
        words: 'pdfPath' in result
          ? rotateSourceWords(result.words, raster.width, raster.height, result.appliedRotationDegrees)
          : result.words,
      };
      if ('pdfPath' in result && typeof result.pdfPath === 'string') {
        overlays.push({ kind: 'pdf', pageIndex, pdfPath: result.pdfPath, review: geometry });
      } else {
        overlays.push({ kind: 'words', pageIndex, geometry });
      }
      report.pages!.push({
        page: pageIndex + 1,
        status: 'processed',
        words: result.stats.words,
        meanConfidence: result.stats.meanConfidence,
        lowConfidenceWords: result.stats.lowConfidenceWords,
        orientationDegrees: result.orientationDegrees,
        orientationConfidence: result.orientationConfidence,
        deskewDegrees: result.deskewDegrees,
      });
      report.warnings.push(...result.warnings.map((warning) => `Page ${pageIndex + 1}: ${warning}`));
      await ctx.progress('ocr', position + 1, pages.length, `OCR page ${pageIndex + 1} of ${doc.pageCount}`);
    }
  } finally {
    await bundled?.terminate();
    await doc.close();
  }

  const staged = path.join(ctx.workDir, '__folio-searchable-staged.pdf');
  const reviewPages = overlays.length > 0
    ? await composeSearchablePdf(spec.inputPath, overlays, staged)
    : (await fs.copyFile(spec.inputPath, staged), []);
  await commitFile(staged, spec.outputPath, spec.overwrite);
  report.outputs = [spec.outputPath];
  if (spec.language === 'eng' && reviewPages.some((page) => page.tokens.length > 0)) {
    report.ocrReview = { version: 1, pages: reviewPages };
  } else if (spec.language !== 'eng' && reviewPages.some((page) => page.tokens.length > 0)) {
    report.warnings.push('Token correction is currently limited to English OCR because the correction writer embeds a Latin text font.');
  }
  report.finishedAt = Date.now();
  report.warnings = [...new Set(report.warnings)];
  return report;
}

export async function executeJob(spec: JobSpec, ctx: JobExecutionContext): Promise<JobReport> {
  switch (spec.kind) {
    case 'ocr':
      return executeOcr(spec, ctx);
    case 'pdf-to-text':
    case 'pdf-to-markdown':
    case 'pdf-to-html':
      return exportPdfText(spec, ctx);
    case 'pdf-to-images':
      return exportPdfImages(spec, ctx);
    case 'images-to-pdf':
      return imagesToPdf(spec, ctx);
    case 'office-to-pdf':
      return officeToPdf(spec, ctx);
  }
}
