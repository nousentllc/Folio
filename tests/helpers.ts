import { PDFDocument, StandardFonts } from 'pdf-lib';

/**
 * Build an n-page PDF where page i has width 500+i (so structural tests can
 * verify page identity/order by size) and real text content.
 */
export async function makePdf(n: number, label = 'Fixture'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) {
    const page = doc.addPage([500 + i, 700]);
    page.drawText(`${label} page ${i + 1}`, { x: 40, y: 640, size: 18, font });
    page.drawText('The quick brown fox jumps over the lazy dog.', { x: 40, y: 600, size: 11, font });
  }
  doc.setTitle(`${label} document`);
  return doc.save({ useObjectStreams: false });
}

export async function pageWidths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getSize().width));
}
