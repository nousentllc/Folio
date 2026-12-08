import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFDocument, rgb } from 'pdf-lib';
import type { OcrReviewToken } from '../src/shared/models';
import { ocrTokenCropBounds } from '../src/main/jobs/ocrCrop';
import { PdfRasterDocument } from '../src/main/jobs/rasterizer';

let temp: string;

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-crop-test-'));
});

function token(patch: Partial<OcrReviewToken> = {}): OcrReviewToken {
  return {
    id: 'p1-w1',
    text: 'Folio',
    confidence: 55,
    x: 100,
    y: 120,
    width: 60,
    fontSize: 12,
    rotationDegrees: 0,
    context: 'Folio source context',
    ...patch,
  };
}

describe('OCR token crop geometry', () => {
  it('follows a quarter-turn baseline and remains inside the page', () => {
    const bounds = ocrTokenCropBounds(token({ rotationDegrees: 90 }), 612, 792);
    expect(bounds.height).toBeGreaterThan(bounds.width);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(612);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(792);
    expect(bounds.x).toBeLessThanOrEqual(100);
    expect(bounds.y).toBeLessThanOrEqual(120);
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(180);
  });

  it('clips context padding at page edges', () => {
    const bounds = ocrTokenCropBounds(token({ x: 2, y: 3 }), 200, 100);
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(200);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(100);
  });
});

describe('PDF region rendering', () => {
  it('renders source pixels and rotates a quarter-turn preview upright', async () => {
    const inputPath = path.join(temp, 'region.pdf');
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([300, 300]);
    page.drawRectangle({ x: 110, y: 120, width: 80, height: 30, color: rgb(0, 0, 0) });
    await fs.writeFile(inputPath, await pdf.save({ useObjectStreams: false }));

    const document = await PdfRasterDocument.open(inputPath);
    const rendered = await document.renderRegion(0, {
      rect: { x: 90, y: 100, width: 120, height: 70 },
      dpi: 72,
      rotateDegrees: 90,
    });
    await document.close();

    expect(rendered.width).toBeGreaterThanOrEqual(70);
    expect(rendered.width).toBeLessThanOrEqual(71);
    expect(rendered.height).toBe(120);
    const image = await loadImage(rendered.png);
    const canvas = createCanvas(rendered.width, rendered.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, rendered.width, rendered.height).data;
    let darkPixels = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index]! < 80 && pixels[index + 1]! < 80 && pixels[index + 2]! < 80) darkPixels++;
    }
    expect(darkPixels).toBeGreaterThan(1_000);
  });
});
