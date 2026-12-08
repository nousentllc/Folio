import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas, DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
import type { ImageOutputFormat } from '../../shared/models';
import { EngineError } from '../engine/errors';

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type PdfDocument = Awaited<ReturnType<PdfJs['getDocument']>['promise']>;

let pdfjsPromise: Promise<PdfJs> | null = null;

async function pdfjs(): Promise<PdfJs> {
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((lib) => {
    const worker = process.env.FOLIO_PDFJS_WORKER ?? (
      process.env.NODE_ENV === 'test'
        ? path.join(process.cwd(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs')
        : path.join(__dirname, '..', 'renderer', 'assets', 'pdf.worker.min.mjs')
    );
    lib.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
    return lib;
  });
  return pdfjsPromise;
}

function fontDataDir(): string {
  const built = path.join(__dirname, '..', 'renderer', 'assets', 'standard_fonts');
  const source = path.join(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts');
  return `${process.env.FOLIO_PDFJS_FONT_DIR ?? (process.env.NODE_ENV === 'test' ? source : built)}${path.sep}`;
}

export interface ExtractedPage {
  page: number;
  text: string;
  width: number;
  height: number;
  rotation: number;
}

export interface PdfRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RasterPixelBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RasterizedRedactionPage {
  /** Lossless rendered page pixels after every requested region has been burned black. */
  png: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
  /** Displayed page dimensions in PDF points. Intrinsic /Rotate is already baked into the pixels. */
  pageWidth: number;
  pageHeight: number;
  intrinsicRotation: 0 | 90 | 180 | 270;
  redactedRegions: number;
  /** Device-pixel bounds after outward rounding and a one-pixel safety expansion. */
  burnedBounds: RasterPixelBounds[];
}

function quarterTurn(value: number, pageIndex: number): 0 | 90 | 180 | 270 {
  const normalized = ((value % 360) + 360) % 360;
  if (normalized !== 0 && normalized !== 90 && normalized !== 180 && normalized !== 270) {
    throw new EngineError(
      'INVALID_OP',
      `Page ${pageIndex + 1} has unsupported intrinsic rotation ${value}; secure rasterization supports quarter turns only.`,
    );
  }
  return normalized;
}

export class PdfRasterDocument {
  private constructor(private readonly doc: PdfDocument) {}

  static async open(inputPath: string): Promise<PdfRasterDocument> {
    try {
      const data = new Uint8Array(await fs.readFile(inputPath));
      return await PdfRasterDocument.openBytes(data);
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError('PARSE_FAILED', `Could not read PDF for conversion: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Open a PDF from an isolated byte snapshot without requiring a source path. */
  static async openBytes(input: Uint8Array): Promise<PdfRasterDocument> {
    try {
      if (!(input instanceof Uint8Array) || input.byteLength === 0) {
        throw new EngineError('PARSE_FAILED', 'Could not read PDF from empty input bytes.');
      }
      const lib = await pdfjs();
      // pdf.js may transfer the supplied buffer to its worker. Copy it so callers retain
      // their authoritative session/source bytes for hashing and failure recovery.
      const data = new Uint8Array(input);
      const task = lib.getDocument({
        data,
        isEvalSupported: false,
        standardFontDataUrl: fontDataDir(),
      });
      return new PdfRasterDocument(await task.promise);
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError('PARSE_FAILED', `Could not read PDF bytes for conversion: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  get pageCount(): number {
    return this.doc.numPages;
  }

  async pageMetrics(pageIndex: number): Promise<{ width: number; height: number; rotation: number }> {
    const page = await this.doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    return { width: viewport.width, height: viewport.height, rotation: page.rotate };
  }

  async extractPage(pageIndex: number): Promise<ExtractedPage> {
    const page = await this.doc.getPage(pageIndex + 1);
    const content = await page.getTextContent();
    const parts: string[] = [];
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const item = raw as { str: string; hasEOL?: boolean };
      if (item.str) parts.push(item.str);
      if (item.hasEOL) parts.push('\n');
      else if (item.str && !/\s$/.test(item.str)) parts.push(' ');
    }
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    return {
      page: pageIndex,
      text: parts.join('').replace(/[ \t]+\n/g, '\n').trim(),
      width: viewport.width,
      height: viewport.height,
      rotation: page.rotate,
    };
  }

  async renderPage(
    pageIndex: number,
    options: { dpi: number; format: ImageOutputFormat; quality?: number; outputPath: string },
  ): Promise<{ width: number; height: number; rotation: number }> {
    const page = await this.doc.getPage(pageIndex + 1);
    const scale = options.dpi / 72;
    // Render in raw PDF user-space orientation. Any /Rotate value is later applied
    // equally to source graphics and the OCR overlay by the PDF viewer.
    const viewport = page.getViewport({ scale, rotation: 0 });
    const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      background: '#ffffff',
    }).promise;
    const bytes = options.format === 'jpeg'
      ? await canvas.encode('jpeg', options.quality ?? 90)
      : await canvas.encode('png');
    await fs.writeFile(options.outputPath, bytes);
    return { width: canvas.width, height: canvas.height, rotation: page.rotate };
  }

  /**
   * Render a page in its displayed orientation and irreversibly replace the
   * requested PDF-user-space regions with black pixels. The returned page has
   * rotation 0 semantics: the original intrinsic /Rotate is baked into pixels.
   */
  async renderRedactedPage(
    pageIndex: number,
    options: { dpi: number; regions: PdfRegion[] },
  ): Promise<RasterizedRedactionPage> {
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= this.pageCount) {
      throw new EngineError('INVALID_OP', `Redaction page ${pageIndex + 1} is outside this ${this.pageCount}-page document.`);
    }
    if (!Number.isFinite(options.dpi) || options.dpi <= 0) {
      throw new EngineError('INVALID_OP', 'Secure rasterization DPI must be a positive finite number.');
    }

    const page = await this.doc.getPage(pageIndex + 1);
    const rotation = quarterTurn(page.rotate, pageIndex);
    const scale = options.dpi / 72;
    const viewport = page.getViewport({ scale, rotation });
    const displayViewport = page.getViewport({ scale: 1, rotation });
    const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      background: '#ffffff',
    }).promise;

    context.fillStyle = '#000000';
    const burnedBounds: RasterizedRedactionPage['burnedBounds'] = [];
    for (const region of options.regions) {
      if (![region.x, region.y, region.width, region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) {
        throw new EngineError('INVALID_OP', `Page ${pageIndex + 1} contains an invalid redaction rectangle.`);
      }
      const converted = viewport.convertToViewportRectangle([
        region.x,
        region.y,
        region.x + region.width,
        region.y + region.height,
      ]) as [number, number, number, number];
      // Expand one device pixel beyond outward-rounded edges. This prevents
      // antialiased source fragments from surviving immediately inside a mark.
      const left = Math.max(0, Math.floor(Math.min(converted[0], converted[2])) - 1);
      const top = Math.max(0, Math.floor(Math.min(converted[1], converted[3])) - 1);
      const right = Math.min(canvas.width, Math.ceil(Math.max(converted[0], converted[2])) + 1);
      const bottom = Math.min(canvas.height, Math.ceil(Math.max(converted[1], converted[3])) + 1);
      if (right <= left || bottom <= top) {
        throw new EngineError('INVALID_OP', `Page ${pageIndex + 1} contains a redaction rectangle outside its visible page area.`);
      }
      context.fillRect(left, top, right - left, bottom - top);
      burnedBounds.push({ left, top, right, bottom });
    }

    return {
      png: new Uint8Array(await canvas.encode('png')),
      pixelWidth: canvas.width,
      pixelHeight: canvas.height,
      pageWidth: displayViewport.width,
      pageHeight: displayViewport.height,
      intrinsicRotation: rotation,
      redactedRegions: options.regions.length,
      burnedBounds,
    };
  }

  /**
   * Re-render a serialized page and verify its retained burn plan. The two-pixel
   * edge inset consists of the deliberate one-pixel burn expansion plus one
   * pixel for the bilinear sampling footprint when the PNG is drawn back from
   * the output PDF. Every remaining pixel must be opaque and near-black.
   */
  async verifyBlackPixelBounds(
    pageIndex: number,
    options: {
      dpi: number;
      pixelWidth: number;
      pixelHeight: number;
      bounds: readonly RasterPixelBounds[];
      edgeTolerance?: number;
      maxBlackChannel?: number;
    },
  ): Promise<boolean> {
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= this.pageCount) return false;
    if (!Number.isFinite(options.dpi) || options.dpi <= 0 || options.bounds.length === 0) return false;
    const edgeTolerance = options.edgeTolerance ?? 2;
    const maxBlackChannel = options.maxBlackChannel ?? 8;
    if (!Number.isInteger(edgeTolerance) || edgeTolerance < 0 || edgeTolerance > 2) return false;
    if (!Number.isInteger(maxBlackChannel) || maxBlackChannel < 0 || maxBlackChannel > 8) return false;

    const page = await this.doc.getPage(pageIndex + 1);
    const rotation = quarterTurn(page.rotate, pageIndex);
    const viewport = page.getViewport({ scale: options.dpi / 72, rotation });
    const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    if (canvas.width !== options.pixelWidth || canvas.height !== options.pixelHeight) return false;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      background: '#ffffff',
    }).promise;

    for (const bounds of options.bounds) {
      if (![bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isInteger)) return false;
      if (
        bounds.left < 0
        || bounds.top < 0
        || bounds.right > canvas.width
        || bounds.bottom > canvas.height
        || bounds.right <= bounds.left
        || bounds.bottom <= bounds.top
      ) return false;

      const fullWidth = bounds.right - bounds.left;
      const fullHeight = bounds.bottom - bounds.top;
      // Very small marks still verify at least their central pixel instead of
      // disappearing entirely under the allowed edge inset.
      const insetX = Math.min(edgeTolerance, Math.floor((fullWidth - 1) / 2));
      const insetY = Math.min(edgeTolerance, Math.floor((fullHeight - 1) / 2));
      const left = bounds.left + insetX;
      const top = bounds.top + insetY;
      const width = fullWidth - insetX * 2;
      const height = fullHeight - insetY * 2;
      const pixels = context.getImageData(left, top, width, height).data;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (
          pixels[offset]! > maxBlackChannel
          || pixels[offset + 1]! > maxBlackChannel
          || pixels[offset + 2]! > maxBlackChannel
          || pixels[offset + 3]! < 255 - maxBlackChannel
        ) return false;
      }
    }
    return true;
  }

  async renderRegion(
    pageIndex: number,
    options: { rect: PdfRegion; dpi: number; rotateDegrees?: number },
  ): Promise<{ png: Uint8Array; width: number; height: number }> {
    const page = await this.doc.getPage(pageIndex + 1);
    const scale = options.dpi / 72;
    const viewport = page.getViewport({ scale, rotation: 0 });
    const width = Math.max(1, Math.ceil(options.rect.width * scale));
    const height = Math.max(1, Math.ceil(options.rect.height * scale));
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    const left = options.rect.x * scale;
    const top = viewport.height - (options.rect.y + options.rect.height) * scale;
    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      transform: [1, 0, 0, 1, -left, -top],
      background: '#ffffff',
    }).promise;

    const degrees = options.rotateDegrees ?? 0;
    if (Math.abs(degrees) < 0.1) {
      return { png: new Uint8Array(await canvas.encode('png')), width, height };
    }

    const radians = degrees * Math.PI / 180;
    const rotatedWidth = Math.max(1, Math.ceil(Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians))));
    const rotatedHeight = Math.max(1, Math.ceil(Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians))));
    const upright = createCanvas(rotatedWidth, rotatedHeight);
    const uprightContext = upright.getContext('2d');
    uprightContext.fillStyle = '#ffffff';
    uprightContext.fillRect(0, 0, rotatedWidth, rotatedHeight);
    uprightContext.translate(rotatedWidth / 2, rotatedHeight / 2);
    uprightContext.rotate(radians);
    uprightContext.drawImage(canvas, -width / 2, -height / 2);
    return {
      png: new Uint8Array(await upright.encode('png')),
      width: rotatedWidth,
      height: rotatedHeight,
    };
  }

  async close(): Promise<void> {
    await this.doc.destroy();
  }
}
