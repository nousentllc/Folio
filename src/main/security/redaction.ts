import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import type {
  RedactionMark,
  SecureRedactionDpi,
  SecureRedactionResult,
  SecureRedactionVerification,
} from '../../shared/models';
import { EngineError } from '../engine/errors';
import { PdfRasterDocument, type RasterPixelBounds } from '../jobs/rasterizer';

export interface RedactionPixelVerificationPage {
  pageIndex: number;
  pixelWidth: number;
  pixelHeight: number;
  burnedBounds: readonly RasterPixelBounds[];
}

export interface RedactionPixelVerificationPlan {
  dpi: SecureRedactionDpi;
  pages: readonly RedactionPixelVerificationPage[];
}

const ALLOWED_DPI = new Set<SecureRedactionDpi>([144, 200, 300]);
const INFO_KEYS = [
  'Title',
  'Author',
  'Subject',
  'Keywords',
  'Creator',
  'Producer',
  'CreationDate',
  'ModDate',
  'Trapped',
] as const;
const METADATA_KEYS = ['Metadata', 'PieceInfo', 'LastModified'] as const;
const ACTIVE_KEYS = [
  'A',
  'AA',
  'OpenAction',
  'JS',
  'JavaScript',
  'EmbeddedFiles',
  'AF',
  'EF',
  'Launch',
  'URI',
  'SubmitForm',
  'ImportData',
  'RichMedia',
  'RichMediaContent',
] as const;
const ACTIVE_TYPES = new Set([
  '/Action',
  '/Filespec',
  '/EmbeddedFile',
]);
const ACTIVE_ACTION_TYPES = new Set([
  '/JavaScript',
  '/Launch',
  '/URI',
  '/GoToR',
  '/SubmitForm',
  '/ImportData',
  '/Rendition',
  '/Movie',
  '/Sound',
]);

function invalid(detail: string): never {
  throw new EngineError('INVALID_OP', `Cannot create secure redacted copy: ${detail}`);
}

export function validateSecureRedactionDpi(value: number): asserts value is SecureRedactionDpi {
  if (!ALLOWED_DPI.has(value as SecureRedactionDpi)) {
    invalid('resolution must be 144, 200, or 300 DPI.');
  }
}

/** Validate and group an immutable mark snapshot without consulting renderer state. */
export function validateRedactionMarks(
  redactions: readonly RedactionMark[],
  pageCount: number,
): ReadonlyMap<number, readonly RedactionMark[]> {
  if (!Number.isInteger(pageCount) || pageCount <= 0) invalid('the input must contain at least one page.');
  if (!Array.isArray(redactions) || redactions.length === 0) invalid('at least one redaction region is required.');

  const ids = new Set<string>();
  const grouped = new Map<number, RedactionMark[]>();
  for (const mark of redactions) {
    if (!mark || typeof mark.id !== 'string' || mark.id.trim().length === 0) {
      invalid('every redaction region must have a non-empty identifier.');
    }
    if (ids.has(mark.id)) invalid(`redaction identifier "${mark.id}" is duplicated.`);
    ids.add(mark.id);
    if (!Number.isInteger(mark.pageIndex) || mark.pageIndex < 0 || mark.pageIndex >= pageCount) {
      invalid(`redaction "${mark.id}" refers to a page outside this ${pageCount}-page document.`);
    }
    const { x, y, w, h } = mark.rect ?? {};
    if (![x, y, w, h, x + w, y + h].every(Number.isFinite) || w <= 0 || h <= 0) {
      invalid(`redaction "${mark.id}" has an invalid PDF rectangle.`);
    }
    const snapshot: RedactionMark = {
      id: mark.id,
      pageIndex: mark.pageIndex,
      rect: { x, y, w, h },
    };
    const pageMarks = grouped.get(mark.pageIndex) ?? [];
    pageMarks.push(snapshot);
    grouped.set(mark.pageIndex, pageMarks);
  }
  return grouped;
}

function dictionaries(doc: PDFDocument): PDFDict[] {
  const result = new Set<PDFDict>([doc.catalog]);
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict) result.add(object);
    else if (object instanceof PDFStream) result.add(object.dict);
  }
  return [...result];
}

function nameValue(dict: PDFDict, key: string): string | undefined {
  const value = dict.get(PDFName.of(key));
  return value instanceof PDFName ? value.toString() : undefined;
}

function noMetadataObjects(doc: PDFDocument, dicts: PDFDict[]): boolean {
  if (doc.context.trailerInfo.Info !== undefined || doc.context.trailerInfo.ID !== undefined) return false;
  for (const dict of dicts) {
    if (INFO_KEYS.some((key) => dict.has(PDFName.of(key)))) return false;
    if (METADATA_KEYS.some((key) => dict.has(PDFName.of(key)))) return false;
    if (nameValue(dict, 'Type') === '/Metadata' || nameValue(dict, 'Subtype') === '/XML') return false;
  }
  return true;
}

function noAnnotationsOrForms(doc: PDFDocument, dicts: PDFDict[]): boolean {
  if (doc.catalog.has(PDFName.of('AcroForm'))) return false;
  if (doc.getPages().some((page) => page.node.has(PDFName.of('Annots')))) return false;
  return !dicts.some((dict) => (
    nameValue(dict, 'Type') === '/Annot'
    || nameValue(dict, 'Subtype') === '/Widget'
    || dict.has(PDFName.of('XFA'))
  ));
}

function noActiveContentOrAttachments(doc: PDFDocument, dicts: PDFDict[]): boolean {
  if (doc.catalog.has(PDFName.of('Names'))) return false;
  for (const dict of dicts) {
    if (ACTIVE_KEYS.some((key) => dict.has(PDFName.of(key)))) return false;
    const type = nameValue(dict, 'Type');
    const actionType = nameValue(dict, 'S');
    if ((type && ACTIVE_TYPES.has(type)) || (actionType && ACTIVE_ACTION_TYPES.has(actionType))) return false;
  }
  return true;
}

/** Count actual PDF revision terminators, excluding incidental binary substrings. */
export function countPdfRevisions(bytes: Uint8Array): number {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  return [...source.matchAll(/(?:^|[\r\n])startxref[\r\n]/g)].length;
}

function hasSingleRevision(bytes: Uint8Array): boolean {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const startXrefs = countPdfRevisions(bytes);
  const eofMarkers = [...source.matchAll(/(?:^|[\r\n])%%EOF(?=[\r\n]|$)/g)];
  const lastEof = source.lastIndexOf('%%EOF');
  const trailing = lastEof < 0 ? source : source.slice(lastEof + 5);
  return startXrefs === 1 && eofMarkers.length === 1 && !/\/Prev\b/.test(source) && trailing.trim().length === 0;
}

/** Independently parse a candidate and prove every Phase 4A output invariant. */
export async function verifySecureRedaction(
  bytes: Uint8Array,
  expectedPageCount: number,
  pixelPlan?: RedactionPixelVerificationPlan,
): Promise<SecureRedactionVerification> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    throw new EngineError(
      'PARSE_FAILED',
      `Secure redaction output could not be independently parsed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const dicts = dictionaries(doc);
  const pageCountMatches = doc.getPageCount() === expectedPageCount;

  let zeroExtractableText = pageCountMatches;
  let redactionPixelsBlack = false;
  let raster: PdfRasterDocument | null = null;
  try {
    raster = await PdfRasterDocument.openBytes(bytes);
    if (raster.pageCount !== expectedPageCount) zeroExtractableText = false;
    for (let pageIndex = 0; zeroExtractableText && pageIndex < raster.pageCount; pageIndex++) {
      if ((await raster.extractPage(pageIndex)).text.trim().length > 0) zeroExtractableText = false;
    }
    if (pixelPlan && ALLOWED_DPI.has(pixelPlan.dpi) && pixelPlan.pages.length > 0) {
      redactionPixelsBlack = true;
      const seenPages = new Set<number>();
      for (const plannedPage of pixelPlan.pages) {
        if (
          seenPages.has(plannedPage.pageIndex)
          || !Number.isInteger(plannedPage.pageIndex)
          || plannedPage.pageIndex < 0
          || plannedPage.pageIndex >= expectedPageCount
          || plannedPage.burnedBounds.length === 0
        ) {
          redactionPixelsBlack = false;
          break;
        }
        seenPages.add(plannedPage.pageIndex);
        if (!await raster.verifyBlackPixelBounds(plannedPage.pageIndex, {
          dpi: pixelPlan.dpi,
          pixelWidth: plannedPage.pixelWidth,
          pixelHeight: plannedPage.pixelHeight,
          bounds: plannedPage.burnedBounds,
          edgeTolerance: 2,
          maxBlackChannel: 8,
        })) {
          redactionPixelsBlack = false;
          break;
        }
      }
    }
  } finally {
    await raster?.close().catch(() => undefined);
  }

  return {
    zeroExtractableText,
    redactionPixelsBlack,
    noDocumentMetadata: pageCountMatches && noMetadataObjects(doc, dicts),
    noAnnotationsOrForms: pageCountMatches && noAnnotationsOrForms(doc, dicts),
    noActiveContentOrAttachments: pageCountMatches && noActiveContentOrAttachments(doc, dicts),
    singleRevision: pageCountMatches && hasSingleRevision(bytes),
  };
}

function removeGeneratedMetadata(doc: PDFDocument): void {
  const info = doc.context.trailerInfo.Info;
  delete doc.context.trailerInfo.Info;
  if (info instanceof PDFRef) doc.context.delete(info);
  delete doc.context.trailerInfo.ID;
  doc.catalog.delete(PDFName.of('Metadata'));
  // pdf-lib initializes new page leaves with empty /Annots arrays. Remove the
  // keys entirely so the verified artifact cannot be mistaken for retaining
  // live annotation containers.
  for (const page of doc.getPages()) page.node.delete(PDFName.of('Annots'));
}

function assertVerified(verification: SecureRedactionVerification): void {
  const failed = Object.entries(verification).filter(([, passed]) => !passed).map(([name]) => name);
  if (failed.length > 0) {
    throw new EngineError(
      'INTERNAL',
      `Secure redaction verification failed (${failed.join(', ')}); no output was written.`,
    );
  }
}

/**
 * Publish bytes only after they have been fully written and verified. A hard
 * link is an atomic, no-replace commit on the target filesystem.
 */
async function writeAtomicNewCopy(targetPath: string, bytes: Uint8Array): Promise<void> {
  const resolved = path.resolve(targetPath);
  const directory = path.dirname(resolved);
  const staged = path.join(directory, `.${path.basename(resolved)}.${process.pid}.${randomUUID()}.redaction-stage`);
  try {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(staged, bytes, { flag: 'wx', mode: 0o600 });
    await fs.link(staged, resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new EngineError('OUTPUT_EXISTS', `Output already exists: ${resolved}`);
    throw new EngineError(
      'IO_ERROR',
      `Could not commit secure redacted copy ${resolved}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await fs.rm(staged, { force: true }).catch(() => undefined);
  }
}

/**
 * Build a new image-only PDF from a complete document byte snapshot. No source
 * PDF objects are copied into the output, and every page is rasterized even
 * when only a subset contains redaction marks.
 */
export async function writeSecureRedactedCopy(
  inputBytes: Uint8Array,
  targetPath: string,
  redactions: RedactionMark[],
  dpi: SecureRedactionDpi,
): Promise<SecureRedactionResult> {
  validateSecureRedactionDpi(dpi);
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) invalid('an output path is required.');

  const source = await PdfRasterDocument.openBytes(inputBytes);
  const pageCount = source.pageCount;
  const pixelPages: RedactionPixelVerificationPage[] = [];
  let outputBytes: Uint8Array;
  try {
    const grouped = validateRedactionMarks(redactions, pageCount);
    const output = await PDFDocument.create();
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
      const pageMarks = grouped.get(pageIndex) ?? [];
      const rendered = await source.renderRedactedPage(pageIndex, {
        dpi,
        regions: pageMarks.map((mark) => ({
          x: mark.rect.x,
          y: mark.rect.y,
          width: mark.rect.w,
          height: mark.rect.h,
        })),
      });
      const image = await output.embedPng(rendered.png);
      const page = output.addPage([rendered.pageWidth, rendered.pageHeight]);
      page.drawImage(image, {
        x: 0,
        y: 0,
        width: rendered.pageWidth,
        height: rendered.pageHeight,
      });
      if (rendered.burnedBounds.length > 0) {
        pixelPages.push({
          pageIndex,
          pixelWidth: rendered.pixelWidth,
          pixelHeight: rendered.pixelHeight,
          burnedBounds: rendered.burnedBounds.map((bounds) => ({ ...bounds })),
        });
      }
    }
    removeGeneratedMetadata(output);
    outputBytes = await output.save({ useObjectStreams: false, updateFieldAppearances: false });
  } finally {
    await source.close().catch(() => undefined);
  }

  const verification = await verifySecureRedaction(outputBytes, pageCount, { dpi, pages: pixelPages });
  assertVerified(verification);
  await writeAtomicNewCopy(targetPath, outputBytes);

  return {
    path: path.resolve(targetPath),
    report: {
      pageCount,
      redactionCount: redactions.length,
      dpi,
      outputBytes: outputBytes.byteLength,
      verification,
      warnings: [
        'Every page was rasterized into a new image-only PDF; selectable text, vectors, forms, links, annotations, layers, and accessibility structure were removed.',
        'Lossless page images can make the redacted copy substantially larger, especially at 300 DPI.',
        'Digital signatures are not retained in the new copy.',
        'Each redaction edge was expanded outward by one output pixel to prevent antialiasing fragments.',
      ],
    },
  };
}
