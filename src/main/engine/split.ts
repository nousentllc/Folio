import type { PDFDocument } from 'pdf-lib';
import type { SplitSpec } from '../../shared/models';
import { parseRanges } from '../../shared/searchCore';
import { EngineError } from './errors';
import { extractPages } from './pageOps';

export interface SplitPart {
  label: string;
  pages: number[];
}

/** Compute the page groups a split spec produces (validated, no I/O). */
export function planSplit(pageCount: number, spec: SplitSpec): SplitPart[] {
  if (spec.mode === 'everyN') {
    if (!Number.isInteger(spec.n) || spec.n < 1) {
      throw new EngineError('INVALID_OP', 'Pages per file must be a positive whole number.');
    }
    const parts: SplitPart[] = [];
    for (let start = 0; start < pageCount; start += spec.n) {
      const pages = [];
      for (let p = start; p < Math.min(start + spec.n, pageCount); p++) pages.push(p);
      parts.push({ label: `pages-${start + 1}-${pages[pages.length - 1]! + 1}`, pages });
    }
    return parts;
  }
  // ranges mode: each comma-separated segment becomes one output file.
  const segments = spec.ranges.split(',').map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) throw new EngineError('INVALID_OP', 'Enter at least one page range.');
  return segments.map((seg) => {
    const parsed = parseRanges(seg, pageCount);
    if (typeof parsed === 'string') throw new EngineError('INVALID_OP', parsed);
    return { label: seg.replace(/\s+/g, ''), pages: parsed };
  });
}

export async function splitDocument(doc: PDFDocument, spec: SplitSpec): Promise<{ label: string; doc: PDFDocument }[]> {
  const parts = planSplit(doc.getPageCount(), spec);
  const out = [];
  for (const part of parts) {
    out.push({ label: part.label, doc: await extractPages(doc, part.pages) });
  }
  return out;
}
