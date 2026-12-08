// Writes real PDF annotation objects (Highlight/Underline/StrikeOut/Squiggly
// markup and Text notes) into a pdf-lib document. Known limitation, recorded
// in TECH_DEBT.md: we do not generate appearance streams (/AP); mainstream
// viewers (Acrobat, Preview, pdf.js) render these annotation types from their
// geometry, but some strict renderers may not.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import type { AnnotInput, PdfRect } from '../../shared/models';
import { EngineError } from './errors';

const SUBTYPES: Record<string, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'StrikeOut',
  squiggly: 'Squiggly',
};

function pdfDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function quadPoints(rects: PdfRect[]): number[] {
  // PDF spec order per quad: upper-left, upper-right, lower-left, lower-right.
  return rects.flatMap((r) => [r.x, r.y + r.h, r.x + r.w, r.y + r.h, r.x, r.y, r.x + r.w, r.y]);
}

function boundingBox(rects: PdfRect[]): [number, number, number, number] {
  const xs = rects.flatMap((r) => [r.x, r.x + r.w]);
  const ys = rects.flatMap((r) => [r.y, r.y + r.h]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function addAnnotations(doc: PDFDocument, annots: AnnotInput[]): void {
  for (const a of annots) {
    if (a.pageIndex < 0 || a.pageIndex >= doc.getPageCount()) {
      throw new EngineError('INVALID_OP', `Annotation page ${a.pageIndex} is out of range.`);
    }
    const page = doc.getPage(a.pageIndex);
    const now = pdfDate(new Date());

    let dict: PDFDict;
    if (a.kind === 'note') {
      dict = doc.context.obj({
        Type: 'Annot',
        Subtype: 'Text',
        Rect: [a.x, a.y, a.x + 22, a.y + 22],
        Name: 'Comment',
        Open: false,
        C: a.color,
        CA: 1,
        F: 28, // Print | NoZoom | NoRotate
        Contents: PDFString.of(a.contents),
        T: PDFString.of(a.author),
        M: PDFString.of(now),
      }) as PDFDict;
    } else {
      if (a.rects.length === 0) {
        throw new EngineError('INVALID_OP', 'Markup annotation requires at least one rectangle.');
      }
      dict = doc.context.obj({
        Type: 'Annot',
        Subtype: SUBTYPES[a.kind]!,
        Rect: boundingBox(a.rects),
        QuadPoints: quadPoints(a.rects),
        C: a.color,
        CA: a.opacity,
        F: 4, // Print
        T: PDFString.of(a.author),
        M: PDFString.of(now),
      }) as PDFDict;
      if (a.contents) dict.set(PDFName.of('Contents'), PDFString.of(a.contents));
    }
    dict.set(PDFName.of('P'), page.ref);

    const ref: PDFRef = doc.context.register(dict);
    const existing = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (existing) {
      existing.push(ref);
    } else {
      const arr = doc.context.obj([ref]) as PDFArray;
      page.node.set(PDFName.of('Annots'), arr);
    }
  }
}
