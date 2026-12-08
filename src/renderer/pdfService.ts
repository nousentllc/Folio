// pdf.js glue: owns PDFDocumentProxy instances, per-page text caches used by
// search, page size caches used by virtualization, and rendered viewports
// used to convert between screen and PDF coordinates. Never touches the store.
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist';
import { buildPageText, type PageText, type TextIndexInput } from '../shared/searchCore';

export type { PageText, TextPiece } from '../shared/searchCore';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', import.meta.url).toString();

const CMAP_URL = new URL('./cmaps/', import.meta.url).toString();
const FONTS_URL = new URL('./standard_fonts/', import.meta.url).toString();

export interface OutlineNode {
  title: string;
  pageIndex: number | null;
  items: OutlineNode[];
}

interface DocEntry {
  doc: PDFDocumentProxy;
  textCache: Map<number, PageText>;
  sizeCache: Map<number, { w: number; h: number }>;
  defaultSize: { w: number; h: number };
}

const docs = new Map<string, DocEntry>();

/** Viewports of currently rendered pages, keyed `${docId}:${pageIndex}`. */
export const pageViewports = new Map<string, PageViewport>();

export type PasswordCallback = (updatePassword: (pwd: string) => void, isRetry: boolean) => void;

export async function loadDocument(id: string, data: Uint8Array, onPassword?: PasswordCallback): Promise<PDFDocumentProxy> {
  // pdf.js transfers the buffer to its worker, so pass a copy.
  const task = pdfjs.getDocument({
    data: data.slice(),
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: FONTS_URL,
    isEvalSupported: false,
  });
  if (onPassword) {
    task.onPassword = (update: (pwd: string) => void, reason: number) =>
      onPassword(update, reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
  }
  const doc = await task.promise;
  const p1 = await doc.getPage(1);
  const vp = p1.getViewport({ scale: 1 });
  const entry: DocEntry = {
    doc,
    textCache: new Map(),
    sizeCache: new Map([[0, { w: vp.width, h: vp.height }]]),
    defaultSize: { w: vp.width, h: vp.height },
  };
  docs.set(id, entry);
  return doc;
}

function entryOf(id: string): DocEntry {
  const e = docs.get(id);
  if (!e) throw new Error(`No loaded document ${id}`);
  return e;
}

export function hasDoc(id: string): boolean {
  return docs.has(id);
}

export function pageCount(id: string): number {
  return entryOf(id).doc.numPages;
}

export function getDocumentProxy(id: string): PDFDocumentProxy {
  return entryOf(id).doc;
}

export async function hasJavaScript(id: string): Promise<boolean> {
  return entryOf(id).doc.hasJSActions();
}

export async function getPage(id: string, pageIndex: number): Promise<PDFPageProxy> {
  const e = entryOf(id);
  const page = await e.doc.getPage(pageIndex + 1);
  if (!e.sizeCache.has(pageIndex)) {
    const vp = page.getViewport({ scale: 1 });
    e.sizeCache.set(pageIndex, { w: vp.width, h: vp.height });
  }
  return page;
}

/** Best-known unscaled page size (falls back to page 1's size until loaded). */
export function pageSize(id: string, pageIndex: number): { w: number; h: number } {
  const e = docs.get(id);
  if (!e) return { w: 612, h: 792 };
  return e.sizeCache.get(pageIndex) ?? e.defaultSize;
}

export async function getPageText(id: string, pageIndex: number): Promise<PageText> {
  const e = entryOf(id);
  const cached = e.textCache.get(pageIndex);
  if (cached) return cached;
  const page = await getPage(id, pageIndex);
  const content = await page.getTextContent();
  const rawItems: TextIndexInput[] = [];
  for (const raw of content.items) {
    if (!('str' in raw)) continue;
    const it = raw as { str: string; transform: number[]; width: number; height: number; hasEOL?: boolean };
    rawItems.push(it);
  }
  const pt = buildPageText(rawItems);
  e.textCache.set(pageIndex, pt);
  return pt;
}

export async function getOutline(id: string): Promise<OutlineNode[]> {
  const e = entryOf(id);
  const raw = await e.doc.getOutline();
  if (!raw) return [];

  const resolve = async (items: typeof raw): Promise<OutlineNode[]> => {
    const out: OutlineNode[] = [];
    for (const item of items) {
      let pageIndex: number | null = null;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await e.doc.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          pageIndex = await e.doc.getPageIndex(dest[0]);
        }
      } catch {
        pageIndex = null;
      }
      out.push({
        title: item.title || '(untitled)',
        pageIndex,
        items: item.items ? await resolve(item.items) : [],
      });
    }
    return out;
  };
  return resolve(raw);
}

export interface DocInfo {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  creationDate?: string;
  modDate?: string;
}

export async function getDocInfo(id: string): Promise<DocInfo> {
  const e = entryOf(id);
  const meta = await e.doc.getMetadata();
  const info = (meta.info ?? {}) as Record<string, unknown>;
  const s = (k: string) => (typeof info[k] === 'string' ? (info[k] as string) : undefined);
  return {
    title: s('Title'),
    author: s('Author'),
    subject: s('Subject'),
    keywords: s('Keywords'),
    creator: s('Creator'),
    producer: s('Producer'),
    creationDate: s('CreationDate'),
    modDate: s('ModDate'),
  };
}

export async function destroyDocument(id: string): Promise<void> {
  const e = docs.get(id);
  if (!e) return;
  docs.delete(id);
  for (const key of [...pageViewports.keys()]) {
    if (key.startsWith(`${id}:`)) pageViewports.delete(key);
  }
  await e.doc.destroy().catch(() => undefined);
}

export async function reloadDocument(id: string, data: Uint8Array): Promise<PDFDocumentProxy> {
  await destroyDocument(id);
  return loadDocument(id, data);
}

export { pdfjs };
