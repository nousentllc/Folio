import { describe, expect, it } from 'vitest';
import {
  buildPageText,
  escapeRegex,
  findMatches,
  foldSearchText,
  parseRanges,
  resolveSearchPages,
  searchQueryError,
  snippetAround,
} from '../src/shared/searchCore';

const opts = { caseSensitive: false, wholeWord: false, useRegex: false };

describe('findMatches', () => {
  const text = 'The Lease covers the leased premises. LEASE terms apply.';

  it('finds case-insensitive matches by default', () => {
    expect(findMatches(text, 'lease', opts).length).toBe(3);
  });

  it('respects case sensitivity', () => {
    expect(findMatches(text, 'Lease', { ...opts, caseSensitive: true }).length).toBe(1);
  });

  it('respects whole-word matching', () => {
    const m = findMatches(text, 'lease', { ...opts, wholeWord: true });
    expect(m.length).toBe(2); // "Lease" and "LEASE", not "leased"
  });

  it('supports regular expressions', () => {
    const m = findMatches(text, 'leas(e|ed)', { ...opts, useRegex: true });
    expect(m.length).toBe(3);
  });

  it('treats an invalid regex as no matches, not an error', () => {
    expect(findMatches(text, '([', { ...opts, useRegex: true })).toEqual([]);
  });

  it('escapes regex specials in plain queries', () => {
    expect(findMatches('cost is $4.50 (net)', '$4.50 (net)', opts).length).toBe(1);
  });

  it('returns correct offsets', () => {
    const m = findMatches('abc abc', 'abc', opts);
    expect(m).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
  });

  it('handles empty query', () => {
    expect(findMatches(text, '', opts)).toEqual([]);
  });

  it('does not loop on zero-length regex matches', () => {
    expect(findMatches('aaa', 'x*', { ...opts, useRegex: true }).length).toBeLessThan(10);
  });

  it('matches ordinary queries across whitespace and line breaks', () => {
    expect(findMatches('searchable\n   document', 'searchable document', opts)).toEqual([
      { start: 0, end: 22 },
    ]);
  });

  it('matches words split by a visual line-ending hyphen', () => {
    expect(findMatches('A docu-\nment reader', 'document', opts)).toEqual([
      { start: 2, end: 12 },
    ]);
  });

  it('ignores embedded soft hyphens in ordinary queries', () => {
    expect(findMatches('search\u00adable text', 'searchable', opts)).toEqual([
      { start: 0, end: 11 },
    ]);
  });

  it('folds typographic punctuation for literal queries', () => {
    expect(findMatches('Folio’s “Find” panel', `Folio's "Find"`, opts)).toEqual([
      { start: 0, end: 14 },
    ]);
  });

  it('uses Unicode word boundaries for whole-word matching', () => {
    expect(findMatches('élan élans', 'élan', { ...opts, wholeWord: true })).toEqual([
      { start: 0, end: 4 },
    ]);
  });

  it('finds adjacent-transposition typos in fuzzy mode', () => {
    expect(findMatches('The reciept was filed.', 'receipt', { ...opts, fuzzy: true })).toEqual([
      { start: 4, end: 11 },
    ]);
  });

  it('matches fuzzy multi-word phrases while preserving source offsets', () => {
    expect(findMatches('Signed leese agrement today.', 'lease agreement', { ...opts, fuzzy: true })).toEqual([
      { start: 7, end: 21 },
    ]);
  });

  it('does not fuzzy-match short or materially different words', () => {
    expect(findMatches('The fox filed a form.', 'fax', { ...opts, fuzzy: true })).toEqual([]);
    expect(findMatches('The tenant filed a form.', 'landlord', { ...opts, fuzzy: true })).toEqual([]);
  });

  it('respects case sensitivity during fuzzy search', () => {
    expect(findMatches('FOLLO Follo', 'Folio', { ...opts, fuzzy: true, caseSensitive: true })).toEqual([
      { start: 6, end: 11 },
    ]);
  });
});

describe('search query diagnostics', () => {
  it('reports invalid regular expressions without rejecting plain text', () => {
    expect(searchQueryError('([', { ...opts, useRegex: true })).toBe('Invalid regular expression.');
    expect(searchQueryError('([', opts)).toBeNull();
    expect(searchQueryError('lease', { ...opts, useRegex: true, fuzzy: true }))
      .toBe('Fuzzy search cannot be combined with regular expressions.');
  });
});

describe('page text indexing', () => {
  const horizontal = (str: string, x: number, y: number, width: number, hasEOL = false) => ({
    str, transform: [12, 0, 0, 12, x, y], width, height: 12, hasEOL,
  });

  it('infers spaces between separate same-line PDF text items', () => {
    const page = buildPageText([
      horizontal('Search', 10, 100, 38),
      horizontal('text', 52, 100, 22),
    ]);
    expect(page.fullText).toBe('Search text');
    expect(page.items[1]!.start).toBe(7);
  });

  it('does not insert spaces between tightly split glyph runs', () => {
    const page = buildPageText([
      horizontal('Fol', 10, 100, 18),
      horizontal('io', 28.2, 100, 10),
    ]);
    expect(page.fullText).toBe('Folio');
  });

  it('uses the text baseline for quarter-turn separator geometry', () => {
    const page = buildPageText([
      { str: 'OCR', transform: [0, 12, -12, 0, 100, 10], width: 24, height: 12 },
      { str: 'text', transform: [0, 12, -12, 0, 100, 38], width: 24, height: 12 },
    ]);
    expect(page.fullText).toBe('OCR text');
    expect(page.items[1]!.start).toBe(4);
  });
});

describe('foldSearchText', () => {
  it('retains original offsets after compatibility expansion', () => {
    const folded = foldSearchText('x\u00a0\ufb01le');
    expect(folded.text).toBe('x file');
    expect(folded.starts).toHaveLength(folded.text.length);
    expect(folded.ends.at(-1)).toBe(5);
  });
});

describe('escapeRegex', () => {
  it('escapes all specials', () => {
    const specials = '.*+?^${}()|[]\\';
    const re = new RegExp(escapeRegex(specials));
    expect(re.test(specials)).toBe(true);
  });
});

describe('parseRanges', () => {
  it('parses simple ranges to 0-based indices', () => {
    expect(parseRanges('1-3,5', 10)).toEqual([0, 1, 2, 4]);
  });

  it('supports open-ended ranges', () => {
    expect(parseRanges('8-', 10)).toEqual([7, 8, 9]);
  });

  it('rejects out-of-range values with a message', () => {
    expect(typeof parseRanges('9-12', 10)).toBe('string');
    expect(typeof parseRanges('0-2', 10)).toBe('string');
  });

  it('rejects nonsense', () => {
    expect(typeof parseRanges('abc', 10)).toBe('string');
    expect(typeof parseRanges('', 10)).toBe('string');
  });
});

describe('resolveSearchPages', () => {
  it('uses every page when the filter is blank or all', () => {
    expect(resolveSearchPages('', 4)).toEqual([0, 1, 2, 3]);
    expect(resolveSearchPages('ALL', 3)).toEqual([0, 1, 2]);
  });

  it('resolves explicit page scopes and returns range errors', () => {
    expect(resolveSearchPages('2-3,5', 5)).toEqual([1, 2, 4]);
    expect(typeof resolveSearchPages('6', 5)).toBe('string');
  });
});

describe('snippetAround', () => {
  it('builds a trimmed snippet with ellipses', () => {
    const text = 'x'.repeat(100) + ' target ' + 'y'.repeat(100);
    const snip = snippetAround(text, { start: 101, end: 107 });
    expect(snip).toContain('target');
    expect(snip.startsWith('…')).toBe(true);
    expect(snip.endsWith('…')).toBe(true);
  });
});
