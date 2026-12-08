import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, PDFArray, PDFDict, PDFName } from 'pdf-lib';
import {
  EngineError,
  addAnnotations,
  applyOp,
  deletePages,
  duplicatePages,
  extractPages,
  insertBlankPage,
  insertFromPdf,
  loadPdf,
  mergeDocuments,
  planSplit,
  reorderPages,
  rotatePages,
  setMetadata,
  splitDocument,
  writeFileAtomic,
} from '../src/main/engine';
import { makePdf, pageWidths } from './helpers';

let fiveBytes: Uint8Array;
let threeBytes: Uint8Array;
let tmpDir: string;

const widths = (doc: PDFDocument) => doc.getPages().map((p) => Math.round(p.getSize().width));
const save = (doc: PDFDocument) => doc.save({ useObjectStreams: false });

beforeAll(async () => {
  fiveBytes = await makePdf(5, 'Five');
  threeBytes = await makePdf(3, 'Three');
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-test-'));
});

describe('loading', () => {
  it('opens a valid PDF', async () => {
    const doc = await loadPdf(fiveBytes);
    expect(doc.getPageCount()).toBe(5);
  });

  it('rejects a damaged PDF with a typed error', async () => {
    const damaged = fiveBytes.slice(0, 120);
    await expect(loadPdf(damaged)).rejects.toSatisfy(
      (e: unknown) => e instanceof EngineError && e.code === 'PARSE_FAILED',
    );
  });

  it('rejects garbage bytes', async () => {
    await expect(loadPdf(new TextEncoder().encode('not a pdf at all'))).rejects.toBeInstanceOf(EngineError);
  });
});

describe('page operations', () => {
  it('reorders pages', async () => {
    const doc = await loadPdf(fiveBytes);
    const out = await reorderPages(doc, [4, 3, 2, 1, 0]);
    expect(widths(out)).toEqual([504, 503, 502, 501, 500]);
  });

  it('rejects a non-permutation reorder', async () => {
    const doc = await loadPdf(fiveBytes);
    await expect(reorderPages(doc, [0, 0, 1, 2, 3])).rejects.toSatisfy(
      (e: unknown) => e instanceof EngineError && e.code === 'INVALID_OP',
    );
  });

  it('rotates pages by 90 degrees cumulatively', async () => {
    const doc = await loadPdf(fiveBytes);
    rotatePages(doc, [1], 90);
    rotatePages(doc, [1], 90);
    expect(doc.getPage(1).getRotation().angle).toBe(180);
    expect(doc.getPage(0).getRotation().angle).toBe(0);
  });

  it('deletes pages and keeps the rest in order', async () => {
    const doc = await loadPdf(fiveBytes);
    deletePages(doc, [1, 3]);
    expect(widths(doc)).toEqual([500, 502, 504]);
  });

  it('refuses to delete every page', async () => {
    const doc = await loadPdf(fiveBytes);
    expect(() => deletePages(doc, [0, 1, 2, 3, 4])).toThrow(EngineError);
  });

  it('duplicates pages adjacently', async () => {
    const doc = await loadPdf(fiveBytes);
    await duplicatePages(doc, [0, 2]);
    expect(widths(doc)).toEqual([500, 500, 501, 502, 502, 503, 504]);
  });

  it('inserts a blank page at an index', async () => {
    const doc = await loadPdf(fiveBytes);
    insertBlankPage(doc, 2, 999, 700);
    expect(widths(doc)).toEqual([500, 501, 999, 502, 503, 504]);
  });

  it('inserts pages from another PDF', async () => {
    const doc = await loadPdf(fiveBytes);
    await insertFromPdf(doc, 1, threeBytes, [0, 1]);
    expect(widths(doc)).toEqual([500, 500, 501, 501, 502, 503, 504]);
  });

  it('extracts selected pages into a new document', async () => {
    const doc = await loadPdf(fiveBytes);
    const out = await extractPages(doc, [1, 3]);
    expect(widths(out)).toEqual([501, 503]);
    // source untouched
    expect(doc.getPageCount()).toBe(5);
  });

  it('round-trips edits through save/reload', async () => {
    let doc = await loadPdf(fiveBytes);
    doc = await applyOp(doc, { type: 'delete', pages: [0] }, async () => threeBytes);
    doc = await applyOp(doc, { type: 'rotate', pages: [0], delta: 90 }, async () => threeBytes);
    const reloaded = await loadPdf(await save(doc));
    expect(widths(reloaded)).toEqual([501, 502, 503, 504]);
    expect(reloaded.getPage(0).getRotation().angle).toBe(90);
  });
});

describe('merge & split', () => {
  it('merges documents in order', async () => {
    const merged = await mergeDocuments([fiveBytes, threeBytes]);
    expect(merged.getPageCount()).toBe(8);
    expect(widths(merged)).toEqual([500, 501, 502, 503, 504, 500, 501, 502]);
  });

  it('rejects merging fewer than two files', async () => {
    await expect(mergeDocuments([fiveBytes])).rejects.toThrow(EngineError);
  });

  it('plans everyN splits', () => {
    const parts = planSplit(5, { mode: 'everyN', n: 2 });
    expect(parts.map((p) => p.pages)).toEqual([[0, 1], [2, 3], [4]]);
  });

  it('plans range splits including open ranges', () => {
    const parts = planSplit(10, { mode: 'ranges', ranges: '1-3, 7, 9-' });
    expect(parts.map((p) => p.pages)).toEqual([
      [0, 1, 2],
      [6],
      [8, 9],
    ]);
  });

  it('rejects out-of-range splits', () => {
    expect(() => planSplit(5, { mode: 'ranges', ranges: '4-9' })).toThrow(EngineError);
  });

  it('splits into real documents', async () => {
    const doc = await loadPdf(fiveBytes);
    const parts = await splitDocument(doc, { mode: 'everyN', n: 3 });
    expect(parts.length).toBe(2);
    expect(parts[0]!.doc.getPageCount()).toBe(3);
    expect(parts[1]!.doc.getPageCount()).toBe(2);
  });
});

describe('metadata', () => {
  it('sets and persists metadata', async () => {
    const doc = await loadPdf(fiveBytes);
    setMetadata(doc, { title: 'Lease Agreement', author: 'Land Dept', keywords: 'lease, energy' });
    const reloaded = await loadPdf(await save(doc));
    expect(reloaded.getTitle()).toBe('Lease Agreement');
    expect(reloaded.getAuthor()).toBe('Land Dept');
  });
});

describe('annotations', () => {
  it('writes markup and note annotations that persist', async () => {
    const doc = await loadPdf(fiveBytes);
    addAnnotations(doc, [
      {
        kind: 'highlight',
        pageIndex: 0,
        rects: [{ x: 40, y: 600, w: 200, h: 14 }],
        color: [1, 0.8, 0],
        opacity: 0.45,
        author: 'Tester',
      },
      { kind: 'note', pageIndex: 1, x: 100, y: 500, contents: 'Check this clause', color: [1, 0.8, 0], author: 'Tester' },
    ]);
    const reloaded = await loadPdf(await save(doc));

    const annotsOf = (pageIndex: number): PDFDict[] => {
      const page = reloaded.getPage(pageIndex);
      const arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!arr) return [];
      const dicts: PDFDict[] = [];
      for (let i = 0; i < arr.size(); i++) dicts.push(arr.lookup(i, PDFDict));
      return dicts;
    };

    const p0 = annotsOf(0);
    expect(p0.length).toBe(1);
    expect(p0[0]!.get(PDFName.of('Subtype'))?.toString()).toBe('/Highlight');
    expect(p0[0]!.get(PDFName.of('QuadPoints'))).toBeDefined();

    const p1 = annotsOf(1);
    expect(p1.length).toBe(1);
    expect(p1[0]!.get(PDFName.of('Subtype'))?.toString()).toBe('/Text');
  });

  it('rejects annotations on out-of-range pages', async () => {
    const doc = await loadPdf(fiveBytes);
    expect(() =>
      addAnnotations(doc, [
        { kind: 'note', pageIndex: 99, x: 0, y: 0, contents: 'x', color: [1, 0, 0], author: 'T' },
      ]),
    ).toThrow(EngineError);
  });
});

describe('atomic save', () => {
  it('writes a loadable file', async () => {
    const target = path.join(tmpDir, 'out.pdf');
    await writeFileAtomic(target, fiveBytes);
    const reloaded = await loadPdf(new Uint8Array(await fs.readFile(target)));
    expect(reloaded.getPageCount()).toBe(5);
  });

  it('replaces an existing file without corrupting it', async () => {
    const target = path.join(tmpDir, 'replace.pdf');
    await writeFileAtomic(target, fiveBytes);
    await writeFileAtomic(target, threeBytes);
    expect(await pageWidths(new Uint8Array(await fs.readFile(target)))).toEqual([500, 501, 502]);
  });

  it('leaves no temp files behind', async () => {
    const target = path.join(tmpDir, 'clean.pdf');
    await writeFileAtomic(target, threeBytes);
    const entries = await fs.readdir(tmpDir);
    expect(entries.filter((e) => e.includes('.tmp')).length).toBe(0);
  });

  it('fails with a typed error for an invalid directory', async () => {
    await expect(
      writeFileAtomic(path.join(tmpDir, 'no-such-dir', 'x.pdf'), threeBytes),
    ).rejects.toSatisfy((e: unknown) => e instanceof EngineError && e.code === 'IO_ERROR');
  });
});

describe('undo semantics (rebuild from original)', () => {
  it('rebuilding with fewer ops matches the earlier state', async () => {
    const readFile = async () => threeBytes;
    // apply 3 ops
    let doc = await loadPdf(fiveBytes);
    doc = await applyOp(doc, { type: 'delete', pages: [4] }, readFile);
    doc = await applyOp(doc, { type: 'reorder', order: [3, 2, 1, 0] }, readFile);
    doc = await applyOp(doc, { type: 'duplicate', pages: [0] }, readFile);
    expect(widths(doc)).toEqual([503, 503, 502, 501, 500]);

    // "undo" = rebuild with first 2 ops
    let rebuilt = await loadPdf(fiveBytes);
    rebuilt = await applyOp(rebuilt, { type: 'delete', pages: [4] }, readFile);
    rebuilt = await applyOp(rebuilt, { type: 'reorder', order: [3, 2, 1, 0] }, readFile);
    expect(widths(rebuilt)).toEqual([503, 502, 501, 500]);
  });
});
