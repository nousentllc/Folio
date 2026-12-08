// Structural page operations on pdf-lib documents. The engine layer is pure:
// no Electron imports, no logging side effects — callers handle both. Every
// function either mutates `doc` in place or returns a rebuilt document.
import { PDFDocument, degrees } from 'pdf-lib';
import type { DocMetadataPatch, PageOp } from '../../shared/models';
import { EngineError } from './errors';
import { hasAcroFormFields } from './forms';
import { addTextOverlay } from './overlays';

function assertFormTreeSafe(doc: PDFDocument, action: string): void {
  if (hasAcroFormFields(doc)) {
    throw new EngineError(
      'INVALID_OP',
      `${action} is disabled for form-bearing PDFs because the current engine cannot preserve the AcroForm field tree.`,
    );
  }
}

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/encrypt/i.test(msg)) {
      throw new EngineError('ENCRYPTED', 'This document is password-protected. Structural editing of encrypted PDFs arrives in Phase 4.');
    }
    throw new EngineError('PARSE_FAILED', `Could not parse PDF: ${msg}`);
  }
}

function assertPages(doc: PDFDocument, pages: number[]): void {
  const count = doc.getPageCount();
  for (const p of pages) {
    if (!Number.isInteger(p) || p < 0 || p >= count) {
      throw new EngineError('INVALID_OP', `Page index ${p} is out of range (document has ${count} pages).`);
    }
  }
}

function copyMetadata(src: PDFDocument, dst: PDFDocument): void {
  try {
    const title = src.getTitle();
    if (title) dst.setTitle(title);
    const author = src.getAuthor();
    if (author) dst.setAuthor(author);
    const subject = src.getSubject();
    if (subject) dst.setSubject(subject);
  } catch {
    // Malformed Info dictionaries are not fatal for a structural rebuild.
  }
}

/** Rebuild the document with pages in `order` (a permutation of all indices). */
export async function reorderPages(doc: PDFDocument, order: number[]): Promise<PDFDocument> {
  assertFormTreeSafe(doc, 'Reordering pages');
  const count = doc.getPageCount();
  if (order.length !== count || new Set(order).size !== count) {
    throw new EngineError('INVALID_OP', 'Reorder requires a permutation of every page index.');
  }
  assertPages(doc, order);
  const out = await PDFDocument.create();
  const pages = await out.copyPages(doc, order);
  for (const p of pages) out.addPage(p);
  copyMetadata(doc, out);
  return out;
}

export function rotatePages(doc: PDFDocument, pages: number[], delta: number): void {
  assertPages(doc, pages);
  for (const i of pages) {
    const page = doc.getPage(i);
    const next = ((page.getRotation().angle + delta) % 360 + 360) % 360;
    page.setRotation(degrees(next));
  }
}

export function deletePages(doc: PDFDocument, pages: number[]): void {
  assertFormTreeSafe(doc, 'Deleting pages');
  assertPages(doc, pages);
  const unique = [...new Set(pages)].sort((a, b) => b - a);
  if (unique.length >= doc.getPageCount()) {
    throw new EngineError('INVALID_OP', 'A document must keep at least one page.');
  }
  for (const i of unique) doc.removePage(i);
  // pdf-lib (1.17.x) does not invalidate its page cache on removePage, which
  // leaves getPages() stale and misdirects any subsequent operation. Force it.
  (doc as unknown as { pageCache: { invalidate(): void } }).pageCache.invalidate();
}

export async function duplicatePages(doc: PDFDocument, pages: number[]): Promise<void> {
  assertFormTreeSafe(doc, 'Duplicating pages');
  assertPages(doc, pages);
  const unique = [...new Set(pages)].sort((a, b) => b - a);
  for (const i of unique) {
    const [copy] = await doc.copyPages(doc, [i]);
    doc.insertPage(i + 1, copy!);
  }
}

export function insertBlankPage(doc: PDFDocument, index: number, width: number, height: number): void {
  if (index < 0 || index > doc.getPageCount()) {
    throw new EngineError('INVALID_OP', `Insert position ${index} is out of range.`);
  }
  doc.insertPage(index, [width, height]);
}

export async function insertFromPdf(
  doc: PDFDocument,
  index: number,
  srcBytes: Uint8Array,
  pages?: number[],
): Promise<void> {
  if (index < 0 || index > doc.getPageCount()) {
    throw new EngineError('INVALID_OP', `Insert position ${index} is out of range.`);
  }
  const src = await loadPdf(srcBytes);
  assertFormTreeSafe(src, 'Inserting pages from a form-bearing PDF');
  const idxs = pages ?? src.getPageIndices();
  const copied = await doc.copyPages(src, idxs);
  let at = index;
  for (const p of copied) doc.insertPage(at++, p);
}

export function setMetadata(doc: PDFDocument, meta: DocMetadataPatch): void {
  if (meta.title !== undefined) doc.setTitle(meta.title);
  if (meta.author !== undefined) doc.setAuthor(meta.author);
  if (meta.subject !== undefined) doc.setSubject(meta.subject);
  if (meta.keywords !== undefined) doc.setKeywords(meta.keywords.split(/[,;]\s*/).filter(Boolean));
}

/** Apply one op. Returns the (possibly new) document instance. */
export async function applyOp(doc: PDFDocument, op: PageOp, readFile: (path: string) => Promise<Uint8Array>): Promise<PDFDocument> {
  switch (op.type) {
    case 'reorder':
      return reorderPages(doc, op.order);
    case 'rotate':
      rotatePages(doc, op.pages, op.delta);
      return doc;
    case 'delete':
      deletePages(doc, op.pages);
      return doc;
    case 'duplicate':
      await duplicatePages(doc, op.pages);
      return doc;
    case 'insertBlank':
      insertBlankPage(doc, op.index, op.width, op.height);
      return doc;
    case 'insertFromPdf': {
      const bytes = await readFile(op.path);
      await insertFromPdf(doc, op.index, bytes, op.pages);
      return doc;
    }
    case 'addTextOverlay':
      await addTextOverlay(doc, op.spec);
      return doc;
    case 'setMetadata':
      setMetadata(doc, op.meta);
      return doc;
  }
}

/** Extract `pages` into a new document (used for Extract Pages… and split). */
export async function extractPages(doc: PDFDocument, pages: number[]): Promise<PDFDocument> {
  assertFormTreeSafe(doc, 'Extracting pages');
  assertPages(doc, pages);
  if (pages.length === 0) throw new EngineError('INVALID_OP', 'Select at least one page to extract.');
  const out = await PDFDocument.create();
  const copied = await out.copyPages(doc, pages);
  for (const p of copied) out.addPage(p);
  copyMetadata(doc, out);
  return out;
}

export async function mergeDocuments(inputs: Uint8Array[]): Promise<PDFDocument> {
  if (inputs.length < 2) throw new EngineError('INVALID_OP', 'Merging needs at least two files.');
  const out = await PDFDocument.create();
  for (const bytes of inputs) {
    const src = await loadPdf(bytes);
    assertFormTreeSafe(src, 'Merging a form-bearing PDF');
    const copied = await out.copyPages(src, src.getPageIndices());
    for (const p of copied) out.addPage(p);
  }
  return out;
}
