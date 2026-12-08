/** Parse human page ranges ("1-3, 6, 9-10") into sorted zero-based indices. */
export function parsePageRanges(value: string, pageCount: number): number[] {
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    throw new Error('The document has no selectable pages.');
  }
  const input = value.trim();
  if (!input) throw new Error('Enter at least one page or range.');

  const pages = new Set<number>();
  for (const rawToken of input.split(',')) {
    const token = rawToken.trim();
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token);
    if (!match) throw new Error(`“${token || rawToken}” is not a page or range.`);
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < 1 || start > end) {
      throw new Error(`“${token}” is not an ascending page range.`);
    }
    if (end > pageCount) {
      throw new Error(`Page ${end} is outside this ${pageCount}-page document.`);
    }
    for (let page = start; page <= end; page++) pages.add(page - 1);
  }
  return [...pages].sort((a, b) => a - b);
}
