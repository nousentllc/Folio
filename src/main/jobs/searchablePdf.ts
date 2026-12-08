import fs from 'node:fs/promises';
import {
  PDFDocument,
  StandardFonts,
  TextRenderingMode,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import type { OcrReviewPage, OcrReviewToken } from '../../shared/models';
import { EngineError } from '../engine/errors';
import type { OcrSourceWord } from './ocrWords';

export interface OcrWordGeometry {
  imageWidth: number;
  imageHeight: number;
  /** Rotation applied to the raster before Tesseract produced these word boxes. */
  appliedRotationDegrees: number;
  words: OcrSourceWord[];
}

export type OcrOverlay =
  | { kind: 'pdf'; pageIndex: number; pdfPath: string; review?: OcrWordGeometry }
  | { kind: 'words'; pageIndex: number; geometry: OcrWordGeometry };

interface Point {
  x: number;
  y: number;
}

function inverseRotatedPoint(
  point: Point,
  imageWidth: number,
  imageHeight: number,
  appliedRotationDegrees: number,
): Point {
  const radians = appliedRotationDegrees * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const rotatedWidth = Math.abs(imageWidth * cos) + Math.abs(imageHeight * sin);
  const rotatedHeight = Math.abs(imageWidth * sin) + Math.abs(imageHeight * cos);
  const u = point.x - rotatedWidth / 2;
  const v = point.y - rotatedHeight / 2;
  return {
    x: cos * u + sin * v + imageWidth / 2,
    y: -sin * u + cos * v + imageHeight / 2,
  };
}

function rasterToPdf(point: Point, imageWidth: number, imageHeight: number, pageWidth: number, pageHeight: number): Point {
  return {
    x: point.x / imageWidth * pageWidth,
    y: pageHeight - point.y / imageHeight * pageHeight,
  };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function normalizedAngle(degrees: number): number {
  let value = degrees;
  while (value <= -180) value += 360;
  while (value > 180) value -= 360;
  return value;
}

export function mapOcrWordGeometry(options: {
  word: OcrSourceWord;
  pageIndex: number;
  tokenIndex: number;
  imageWidth: number;
  imageHeight: number;
  appliedRotationDegrees: number;
  pageWidth: number;
  pageHeight: number;
}): OcrReviewToken {
  const { word } = options;
  const toPdf = (point: Point) => rasterToPdf(
    inverseRotatedPoint(point, options.imageWidth, options.imageHeight, options.appliedRotationDegrees),
    options.imageWidth,
    options.imageHeight,
    options.pageWidth,
    options.pageHeight,
  );
  const bottomLeft = toPdf({ x: word.bbox.x0, y: word.bbox.y1 });
  const bottomRight = toPdf({ x: word.bbox.x1, y: word.bbox.y1 });
  const topLeft = toPdf({ x: word.bbox.x0, y: word.bbox.y0 });
  const width = Math.max(0.5, distance(bottomLeft, bottomRight));
  const boxHeight = Math.max(1, distance(bottomLeft, topLeft));
  const upX = (topLeft.x - bottomLeft.x) / boxHeight;
  const upY = (topLeft.y - bottomLeft.y) / boxHeight;
  return {
    id: `p${options.pageIndex + 1}-w${options.tokenIndex + 1}`,
    text: word.text,
    confidence: word.confidence,
    x: bottomLeft.x + upX * boxHeight * 0.14,
    y: bottomLeft.y + upY * boxHeight * 0.14,
    width,
    fontSize: Math.max(1, boxHeight * 0.86),
    rotationDegrees: normalizedAngle(Math.atan2(bottomRight.y - bottomLeft.y, bottomRight.x - bottomLeft.x) * 180 / Math.PI),
    context: word.context,
  };
}

function makeReviewPage(page: PDFPage, pageIndex: number, geometry: OcrWordGeometry): OcrReviewPage {
  return {
    pageIndex,
    tokens: geometry.words.map((word, tokenIndex) => mapOcrWordGeometry({
      word,
      pageIndex,
      tokenIndex,
      imageWidth: geometry.imageWidth,
      imageHeight: geometry.imageHeight,
      appliedRotationDegrees: geometry.appliedRotationDegrees,
      pageWidth: page.getWidth(),
      pageHeight: page.getHeight(),
    })),
  };
}

function encodableText(font: PDFFont, text: string): { text: string; encoded: ReturnType<PDFFont['encodeText']> } | null {
  const normalized = text.trim();
  if (!normalized) return null;
  try {
    return { text: normalized, encoded: font.encodeText(normalized) };
  } catch {
    const fallback = normalized.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '?');
    if (!fallback) return null;
    return { text: fallback, encoded: font.encodeText(fallback) };
  }
}

async function drawReviewPages(document: PDFDocument, pages: OcrReviewPage[]): Promise<void> {
  if (pages.length === 0) return;
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const reviewPage of pages) {
    const page = document.getPage(reviewPage.pageIndex);
    if (!page) throw new EngineError('INVALID_OP', `OCR review page ${reviewPage.pageIndex + 1} is out of range.`);
    const fontKey = page.node.newFontDictionary(font.name, font.ref);
    for (const token of reviewPage.tokens) {
      const value = encodableText(font, token.text);
      if (!value) continue;
      const naturalWidth = Math.max(0.001, font.widthOfTextAtSize(value.text, token.fontSize));
      const horizontalScale = Math.max(0.05, Math.min(20, token.width / naturalWidth));
      const radians = token.rotationDegrees * Math.PI / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      page.pushOperators(
        pushGraphicsState(),
        beginText(),
        setTextRenderingMode(TextRenderingMode.Invisible),
        setFontAndSize(fontKey, token.fontSize),
        setTextMatrix(
          cos * horizontalScale,
          sin * horizontalScale,
          -sin,
          cos,
          token.x,
          token.y,
        ),
        showText(value.encoded),
        endText(),
        popGraphicsState(),
      );
    }
  }
}

export async function composeSearchablePdf(
  sourcePath: string,
  overlays: OcrOverlay[],
  stagedOutput: string,
): Promise<OcrReviewPage[]> {
  try {
    const source = await PDFDocument.load(await fs.readFile(sourcePath), { updateMetadata: false });
    const reviewPages: OcrReviewPage[] = [];
    const ownedPages: OcrReviewPage[] = [];
    for (const overlay of overlays) {
      const page = source.getPage(overlay.pageIndex);
      if (!page) throw new EngineError('INVALID_OP', `OCR page ${overlay.pageIndex + 1} is out of range.`);
      const geometry = overlay.kind === 'words' ? overlay.geometry : overlay.review;
      if (geometry) {
        const review = makeReviewPage(page, overlay.pageIndex, geometry);
        reviewPages.push(review);
        if (overlay.kind === 'words') ownedPages.push(review);
      }
      if (overlay.kind === 'pdf') {
        const [embedded] = await source.embedPdf(await fs.readFile(overlay.pdfPath), [0]);
        if (!embedded) throw new EngineError('PARSE_FAILED', `Tesseract did not create a usable text layer for page ${overlay.pageIndex + 1}.`);
        page.drawPage(embedded, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
      }
    }
    await drawReviewPages(source, ownedPages);
    await fs.writeFile(stagedOutput, await source.save({ useObjectStreams: false, updateFieldAppearances: false }));
    return reviewPages;
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError('PARSE_FAILED', `Could not compose searchable PDF: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function writeCorrectedSearchablePdf(
  sourcePath: string,
  pages: OcrReviewPage[],
  stagedOutput: string,
): Promise<void> {
  try {
    const source = await PDFDocument.load(await fs.readFile(sourcePath), { updateMetadata: false });
    await drawReviewPages(source, pages);
    await fs.writeFile(stagedOutput, await source.save({ useObjectStreams: false, updateFieldAppearances: false }));
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError('PARSE_FAILED', `Could not write corrected OCR text: ${error instanceof Error ? error.message : String(error)}`);
  }
}
