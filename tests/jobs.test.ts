import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import type { JobRecord } from '../src/shared/models';
import { executeJob } from '../src/main/jobs/executor';
import type { JobExecutionContext } from '../src/main/jobs/conversions';
import { JobRepository } from '../src/main/jobs/repository';
import { PdfRasterDocument } from '../src/main/jobs/rasterizer';
import { probeTesseract } from '../src/main/jobs/tesseract';
import { probeLibreOffice } from '../src/main/jobs/conversions';
import { writeCorrectedSearchablePdf } from '../src/main/jobs/searchablePdf';
import { ocrTokenCropBounds } from '../src/main/jobs/ocrCrop';
import { makePdf } from './helpers';

let temp: string;

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-jobs-test-'));
});

function context(id = 'test-job'): JobExecutionContext {
  const controller = new AbortController();
  return {
    id,
    workDir: temp,
    signal: controller.signal,
    startedAt: Date.now(),
    progress: async () => undefined,
  };
}

async function makeScannedPdf(filePath: string, heading = 'FOLIO SEARCHABLE RECORD'): Promise<void> {
  const canvas = createCanvas(1275, 1650);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#111';
  ctx.font = 'bold 58px Arial';
  ctx.fillText(heading, 100, 200);
  ctx.font = '34px Arial';
  ctx.fillText('Parcel Alpha Forty Two', 100, 285);
  const source = await PDFDocument.create();
  const image = await source.embedPng(await canvas.encode('png'));
  source.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  await fs.writeFile(filePath, await source.save({ useObjectStreams: false }));
}

async function makePreprocessPdf(filePath: string): Promise<void> {
  const drawPage = (width: number, height: number, prefix: string) => {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#111';
    ctx.font = '30px Arial';
    for (let line = 0; line < 13; line++) {
      ctx.fillText(`${prefix} document line ${line + 1} with enough English words for analysis`, 60, 75 + line * 67);
    }
    return canvas;
  };

  const landscape = drawPage(1600, 1100, 'Folio rotated');
  const quarterTurn = createCanvas(1100, 1600);
  const quarterCtx = quarterTurn.getContext('2d');
  quarterCtx.fillStyle = '#fff';
  quarterCtx.fillRect(0, 0, quarterTurn.width, quarterTurn.height);
  quarterCtx.translate(quarterTurn.width, 0);
  quarterCtx.rotate(Math.PI / 2);
  quarterCtx.drawImage(landscape, 0, 0);

  const upright = drawPage(1275, 1650, 'Folio deskew');
  const skewed = createCanvas(1275, 1650);
  const skewCtx = skewed.getContext('2d');
  skewCtx.fillStyle = '#fff';
  skewCtx.fillRect(0, 0, skewed.width, skewed.height);
  skewCtx.translate(skewed.width / 2, skewed.height / 2);
  skewCtx.rotate(3 * Math.PI / 180);
  skewCtx.drawImage(upright, -upright.width / 2, -upright.height / 2);

  const pdf = await PDFDocument.create();
  for (const imageCanvas of [quarterTurn, skewed]) {
    const image = await pdf.embedPng(await imageCanvas.encode('png'));
    pdf.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  }
  await fs.writeFile(filePath, await pdf.save({ useObjectStreams: false }));
}

describe('job journal', () => {
  it('persists records and marks running work interrupted after restart', async () => {
    const repo = new JobRepository(path.join(temp, 'jobs'));
    const record: JobRecord = {
      id: 'job-1',
      spec: { kind: 'pdf-to-text', inputPath: '/input.pdf', outputPath: '/output.txt' },
      state: 'running',
      progress: { phase: 'extracting', completed: 2, total: 4 },
      createdAt: 1,
      updatedAt: 2,
      outputs: [],
    };
    await repo.put(record);
    expect((await repo.list())[0]?.state).toBe('running');
    await repo.recoverRunning();
    const recovered = await repo.get('job-1');
    expect(recovered?.state).toBe('interrupted');
    expect(recovered?.error?.code).toBe('PROCESS_FAILED');
  });
});

describe('native conversions', () => {
  it('exports page-delimited text from a PDF', async () => {
    const inputPath = path.join(temp, 'input.pdf');
    const outputPath = path.join(temp, 'output.txt');
    await fs.writeFile(inputPath, await makePdf(2, 'Conversion'));
    const report = await executeJob({ kind: 'pdf-to-text', inputPath, outputPath }, context());
    const text = await fs.readFile(outputPath, 'utf8');
    expect(text).toContain('Conversion page 1');
    expect(text).toContain('Conversion page 2');
    expect(report.outputs).toEqual([outputPath]);
  });

  it('renders PDF pages to PNG files', async () => {
    const inputPath = path.join(temp, 'input.pdf');
    const outputDir = path.join(temp, 'images');
    await fs.writeFile(inputPath, await makePdf(1, 'Raster'));
    const report = await executeJob({ kind: 'pdf-to-images', inputPath, outputDir, format: 'png', dpi: 72 }, context());
    expect(report.outputs).toHaveLength(1);
    expect((await fs.readFile(report.outputs[0]!)).subarray(1, 4).toString()).toBe('PNG');
  });

  it('creates a PDF from image inputs', async () => {
    const canvas = createCanvas(320, 200);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = '#111';
    ctx.font = '28px Arial';
    ctx.fillText('Image page', 40, 100);
    const imagePath = path.join(temp, 'page.png');
    const outputPath = path.join(temp, 'images.pdf');
    await fs.writeFile(imagePath, await canvas.encode('png'));
    await executeJob({ kind: 'images-to-pdf', inputPaths: [imagePath], outputPath }, context());
    const doc = await PDFDocument.load(await fs.readFile(outputPath));
    expect(doc.getPageCount()).toBe(1);
  });
});

describe('OCR integration', () => {
  it('adds searchable text while retaining the source page', async () => {
    const capability = await probeTesseract();
    if (!capability.available || !capability.languages?.includes('eng')) return;

    const inputPath = path.join(temp, 'scan.pdf');
    const outputPath = path.join(temp, 'searchable.pdf');
    await makeScannedPdf(inputPath);

    const report = await executeJob({
      kind: 'ocr', inputPath, outputPath, language: 'eng', dpi: 200, skipTextPages: true,
      autoOrient: true, deskew: true,
    }, context('ocr-job'));
    expect(report.pages?.[0]?.status).toBe('processed');
    expect(report.pages?.[0]?.words).toBeGreaterThan(2);
    const output = await PDFDocument.load(await fs.readFile(outputPath));
    expect(output.getPageCount()).toBe(1);
    const textDoc = await PdfRasterDocument.open(outputPath);
    const extracted = await textDoc.extractPage(0);
    await textDoc.close();
    expect(extracted.text.toUpperCase()).toContain('FOLIO');
    expect(extracted.text.toUpperCase()).toContain('PARCEL');
  }, 30_000);

  it('runs from bundled local assets when native Tesseract is disabled', async () => {
    const previous = process.env.FOLIO_OCR_ENGINE;
    process.env.FOLIO_OCR_ENGINE = 'bundled';
    try {
      const inputPath = path.join(temp, 'bundled-scan.pdf');
      const outputPath = path.join(temp, 'bundled-searchable.pdf');
      await makeScannedPdf(inputPath, 'FOLIO BUNDLED ENGINE');
      const report = await executeJob({
        kind: 'ocr',
        inputPath,
        outputPath,
        language: 'eng',
        dpi: 200,
        pages: [0],
        skipTextPages: false,
        autoOrient: true,
        deskew: true,
      }, context('bundled-ocr-job'));
      expect(report.engine?.name).toContain('bundled');
      expect(report.pages?.map((page) => page.page)).toEqual([1]);
      expect(report.pages?.[0]?.words).toBeGreaterThan(2);
      const textDoc = await PdfRasterDocument.open(outputPath);
      const extracted = await textDoc.extractPage(0);
      await textDoc.close();
      expect(extracted.text.toUpperCase()).toContain('BUNDLED');
      expect(extracted.text.toUpperCase()).toContain('PARCEL');
      const review = report.ocrReview;
      expect(review?.pages[0]?.tokens.length).toBeGreaterThan(2);
      const bundledToken = review?.pages[0]?.tokens.find((token) => token.text.toUpperCase().includes('BUNDLED'));
      expect(bundledToken).toBeDefined();
      const correctedPath = path.join(temp, 'bundled-corrected.pdf');
      await writeCorrectedSearchablePdf(inputPath, review!.pages.map((page) => ({
        ...page,
        tokens: page.tokens.map((token) => token.id === bundledToken!.id ? { ...token, text: 'RECTIFIED' } : token),
      })), correctedPath);
      const corrected = await PdfRasterDocument.open(correctedPath);
      const correctedText = (await corrected.extractPage(0)).text.toUpperCase();
      await corrected.close();
      expect(correctedText).toContain('RECTIFIED');
      expect(correctedText).not.toContain('BUNDLED');
    } finally {
      if (previous === undefined) delete process.env.FOLIO_OCR_ENGINE;
      else process.env.FOLIO_OCR_ENGINE = previous;
    }
  }, 30_000);

  it('detects quarter-turn orientation and deskews tilted text with bundled preprocessing', async () => {
    const previous = process.env.FOLIO_OCR_ENGINE;
    process.env.FOLIO_OCR_ENGINE = 'bundled';
    try {
      const inputPath = path.join(temp, 'preprocess-scan.pdf');
      const outputPath = path.join(temp, 'preprocess-searchable.pdf');
      await makePreprocessPdf(inputPath);
      const report = await executeJob({
        kind: 'ocr', inputPath, outputPath, language: 'eng', dpi: 200,
        skipTextPages: false, autoOrient: true, deskew: true,
      }, context('preprocess-ocr-job'));
      expect([90, 270]).toContain(report.pages?.[0]?.orientationDegrees);
      expect(report.pages?.[0]?.words).toBeGreaterThan(20);
      expect(Math.abs(report.pages?.[1]?.deskewDegrees ?? 0)).toBeGreaterThan(0.3);
      expect(report.pages?.[1]?.words).toBeGreaterThan(20);
      const quarterRotations = report.ocrReview?.pages[0]?.tokens.map((token) => Math.abs(token.rotationDegrees)) ?? [];
      expect(quarterRotations.some((rotation) => Math.abs(rotation - 90) < 1)).toBe(true);
      const quarterToken = report.ocrReview?.pages[0]?.tokens.find((token) => Math.abs(Math.abs(token.rotationDegrees) - 90) < 1);
      expect(quarterToken).toBeDefined();
      const cropSource = await PdfRasterDocument.open(inputPath);
      const metrics = await cropSource.pageMetrics(0);
      const crop = await cropSource.renderRegion(0, {
        rect: ocrTokenCropBounds(quarterToken!, metrics.width, metrics.height),
        dpi: 160,
        rotateDegrees: quarterToken!.rotationDegrees,
      });
      await cropSource.close();
      expect(crop.width).toBeGreaterThan(crop.height);
      expect([...crop.png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
      if (process.env.FOLIO_CROP_OUTPUT) await fs.writeFile(process.env.FOLIO_CROP_OUTPUT, crop.png);
      const deskewRotations = report.ocrReview?.pages[1]?.tokens.map((token) => Math.abs(token.rotationDegrees)) ?? [];
      expect(deskewRotations.some((rotation) => rotation > 2 && rotation < 4)).toBe(true);
      const output = await PdfRasterDocument.open(outputPath);
      const extracted = `${(await output.extractPage(0)).text} ${(await output.extractPage(1)).text}`.toUpperCase();
      await output.close();
      expect(extracted).toContain('ENGLISH');
      expect(extracted).toContain('DESKEW');
    } finally {
      if (previous === undefined) delete process.env.FOLIO_OCR_ENGINE;
      else process.env.FOLIO_OCR_ENGINE = previous;
    }
  }, 30_000);

  it('maps native Tesseract raw quarter-turn boxes into review geometry when available', async () => {
    const capability = await probeTesseract();
    if (!capability.available || !capability.path || !capability.languages?.includes('eng') || !capability.languages.includes('osd')) return;
    const inputPath = path.join(temp, 'native-quarter-scan.pdf');
    const outputPath = path.join(temp, 'native-quarter-searchable.pdf');
    await makePreprocessPdf(inputPath);
    const report = await executeJob({
      kind: 'ocr', inputPath, outputPath, language: 'eng', dpi: 200,
      pages: [0], skipTextPages: false, autoOrient: true, deskew: true,
    }, context('native-quarter-ocr-job'));
    expect(report.engine?.name).toContain('native');
    const rotations = report.ocrReview?.pages[0]?.tokens.map((token) => Math.abs(token.rotationDegrees)) ?? [];
    expect(rotations.some((rotation) => Math.abs(rotation - 90) < 1)).toBe(true);
    const output = await PdfRasterDocument.open(outputPath);
    const text = (await output.extractPage(0)).text.toUpperCase();
    await output.close();
    expect(text).toContain('ROTATED');
  }, 30_000);
});

describe('LibreOffice integration', () => {
  it('converts an Office-compatible document when LibreOffice is installed', async () => {
    const capability = await probeLibreOffice();
    if (!capability.available) return;
    const inputPath = path.join(temp, 'office-fixture.rtf');
    const outputPath = path.join(temp, 'office-output.pdf');
    await fs.writeFile(inputPath, String.raw`{\rtf1\ansi\deff0 {\fonttbl {\f0 Arial;}}\f0\fs28 Folio Office Conversion\par Local and non-destructive.}`);
    const report = await executeJob({ kind: 'office-to-pdf', inputPath, outputPath }, context('office-job'));
    const output = await PDFDocument.load(await fs.readFile(outputPath));
    expect(output.getPageCount()).toBeGreaterThan(0);
    expect(report.outputs).toEqual([outputPath]);
  }, 30_000);
});
