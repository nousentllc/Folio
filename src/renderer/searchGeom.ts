// Maps text-match character ranges to CSS rectangles on a rendered page.
// Positions are exact at text-item granularity; within an item, character
// offsets are interpolated proportionally (see TECH_DEBT.md).
import type { PageViewport } from 'pdfjs-dist';
import { pdfjs, type PageText } from './pdfService';

export interface CssRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function rectsForRange(pt: PageText, start: number, end: number, viewport: PageViewport): CssRect[] {
  const out: CssRect[] = [];
  for (const piece of pt.items) {
    const pieceEnd = piece.start + piece.str.length;
    if (pieceEnd <= start || piece.start >= end || piece.str.length === 0) continue;
    const s = Math.max(start, piece.start) - piece.start;
    const e = Math.min(end, pieceEnd) - piece.start;
    const m = pdfjs.Util.transform(viewport.transform, piece.transform);
    const fontH = Math.hypot(m[2]!, m[3]!);
    const totalW = piece.width * viewport.scale;
    const left = m[4]! + (s / piece.str.length) * totalW;
    const width = ((e - s) / piece.str.length) * totalW;
    if (width < 0.5 || fontH < 0.5) continue;
    out.push({ left, top: m[5]! - fontH, width, height: fontH * 1.2 });
  }
  return out;
}
